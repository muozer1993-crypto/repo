/**
 * Entry validation and writing (SPEC 2.3) plus the dispute rule and its answer window.
 *
 * Everything the client sends is advisory: the day window, the caps, the check-in
 * verdict and the entry `late` flag are all decided here from the SERVER clock and
 * the catalog type stored on the challenge, never from `clientTime` — except a
 * check-in tapped while this server was not running (`checkinInstant`).
 *
 * Day keys always live in the WRITER's timezone — the one PINNED on
 * `challenge_participants` when they joined, not the editable `users.timezone` — so
 * two friends in different zones each log against their own calendar day and nobody
 * can move their own deadline mid-challenge.
 */
import {
  LIMITS,
  compareDayKeys,
  diffDayKeys,
  effectiveDeadline,
  formatDayKeyTr,
  formatNumberTr,
  isBeforeOrEqualHHmm,
  localTimeHHmm,
  scoreLabel,
  todayKey,
  uploadPathOf,
  type ChallengeType,
  type EntryBody,
  type EntrySource,
  type MetricType,
} from '@koydum/shared';
import {
  countOf,
  newId,
  nowIso,
  type ChallengeRow,
  type Database,
  type DisputeRow,
  type EntryRow,
  type UserRow,
} from '../db/index.js';
import { badRequest, conflict, forbidden, notFound, type HttpError } from '../errors.js';
import {
  challengeWindow,
  getChallengeRow,
  participantTimezone,
  readableZone,
  scoringBar,
  scoringWindow,
  typeForChallenge,
  unscoredEntry,
} from './challenges.js';
import {
  acceptedCount,
  disputeMajorityCopy,
  disputeUpheldCopy,
  entryRejectedCopy,
  entryReplacedCopy,
  getParticipant,
  getUserRow,
  levelOf,
} from './challengeViews.js';
import { restoreFromPhone } from './deviceSync.js';
import { isBlockedBetween } from './friends.js';
import { notify } from './notifications.js';
import { tappedWhileDown } from './pauses.js';
import { awardBadges } from './stats.js';

export interface EntryWriteInput {
  challenge: ChallengeRow;
  /** The writer — day keys and the check-in deadline are read in THEIR timezone. */
  user: UserRow;
  body: EntryBody;
  now: Date;
}

export interface EntryWriteResult {
  entry: EntryRow;
  /** False when the day's row was updated, or a replay was answered with the row it wrote (idempotent no-op). */
  created: boolean;
  /**
   * Set when a copy of a write that already landed was answered with its row:
   * a `sessionId` seen before, or a day already stored exactly as sent where a
   * new write would have been refused (`storedAsSent`). Nothing was written, so
   * nothing in the body is news, its photo included.
   */
  replayed?: true;
}

/** Which `source` values each metric accepts (SPEC 2.3). */
const ALLOWED_SOURCES: Record<MetricType, readonly EntrySource[]> = {
  // "beyan": a phone without a step API may declare the number by hand.
  auto_steps: ['pedometer', 'health_connect', 'manual'],
  focus_minutes: ['focus'],
  checkin_deadline: ['checkin'],
  daily_boolean: ['manual'],
  manual_count: ['manual'],
  // Android reads screen time itself (`usage_stats`); iPhones still type it.
  manual_lower_is_better: ['manual', 'usage_stats'],
};

/** Sources the phone wrote on its own — never typed, so never "beyan". */
export const DEVICE_SOURCES: readonly EntrySource[] = ['pedometer', 'health_connect', 'usage_stats'];

export function isDeviceSource(source: string): boolean {
  return (DEVICE_SOURCES as readonly string[]).includes(source);
}

/**
 * `updated_at` for an itiraz turn, which moves the status (or adds a proof) but
 * not the number. On a row the phone writes, `updated_at` is when its number
 * came, and the feed shows it as how fresh that phone is: an itiraz at 21:05 on
 * Veli's 15:00 reading put "21:05" on a phone that had been quiet for six hours.
 * A typed row's time is when it was typed (its `created_at`), so its turns may
 * stamp it. Binds one parameter, the turn's time.
 */
const ITIRAZ_UPDATED_AT = `CASE WHEN source IN (${DEVICE_SOURCES.map((source) => `'${source}'`).join(', ')}) THEN updated_at ELSE ? END`;

function unitLabel(type: ChallengeType, value: number): string {
  const unit = type.unitTr.trim();
  return unit ? `${formatNumberTr(value)} ${unit}` : formatNumberTr(value);
}

function selectDayEntry(db: Database, challengeId: string, userId: string, dayKey: string): EntryRow | undefined {
  return db
    .prepare(
      'SELECT * FROM entries WHERE challenge_id = ? AND user_id = ? AND day_key = ? ORDER BY created_at ASC, id ASC LIMIT 1',
    )
    .get(challengeId, userId, dayKey) as EntryRow | undefined;
}

export function getEntryRow(db: Database, entryId: string): EntryRow | undefined {
  return db.prepare('SELECT * FROM entries WHERE id = ?').get(entryId) as EntryRow | undefined;
}

function insertEntry(
  db: Database,
  input: EntryWriteInput,
  value: number,
  late: boolean,
  /** Only `focus_minutes` stores one — see `validateAndUpsertEntry`. */
  sessionId: string | null = null,
): EntryRow {
  const { challenge, user, body, now } = input;
  const iso = nowIso(now);
  const row: EntryRow = {
    id: newId(),
    challenge_id: challenge.id,
    user_id: user.id,
    day_key: body.dayKey,
    value,
    source: body.source,
    note: body.note ?? null,
    proof_url: body.proofUrl ?? null,
    status: 'ok',
    client_time: body.clientTime,
    session_id: sessionId,
    late: late ? 1 : 0,
    created_at: iso,
    updated_at: iso,
  };
  db.prepare(
    `INSERT INTO entries (id, challenge_id, user_id, day_key, value, source, note, proof_url, status,
                          client_time, session_id, late, created_at, updated_at)
     VALUES (@id, @challenge_id, @user_id, @day_key, @value, @source, @note, @proof_url, @status,
             @client_time, @session_id, @late, @created_at, @updated_at)`,
  ).run(row);
  return row;
}

/**
 * Lets everybody whose itiraz on this entry was answered (a photo) or taken back
 * file one again. Called when the entry itself changes: the photo that closed
 * an itiraz backed the old number, and in a 1v1 the rival is the only one who
 * could ever challenge the new one. Upheld and open rows stay; stats only
 * count upheld ones. An itiraz friends won before and filed again on the
 * phone's reading (`won_before`) goes back to `upheld`: the win stays counted
 * and `recordDispute` opens it once more.
 */
export function forgetDismissedDisputes(db: Database, entryId: string): void {
  db.prepare("UPDATE disputes SET status = 'upheld' WHERE entry_id = ? AND status = 'dismissed' AND won_before = 1").run(entryId);
  db.prepare("DELETE FROM disputes WHERE entry_id = ? AND status = 'dismissed'").run(entryId);
}

/** True once friends threw this entry out — it stays so after the phone restores the day. */
function hasUpheldDispute(db: Database, entryId: string): boolean {
  return (
    countOf(db, "SELECT COUNT(*) AS n FROM disputes WHERE entry_id = ? AND (status = 'upheld' OR won_before = 1)", entryId) > 0
  );
}

/**
 * True when a device reading of `value` sent to the entry route must leave the
 * day's row as it is. No app sends one there: the phones sync through
 * `/me/steps` and `/me/screen-time` (`fanOutDeviceDays`), so it is a request
 * typed by hand, and it gets the sync's rules and no more. A typed number
 * friends are disputing is the itiraz's to settle; a day the phone already read
 * only grows (a step day only grows whoever wrote it); and a row friends threw
 * out is not this route's to bring back, only the phone's own sync restores a
 * typed one.
 */
function phoneLeavesAlone(existing: EntryRow, value: number, direction: ChallengeType['direction']): boolean {
  if (existing.status === 'rejected') return true;
  if (existing.status === 'disputed' && !isDeviceSource(existing.source)) return true;
  if (direction === 'higher') return Number(existing.value) >= value;
  return isDeviceSource(existing.source) && Number(existing.value) >= value;
}

/**
 * One row per (challenge, user, day) for the upsert metrics.
 *
 * The stored `status` is preserved on purpose: re-posting a day must not launder a
 * `rejected` entry back into the standings after friends upheld a dispute on it.
 * A new value or photo reopens the door for itirazlar already closed on it
 * (`forgetDismissedDisputes`).
 */
function upsertDayEntry(db: Database, input: EntryWriteInput, value: number, late: boolean): EntryWriteResult {
  const { challenge, user, body, now } = input;
  const existing = selectDayEntry(db, challenge.id, user.id, body.dayKey);
  if (!existing) return { entry: insertEntry(db, input, value, late), created: true };

  const iso = nowIso(now);
  // a photo an older server stored with its address in front is the same photo as its path
  const storedProof = existing.proof_url === null ? null : (uploadPathOf(existing.proof_url) ?? existing.proof_url);
  const changed = Number(existing.value) !== value || storedProof !== (body.proofUrl ?? null);
  db.transaction(() => {
    db.prepare(
      `UPDATE entries SET value = ?, source = ?, note = ?, proof_url = ?, client_time = ?, late = ?, updated_at = ?
        WHERE id = ?`,
    ).run(value, body.source, body.note ?? null, body.proofUrl ?? null, body.clientTime, late ? 1 : 0, iso, existing.id);
    if (changed) forgetDismissedDisputes(db, existing.id);
  })();

  return { entry: { ...existing, value, source: body.source, note: body.note ?? null, proof_url: body.proofUrl ?? null, client_time: body.clientTime, late: late ? 1 : 0, updated_at: iso }, created: false };
}

/**
 * The day's row on a metric kept as one row a day, when it already holds
 * exactly what `body` sends: the same source, number, `clientTime`, photo and
 * note. That is the offline queue sending again the body it parked after the
 * answer to the first send was lost; a correction carries another number, a
 * new tap another `clientTime`. A row friends threw out is never one: a
 * refusal is true for it.
 */
function storedAsSent(db: Database, input: EntryWriteInput, metricType: MetricType): EntryRow | undefined {
  if (metricType !== 'daily_boolean' && metricType !== 'manual_lower_is_better' && metricType !== 'auto_steps') return undefined;
  const { challenge, user, body } = input;
  const existing = selectDayEntry(db, challenge.id, user.id, body.dayKey);
  if (!existing || existing.status === 'rejected') return undefined;
  return sameAsStored(existing, body) ? existing : undefined;
}

/**
 * Whether `row` already holds exactly what `body` sends: the same source,
 * number, `clientTime`, photo and note. Then the body is a copy of the write
 * that made the row (the offline queue's, after a lost answer), never a new
 * tap: a tap stamps its own `clientTime`.
 */
export function sameAsStored(row: EntryRow, body: EntryWriteInput['body']): boolean {
  // a photo an older server stored with its address in front is the same photo as its path
  const storedProof = row.proof_url === null ? null : (uploadPathOf(row.proof_url) ?? row.proof_url);
  return (
    row.source === body.source &&
    Number(row.value) === body.value &&
    row.client_time === body.clientTime &&
    storedProof === (body.proofUrl ?? null) &&
    row.note === (body.note ?? null)
  );
}

/**
 * How many days back this metric may be backfilled (SPEC 2.3). A reading the
 * phone took itself gets the device window (the phone remembers about a week);
 * anything typed by hand gets the short manual one, whatever the metric.
 */
export function backfillDaysFor(metricType: MetricType, source?: EntrySource): number {
  if (metricType === 'auto_steps') return LIMITS.STEPS_BACKFILL_DAYS;
  if (source === 'usage_stats') return LIMITS.SCREEN_TIME_BACKFILL_DAYS;
  return LIMITS.MANUAL_BACKFILL_DAYS;
}

export type DayWindowIssue = 'day_out_of_range' | 'day_in_future' | 'day_too_old';

/**
 * THE day rules of SPEC 2.3, in one place: the day must sit in the challenge window
 * (computed in the writer's pinned timezone), must not be in the future and must not
 * be older than the metric's backfill limit.
 *
 * `POST /challenges/:id/entries` turns the answer into a 400; `POST /me/steps` uses
 * the same function to skip a day instead of writing it — otherwise the fan-out
 * would happily bank days the entry endpoint refuses.
 */
export function dayWindowIssue(
  window: readonly string[],
  metricType: MetricType,
  tz: string,
  dayKey: string,
  now: Date,
  source?: EntrySource,
): DayWindowIssue | null {
  if (!window.includes(dayKey)) return 'day_out_of_range';
  const today = todayKey(tz, now);
  if (compareDayKeys(dayKey, today) > 0) return 'day_in_future';
  if (diffDayKeys(dayKey, today) > backfillDaysFor(metricType, source)) return 'day_too_old';
  return null;
}

/** The Turkish 400 for a day the rules above rejected. */
export function dayWindowError(issue: DayWindowIssue, metricType: MetricType, source?: EntrySource): HttpError {
  if (issue === 'day_out_of_range') return badRequest('day_out_of_range', 'Bu gün çelıncın tarih aralığında değil.');
  if (issue === 'day_in_future') return badRequest('day_in_future', 'Gelecek bir gün için giriş yapamazsın.');
  return badRequest('day_too_old', `En fazla ${backfillDaysFor(metricType, source)} gün geriye giriş yapabilirsin.`);
}

/**
 * The moment a check-in is judged at: `now`, unless `now` misses its day or its
 * deadline and the phone says it was tapped while this server was not running.
 * "Geldim" at 23:10 for a 23:30 deadline, parked while the owner's PC slept and
 * sent at 08:30, is judged at 23:10: the friend was in time, only the server was
 * not there to hear it. Only inside a pause the scheduler itself wrote down
 * (`tappedWhileDown`), so it never reaches before the server went away nor into a
 * time it was up. The trade-off: during that pause a phone with its clock turned
 * back can claim any minute of it, on time included; outside it, it buys nothing.
 */
function checkinInstant(db: Database, body: EntryBody, deadline: string, tz: string, now: Date): Date {
  const missed = body.dayKey !== todayKey(tz, now) || !isBeforeOrEqualHHmm(localTimeHHmm(now, tz), deadline);
  if (!missed) return now;
  return tappedWhileDown(db, body.clientTime, now) ?? now;
}

/** The Turkish 400 for any entry after the end; says what is still coming in. */
function challengeEndedError(type: ChallengeType): HttpError {
  if (type.deviceMetric === 'steps') {
    return badRequest('challenge_ended', 'Süre bitti, artık elle giriş yok. Telefonların saydığı son adımlar toplanıyor.');
  }
  if (type.deviceMetric === 'screen_time') {
    return badRequest('challenge_ended', 'Süre bitti, artık elle giriş yok. Telefonların ölçtüğü son ekran süreleri toplanıyor.');
  }
  return badRequest('challenge_ended', 'Süre bitti, artık giriş yok. Sonuç birazdan.');
}

/**
 * Validates one entry against SPEC 2.3 and writes it (insert or upsert, per metric).
 * Throws `HttpError`s carrying the documented codes; never returns an invalid write.
 */
export function validateAndUpsertEntry(db: Database, input: EntryWriteInput): EntryWriteResult {
  const { challenge, user, body, now } = input;
  const type = typeForChallenge(challenge);

  // --- common rules --------------------------------------------------------
  const membership = getParticipant(db, challenge.id, user.id);
  if (!membership || membership.status !== 'accepted') {
    throw forbidden('not_participant', 'Bu çelınca katılmadın.');
  }

  // Day keys and the check-in deadline are read in the timezone PINNED when this
  // user joined, never in the one their profile currently says: `PATCH /me` must not
  // be able to turn a late check-in into an on-time one. One this runtime cannot
  // read degrades to the default, as the day window does (`readableZone`).
  const tz = readableZone(participantTimezone(membership, user));

  // Append metrics are idempotent on `sessionId`: a retried request (flaky network,
  // a timeout on the way back, the offline queue replaying) returns the row that was
  // already written instead of double counting. Focus sessions and manual counts
  // append, so they carry one; the upsert metrics key on the day already and ignore
  // (never store) the field. Answered whatever the çelınc's state: a session
  // written in its last minutes whose answer was lost comes back after the
  // scheduler finished it, and "aktif değil" would tell the friend it did not count.
  const appendsWithKey = type.metricType === 'focus_minutes' || type.metricType === 'manual_count';
  const sessionId = appendsWithKey ? (body.sessionId ?? null) : null;
  if (sessionId) {
    const replay = db
      .prepare('SELECT * FROM entries WHERE challenge_id = ? AND user_id = ? AND session_id = ?')
      .get(challenge.id, user.id, sessionId) as EntryRow | undefined;
    if (replay) return { entry: replay, created: false, replayed: true };
  }

  // One check-in per day, told first, whenever it arrives: a check-in the
  // server wrote but whose answer was lost comes back from the phone's queue,
  // often the next morning, after the end too, and "sadece bugün", "süre
  // bitti" or "aktif değil" would tell the friend a counted night did not count.
  if (type.metricType === 'checkin_deadline' && selectDayEntry(db, challenge.id, user.id, body.dayKey)) {
    throw conflict(
      'already_checked_in',
      body.dayKey === todayKey(tz, now) ? 'Bugün zaten check-in yaptın.' : 'O gün zaten check-in yapmıştın.',
    );
  }

  // A day kept as one row that already holds exactly what this sends was
  // written in time as well, only its answer was lost (`storedAsSent`): the
  // last evening's "Yaptım" sent again after the end was told "Süre bitti" and
  // the queue showed a counted day as lost. Where a write landing now is
  // refused (the çelınc no longer active, its end passed, the day too old) it
  // is answered with that row, unchanged. Only there: before them it goes
  // through like any write, and its `updated_at` is what `lateTypedEntry` reads.
  const asReplay = (): EntryWriteResult | undefined => {
    const stored = storedAsSent(db, input, type.metricType);
    return stored ? { entry: stored, created: false, replayed: true } : undefined;
  };

  if (challenge.status !== 'active') {
    const replay = asReplay();
    if (replay) return replay;
    throw badRequest('challenge_not_active', 'Bu çelınc şu an aktif değil.');
  }

  // Past its end a phone-counted çelınc stays `active` for up to an hour so the
  // last evening's device sync can land (`finalizeEndedChallenges`). That hour is
  // for the phones' own routes (`POST /me/steps`, `/me/screen-time`, through
  // `fanOutDeviceDays`), never this one: no app posts a device source here, and
  // anything sent now, a "pedometer" or "usage_stats" typed into a hand-made
  // request too, could be picked after seeing the final standings. A replay
  // (above, or `asReplay`) is still answered — it was written in time.
  if (now.getTime() >= Date.parse(challenge.ends_at)) {
    const replay = asReplay();
    if (replay) return replay;
    throw challengeEndedError(type);
  }

  const allowed = ALLOWED_SOURCES[type.metricType];
  if (!allowed.includes(body.source)) {
    throw badRequest('invalid_source', 'Bu çelınc tipi için geçersiz giriş kaynağı.');
  }

  // the days this player is scored on: on a yes/no or screen-time çelınc a day
  // another zone's end cut short is refused when it would be one more than the
  // creator's (`scoringWindow`), as `day_out_of_range`
  const window = scoringWindow(db, challenge, tz);
  // A check-in tapped while this server was down is judged at its tap, the age
  // of its day too: a weekend with the lid shut must not make Friday night's
  // "Geldim" two days too old by Monday (`checkinInstant`; `at` is `now` for
  // everything else).
  const checkinDeadline = type.metricType === 'checkin_deadline' ? effectiveDeadline(type, challenge.deadline_time) : null;
  const at = checkinDeadline !== null ? checkinInstant(db, body, checkinDeadline, tz, now) : now;
  const issue = dayWindowIssue(window, type.metricType, tz, body.dayKey, at, body.source);
  // A day inside the çelınc's dates that the trim left out is not "out of its
  // dates": an older app, or an entry parked on one, shows it right there.
  if (issue === 'day_out_of_range' && challengeWindow(challenge, tz).includes(body.dayKey)) {
    throw badRequest(
      'day_out_of_range',
      type.metricType === 'checkin_deadline'
        ? 'Saat farkı yüzünden bu check-in sende sayılmıyor: herkes çelıncı açanın sayısı kadar check-in yapar.'
        : 'Saat farkı yüzünden bu gün sende sayılmıyor: herkes çelıncı açanın gün sayısı kadar gün oynar.',
    );
  }
  // a day only grows too old after it was written; out of the window or in the
  // future, it would have been refused when it landed
  if (issue === 'day_too_old') {
    const replay = asReplay();
    if (replay) return replay;
  }
  if (issue) throw dayWindowError(issue, type.metricType, body.source);

  if (body.value > type.maxPerEntry) {
    throw badRequest('value_too_large', `Tek girişte en fazla ${unitLabel(type, type.maxPerEntry)} girebilirsin.`);
  }
  // "12.430" typed the way the app prints it was read by older apps as 12,43
  // adım and crowned the friend who walked less. Refused here, it comes back to
  // the form (or as the offline queue's refusal toast) to be typed again.
  if (type.wholeNumbers && !Number.isInteger(body.value)) {
    throw badRequest('not_whole', 'Küsurat olmaz, tam sayı yaz.');
  }

  // A photo can back a NUMBER somebody typed. A yes/no day and a check-in have
  // no photo step in the app, so the flag must not lock them (it once made every
  // proof-required daily_boolean çelınc impossible to mark).
  const photoApplies = type.metricType === 'manual_count' || type.metricType === 'manual_lower_is_better' || type.metricType === 'auto_steps';
  if (photoApplies && challenge.proof_required === 1 && body.source === 'manual' && !body.proofUrl) {
    throw badRequest('proof_required', 'Bu çelıncta kanıt fotoğrafı zorunlu.');
  }

  // --- per metric ----------------------------------------------------------
  switch (type.metricType) {
    case 'auto_steps': {
      if (body.value > type.maxPerDay) {
        throw badRequest('daily_cap', `Günlük sınır ${unitLabel(type, type.maxPerDay)}.`);
      }
      // A step day friends threw out comes back only through the phone
      // (`fanOutDeviceDays`). A typed number on it again would count once the
      // phone restored the row, and the rival who won the itiraz could never
      // file another one on it (one per person per entry).
      const existing = selectDayEntry(db, challenge.id, user.id, body.dayKey);
      if (!isDeviceSource(body.source)) {
        if (existing && hasUpheldDispute(db, existing.id)) {
          // a phone reading thrown out is never brought back by a sync either
          throw conflict(
            'day_rejected',
            existing.status === 'rejected' && isDeviceSource(existing.source)
              ? 'Telefonun bu gün saydığını kankalar itirazla yaktı. O güne artık bir şey yazılmaz.'
              : 'Bu günü kankalar itirazla yaktı. Artık o güne sadece telefonun saydığı adım yazılır.',
          );
        }
      } else if (existing && phoneLeavesAlone(existing, body.value, type.direction)) {
        // a hand-made "pedometer" must not relabel a disputed typed number as
        // the phone's, nor pull a day down
        return { entry: existing, created: false };
      }
      return upsertDayEntry(db, input, body.value, false);
    }

    case 'focus_minutes': {
      if (!sessionId) {
        throw badRequest('session_required', 'Odak seansı için oturum kimliği gerekli.');
      }
      if (body.value < LIMITS.FOCUS_MIN_MINUTES || body.value > LIMITS.FOCUS_MAX_MINUTES) {
        throw badRequest(
          'invalid_value',
          `Odak seansı ${LIMITS.FOCUS_MIN_MINUTES}-${LIMITS.FOCUS_MAX_MINUTES} dakika arası olmalı.`,
        );
      }
      // The catalog promises "bir gün en fazla 360 dakika", and badges read these
      // rows too. A session longer than what is left of the day is cut to fit, not
      // refused: an older app posts the whole session, and a refusal would throw
      // away the part that fits. A replayed session never gets here (above), so the
      // offline queue's retry still answers with the row it wrote.
      const used = countOf(
        db,
        `SELECT COALESCE(SUM(value), 0) AS n FROM entries
          WHERE challenge_id = ? AND user_id = ? AND day_key = ? AND status <> 'rejected'`,
        challenge.id,
        user.id,
        body.dayKey,
      );
      const left = type.maxPerDay - used;
      if (left < LIMITS.FOCUS_MIN_MINUTES) {
        const cap = unitLabel(type, type.maxPerDay);
        // on the çelınc's last day there is no tomorrow to promise
        const lastDay = window[window.length - 1];
        const goesOn = lastDay !== undefined && compareDayKeys(body.dayKey, lastDay) < 0;
        throw badRequest(
          'daily_cap',
          body.dayKey !== todayKey(tz, now)
            ? `O günün odak tavanı zaten dolmuştu (${cap}).`
            : goesOn
              ? `Bugünlük odak tavanı doldu (${cap}). Yarın devam.`
              : `Bugünlük odak tavanı doldu (${cap}).`,
        );
      }
      const kept = Math.min(body.value, left);
      if (kept < body.value) {
        // The 1.0 and early 1.1 focus screens say the whole session went in
        // ("1 sa skoruna eklendi.") whatever was stored; the inbox says what did.
        notify(db, {
          userId: user.id,
          type: 'reminder',
          title: 'Odak tavanı doldu',
          body: `“${challenge.title}”: ${body.value} dakikalık seansın ${kept} dakikası yazıldı. Günde en fazla ${type.maxPerDay} dakika sayılıyor.`,
          data: { challengeId: challenge.id, kind: 'focus_cap' },
          createdAt: nowIso(now),
        });
      }
      return { entry: insertEntry(db, input, kept, false, sessionId), created: true };
    }

    case 'checkin_deadline': {
      // The verdict is the SERVER's wall-clock time in the zone pinned at join time:
      // neither a phone with its clock rolled back nor a profile timezone edited
      // mid-challenge can buy an extra hour (the one exception, a tap while the
      // server was down, is `checkinInstant`'s). A deadline stored before the window
      // check (erken_yat at 00:00) is read as the type's default, or no check-in
      // in that çelınc could ever count.
      const deadline = checkinDeadline ?? effectiveDeadline(type, challenge.deadline_time);
      // one per day: told before anything else (above)
      if (body.dayKey !== todayKey(tz, at)) {
        throw badRequest('checkin_today_only', 'Check-in sadece bugün için yapılır.');
      }
      const localAt = localTimeHHmm(at, tz);
      // "yattım" at 02:00 is not an early bedtime, it is last night's late one:
      // before the type's window opens the button does nothing for today.
      if (type.checkinWindowStart && isBeforeOrEqualHHmm(localAt, type.checkinWindowStart) && localAt !== type.checkinWindowStart) {
        // no suffix after the time: 04:00, 05:00 and 19:00 each want a different one
        throw badRequest('checkin_too_early', `Bu check-in saat ${type.checkinWindowStart} olmadan sayılmıyor. Biraz erken geldin.`);
      }
      const onTime = isBeforeOrEqualHHmm(localAt, deadline);
      // Stamped with the moment it was judged at: "Kayıt saati" and the phones'
      // "done today" (the latest `created_at`) belong to that night, not to the
      // morning it arrived, which would silence the next evening's reminder.
      return { entry: insertEntry(db, at === now ? input : { ...input, now: at }, onTime ? 1 : 0, !onTime), created: true };
    }

    case 'daily_boolean': {
      if (body.value !== 0 && body.value !== 1) {
        throw badRequest('invalid_value', 'Bu çelıncta değer 0 ya da 1 olmalı.');
      }
      return upsertDayEntry(db, input, body.value, false);
    }

    case 'manual_lower_is_better': {
      // Once the phone has reported a day itself, a typed number (with whatever
      // screenshot) may not replace it — the device reading is the honest one.
      const existing = selectDayEntry(db, challenge.id, user.id, body.dayKey);
      if (existing && isDeviceSource(existing.source) && !isDeviceSource(body.source)) {
        throw conflict('device_locked', 'Bu günün değerini telefon kendisi okudu, elle değiştirilemez.');
      }
      // A hand-made "usage_stats" may still replace a typed number, as a sync
      // does, but its "5" after the phone's 300 must not hand the day to the
      // wrong player.
      if (existing && isDeviceSource(body.source) && phoneLeavesAlone(existing, body.value, type.direction)) {
        return { entry: existing, created: false };
      }
      return upsertDayEntry(db, input, body.value, false);
    }

    case 'manual_count':
    default: {
      // The form asks for more than zero; a 0 adds nothing but one more row
      // every standings read goes over, and the day's cap never trips on it.
      // (A replayed `sessionId` was answered above, whatever it carries.)
      if (body.value <= 0) throw badRequest('invalid_value', 'Sıfırdan büyük bir sayı yaz.');
      const sum = countOf(
        db,
        `SELECT COALESCE(SUM(value), 0) AS n FROM entries
          WHERE challenge_id = ? AND user_id = ? AND day_key = ? AND status <> 'rejected'`,
        challenge.id,
        user.id,
        body.dayKey,
      );
      if (sum + body.value > type.maxPerDay) {
        // An earlier day gets here from the phone's queue: sets parked one night
        // each passed the form's cap, the one over it is refused next morning.
        // The day is named, not "dün": the queue's toast can come a day later.
        throw badRequest(
          'daily_cap',
          body.dayKey !== todayKey(tz, now)
            ? `Günlük sınır ${unitLabel(type, type.maxPerDay)}. ${formatDayKeyTr(body.dayKey, { withWeekday: true })} için zaten ${unitLabel(type, sum)} girmiştin.`
            : `Günlük sınır ${unitLabel(type, type.maxPerDay)}. Bugün zaten ${unitLabel(type, sum)} girdin.`,
        );
      }
      // The rows have a cap of their own (`COUNT_ENTRIES_PER_DAY_MAX`): 0,001
      // bardak at a time stays under the sum's. A row friends threw out counts,
      // it is read all the same.
      const rows = countOf(
        db,
        'SELECT COUNT(*) AS n FROM entries WHERE challenge_id = ? AND user_id = ? AND day_key = ?',
        challenge.id,
        user.id,
        body.dayKey,
      );
      if (rows >= LIMITS.COUNT_ENTRIES_PER_DAY_MAX) {
        const cap = `Günlük sınır ${LIMITS.COUNT_ENTRIES_PER_DAY_MAX} giriş.`;
        throw badRequest(
          'daily_cap',
          body.dayKey !== todayKey(tz, now)
            ? `${cap} ${formatDayKeyTr(body.dayKey, { withWeekday: true })} için zaten ${formatNumberTr(rows)} giriş yapmıştın.`
            : `${cap} Bugün zaten ${formatNumberTr(rows)} giriş yaptın.`,
        );
      }
      return { entry: insertEntry(db, input, body.value, false, sessionId), created: true };
    }
  }
}


// ---------------------------------------------------------------------------
// Disputes
// ---------------------------------------------------------------------------

/**
 * How many open disputes it takes to put an entry on the clock.
 *
 * A simple majority of the OTHER accepted participants: `ceil((accepted - 1) / 2)`,
 * never below 1. Head to head (2 accepted) the single rival decides; with 3 or 4
 * accepted it takes 1 or 2; with 5 it takes 2 of the 4 rivals. The entry owner is
 * excluded from the count because they can never dispute their own row.
 */
export function disputeThreshold(acceptedParticipants: number): number {
  return Math.max(1, Math.ceil((acceptedParticipants - 1) / 2));
}

/**
 * Open itirazlar on each disputed entry of an accepted player in this çelınc,
 * counting only those filed by somebody still in the race: a row of somebody
 * who left scores nothing, so nothing waits on it, and an itiraz of somebody
 * who left is not a friend's vote any more. Nor does a row on a day the
 * standings leave out (`scoredOnly`).
 */
export function disputedEntries(
  db: Database,
  challengeId: string,
  entryId?: string,
): (EntryRow & { open_count: number })[] {
  const rows = db
    .prepare(
      `SELECT e.*, (
         SELECT COUNT(*) FROM disputes d
           JOIN challenge_participants dp
             ON dp.challenge_id = e.challenge_id AND dp.user_id = d.by_user_id AND dp.status = 'accepted'
          WHERE d.entry_id = e.id AND d.status = 'open'
       ) AS open_count
         FROM entries e
         JOIN challenge_participants p ON p.challenge_id = e.challenge_id AND p.user_id = e.user_id AND p.status = 'accepted'
        WHERE e.challenge_id = ? AND e.status = 'disputed' ${entryId ? 'AND e.id = ?' : ''}
        ORDER BY e.created_at ASC, e.id ASC`,
    )
    .all(...(entryId ? [challengeId, entryId] : [challengeId])) as (EntryRow & { open_count: number })[];
  return scoredOnly(db, challengeId, rows);
}

/**
 * The rows whose day the standings count: an itiraz an older server took on a
 * day they leave out (`unscoredEntry`) has nothing to take away, so it starts
 * no clock, holds no result and throws nothing out.
 */
function scoredOnly<T extends Pick<EntryRow, 'user_id' | 'day_key'>>(db: Database, challengeId: string, rows: T[]): T[] {
  if (rows.length === 0) return rows;
  const challenge = getChallengeRow(db, challengeId);
  if (!challenge) return rows;
  // the same for every row, so worked out once, not once a row
  const bar = scoringBar(db, challenge);
  return rows.filter((row) => !unscoredEntry(db, challenge, row, bar));
}

/**
 * Starts or stops the owner's answer clock (`entries.answer_by`) on the disputed
 * entries of one çelınc, from the majority as it stands NOW.
 *
 * The clock starts the moment the open itirazlar make a majority, with the full
 * `DISPUTE_ANSWER_MS` from then, and is stored: somebody leaving shrinks the
 * majority, and deriving the start from the itiraz's own time would put an
 * old one's clock hours in the past and throw the entry out on the next pass
 * without a word. It stops when the majority is gone (an itiraz taken back,
 * a disputer who left). Returns the entries whose clock started in this call;
 * the caller tells their owners (`recordDispute`'s route, or
 * `announceDisputeClocks`).
 *
 * A running clock is measured against the players who were in when it
 * started (`answer_from`): a friend who joins later (the creator's "Kanka
 * ekle") raises the count but cast no vote, and stopping the clock then would
 * let the disputed number count, and win, without anybody being told.
 */
export function syncDisputeClocks(db: Database, challengeId: string, now: Date, entryId?: string): EntryRow[] {
  const threshold = disputeThreshold(acceptedCount(db, challengeId));
  const setClock = db.prepare('UPDATE entries SET answer_by = ?, answer_from = ? WHERE id = ?');
  // a row from before `joined_at` was always set counts as in from the start
  const inBy = db.prepare(
    `SELECT COUNT(*) AS n FROM challenge_participants
      WHERE challenge_id = ? AND status = 'accepted' AND COALESCE(joined_at, '') <= ?`,
  );
  const started: EntryRow[] = [];
  for (const row of disputedEntries(db, challengeId, entryId)) {
    const { open_count: open, ...entry } = row;
    const onClock = entry.answer_by !== null && entry.answer_by !== undefined;
    if (open >= threshold && !onClock) {
      const answerFrom = nowIso(now);
      const answerBy = nowIso(new Date(now.getTime() + LIMITS.DISPUTE_ANSWER_MS));
      setClock.run(answerBy, answerFrom, entry.id);
      started.push({ ...entry, answer_by: answerBy, answer_from: answerFrom });
    } else if (onClock) {
      // a clock from before migration 011 started a full window before its end
      const startedAt = entry.answer_from
        ? Date.parse(entry.answer_from)
        : Date.parse(entry.answer_by as string) - LIMITS.DISPUTE_ANSWER_MS;
      const then = Number.isFinite(startedAt)
        ? disputeThreshold((inBy.get(challengeId, nowIso(new Date(startedAt))) as { n: number }).n)
        : threshold;
      if (open < then) setClock.run(null, null, entry.id);
    }
  }
  return started;
}

/**
 * `syncDisputeClocks` for a çelınc whose player count just changed (a leave,
 * an account deletion, the scheduler's pass): every owner whose entry went on
 * the clock hears "12 saat" at their own level. Only while it is `active`;
 * runs inside the caller's transaction when there is one.
 */
export function announceDisputeClocks(db: Database, challengeId: string, now: Date): number {
  const challenge = db.prepare('SELECT * FROM challenges WHERE id = ?').get(challengeId) as ChallengeRow | undefined;
  if (!challenge || challenge.status !== 'active') return 0;
  const started = syncDisputeClocks(db, challengeId, now);
  const iso = nowIso(now);
  for (const entry of started) {
    const owner = getUserRow(db, entry.user_id);
    if (!owner || owner.deleted_at !== null) continue;
    const copy = disputeMajorityCopy(levelOf(owner), challenge.title, entry.day_key);
    notify(db, {
      userId: owner.id,
      type: 'dispute',
      title: copy.title,
      body: copy.body,
      data: { challengeId, entryId: entry.id, answerBy: entry.answer_by },
      createdAt: iso,
    });
  }
  return started.length;
}

/**
 * When each entry on the clock is thrown out unless its owner adds a photo
 * first (epoch ms, by entry id): the stored `answer_by` of disputed entries of
 * players still in the race, on a day the standings count (`scoredOnly`).
 */
export function disputeDeadlines(db: Database, challengeId: string): Map<string, number> {
  const rows = db
    .prepare(
      `SELECT e.id, e.user_id, e.day_key, e.answer_by FROM entries e
         JOIN challenge_participants p ON p.challenge_id = e.challenge_id AND p.user_id = e.user_id AND p.status = 'accepted'
        WHERE e.challenge_id = ? AND e.status = 'disputed' AND e.answer_by IS NOT NULL`,
    )
    .all(challengeId) as { id: string; user_id: string; day_key: string; answer_by: string }[];

  const deadlines = new Map<string, number>();
  for (const row of scoredOnly(db, challengeId, rows)) {
    const at = Date.parse(row.answer_by);
    if (Number.isFinite(at)) deadlines.set(row.id, at);
  }
  return deadlines;
}

/** True while an entry of this çelınc is inside its answer window — its result must wait. */
export function disputeAwaitingAnswer(db: Database, challengeId: string, now: Date): boolean {
  for (const deadline of disputeDeadlines(db, challengeId).values()) {
    if (now.getTime() < deadline) return true;
  }
  return false;
}

export interface DisputeOutcome {
  dispute: DisputeRow;
  entry: EntryRow;
  openCount: number;
  threshold: number;
  /** Set once the open disputes are a majority: when the entry goes unless its owner answers. */
  answerBy: string | null;
  /** True when THIS dispute made it a majority, so the owner's clock starts now. */
  reachedThreshold: boolean;
}

/**
 * Records one dispute. Nothing is thrown out here: an entry the majority disputes
 * stays `disputed` — and keeps counting (SPEC 1.3) — for `DISPUTE_ANSWER_MS`,
 * so a losing rival cannot zero a day with one tap; its owner can answer with a
 * photo (`answerDisputeWithProof`) and only silence gets it rejected
 * (`resolveDisputes`). Callers send the notification (they need the owner's level).
 */
export function recordDispute(
  db: Database,
  input: { challenge: ChallengeRow; entry: EntryRow; byUserId: string; reason: string; now: Date },
): DisputeOutcome {
  const { challenge, entry, byUserId, reason, now } = input;

  if (entry.user_id === byUserId) {
    throw forbidden('own_entry', 'Kendi girişine itiraz edemezsin.');
  }
  if (entry.status === 'rejected') {
    throw conflict('already_rejected', 'Bu giriş zaten iptal edilmiş.');
  }
  // One per person per entry, whatever became of it: an itiraz taken back or
  // answered with a photo is not filed again. One friends won is the exception
  // once the entry is no longer rejected: the phone's reading took the thrown
  // out typed number's place (`fanOutDeviceDays`), and it is a new number the
  // winner must be able to question, or a faked "phone" reading would undo
  // the win with nobody left to object. The row is reused (`won_before` keeps
  // the first win counted).
  const existing = db
    .prepare('SELECT id, status FROM disputes WHERE entry_id = ? AND by_user_id = ?')
    .get(entry.id, byUserId) as { id: string; status: string } | undefined;
  if (existing && existing.status !== 'upheld') {
    throw conflict('already_disputed', 'Bu girişe zaten itiraz ettin.');
  }

  const iso = nowIso(now);
  const dispute: DisputeRow = {
    id: existing?.id ?? newId(),
    entry_id: entry.id,
    by_user_id: byUserId,
    reason,
    status: 'open',
    created_at: iso,
  };
  const threshold = disputeThreshold(acceptedCount(db, challenge.id));

  let openCount = 0;
  let reachedThreshold = false;
  const run = db.transaction(() => {
    if (existing) {
      db.prepare("UPDATE disputes SET status = 'open', reason = ?, created_at = ?, won_before = 1 WHERE id = ?").run(
        reason,
        iso,
        existing.id,
      );
    } else {
      db.prepare(
        'INSERT INTO disputes (id, entry_id, by_user_id, reason, status, created_at) VALUES (@id, @entry_id, @by_user_id, @reason, @status, @created_at)',
      ).run(dispute);
    }
    if (entry.status === 'ok') {
      db.prepare(`UPDATE entries SET status = 'disputed', updated_at = ${ITIRAZ_UPDATED_AT} WHERE id = ?`).run(iso, entry.id);
    }
    openCount = countOf(db, "SELECT COUNT(*) AS n FROM disputes WHERE entry_id = ? AND status = 'open'", entry.id);
    reachedThreshold = syncDisputeClocks(db, challenge.id, now, entry.id).length > 0;
  });
  run();

  const deadline = disputeDeadlines(db, challenge.id).get(entry.id);
  return {
    dispute,
    entry: getEntryRow(db, entry.id) ?? entry,
    openCount,
    threshold,
    answerBy: deadline === undefined ? null : new Date(deadline).toISOString(),
    reachedThreshold,
  };
}

/**
 * The disputer takes their itiraz back: it becomes `dismissed`, and once no open
 * dispute is left the entry is a plain `ok` row again. Only an OPEN one can be
 * taken back — an upheld itiraz already did its job.
 */
export function withdrawDispute(
  db: Database,
  input: { entry: EntryRow; byUserId: string; now: Date },
): { dispute: DisputeRow; entry: EntryRow } {
  const { entry, byUserId, now } = input;
  const dispute = db
    .prepare("SELECT * FROM disputes WHERE entry_id = ? AND by_user_id = ? AND status = 'open'")
    .get(entry.id, byUserId) as DisputeRow | undefined;
  if (!dispute) throw notFound('dispute_not_found', 'Bu girişte açık bir itirazın yok.');

  const run = db.transaction(() => {
    db.prepare("UPDATE disputes SET status = 'dismissed' WHERE id = ?").run(dispute.id);
    const open = countOf(db, "SELECT COUNT(*) AS n FROM disputes WHERE entry_id = ? AND status = 'open'", entry.id);
    if (open === 0 && entry.status === 'disputed') {
      db.prepare(`UPDATE entries SET status = 'ok', answer_by = NULL, updated_at = ${ITIRAZ_UPDATED_AT} WHERE id = ?`).run(
        nowIso(now),
        entry.id,
      );
    } else {
      // no longer a majority: the owner's clock stops
      syncDisputeClocks(db, entry.challenge_id, now, entry.id);
    }
  });
  run();

  return { dispute: { ...dispute, status: 'dismissed' }, entry: getEntryRow(db, entry.id) ?? entry };
}

/**
 * The owner answers with a photo: it goes on the entry, every open itiraz is
 * `dismissed` and the entry counts as `ok` again. The disputers cannot file the
 * same itiraz twice; they get told to have a look (by the caller, which knows
 * their levels), so a fake photo is still between friends.
 *
 * Returns who disputed.
 */
export function answerDisputeWithProof(
  db: Database,
  input: { entry: EntryRow; byUserId: string; proofUrl: string; now: Date },
): { entry: EntryRow; disputerIds: string[] } {
  const { entry, byUserId, proofUrl, now } = input;
  if (entry.user_id !== byUserId) {
    throw forbidden('not_your_entry', 'Kanıtı sadece girişin sahibi ekleyebilir.');
  }
  if (entry.status === 'rejected') {
    throw conflict('already_rejected', 'Bu giriş zaten iptal edilmiş.');
  }
  if (entry.status !== 'disputed') {
    throw conflict('not_disputed', 'Bu girişe itiraz yok, kanıta gerek yok.');
  }

  let disputerIds: string[] = [];
  const run = db.transaction(() => {
    disputerIds = (
      db.prepare("SELECT by_user_id FROM disputes WHERE entry_id = ? AND status = 'open'").all(entry.id) as {
        by_user_id: string;
      }[]
    ).map((row) => row.by_user_id);
    db.prepare("UPDATE disputes SET status = 'dismissed' WHERE entry_id = ? AND status = 'open'").run(entry.id);
    db.prepare(`UPDATE entries SET proof_url = ?, status = 'ok', answer_by = NULL, updated_at = ${ITIRAZ_UPDATED_AT} WHERE id = ?`).run(
      proofUrl,
      nowIso(now),
      entry.id,
    );
  });
  run();

  return { entry: getEntryRow(db, entry.id) ?? entry, disputerIds };
}

/**
 * Throws out an entry whose owner let the answer window run out: the open
 * disputes become `upheld` (that is what `disputesWon` counts), the entry
 * `rejected`, and a typed day the phone already reported takes the phone's
 * number right here (`restoreFromPhone`), so the owner's copy can name both
 * numbers instead of saying the day dropped off the score. Every disputer
 * hears how their itiraz ended, and their badges are recounted (Yalan
 * Dedektörü, Savcı).
 */
export function upholdDisputes(db: Database, challenge: ChallengeRow, entry: EntryRow, now: Date): string[] {
  const iso = nowIso(now);
  const type = typeForChallenge(challenge);
  let disputerIds: string[] = [];
  const run = db.transaction(() => {
    disputerIds = (
      db.prepare("SELECT by_user_id FROM disputes WHERE entry_id = ? AND status = 'open'").all(entry.id) as {
        by_user_id: string;
      }[]
    ).map((row) => row.by_user_id);
    db.prepare("UPDATE disputes SET status = 'upheld' WHERE entry_id = ? AND status = 'open'").run(entry.id);
    db.prepare(`UPDATE entries SET status = 'rejected', updated_at = ${ITIRAZ_UPDATED_AT} WHERE id = ?`).run(iso, entry.id);

    const after = restoreFromPhone(db, challenge, entry, now) ? getEntryRow(db, entry.id) : undefined;
    const phone = after ? scoreLabel(type, Number(after.value)) : null;

    const owner = getUserRow(db, entry.user_id);
    if (!owner) return;
    // an owner who deleted their account is simply not told
    if (owner.deleted_at === null) {
      const level = levelOf(owner);
      const copy = phone
        ? entryReplacedCopy(level, challenge.title, entry.day_key, scoreLabel(type, Number(entry.value)), phone)
        : entryRejectedCopy(level, challenge.title, entry.day_key);
      notify(db, {
        userId: owner.id,
        type: 'entry_rejected',
        title: copy.title,
        body: copy.body,
        data: { challengeId: challenge.id, entryId: entry.id, dayKey: entry.day_key },
        createdAt: iso,
      });
    }
    for (const disputerId of disputerIds) {
      const disputer = getUserRow(db, disputerId);
      if (!disputer || disputer.deleted_at !== null) continue;
      // a block since the itiraz closes this door too, as it does for a photo answer
      if (isBlockedBetween(db, owner.id, disputerId)) continue;
      const copy = disputeUpheldCopy(levelOf(disputer), owner.display_name, challenge.title, entry.day_key, phone);
      notify(db, {
        userId: disputer.id,
        type: 'dispute',
        title: copy.title,
        body: copy.body,
        data: { challengeId: challenge.id, entryId: entry.id, kind: 'upheld' },
        createdAt: iso,
      });
    }
  });
  run();

  for (const disputerId of disputerIds) awardBadges(db, disputerId, now);
  return disputerIds;
}

/**
 * Gives the owner of every entry whose window ran out before `bootAt` the hour
 * after it (`LIMITS.DEVICE_SETTLE_MS`): the server was off or asleep then, so
 * the photo they sent in the last hours never got through. Written to
 * `answer_by` itself, so the feed's countdown and the app's "Kanıt ekle" show
 * the same hour; `answer_from` keeps the start, so a friend who joined in
 * between still cannot stop the clock (`syncDisputeClocks`).
 */
function extendClocksPastBoot(db: Database, challengeId: string, bootAt: Date): void {
  const answerBy = nowIso(new Date(bootAt.getTime() + LIMITS.DEVICE_SETTLE_MS));
  const move = db.prepare(
    "UPDATE entries SET answer_by = ?, answer_from = COALESCE(answer_from, ?) WHERE id = ? AND status = 'disputed'",
  );
  for (const [entryId, deadline] of disputeDeadlines(db, challengeId)) {
    if (deadline >= bootAt.getTime()) continue;
    move.run(answerBy, nowIso(new Date(deadline - LIMITS.DISPUTE_ANSWER_MS)), entryId);
  }
}

/**
 * Scheduler step: every disputed entry whose answer window ran out without a
 * photo is thrown out (`upholdDisputes`). It runs right before `finalize` in the
 * same pass, so a çelınc that was only waiting on this entry finishes without it
 * — but with the phone's own reading of that day when the number thrown out was
 * typed and the phone already reported it (`restoreFromPhone`).
 *
 * First it brings every clock up to date (`announceDisputeClocks`): that is
 * what starts one on a database written before `answer_by` existed, always with
 * a full window from now and a word to the owner, never one already run out.
 * In the hour after `bootAt` (the scheduler's start, or the PC waking up) a
 * window that ran out while the server was not running gets that hour first
 * (`extendClocksPastBoot`); without `bootAt` nothing is extended.
 */
export function resolveDisputes(db: Database, now: Date = new Date(), options: { bootAt?: Date } = {}): number {
  const challenges = db
    .prepare(
      `SELECT DISTINCT c.* FROM challenges c
         JOIN entries e ON e.challenge_id = c.id AND e.status = 'disputed'
        WHERE c.status = 'active'`,
    )
    .all() as ChallengeRow[];

  const { bootAt } = options;
  const justBooted = bootAt !== undefined && now.getTime() < bootAt.getTime() + LIMITS.DEVICE_SETTLE_MS;
  let upheld = 0;
  for (const challenge of challenges) {
    db.transaction(() => announceDisputeClocks(db, challenge.id, now))();
    if (justBooted) db.transaction(() => extendClocksPastBoot(db, challenge.id, bootAt))();
    for (const [entryId, deadline] of disputeDeadlines(db, challenge.id)) {
      if (now.getTime() < deadline) continue;
      const entry = getEntryRow(db, entryId);
      if (!entry || entry.status !== 'disputed') continue;
      upholdDisputes(db, challenge, entry, now);
      upheld += 1;
    }
  }
  return upheld;
}
