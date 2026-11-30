/**
 * Background scheduler: runs the challenge lifecycle and flushes the push queue
 * every 30 seconds (SPEC 2.4).
 *
 * The timer is `unref()`ed so it never keeps a test process (or a CLI run) alive,
 * and no exception can escape a tick — a broken pass must not kill the server.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { DEFAULT_TIMEZONE, todayKey } from '@koydum/shared';
import { MEMORY, type Config } from '../config.js';
import type { Database } from '../db/index.js';
import { clearDeletedTraces } from './accounts.js';
import { backupIfDue, copyBackupIfDue } from './backup.js';
import { runSchedulerOnce } from './challenges.js';
import { isDiskFull, OWNER_WARN_EVERY_MS, warnDiskFull } from './disk.js';
import { holdPause, readLastBeat, recordPause, writeHeldPauses, writeLastBeat } from './pauses.js';
import { sweepOrphanPhotos } from './photos.js';
import { createPushSender, PUSH_KEY_ERRORS, type PushSender } from './push.js';

export const SCHEDULER_INTERVAL_MS = 30_000;

/**
 * How long stop() waits for a pass or a push flush that is still running. Long
 * enough for a flush to hear back from Expo; short enough that a flush hanging
 * on a dead connection cannot hold the shutdown (npm run internet kills at 15 s).
 */
export const STOP_WAIT_MS = 10_000;

/**
 * After a failed copy to BACKUP_DIR (OneDrive signed out, a USB disk unplugged),
 * or a day's backup that did not fit on the disk, how long until the next try.
 * Every pass would fill the owner's window with the same warning twice a minute.
 */
export const BACKUP_COPY_RETRY_MS = 60 * 60_000;

/**
 * A gap this long between two beats of the 30-second interval means the process
 * was not running: the PC slept (Windows suspends it, the process never restarts)
 * or was frozen. Well above a beat, so a busy event loop never reads as one.
 * The wall clock alone cannot tell a sleep from a clock put forward (w32tm
 * /resync after a Linux boot left it hours behind), and a sleep is written down
 * as a pause in which a parked check-in counts at its tap: the gap is checked
 * against the machine's uptime too, which runs on through a sleep and never
 * jumps with the clock (`SchedulerOptions.uptimeMs`). A clock put forward only
 * moves `bootAt`, which holds a result an hour longer.
 */
export const RESUME_GAP_MS = 5 * 60_000;

/**
 * The `bootAt` for this beat: `now` after a gap of more than `RESUME_GAP_MS`
 * since the last one, `prev` (the same object, so the caller can tell) otherwise.
 * A server that slept through midnight is a server that was off at midnight, and
 * gets the same hour (`stillSettling`, `resolveDisputes`).
 */
export function nextBootAt(prev: Date, lastBeatMs: number, now: Date): Date {
  return now.getTime() - lastBeatMs > RESUME_GAP_MS ? now : prev;
}

export interface SchedulerOptions {
  /** Stand-in for the Expo sender; tests hold a flush open to watch stop() wait for it. */
  push?: PushSender;
  /**
   * Milliseconds the machine has been up: counts on through a sleep (Windows'
   * tick count, Linux's boot time) and is not moved by setting the clock.
   * Tests tie it to their injected clock to stand for a sleep.
   */
  uptimeMs?: () => number;
}

const machineUptimeMs = (): number => os.uptime() * 1000;

/** About how much room a copy of the database takes, in whole MB rounded up; null when the file cannot be read. */
function databaseMb(dbPath: string): number | null {
  try {
    return Math.max(1, Math.ceil(fs.statSync(path.resolve(dbPath)).size / (1024 * 1024)));
  } catch {
    return null;
  }
}

/**
 * Starts the interval and returns the stop function. Await it before closing the
 * database: a flush cut off after Expo's answer would write its failed tickets
 * into a closed one (a row is claimed before it is sent, so it never goes twice).
 */
export function startScheduler(
  app: FastifyInstance,
  db: Database,
  config: Config,
  options: SchedulerOptions = {},
): () => Promise<void> {
  const push = options.push ?? createPushSender(config);
  const uptimeMs = options.uptimeMs ?? machineUptimeMs;
  let inFlight: Promise<void> | null = null;
  let flushInFlight: Promise<void> | null = null;
  let copyInFlight: Promise<void> | null = null;
  let copyRetryAt = 0;
  let backupRetryAt = 0;
  // the Istanbul day the unused proof photos were last swept
  let sweptDay: string | null = null;
  // A phone-counted çelınc that ended while this server was off waits a full
  // hour from now, not from its end, so the phones get to report before anybody
  // wins; an itiraz whose window ran out meanwhile gets the same hour for its
  // photo. Asleep is off too: the PC wakes with this process still running, so
  // the interval moves it on when it comes back (`nextBootAt`).
  let bootAt = app.now();
  let lastBeatMs = bootAt.getTime();
  let lastBeatUptimeMs = uptimeMs();
  // the itiraz route and the çelınc detail read it (`disputesOpenUntil`)
  app.schedulerBootAt.at = bootAt;

  // A full disk fails every write of every pass. The owner hears that once an
  // hour, in the words that say what to do (`warnDiskFull`), not as SQLite's
  // English twice a minute; anything else is logged as it was.
  const report = (err: unknown, log: () => void): void => {
    if (isDiskFull(err)) warnDiskFull(app, app.now().getTime());
    else log();
  };

  // Every pause is written down: a check-in a phone parked while nobody could
  // hear it counts at its tap (`tappedWhileDown`). A failed write costs only
  // that, and must not throw out of the interval and take the server with it.
  const remember = (write: () => void): void => {
    try {
      write();
    } catch (err) {
      report(err, () => app.log.warn({ err }, 'writing down when the server was off failed'));
    }
  };
  // A pause that cannot be written now (a full disk at the wake) is held in
  // memory and written by a later beat (`writeHeldPauses`); meanwhile it vouches
  // for the night's parked check-ins and the hour after an end it covers.
  const pause = (startedAt: Date, endedAt: Date): void => {
    try {
      recordPause(db, startedAt, endedAt);
    } catch (err) {
      holdPause(db, startedAt, endedAt);
      report(err, () => app.log.warn({ err }, 'writing down when the server was off failed'));
    }
  };
  // The last beat is what a later start writes its pause from, and the only
  // record of a pause still held in memory, which dies with this process: it
  // moves only once nothing is held. A disk with room for the beat's small row
  // but not for the pause, or room freed and the server restarted before the
  // next beat could write it, would otherwise leave the night with no pause,
  // and the "Geldim" parked in it refused as not today's.
  const keepBeat = (at: Date): void => {
    writeHeldPauses(db);
    writeLastBeat(db, at);
  };
  // A process that was stopped (Ctrl+C, the window closed, the power cut, `dur`
  // and `y` in the npm run internet window) left its last beat behind: the time
  // since then is a pause like a sleep, however short. Nothing ran meanwhile,
  // and a "Geldim" the tunnel answered with a 502 during a three-minute update
  // must count at its tap like one tapped in the night.
  remember(() => {
    const lastRun = readLastBeat(db);
    if (lastRun && lastRun.getTime() < bootAt.getTime()) pause(lastRun, bootAt);
  });

  // when the owner was last told, by error, that Apple or Google refuse the push key
  const keyWarnedAt = new Map<string, number>();

  const flushPush = async (): Promise<void> => {
    try {
      const result = await push.flush(db, app.now());
      if (result.sent || result.failed) app.log.info(result, 'push flush');
      for (const [error, undelivered] of Object.entries(result.undelivered ?? {})) {
        // a missing key fails every push until the owner fixes it: once an hour, not every check
        if (PUSH_KEY_ERRORS.has(error)) {
          const at = app.now().getTime();
          const last = keyWarnedAt.get(error);
          if (last !== undefined && at - last < OWNER_WARN_EVERY_MS) continue;
          keyWarnedAt.set(error, at);
        }
        app.log.warn({ undelivered, error }, 'push receipts');
      }
    } catch (err) {
      report(err, () => app.log.error({ err }, 'push flush failed'));
    }
  };

  const tick = async (): Promise<void> => {
    try {
      const summary = runSchedulerOnce(db, app.now(), {
        bootAt,
        onError: (stepName, err) => report(err, () => app.log.error({ err, step: stepName }, 'scheduler step failed')),
      });
      if (
        summary.activated ||
        summary.disputes ||
        summary.finalized ||
        summary.cancelled ||
        summary.reminders ||
        summary.nudges ||
        summary.recaps ||
        summary.tauntFollowups
      ) {
        app.log.info(summary, 'scheduler pass');
      }
    } catch (err) {
      report(err, () => app.log.error({ err }, 'scheduler pass failed'));
    }

    // A deleted account's notes and photos, once the çelınc that still needed
    // them is decided (the pass above may just have finished it). The first
    // pass after the upgrade also takes those of accounts deleted before.
    try {
      const entries = clearDeletedTraces(db, path.resolve(config.uploadDir));
      if (entries) app.log.info({ entries }, 'deleted accounts cleared');
    } catch (err) {
      report(err, () => app.log.warn({ err }, 'clearing deleted accounts failed'));
    }

    // The push flush runs on its own too, like the copy below: a send waiting on
    // Expo must not hold up the next pass's finishes, itirazlar, reminders and
    // backup. One at a time: a pass that finds one still out leaves its rows to
    // the next.
    if (!flushInFlight) {
      flushInFlight = flushPush().finally(() => {
        flushInFlight = null;
      });
    }

    // a no-op on every tick but the first of the day
    if (app.now().getTime() >= backupRetryAt) {
      try {
        const written = await backupIfDue(db, config, app.now());
        if (written) app.log.info({ file: written }, 'database backup written');
      } catch (err) {
        if (isDiskFull(err)) {
          // a copy of the whole database does not fit: an hour on, not every pass
          // with a stack, and how much room it wants, which is what the owner must free
          backupRetryAt = app.now().getTime() + BACKUP_COPY_RETRY_MS;
          app.log.warn({ neededMb: databaseMb(config.dbPath) }, 'database backup did not fit on the disk, trying again in an hour');
        } else {
          app.log.error({ err }, 'database backup failed');
        }
      }
    }

    // The first pass of each day, the start's included: the proof photos no
    // entry shows. Never for a database in memory, which knows nothing of what
    // an earlier run uploaded: every file in the folder would look unused.
    const today = todayKey(DEFAULT_TIMEZONE, app.now());
    if (today !== sweptDay && config.dbPath !== MEMORY && config.dataDir !== MEMORY) {
      // a failed sweep waits for tomorrow, not for the next pass 30 s on
      sweptDay = today;
      try {
        const { removed, bytes } = await sweepOrphanPhotos(db, path.resolve(config.uploadDir), app.now(), {
          dbPath: path.resolve(config.dbPath),
        });
        if (removed > 0) app.log.info({ removed, mb: Math.round((bytes * 10) / (1024 * 1024)) / 10 }, 'proof photos swept');
      } catch (err) {
        app.log.warn({ err }, 'proof photo sweep failed');
      }
    }

    // The second copy runs on its own: a cloud or network folder that hangs must
    // not hold up the next pass, and when it fails the day still has its backup.
    if (config.backupCopyDir && !copyInFlight && app.now().getTime() >= copyRetryAt) {
      copyInFlight = copyBackupIfDue(config, app.now())
        .then((copied) => {
          if (copied) app.log.info({ file: copied }, 'database backup copied to BACKUP_DIR');
        })
        .catch((err: unknown) => {
          copyRetryAt = app.now().getTime() + BACKUP_COPY_RETRY_MS;
          app.log.warn({ err, dir: config.backupCopyDir }, 'database backup copy to BACKUP_DIR failed, trying again in an hour');
        })
        .finally(() => {
          copyInFlight = null;
        });
    }
  };

  const run = (): void => {
    // Measured on every beat, including the ones a slow pass makes us skip: a
    // pass that takes minutes is not a sleep.
    const now = app.now();
    const upNow = uptimeMs();
    const next = nextBootAt(bootAt, lastBeatMs, now);
    if (next !== bootAt) {
      const minutes = Math.round((now.getTime() - lastBeatMs) / 60_000);
      if (upNow - lastBeatUptimeMs > RESUME_GAP_MS) {
        app.log.warn({ minutes }, 'scheduler resumed after a pause');
        pause(new Date(lastBeatMs), now);
      } else {
        // the process was here all along: no tap went unheard
        app.log.warn({ minutes }, 'clock moved forward');
      }
    }
    bootAt = next;
    app.schedulerBootAt.at = bootAt;
    lastBeatMs = now.getTime();
    lastBeatUptimeMs = upNow;
    // what the next start reads back, and a pause a full disk kept from being written
    remember(() => keepBeat(now));

    if (inFlight) return; // never overlap two passes
    inFlight = tick().finally(() => {
      inFlight = null;
    });
  };

  // The first request after a wake can come before the interval's next beat
  // (the phones' queues send the moment the tunnel answers again), so it runs
  // the beat the wake is owed first (the `onRequest` hook in `app.ts`).
  // Between beats it does nothing. It cannot write a sleep twice or start a
  // second pass: `run` moves the last beat to now, so whichever of the request
  // and the interval comes second finds no gap, and `run` never starts a pass
  // while one is still going.
  app.schedulerBootAt.catchUp = (): void => {
    if (app.now().getTime() - lastBeatMs > RESUME_GAP_MS) run();
  };

  // the first copy right at start, not 30 seconds later
  run();

  const timer = setInterval(run, SCHEDULER_INTERVAL_MS);
  timer.unref();

  return async () => {
    clearInterval(timer);
    // nor does a request during the shutdown start a pass on a closing database
    app.schedulerBootAt.catchUp = undefined;
    // the pause the next start writes down begins now, not at the last beat:
    // up to 30 s in which this server was still here to hear a tap
    remember(() => keepBeat(app.now()));
    if (!inFlight && !flushInFlight && !copyInFlight) return;
    let waited: NodeJS.Timeout | undefined;
    const gaveUp = await Promise.race([
      (async () => {
        await inFlight;
        // read only now: the pass that was running may just have started a flush or a copy
        await flushInFlight;
        await copyInFlight;
        return false;
      })(),
      new Promise<boolean>((resolve) => {
        waited = setTimeout(() => resolve(true), STOP_WAIT_MS);
      }),
    ]);
    clearTimeout(waited);
    if (gaveUp) app.log.warn('scheduler pass still running at shutdown, closing anyway');
  };
}
