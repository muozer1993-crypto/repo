/**
 * Lifecycle smoke tests for the services the route modules build on:
 * standings, activation, finalization, cancellation, reminders and the push queue.
 */
import { randomBytes } from 'node:crypto';
import dns from 'node:dns';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { Expo, type ExpoPushTicket } from 'expo-server-sdk';
import type { FastifyInstance } from 'fastify';
import type { Challenge, ChallengeDetail, Notification } from '@koydum/shared';
import {
  activateDueChallenges,
  cancelUnderfilled,
  computeStandings,
  finalizeEndedChallenges,
  getChallengeRow,
  runSchedulerOnce,
  sendReminders,
} from '../src/services/challenges.js';
import {
  createPushSender,
  PUSH_SEND_TIMEOUT_MS,
  RECEIPT_CHECK_EVERY_MS,
  RECEIPT_DELAY_MS,
  RECEIPT_KEEP_MS,
} from '../src/services/push.js';
import { listByType, listInbox } from '../src/services/notifications.js';
import { computeUserStats, getBadges } from '../src/services/stats.js';
import { newId, nowIso, type ChallengeRow } from '../src/db/index.js';
import { authed, befriend, makeApp, registerUser, type RegisteredUser, type TestApp } from './helpers.js';

let harness: TestApp | null = null;

afterEach(async () => {
  if (harness) {
    await harness.close();
    harness = null;
  }
});

interface SeedOptions {
  creatorId: string;
  accepted?: string[];
  invited?: string[];
  startsAt: string;
  endsAt: string;
  status?: string;
  typeKey?: string;
  metricType?: string;
  unit?: string;
  title?: string;
}

/** Inserts a challenge + participants directly (the routes do not exist yet). */
function seedChallenge(app: FastifyInstance, options: SeedOptions): string {
  const id = newId();
  const at = nowIso(app.now());
  app.db
    .prepare(
      `INSERT INTO challenges (id, creator_id, type_key, metric_type, direction, unit, title, starts_at, ends_at,
                               status, reward_text, penalty_text, deadline_time, daily_target, proof_required,
                               created_at, finalized_at, winner_id, is_tie, rematch_of_id)
       VALUES (?, ?, ?, ?, 'higher', ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, 0, ?, NULL, NULL, 0, NULL)`,
    )
    .run(
      id,
      options.creatorId,
      options.typeKey ?? 'adim_yarisi',
      options.metricType ?? 'auto_steps',
      options.unit ?? 'adım',
      options.title ?? 'Adım Yarışı',
      options.startsAt,
      options.endsAt,
      options.status ?? 'pending',
      at,
    );

  const insert = app.db.prepare(
    'INSERT INTO challenge_participants (challenge_id, user_id, status, invited_at, joined_at) VALUES (?, ?, ?, ?, ?)',
  );
  for (const userId of options.accepted ?? []) insert.run(id, userId, 'accepted', at, at);
  for (const userId of options.invited ?? []) insert.run(id, userId, 'invited', at, null);
  return id;
}

function addSteps(app: FastifyInstance, challengeId: string, userId: string, dayKey: string, value: number): void {
  const at = nowIso(app.now());
  app.db
    .prepare(
      `INSERT INTO entries (id, challenge_id, user_id, day_key, value, source, note, proof_url, status, client_time,
                            session_id, late, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'pedometer', NULL, NULL, 'ok', ?, NULL, 0, ?, ?)`,
    )
    .run(newId(), challengeId, userId, dayKey, value, at, at, at);
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** `creator` opens a çelınc starting now through the API and `invitee` says yes. */
async function playTogether(
  h: TestApp,
  creator: RegisteredUser,
  invitee: RegisteredUser,
  payload: { typeKey: string; deadlineTime?: string },
): Promise<string> {
  const created = await authed(h.app, creator.token)({
    method: 'POST',
    url: '/challenges',
    payload: {
      ...payload,
      startsAt: h.now().toISOString(),
      endsAt: new Date(h.now().getTime() + 3 * DAY_MS).toISOString(),
      participantIds: [invitee.me.id],
    },
  });
  expect(created.statusCode).toBe(201);
  const challengeId = created.json<Challenge>().id;
  const accepted = await authed(h.app, invitee.token)({ method: 'POST', url: `/challenges/${challengeId}/accept` });
  expect(accepted.statusCode).toBe(200);
  return challengeId;
}

describe('challenge lifecycle', () => {
  it('activates, scores, finalizes and awards badges', async () => {
    harness = await makeApp({ now: '2026-01-05T09:00:00.000Z' });
    const { app, db } = harness;
    const ali = await registerUser(app, 'ali');
    const veli = await registerUser(app, 'veli', { vulgarityMax: 3 });

    const challengeId = seedChallenge(app, {
      creatorId: ali.me.id,
      accepted: [ali.me.id, veli.me.id],
      startsAt: '2026-01-05T08:00:00.000Z',
      // the last millisecond of 7 January in Istanbul, where the app snaps an end
      endsAt: '2026-01-07T20:59:59.999Z',
    });

    expect(activateDueChallenges(db, app.now())).toBe(1);
    expect(getChallengeRow(db, challengeId)?.status).toBe('active');
    expect(listByType(db, ali.me.id, 'challenge_started')).toHaveLength(1);
    expect(listByType(db, veli.me.id, 'challenge_started')).toHaveLength(1);

    // running standings
    addSteps(app, challengeId, ali.me.id, '2026-01-05', 12430);
    addSteps(app, challengeId, veli.me.id, '2026-01-05', 4000);
    const running = computeStandings(db, getChallengeRow(db, challengeId)!);
    expect(running.map((p) => [p.user.username, p.score, p.rank])).toEqual([
      ['ali', 12430, 1],
      ['veli', 4000, 2],
    ]);
    expect(running[0]!.isWinner).toBe(true);

    // at endsAt a step çelınc still waits for the phones; an hour later it is final
    harness.setNow('2026-01-07T21:00:00.000Z');
    expect(finalizeEndedChallenges(db, app.now())).toBe(0);
    harness.setNow('2026-01-07T22:00:00.000Z');
    expect(finalizeEndedChallenges(db, app.now())).toBe(1);

    const finished = getChallengeRow(db, challengeId) as ChallengeRow;
    expect(finished.status).toBe('finished');
    expect(finished.winner_id).toBe(ali.me.id);
    expect(finished.is_tie).toBe(0);
    expect(finished.finalized_at).toBe('2026-01-07T22:00:00.000Z');

    const stored = db
      .prepare('SELECT user_id, final_score, final_rank FROM challenge_participants WHERE challenge_id = ? ORDER BY final_rank')
      .all(challengeId) as { user_id: string; final_score: number; final_rank: number }[];
    expect(stored).toEqual([
      { user_id: ali.me.id, final_score: 12430, final_rank: 1 },
      { user_id: veli.me.id, final_score: 4000, final_rank: 2 },
    ]);

    const winnerNotifications = listByType(db, ali.me.id, 'challenge_finished');
    expect(winnerNotifications).toHaveLength(1);
    expect(JSON.parse(winnerNotifications[0]!.data)).toEqual({ challengeId, role: 'winner' });

    const loserNotifications = listByType(db, veli.me.id, 'challenge_finished');
    expect(JSON.parse(loserNotifications[0]!.data)).toEqual({ challengeId, role: 'loser', winnerId: ali.me.id });
    // recipient level 3 copy: a short lock-screen title, the sentence in the body
    expect(loserNotifications[0]!.title).toBe('OTURDU MU? 🍆');
    expect(loserNotifications[0]!.body.toLocaleLowerCase('tr')).toContain('kaybettin lan');

    expect(computeUserStats(db, ali.me.id, app.now()).wins).toBe(1);
    expect(computeUserStats(db, veli.me.id, app.now()).losses).toBe(1);
    expect(getBadges(db, ali.me.id)).toContain('koyus_1');
    expect(getBadges(db, veli.me.id)).toContain('yiyis_1');
    expect(listByType(db, ali.me.id, 'badge').length).toBeGreaterThan(0);

    // finished standings come from the stored final scores
    const final = computeStandings(db, finished);
    expect(final[0]!.isWinner).toBe(true);
    expect(final[0]!.rank).toBe(1);
  });

  it('names the penalty to whoever finished behind a shared first place, when there is one', async () => {
    harness = await makeApp({ now: '2026-01-05T09:00:00.000Z' });
    const { app, db } = harness;
    const ali = await registerUser(app, 'ali', { displayName: 'Ali' });
    const veli = await registerUser(app, 'veli', { displayName: 'Veli' });
    const can = await registerUser(app, 'can', { displayName: 'Can', vulgarityMax: 3 });
    const challengeId = seedChallenge(app, {
      creatorId: ali.me.id,
      accepted: [ali.me.id, veli.me.id, can.me.id],
      startsAt: '2026-01-05T08:00:00.000Z',
      endsAt: '2026-01-05T20:59:59.999Z',
      status: 'active',
      typeKey: 'sosyal_medya_orucu',
      metricType: 'daily_boolean',
      unit: 'gün',
      title: 'Sosyal Medya Orucu',
    });
    db.prepare('UPDATE challenges SET penalty_text = ? WHERE id = ?').run('Kaybeden bulaşık yıkar.', challengeId);
    addSteps(app, challengeId, ali.me.id, '2026-01-05', 1);
    addSteps(app, challengeId, veli.me.id, '2026-01-05', 1);
    addSteps(app, challengeId, can.me.id, '2026-01-05', 0);

    harness.setNow('2026-01-05T21:00:00.000Z');
    expect(finalizeEndedChallenges(db, app.now())).toBe(1);
    const [behind] = listByType(db, can.me.id, 'challenge_finished');
    expect(behind!.body).toBe(
      'Sosyal Medya Orucu bitti. Ali ve Veli berabere kaldı (1 gün), sen 3. oldun (0 gün). Ceza sende 🍆 Kaybeden bulaşık yıkar. Rövanşı aç da görelim.',
    );
  });

  it('tells whoever finished behind a shared first place that they lost, and counts it so', async () => {
    harness = await makeApp({ now: '2026-01-05T09:00:00.000Z' });
    const { app, db } = harness;
    const ali = await registerUser(app, 'ali', { displayName: 'Ali' });
    const veli = await registerUser(app, 'veli', { displayName: 'Veli' });
    const can = await registerUser(app, 'can', { displayName: 'Can' });

    // a perfect score is easy to share in a check-off çelınc: Ali and Veli kept the day, Can did not
    const challengeId = seedChallenge(app, {
      creatorId: ali.me.id,
      accepted: [ali.me.id, veli.me.id, can.me.id],
      startsAt: '2026-01-05T08:00:00.000Z',
      endsAt: '2026-01-05T20:59:59.999Z',
      status: 'active',
      typeKey: 'sosyal_medya_orucu',
      metricType: 'daily_boolean',
      unit: 'gün',
      title: 'Sosyal Medya Orucu',
    });
    addSteps(app, challengeId, ali.me.id, '2026-01-05', 1);
    addSteps(app, challengeId, veli.me.id, '2026-01-05', 1);
    addSteps(app, challengeId, can.me.id, '2026-01-05', 0);

    harness.setNow('2026-01-05T21:00:00.000Z');
    expect(finalizeEndedChallenges(db, app.now())).toBe(1);
    const finished = getChallengeRow(db, challengeId) as ChallengeRow;
    expect(finished.is_tie).toBe(1);
    expect(finished.winner_id).toBeNull();

    for (const leader of [ali, veli]) {
      const [row] = listByType(db, leader.me.id, 'challenge_finished');
      expect(JSON.parse(row!.data)).toEqual({ challengeId, role: 'tie' });
      expect(row!.title).toBe('Berabere kaldınız');
    }

    const [behind] = listByType(db, can.me.id, 'challenge_finished');
    expect(JSON.parse(behind!.data)).toEqual({ challengeId, role: 'loser', winnerId: null });
    expect(behind!.title).toBe('Yedin lan');
    // no penalty was written, and the results screen it opens says so
    expect(behind!.body).toBe(
      'Sosyal Medya Orucu bitti. Ali ve Veli berabere kaldı (1 gün), sen 3. oldun (0 gün). Yine de yedin, rövanş aç.',
    );
    // no co-leader may send him a laf, so nothing may promise one
    expect(behind!.body).not.toContain('Kazanan');
    expect(behind!.body).not.toContain('berabere bitti');

    const statsOf = async (user: RegisteredUser) => {
      const response = await authed(app, user.token)({ method: 'GET', url: '/me' });
      expect(response.statusCode).toBe(200);
      return response.json<{ stats: { wins: number; losses: number; ties: number } }>().stats;
    };
    expect(await statsOf(can)).toMatchObject({ wins: 0, losses: 1, ties: 0 });
    expect(await statsOf(ali)).toMatchObject({ wins: 0, losses: 0, ties: 1 });
    expect(await statsOf(veli)).toMatchObject({ wins: 0, losses: 0, ties: 1 });
    // the yiyiş ladder follows the loss; the co-leaders lost nothing
    expect(getBadges(db, can.me.id)).toContain('yiyis_1');
    expect(getBadges(db, ali.me.id)).not.toContain('yiyis_1');
  });

  it('names the co-leaders in the final table order, not by their random ids', async () => {
    harness = await makeApp({ now: '2026-01-05T09:00:00.000Z' });
    const { app, db } = harness;
    const ali = await registerUser(app, 'ali', { displayName: 'Ali' });
    const veli = await registerUser(app, 'veli', { displayName: 'Veli' });
    const can = await registerUser(app, 'can', { displayName: 'Can' });
    // the line-up runs against the id order, whichever way the UUIDs fell
    const [first, second] = ali.me.id > veli.me.id ? [ali, veli] : [veli, ali];

    const challengeId = seedChallenge(app, {
      creatorId: first.me.id,
      accepted: [first.me.id, second.me.id, can.me.id],
      startsAt: '2026-01-05T08:00:00.000Z',
      endsAt: '2026-01-05T20:59:59.999Z',
      status: 'active',
      typeKey: 'sosyal_medya_orucu',
      metricType: 'daily_boolean',
      unit: 'gün',
      title: 'Sosyal Medya Orucu',
    });
    for (const leader of [first, second]) addSteps(app, challengeId, leader.me.id, '2026-01-05', 1);
    addSteps(app, challengeId, can.me.id, '2026-01-05', 0);

    harness.setNow('2026-01-05T21:00:00.000Z');
    expect(finalizeEndedChallenges(db, app.now())).toBe(1);
    const [behind] = listByType(db, can.me.id, 'challenge_finished');
    expect(behind!.body).toContain(`${first.me.displayName} ve ${second.me.displayName} berabere kaldı`);
    // the results screen reads the same order
    const table = computeStandings(db, getChallengeRow(db, challengeId) as ChallengeRow, app.now());
    expect(table.map((p) => p.user.id)).toEqual([first.me.id, second.me.id, can.me.id]);
  });

  it('cancels a pending challenge nobody joined', async () => {
    harness = await makeApp({ now: '2026-01-05T09:00:00.000Z' });
    const { app, db } = harness;
    const ali = await registerUser(app, 'ali');
    const veli = await registerUser(app, 'veli');

    const challengeId = seedChallenge(app, {
      creatorId: ali.me.id,
      accepted: [ali.me.id],
      invited: [veli.me.id],
      startsAt: '2026-01-04T08:00:00.000Z',
      endsAt: '2026-01-05T08:00:00.000Z',
    });

    expect(activateDueChallenges(db, app.now())).toBe(0);
    expect(cancelUnderfilled(db, app.now())).toBe(1);
    expect(getChallengeRow(db, challengeId)?.status).toBe('cancelled');
    expect(listByType(db, ali.me.id, 'challenge_cancelled')).toHaveLength(1);
    expect(listByType(db, veli.me.id, 'challenge_cancelled')).toHaveLength(1);
  });

  it('never reads a çelınc still waiting for its second yes, and starts only what a request asks for', async () => {
    harness = await makeApp({ now: '2026-01-05T09:00:00.000Z' });
    const { app, db } = harness;
    const ali = await registerUser(app, 'ali');
    const veli = await registerUser(app, 'veli');
    const cem = await registerUser(app, 'cem');
    const dilek = await registerUser(app, 'dilek');
    const due = { startsAt: '2026-01-05T08:00:00.000Z', endsAt: '2026-01-07T20:59:59.999Z' };
    // past their start, each with only Ali's yes: they stay pending until their end
    const waiting = Array.from({ length: 30 }, (_, i) =>
      seedChallenge(app, { creatorId: ali.me.id, accepted: [ali.me.id], invited: [veli.me.id], title: `Bekleyen ${i}`, ...due }),
    );
    const theirs = seedChallenge(app, { creatorId: cem.me.id, accepted: [cem.me.id, dilek.me.id], ...due });
    const mine = seedChallenge(app, { creatorId: ali.me.id, accepted: [ali.me.id, veli.me.id], ...due });
    const invitedTo = seedChallenge(app, { creatorId: cem.me.id, accepted: [cem.me.id, dilek.me.id], invited: [ali.me.id], ...due });
    const declined = seedChallenge(app, { creatorId: cem.me.id, accepted: [cem.me.id, dilek.me.id], invited: [ali.me.id], ...due });
    db.prepare("UPDATE challenge_participants SET status = 'declined' WHERE challenge_id = ? AND user_id = ?").run(declined, ali.me.id);
    const status = (id: string) => getChallengeRow(db, id)?.status;

    // the çelınc screen, an entry or a cancel: that çelınc alone
    expect(activateDueChallenges(db, app.now(), { challengeId: theirs })).toBe(1);
    expect([theirs, mine, invitedTo, declined].map(status)).toEqual(['active', 'pending', 'pending', 'pending']);
    expect(activateDueChallenges(db, app.now(), { challengeId: waiting[0]! })).toBe(0);
    // Ali's list: what is on it, an invite too, not one he said no to
    expect(activateDueChallenges(db, app.now(), { userId: ali.me.id })).toBe(2);
    expect([mine, invitedTo, declined].map(status)).toEqual(['active', 'active', 'pending']);
    // the scheduler's pass: every one that can start, and only those are read
    const prepared = vi.spyOn(db, 'prepare');
    try {
      expect(activateDueChallenges(db, app.now())).toBe(1);
      const playerReads = prepared.mock.calls.filter(([sql]) => /status = 'accepted' ORDER BY joined_at/.test(sql));
      expect(playerReads).toHaveLength(1);
    } finally {
      prepared.mockRestore();
    }
    expect(status(declined)).toBe('active');
    expect(new Set(waiting.map(status))).toEqual(new Set(['pending']));
  });

  describe('"başladı" does not wake a kanka for whom it is night', () => {
    /**
     * Ali (Istanbul) opens an Adım Yarışı the evening before, starting at
     * `startsAt`, and Can (New York) and Lena (London) say yes to it.
     */
    async function startAt(startsAt: string) {
      const h = await makeApp({ now: '2026-01-05T18:00:00.000Z' });
      harness = h;
      const ali = await registerUser(h.app, 'ali');
      const can = await registerUser(h.app, 'can', { timezone: 'America/New_York' });
      const lena = await registerUser(h.app, 'lena', { timezone: 'Europe/London' });
      befriend(h.app, ali.me.id, can.me.id);
      befriend(h.app, ali.me.id, lena.me.id);
      const created = await authed(h.app, ali.token)({
        method: 'POST',
        url: '/challenges',
        payload: {
          typeKey: 'adim_yarisi',
          startsAt,
          endsAt: '2026-01-08T20:59:59.999Z',
          participantIds: [can.me.id, lena.me.id],
        },
      });
      expect(created.statusCode).toBe(201);
      const challengeId = created.json<Challenge>().id;
      for (const user of [can, lena]) {
        const accepted = await authed(h.app, user.token)({ method: 'POST', url: `/challenges/${challengeId}/accept` });
        expect(accepted.statusCode).toBe(200);
      }

      // the scheduler's first pass after the start
      h.setNow(new Date(Date.parse(startsAt) + 30_000));
      expect(runSchedulerOnce(h.db, h.now()).activated).toBe(1);
      expect(getChallengeRow(h.db, challengeId)?.status).toBe('active');

      /** The çelınc ids of the "başladı" rows in the reader's Gelen, as the phone reads them. */
      const started = async (user: RegisteredUser) => {
        const inbox = await authed(h.app, user.token)({ method: 'GET', url: '/me/inbox' });
        expect(inbox.statusCode).toBe(200);
        return inbox
          .json<Notification[]>()
          .filter((item) => item.type === 'challenge_started')
          .map((item) => item.data.challengeId);
      };
      return { challengeId, ali, can, lena, started };
    }

    it('keeps it from Can at 01:00 in New York and Lena at 06:00 in London; Ali hears it at 09:00', async () => {
      const { challengeId, ali, can, lena, started } = await startAt('2026-01-06T06:00:00.000Z');
      expect(await started(ali)).toEqual([challengeId]);
      expect(await started(can)).toEqual([]);
      expect(await started(lena)).toEqual([]);
    });

    it('tells everybody when it is day for all of them', async () => {
      // 15:00 in Istanbul, 07:00 in New York, 12:00 in London
      const { challengeId, ali, can, lena, started } = await startAt('2026-01-06T12:00:00.000Z');
      for (const user of [ali, can, lena]) expect(await started(user)).toEqual([challengeId]);
    });

    it('keeps it from Ali at 22:30 in Istanbul', async () => {
      // 14:30 in New York, 19:30 in London
      const { challengeId, ali, can, lena, started } = await startAt('2026-01-06T19:30:00.000Z');
      expect(await started(ali)).toEqual([]);
      expect(await started(can)).toEqual([challengeId]);
      expect(await started(lena)).toEqual([challengeId]);
    });
  });

  it('sends at most one reminder per local day', async () => {
    // 09:00Z is 12:00 in Istanbul
    harness = await makeApp({ now: '2026-01-05T09:00:00.000Z' });
    const { app, db } = harness;
    const ali = await registerUser(app, 'ali', { reminderHour: 12 });
    const veli = await registerUser(app, 'veli', { reminderHour: null });

    seedChallenge(app, {
      creatorId: ali.me.id,
      accepted: [ali.me.id, veli.me.id],
      startsAt: '2026-01-05T08:00:00.000Z',
      endsAt: '2026-01-09T08:00:00.000Z',
      status: 'active',
    });

    expect(sendReminders(db, app.now())).toBe(1);
    expect(sendReminders(db, app.now())).toBe(0);
    expect(listByType(db, ali.me.id, 'reminder')).toHaveLength(1);
    expect(listByType(db, veli.me.id, 'reminder')).toHaveLength(0);

    // next local day → one more
    harness.setNow('2026-01-06T09:00:00.000Z');
    expect(sendReminders(db, app.now())).toBe(1);
  });

  /** The SQL of every statement read with `.all()` while `fn` runs. */
  function readsDuring(db: TestApp['db'], fn: () => void): string[] {
    type All = (this: { source: string }, ...args: unknown[]) => unknown;
    const proto = Object.getPrototypeOf(db.prepare('SELECT 1')) as { all: All };
    const all = proto.all;
    const read: string[] = [];
    const spy = vi.spyOn(proto, 'all').mockImplementation(function (this: { source: string }, ...args: unknown[]) {
      read.push(this.source);
      return all.apply(this, args);
    });
    try {
      fn();
    } finally {
      spy.mockRestore();
    }
    return read;
  }

  it('reads nothing more for somebody already reminded today, on every pass until midnight', async () => {
    harness = await makeApp({ now: '2026-01-05T17:30:00.000Z' }); // Monday 20:30 in Istanbul
    const { app, db } = harness;
    const ali = await registerUser(app, 'ali', { reminderHour: 20 });
    const veli = await registerUser(app, 'veli', { reminderHour: 20 });
    seedChallenge(app, {
      creatorId: ali.me.id,
      accepted: [ali.me.id, veli.me.id],
      startsAt: '2026-01-05T08:00:00.000Z',
      endsAt: '2026-01-09T08:00:00.000Z',
      status: 'active',
    });
    expect(sendReminders(db, app.now())).toBe(2);

    harness.advance(30_000);
    let sent = -1;
    const read = readsDuring(db, () => {
      sent = sendReminders(db, app.now());
    });
    expect(sent).toBe(0);
    // neither what they typed today nor their live çelınclar
    expect(read.filter((sql) => /e\.source|p_timezone/.test(sql))).toEqual([]);
    expect(listByType(db, ali.me.id, 'reminder')).toHaveLength(1);
    expect(listByType(db, veli.me.id, 'reminder')).toHaveLength(1);
  });

  it("works a check-in çelınc's days out once in a reminder pass, not once for each player it reminds", async () => {
    harness = await makeApp({ now: '2026-01-05T17:30:00.000Z' }); // Monday 20:30 in Istanbul, the 23:00 check-in ahead
    const { app, db } = harness;
    const players = [
      await registerUser(app, 'ali', { reminderHour: 20 }),
      await registerUser(app, 'veli', { reminderHour: 20 }),
      await registerUser(app, 'ayse', { reminderHour: 20 }),
    ];
    seedChallenge(app, {
      creatorId: players[0]!.me.id,
      accepted: players.map((player) => player.me.id),
      startsAt: '2026-01-05T08:00:00.000Z',
      endsAt: '2026-01-09T20:59:59.999Z',
      status: 'active',
      typeKey: 'erken_yat',
      metricType: 'checkin_deadline',
      unit: 'gün',
      title: 'Erken Yatma Sözü',
    });

    let sent = -1;
    const read = readsDuring(db, () => {
      sent = sendReminders(db, app.now());
    });
    expect(sent).toBe(3);
    // the players' list, read for the fewest check-in days anybody has (`scoringBar`)
    expect(read.filter((sql) => /FROM challenge_participants WHERE challenge_id = \? ORDER BY invited_at/.test(sql))).toHaveLength(1);
  });

  it('does not spend the day\'s reminder on a disk that takes the claim and not the notification', async () => {
    harness = await makeApp({ now: '2026-01-05T17:30:00.000Z' }); // Monday 20:30 in Istanbul
    const { app, db } = harness;
    const ali = await registerUser(app, 'ali', { reminderHour: 20 });
    const veli = await registerUser(app, 'veli', { reminderHour: 20 });
    seedChallenge(app, {
      creatorId: ali.me.id,
      accepted: [ali.me.id, veli.me.id],
      startsAt: '2026-01-05T08:00:00.000Z',
      endsAt: '2026-01-09T08:00:00.000Z',
      status: 'active',
    });
    // only the notification's insert fails, the way SQLite's do on a full disk: stubbed
    type Run = (this: { source: string }, ...args: unknown[]) => unknown;
    const proto = Object.getPrototypeOf(db.prepare('SELECT 1')) as { run: Run };
    const run = proto.run;
    const writes = vi.spyOn(proto, 'run').mockImplementation(function (this: { source: string }, ...args: unknown[]) {
      if (/^\s*INSERT INTO notifications\b/i.test(this.source)) {
        throw Object.assign(new Error('database or disk is full'), { code: 'SQLITE_FULL' });
      }
      return run.apply(this, args);
    });
    try {
      expect(() => sendReminders(db, app.now())).toThrow('database or disk is full');
      expect(db.prepare('SELECT COUNT(*) AS n FROM reminders_sent').get()).toEqual({ n: 0 });
    } finally {
      writes.mockRestore();
    }

    // room freed at 20:45: both get theirs
    harness.setNow('2026-01-05T17:45:00.000Z');
    expect(sendReminders(db, app.now())).toBe(2);
    expect(listByType(db, ali.me.id, 'reminder')).toHaveLength(1);
    expect(listByType(db, veli.me.id, 'reminder')).toHaveLength(1);
  });

  describe('the daily reminder only points at something that still counts today', () => {
    /** İlker and Ufuk (both reminded at 20:00 in Istanbul) on Monday 12:00. */
    async function pair(): Promise<{ h: TestApp; ilker: RegisteredUser; ufuk: RegisteredUser }> {
      const h = await makeApp({ now: '2026-01-05T09:00:00.000Z' });
      harness = h;
      const ilker = await registerUser(h.app, 'ilker', { reminderHour: 20 });
      const ufuk = await registerUser(h.app, 'ufuk', { reminderHour: 20 });
      befriend(h.app, ilker.me.id, ufuk.me.id);
      return { h, ilker, ufuk };
    }

    it('skips a sleeper whose only çelınc is a morning check-in already past its deadline', async () => {
      const { h, ilker, ufuk } = await pair();
      const challengeId = await playTogether(h, ilker, ufuk, { typeKey: 'erken_kus', deadlineTime: '07:00' });
      runSchedulerOnce(h.db, h.now());

      h.setNow('2026-01-06T03:30:00.000Z'); // Tuesday 06:30: İlker is up, Ufuk sleeps through it
      const checkin = await authed(h.app, ilker.token)({
        method: 'POST',
        url: `/challenges/${challengeId}/entries`,
        payload: { dayKey: '2026-01-06', value: 1, source: 'checkin', clientTime: h.now().toISOString() },
      });
      expect(checkin.statusCode).toBe(201);

      // 20:00: a "Geldim" now is stored late with 0, so "Çelıncı unutma" has nothing to send him to
      h.setNow('2026-01-06T17:00:30.000Z');
      expect(runSchedulerOnce(h.db, h.now()).reminders).toBe(0);
      expect(listByType(h.db, ufuk.me.id, 'reminder')).toHaveLength(0);
      expect(listByType(h.db, ilker.me.id, 'reminder')).toHaveLength(0);

      // nothing was claimed: a çelınc he joins at 20:30 still gets that evening's reminder
      h.setNow('2026-01-06T17:30:00.000Z');
      await playTogether(h, ilker, ufuk, { typeKey: 'kitap_sayfa' });
      expect(runSchedulerOnce(h.db, h.now()).reminders).toBe(1);
      expect(listByType(h.db, ufuk.me.id, 'reminder')).toHaveLength(1);
      expect(listByType(h.db, ilker.me.id, 'reminder')).toHaveLength(0);
    });

    it('still reminds a bedtime check-in whose deadline is ahead', async () => {
      const { h, ilker, ufuk } = await pair();
      await playTogether(h, ilker, ufuk, { typeKey: 'erken_yat', deadlineTime: '23:00' });

      h.setNow('2026-01-05T17:00:30.000Z'); // Monday 20:00, the 23:00 "Geldim" is still ahead
      expect(runSchedulerOnce(h.db, h.now()).reminders).toBe(2);
      expect(listByType(h.db, ufuk.me.id, 'reminder')).toHaveLength(1);
    });

    it('still reminds a player with another çelınc open beside the missed check-in', async () => {
      const { h, ilker, ufuk } = await pair();
      await playTogether(h, ilker, ufuk, { typeKey: 'erken_kus', deadlineTime: '07:00' });
      await playTogether(h, ilker, ufuk, { typeKey: 'kitap_sayfa' });

      h.setNow('2026-01-06T17:00:30.000Z'); // Tuesday 20:00, nothing entered anywhere
      expect(runSchedulerOnce(h.db, h.now()).reminders).toBe(2);
      expect(listByType(h.db, ufuk.me.id, 'reminder')).toHaveLength(1);
    });

    it('reads the deadline in the zone the çelınc was joined in', async () => {
      const { h, ilker, ufuk } = await pair();
      await playTogether(h, ilker, ufuk, { typeKey: 'erken_kus', deadlineTime: '07:00' });
      // Ufuk flies to New York; his mornings in this çelınc stay Istanbul's
      const moved = await authed(h.app, ufuk.token)({ method: 'PATCH', url: '/me', payload: { timezone: 'America/New_York' } });
      expect(moved.statusCode).toBe(200);

      // 20:00 in New York is 04:00 in Istanbul: his 07:00 check-in is still ahead
      h.setNow('2026-01-06T01:00:30.000Z');
      expect(runSchedulerOnce(h.db, h.now()).reminders).toBe(1);
      expect(listByType(h.db, ufuk.me.id, 'reminder')).toHaveLength(1);
    });
  });

  describe('the daily reminder is about what the reader typed, not what the phone sent by itself', () => {
    /** İlker and Ufuk (reminded at 20:00 in Istanbul) on Monday 12:00, at these levels. */
    async function pair(levels: { ilker?: 1 | 2 | 3; ufuk?: 1 | 2 | 3 } = {}) {
      const h = await makeApp({ now: '2026-01-05T09:00:00.000Z' });
      harness = h;
      const ilker = await registerUser(h.app, 'ilker', { reminderHour: 20, vulgarityMax: levels.ilker });
      const ufuk = await registerUser(h.app, 'ufuk', { reminderHour: 20, vulgarityMax: levels.ufuk });
      befriend(h.app, ilker.me.id, ufuk.me.id);
      return { h, ilker, ufuk };
    }

    /** The background task at 19:30: Monday's steps from Health Connect, fanned out into the step race. */
    async function stepsSynced(h: TestApp, user: RegisteredUser, steps: number): Promise<void> {
      h.setNow('2026-01-05T16:30:00.000Z');
      const response = await authed(h.app, user.token)({
        method: 'POST',
        url: '/me/steps',
        payload: { days: [{ dayKey: '2026-01-05', steps, source: 'health_connect' }] },
      });
      expect(response.statusCode).toBe(200);
    }

    /** Monday 20:00, the reminder hour. */
    function eight(h: TestApp) {
      h.setNow('2026-01-05T17:00:30.000Z');
      return runSchedulerOnce(h.db, h.now());
    }

    function reminders(h: TestApp, user: RegisteredUser) {
      return listByType(h.db, user.me.id, 'reminder').map((row) => ({
        body: row.body,
        data: JSON.parse(row.data) as unknown,
      }));
    }

    it('names the çelınc still empty when only the phone has written today', async () => {
      const { h, ilker, ufuk } = await pair();
      await playTogether(h, ilker, ufuk, { typeKey: 'adim_yarisi' });
      const sugar = await playTogether(h, ilker, ufuk, { typeKey: 'sekersiz_gun' });
      await stepsSynced(h, ilker, 4200);

      expect(eight(h).reminders).toBe(2);
      // "hâlâ sıfırdasın" next to his 4.200 steps would be false; Şekersiz Günler is what he forgot
      expect(reminders(h, ilker)).toEqual([
        { body: '“Şekersiz Günler” bugün boş. Gir şuraya bir şey yaz.', data: { dayKey: '2026-01-05', challengeId: sugar } },
      ]);
      // nothing at all from Ufuk today: the usual line
      expect(reminders(h, ufuk)).toEqual([
        { body: 'Bugün hâlâ sıfırdasın. Ne yatıyosun, kalksana.', data: { dayKey: '2026-01-05' } },
      ]);
    });

    it('says it at the reader’s level', async () => {
      const { h, ilker, ufuk } = await pair({ ilker: 1, ufuk: 3 });
      await playTogether(h, ilker, ufuk, { typeKey: 'adim_yarisi' });
      await playTogether(h, ilker, ufuk, { typeKey: 'sekersiz_gun' });
      await stepsSynced(h, ilker, 4200);
      await stepsSynced(h, ufuk, 9100);

      expect(eight(h).reminders).toBe(2);
      expect(reminders(h, ilker).map((row) => row.body)).toEqual(['“Şekersiz Günler” için bugün henüz bir şey girmedin.']);
      expect(reminders(h, ufuk).map((row) => row.body)).toEqual(['“Şekersiz Günler” bomboş lan. Ne yatıyon, kalksana.']);
    });

    it('leaves a step racer whose phone sent today alone, and still reminds one whose phone has not', async () => {
      const { h, ilker, ufuk } = await pair();
      await playTogether(h, ilker, ufuk, { typeKey: 'adim_yarisi' });
      await stepsSynced(h, ilker, 4200);

      // nothing to type: the phone filled his day. Ufuk's iPhone sends only when he opens the app.
      expect(eight(h).reminders).toBe(1);
      expect(reminders(h, ilker)).toEqual([]);
      expect(reminders(h, ufuk)).toEqual([
        { body: 'Bugün hâlâ sıfırdasın. Ne yatıyosun, kalksana.', data: { dayKey: '2026-01-05' } },
      ]);
    });

    it('stays quiet for anybody who typed something today, whatever is still empty', async () => {
      const { h, ilker, ufuk } = await pair();
      await playTogether(h, ilker, ufuk, { typeKey: 'adim_yarisi' });
      const sugar = await playTogether(h, ilker, ufuk, { typeKey: 'sekersiz_gun' });
      await stepsSynced(h, ilker, 4200);
      for (const user of [ilker, ufuk]) {
        const marked = await authed(h.app, user.token)({
          method: 'POST',
          url: `/challenges/${sugar}/entries`,
          payload: { dayKey: '2026-01-05', value: 1, source: 'manual', clientTime: h.now().toISOString() },
        });
        expect(marked.statusCode).toBe(201);
      }

      // Ufuk's step race is still empty, but he has been here today
      expect(eight(h).reminders).toBe(0);
      expect(reminders(h, ilker)).toEqual([]);
      expect(reminders(h, ufuk)).toEqual([]);
    });
  });

  describe("the daily reminder reads what was typed on each çelınc's own day, in the zone joined in", () => {
    /**
     * Ali (reminded at 21:00) and Veli in a Şekersiz Günler opened in Istanbul on
     * Monday noon; then Ali moves his profile to New York. His days in the çelınc
     * stay Istanbul's, and so does its "Bugün" in the app.
     */
    async function movedToNewYork() {
      const h = await makeApp({ now: '2026-01-05T09:00:00.000Z' });
      harness = h;
      const ali = await registerUser(h.app, 'ali', { reminderHour: 21 });
      const veli = await registerUser(h.app, 'veli', { reminderHour: null });
      befriend(h.app, ali.me.id, veli.me.id);
      const challengeId = await playTogether(h, ali, veli, { typeKey: 'sekersiz_gun' });
      runSchedulerOnce(h.db, h.now());
      const moved = await authed(h.app, ali.token)({ method: 'PATCH', url: '/me', payload: { timezone: 'America/New_York' } });
      expect(moved.statusCode).toBe(200);

      /** Ali marks the çelınc's day `dayKey` at `at`. */
      const mark = async (at: string, dayKey: string) => {
        h.setNow(at);
        const marked = await authed(h.app, ali.token)({
          method: 'POST',
          url: `/challenges/${challengeId}/entries`,
          payload: { dayKey, value: 1, source: 'manual', clientTime: h.now().toISOString() },
        });
        expect(marked.statusCode).toBe(201);
      };
      /** The reminder pass at `at`. */
      const remindAt = (at: string) => {
        h.setNow(at);
        return sendReminders(h.db, h.now());
      };
      const reminders = () =>
        listByType(h.db, ali.me.id, 'reminder').map((row) => ({ body: row.body, data: JSON.parse(row.data) as unknown }));
      return { mark, remindAt, reminders };
    }

    it('leaves him alone at 21:00 in New York after he marked the day at 18:00', async () => {
      const { mark, remindAt, reminders } = await movedToNewYork();
      // Tuesday 18:00 in New York is Wednesday 02:00 in Istanbul: the çelınc's today
      await mark('2026-01-06T23:00:00.000Z', '2026-01-07');

      expect(remindAt('2026-01-07T02:00:30.000Z')).toBe(0); // Tuesday 21:00 in New York
      expect(reminders()).toEqual([]);
    });

    it('reminds him on the evening he marked nothing, not on the one he marked', async () => {
      const { mark, remindAt, reminders } = await movedToNewYork();
      // Monday 19:00 in New York, Tuesday in Istanbul
      await mark('2026-01-06T00:00:00.000Z', '2026-01-06');
      expect(remindAt('2026-01-06T02:00:30.000Z')).toBe(0); // Monday 21:00 in New York

      // Tuesday 21:00 in New York: nothing for Wednesday, the çelınc's today by now
      expect(remindAt('2026-01-07T02:00:30.000Z')).toBe(1);
      expect(reminders()).toEqual([
        { body: 'Bugün hâlâ sıfırdasın. Ne yatıyosun, kalksana.', data: { dayKey: '2026-01-06' } },
      ]);
    });
  });

  it('runSchedulerOnce reports what it did and never throws', async () => {
    harness = await makeApp({ now: '2026-01-05T09:00:00.000Z' });
    const { app, db } = harness;
    const ali = await registerUser(app, 'ali');
    const veli = await registerUser(app, 'veli');

    seedChallenge(app, {
      creatorId: ali.me.id,
      accepted: [ali.me.id, veli.me.id],
      startsAt: '2026-01-05T08:00:00.000Z',
      endsAt: '2026-01-06T08:00:00.000Z',
    });
    seedChallenge(app, {
      creatorId: ali.me.id,
      accepted: [ali.me.id],
      startsAt: '2026-01-04T08:00:00.000Z',
      endsAt: '2026-01-05T08:00:00.000Z',
    });

    const summary = runSchedulerOnce(db, app.now());
    expect(summary).toEqual({ activated: 1, disputes: 0, finalized: 0, cancelled: 1, reminders: 0, nudges: 0, recaps: 0, tauntFollowups: 0 });

    // the end plus the hour a step çelınc gives the phones
    harness.setNow('2026-01-06T09:00:00.000Z');
    expect(runSchedulerOnce(db, app.now()).finalized).toBe(1);
  });
});

describe('declining and leaving', () => {
  const HOUR = 60 * 60_000;

  /** A "Şimdi başla" step çelınc of a week, `creator` against `invitees`. */
  async function startNow(h: TestApp, creator: RegisteredUser, invitees: RegisteredUser[]): Promise<string> {
    for (const invitee of invitees) befriend(h.app, creator.me.id, invitee.me.id);
    const response = await authed(h.app, creator.token)({
      method: 'POST',
      url: '/challenges',
      payload: {
        typeKey: 'adim_yarisi',
        title: 'Adım Yarışı',
        startsAt: h.now().toISOString(),
        endsAt: new Date(h.now().getTime() + 7 * 24 * HOUR).toISOString(),
        participantIds: invitees.map((user) => user.me.id),
      },
    });
    return response.json<Challenge>().id;
  }

  function answer(h: TestApp, user: RegisteredUser, challengeId: string, action: 'accept' | 'decline' | 'leave') {
    return authed(h.app, user.token)({ method: 'POST', url: `/challenges/${challengeId}/${action}` });
  }

  function titles(h: TestApp, user: RegisteredUser, type: 'challenge_declined' | 'challenge_left' | 'challenge_cancelled') {
    return listByType(h.db, user.me.id, type).map((row) => row.title);
  }

  it('cancels a head-to-head çelınc the moment the rival declines, and tells the creator both', async () => {
    harness = await makeApp({ now: '2026-01-05T09:00:00.000Z' });
    const { app, db } = harness;
    const mustafa = await registerUser(app, 'mustafa', { displayName: 'Mustafa' });
    const ali = await registerUser(app, 'ali', { displayName: 'Ali' });
    const id = await startNow(harness, mustafa, [ali]);
    expect(getChallengeRow(db, id)?.status).toBe('active');

    const declined = await answer(harness, ali, id, 'decline');
    expect(declined.statusCode).toBe(200);
    expect(declined.json<ChallengeDetail>().challenge.status).toBe('cancelled');
    expect(getChallengeRow(db, id)?.finalized_at).toBe('2026-01-05T09:00:00.000Z');

    // newest first: the "tırstı", then what it did to the çelınc
    expect(listInbox(db, mustafa.me.id).map((row) => row.type)).toEqual(['challenge_cancelled', 'challenge_declined']);
    const [no] = listByType(db, mustafa.me.id, 'challenge_declined');
    expect(no!.title).toBe('Ali tırstı, reddetti');
    expect(JSON.parse(no!.data)).toEqual({ challengeId: id, fromUserId: ali.me.id });
    const [cancelled] = listByType(db, mustafa.me.id, 'challenge_cancelled');
    // not "kimse kabul etmedi": that line is for a çelınc nobody ever answered
    expect(cancelled!.body).toBe('Adım Yarışı iptal oldu, herkes kaçtı.');
    expect(JSON.parse(cancelled!.data)).toEqual({ challengeId: id, reason: 'everyone_left' });
    // Ali knows what he did
    expect(listInbox(db, ali.me.id).map((row) => row.type)).toEqual(['challenge_invite']);
    // and a week later the scheduler has nothing left to cancel
    harness.advance(8 * 24 * HOUR);
    expect(runSchedulerOnce(db, app.now()).cancelled).toBe(0);
  });

  it('tells everybody still in when a player walks out, at their own level, and plays on', async () => {
    harness = await makeApp({ now: '2026-01-05T09:00:00.000Z' });
    const { app, db } = harness;
    const mustafa = await registerUser(app, 'mustafa', { displayName: 'Mustafa' });
    const ali = await registerUser(app, 'ali', { displayName: 'Ali' });
    const veli = await registerUser(app, 'veli', { displayName: 'Veli', vulgarityMax: 3 });
    const id = await startNow(harness, mustafa, [ali, veli]);
    await answer(harness, ali, id, 'accept');
    await answer(harness, veli, id, 'accept');

    const left = await answer(harness, ali, id, 'leave');
    expect(left.statusCode).toBe(200);
    expect(left.json<ChallengeDetail>().challenge.status).toBe('active');

    expect(titles(harness, mustafa, 'challenge_left')).toEqual(['Ali bıraktı kaçtı']);
    expect(titles(harness, veli, 'challenge_left')).toEqual(['Ali havlu attı 🐔']);
    expect(titles(harness, ali, 'challenge_left')).toEqual([]);
    expect(JSON.parse(listByType(db, veli.me.id, 'challenge_left')[0]!.data)).toEqual({ challengeId: id, fromUserId: ali.me.id });
    expect(titles(harness, mustafa, 'challenge_cancelled')).toEqual([]);
  });

  /** `creator` opens "Su İç" against `invitees`, starting `startsInMs` from now. */
  async function startLater(h: TestApp, creator: RegisteredUser, invitees: RegisteredUser[], startsInMs: number): Promise<string> {
    for (const invitee of invitees) befriend(h.app, creator.me.id, invitee.me.id);
    const startsAt = h.now().getTime() + startsInMs;
    const response = await authed(h.app, creator.token)({
      method: 'POST',
      url: '/challenges',
      payload: {
        typeKey: 'su_bardak',
        title: 'Su İç',
        startsAt: new Date(startsAt).toISOString(),
        endsAt: new Date(startsAt + 3 * 24 * HOUR).toISOString(),
        participantIds: invitees.map((user) => user.me.id),
      },
    });
    expect(response.statusCode).toBe(201);
    return response.json<Challenge>().id;
  }

  it('says "vazgeçti" when a player takes the yes back before the start, at the reader\'s level', async () => {
    harness = await makeApp({ now: '2026-01-05T09:00:00.000Z' });
    const { app, db } = harness;
    const umut = await registerUser(app, 'umut', { displayName: 'Umut' });
    const mert = await registerUser(app, 'mert', { displayName: 'Mert' });
    const expected = {
      1: { title: 'Umut vazgeçti', body: 'Umut, "Su İç" çelıncı başlamadan çekildi.' },
      2: { title: 'Umut vazgeçti', body: '"Su İç" çelıncı başlamadan "varım" sözünü geri aldı.' },
      3: { title: 'Umut başlamadan kaçtı 🐔', body: '"Su İç" daha başlamadı bile, arka kapıdan çıkmış 💀' },
    } as const;
    for (const level of [1, 2, 3] as const) {
      const ali = await registerUser(app, `ali${level}`, { displayName: 'Ali', vulgarityMax: level });
      const id = await startLater(harness, ali, [umut, mert], 24 * HOUR);
      expect((await answer(harness, umut, id, 'accept')).statusCode).toBe(200);

      // Mert has not answered yet, so Ali still has somebody to race
      const left = await answer(harness, umut, id, 'leave');
      expect(left.statusCode).toBe(200);
      expect(left.json<ChallengeDetail>().challenge.status).toBe('pending');

      const rows = listByType(db, ali.me.id, 'challenge_left');
      expect(rows.map((row) => ({ title: row.title, body: row.body }))).toEqual([expected[level]]);
      // no race was run, so nobody quit one halfway or fell off its table
      expect(rows[0]!.body).not.toMatch(/yarıda|sıralama/i);
      expect(JSON.parse(rows[0]!.data)).toEqual({ challengeId: id, fromUserId: umut.me.id });
    }
    expect(titles(harness, mert, 'challenge_left')).toEqual([]);
  });

  it('still says "vazgeçti" past the start time, while the çelınc waits for its second yes', async () => {
    harness = await makeApp({ now: '2026-01-05T09:00:00.000Z' });
    const { app, db } = harness;
    const ali = await registerUser(app, 'ali', { displayName: 'Ali' });
    const umut = await registerUser(app, 'umut', { displayName: 'Umut' });
    const mert = await registerUser(app, 'mert', { displayName: 'Mert' });
    const id = await startLater(harness, ali, [umut, mert], HOUR);

    harness.advance(2 * HOUR);
    // only Ali is in: the scheduler has nothing to start yet
    expect(runSchedulerOnce(db, app.now()).activated).toBe(0);
    // Umut's yes makes it two, and he takes it back before the next pass starts it
    await answer(harness, umut, id, 'accept');
    expect(getChallengeRow(db, id)?.status).toBe('pending');
    expect((await answer(harness, umut, id, 'leave')).json<ChallengeDetail>().challenge.status).toBe('pending');

    expect(titles(harness, ali, 'challenge_left')).toEqual(['Umut vazgeçti']);
    expect(listByType(db, ali.me.id, 'challenge_started')).toEqual([]);
  });

  it('refuses a leave from a çelınc that is over, and tells nobody', async () => {
    harness = await makeApp({ now: '2026-01-05T09:00:00.000Z' });
    const { app } = harness;
    const ali = await registerUser(app, 'ali', { displayName: 'Ali' });
    const umut = await registerUser(app, 'umut', { displayName: 'Umut' });
    for (const status of ['finished', 'cancelled']) {
      const id = seedChallenge(app, {
        creatorId: ali.me.id,
        accepted: [ali.me.id, umut.me.id],
        startsAt: '2026-01-01T09:00:00.000Z',
        endsAt: '2026-01-04T09:00:00.000Z',
        status,
      });
      const left = await answer(harness, umut, id, 'leave');
      expect(left.statusCode).toBe(400);
      expect(left.json().error.code).toBe('challenge_closed');
    }
    expect(titles(harness, ali, 'challenge_left')).toEqual([]);
  });

  it('waits while an invitee could still make it two, and cancels when they say no too', async () => {
    harness = await makeApp({ now: '2026-01-05T09:00:00.000Z' });
    const { app, db } = harness;
    const mustafa = await registerUser(app, 'mustafa', { displayName: 'Mustafa', vulgarityMax: 1 });
    const ali = await registerUser(app, 'ali', { displayName: 'Ali' });
    const veli = await registerUser(app, 'veli', { displayName: 'Veli' });
    const id = await startNow(harness, mustafa, [ali, veli]);
    await answer(harness, ali, id, 'accept');

    // Veli has not answered: Mustafa and Veli can still race
    expect((await answer(harness, ali, id, 'leave')).json<ChallengeDetail>().challenge.status).toBe('active');
    expect(titles(harness, mustafa, 'challenge_left')).toEqual(['Ali çelınctan ayrıldı']);
    // the invitee was never in the race, so he hears nothing about it
    expect(titles(harness, veli, 'challenge_left')).toEqual([]);

    harness.advance(HOUR);
    expect((await answer(harness, veli, id, 'decline')).json<ChallengeDetail>().challenge.status).toBe('cancelled');
    expect(titles(harness, mustafa, 'challenge_declined')).toEqual(['Veli daveti reddetti']);
    expect(listByType(db, mustafa.me.id, 'challenge_cancelled').map((row) => row.body)).toEqual([
      'Adım Yarışı iptal edildi, rakibin kalmadı.',
    ]);
    expect(titles(harness, ali, 'challenge_cancelled')).toEqual([]);
    expect(titles(harness, veli, 'challenge_cancelled')).toEqual([]);
  });

  it('says nothing across a block, but still cancels', async () => {
    harness = await makeApp({ now: '2026-01-05T09:00:00.000Z' });
    const { app, db } = harness;
    const mustafa = await registerUser(app, 'mustafa', { displayName: 'Mustafa' });
    const ali = await registerUser(app, 'ali', { displayName: 'Ali' });
    const veli = await registerUser(app, 'veli', { displayName: 'Veli' });
    const cem = await registerUser(app, 'cem', { displayName: 'Cem' });
    const group = await startNow(harness, mustafa, [ali, veli]);
    await answer(harness, ali, group, 'accept');
    await answer(harness, veli, group, 'accept');
    const duel = await startNow(harness, mustafa, [cem]);

    await authed(app, mustafa.token)({ method: 'POST', url: `/users/${ali.me.id}/block` });
    await authed(app, cem.token)({ method: 'POST', url: `/users/${mustafa.me.id}/block` });

    await answer(harness, ali, group, 'leave');
    expect(titles(harness, mustafa, 'challenge_left')).toEqual([]);
    expect(titles(harness, veli, 'challenge_left')).toEqual(['Ali bıraktı kaçtı']);

    await answer(harness, cem, duel, 'decline');
    expect(titles(harness, mustafa, 'challenge_declined')).toEqual([]);
    // the çelınc is news about the çelınc, not a word from Cem
    expect(getChallengeRow(db, duel)?.status).toBe('cancelled');
    expect(titles(harness, mustafa, 'challenge_cancelled')).toEqual(['Çelınc iptal oldu']);
  });

  it('cancels a head-to-head çelınc when the rival deletes the account, without a "havlu attı"', async () => {
    harness = await makeApp({ now: '2026-01-05T09:00:00.000Z' });
    const { app, db } = harness;
    const mustafa = await registerUser(app, 'mustafa', { displayName: 'Mustafa' });
    const ali = await registerUser(app, 'ali', { displayName: 'Ali' });
    const id = await startNow(harness, mustafa, [ali]);
    await answer(harness, ali, id, 'accept');

    expect((await authed(app, ali.token)({ method: 'DELETE', url: '/me' })).statusCode).toBe(200);
    expect(getChallengeRow(db, id)?.status).toBe('cancelled');
    expect(JSON.parse(listByType(db, mustafa.me.id, 'challenge_cancelled')[0]!.data)).toEqual({
      challengeId: id,
      reason: 'everyone_left',
    });
    expect(titles(harness, mustafa, 'challenge_left')).toEqual([]);
  });

  it('leaves a çelınc past its end to the scheduler, and a late no tells nobody', async () => {
    harness = await makeApp({ now: '2026-01-05T09:00:00.000Z' });
    const { app, db } = harness;
    const mustafa = await registerUser(app, 'mustafa', { displayName: 'Mustafa' });
    const ali = await registerUser(app, 'ali', { displayName: 'Ali' });
    const id = await startNow(harness, mustafa, [ali]);

    // a step çelınc waits an hour for the phones after its end
    harness.advance(7 * 24 * HOUR + 10 * 60_000);
    expect((await answer(harness, ali, id, 'decline')).json<ChallengeDetail>().challenge.status).toBe('active');
    expect(titles(harness, mustafa, 'challenge_declined')).toEqual([]);

    harness.advance(HOUR);
    runSchedulerOnce(db, app.now());
    expect(getChallengeRow(db, id)?.status).toBe('cancelled');
    expect(JSON.parse(listByType(db, mustafa.me.id, 'challenge_cancelled')[0]!.data)).toMatchObject({
      reason: 'not_enough_players',
    });
  });
});

describe('push queue', () => {
  const MINUTE = 60_000;

  // Nothing here asks Expo for receipts over the network; a test about them says what they hold.
  let receipts: MockInstance<Expo['getPushNotificationReceiptsAsync']>;
  beforeEach(() => {
    receipts = vi
      .spyOn(Expo.prototype, 'getPushNotificationReceiptsAsync')
      .mockRejectedValue(new Error('receipts are stubbed in these tests'));
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** A row waiting for the push queue, written `agoMs` before the clock's now. */
  function queue(h: TestApp, userId: string, agoMs = 0, readAt: string | null = null): string {
    const id = newId();
    h.db
      .prepare(
        "INSERT INTO notifications (id, user_id, type, title, body, data, read_at, created_at, pushed_at, push_error) VALUES (?, ?, 'poke', 'Dürt', 'Kalk', '{}', ?, ?, NULL, NULL)",
      )
      .run(id, userId, readAt, nowIso(new Date(h.now().getTime() - agoMs)));
    return id;
  }

  function pushErrorOf(h: TestApp, id: string): string | null {
    return (h.db.prepare('SELECT push_error FROM notifications WHERE id = ?').get(id) as { push_error: string | null })
      .push_error;
  }

  // A token that is not an Expo one fails every row it is handed without going
  // to the network, so `failed` counts exactly the rows a flush picked.
  const registerToken = (h: TestApp, user: RegisteredUser) =>
    authed(h.app, user.token)({
      method: 'POST',
      url: '/me/push-token',
      payload: { token: 'not-an-expo-token', platform: 'android' },
    });

  it('marks unusable tokens instead of throwing', async () => {
    harness = await makeApp();
    const { app, db, config } = harness;
    const ali = await registerUser(app, 'ali', { pushToken: 'not-an-expo-token' });
    const veli = await registerUser(app, 'veli'); // no token at all

    queue(harness, ali.me.id);
    queue(harness, veli.me.id);

    const sender = createPushSender(config);
    await expect(sender.flush(db, app.now())).resolves.toEqual({ sent: 0, failed: 1 });

    const errors = db.prepare('SELECT push_error FROM notifications WHERE push_error IS NOT NULL').all() as {
      push_error: string;
    }[];
    expect(errors).toEqual([{ push_error: 'invalid_token' }]);

    // nothing left to do on the second pass
    await expect(sender.flush(db, app.now())).resolves.toEqual({ sent: 0, failed: 0 });
  });

  it('never pushes what was written before the phone registered its token', async () => {
    harness = await makeApp();
    const { app, db, config } = harness;
    const ali = await registerUser(app, 'ali');

    // a month without Firebase, and a poke from a minute ago the phone showed itself
    const old: string[] = [];
    for (let i = 0; i < 250; i++) old.push(queue(harness, ali.me.id, 30 * 24 * 60 * MINUTE - i * MINUTE));
    const recent = queue(harness, ali.me.id, MINUTE);

    expect((await registerToken(harness, ali)).statusCode).toBe(200);
    const sender = createPushSender(config);
    await expect(sender.flush(db, app.now())).resolves.toEqual({ sent: 0, failed: 0 });
    expect(pushErrorOf(harness, recent)).toBe('before_token');
    expect(pushErrorOf(harness, old[0]!)).toBe('before_token');
    // still in the inbox, still unread
    const unread = db
      .prepare('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL')
      .get(ali.me.id) as { n: number };
    expect(unread.n).toBe(251);
  });

  it('pushes an unread row written after the token, and not a read one', async () => {
    harness = await makeApp();
    const { app, db, config } = harness;
    const ali = await registerUser(app, 'ali');
    expect((await registerToken(harness, ali)).statusCode).toBe(200);

    harness.advance(MINUTE);
    const unread = queue(harness, ali.me.id);
    const read = queue(harness, ali.me.id, 0, nowIso(app.now()));

    const sender = createPushSender(config);
    await expect(sender.flush(db, app.now())).resolves.toEqual({ sent: 0, failed: 1 });
    expect(pushErrorOf(harness, unread)).toBe('invalid_token');
    expect(pushErrorOf(harness, read)).toBeNull();

    // within the hour the read row is only passed over, then it expires
    harness.advance(61 * MINUTE);
    await expect(sender.flush(db, app.now())).resolves.toEqual({ sent: 0, failed: 0 });
    expect(pushErrorOf(harness, read)).toBe('expired');
  });

  it("does not hold a fresh row back behind another account's old ones", async () => {
    harness = await makeApp();
    const { app, db, config } = harness;
    const ali = await registerUser(app, 'ali', { pushToken: 'not-an-expo-token' });
    const veli = await registerUser(app, 'veli', { pushToken: 'not-an-expo-token-2' });

    // the server was off with ali's 300 rows still waiting
    for (let i = 0; i < 300; i++) queue(harness, ali.me.id, 2 * 60 * MINUTE);
    const fresh = queue(harness, veli.me.id);

    const sender = createPushSender(config);
    await expect(sender.flush(db, app.now())).resolves.toEqual({ sent: 0, failed: 1 });
    expect(pushErrorOf(harness, fresh)).toBe('invalid_token');
    const expired = db
      .prepare("SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND push_error = 'expired'")
      .get(ali.me.id) as { n: number };
    expect(expired.n).toBe(300);
  });

  it('sends a row once while the disk takes no write, however many passes it waits', async () => {
    harness = await makeApp();
    const { app, db, config } = harness;
    const ali = await registerUser(app, 'ali', { pushToken: 'ExponentPushToken[ali]' });
    harness.advance(MINUTE);
    const laf = queue(harness, ali.me.id);
    const send = vi
      .spyOn(Expo.prototype, 'sendPushNotificationsAsync')
      .mockImplementation(async (messages) => messages.map(() => ({ status: 'ok' as const, id: 'ticket' })));
    // marking a row pushed fails the way SQLite's writes do on a full disk:
    // stubbed, never a real disk filled
    type Run = (this: { source: string }, ...args: unknown[]) => unknown;
    const proto = Object.getPrototypeOf(db.prepare('SELECT 1')) as { run: Run };
    const run = proto.run;
    let full = true;
    const writes = vi.spyOn(proto, 'run').mockImplementation(function (this: { source: string }, ...args: unknown[]) {
      if (full && /pushed_at\s*=\s*\?/.test(this.source)) {
        throw Object.assign(new Error('database or disk is full'), { code: 'SQLITE_FULL' });
      }
      return run.apply(this, args);
    });
    try {
      const sender = createPushSender(config);
      for (let i = 0; i < 5; i += 1) {
        harness.advance(30_000);
        await sender.flush(db, app.now()).catch(() => undefined);
      }
      // nothing went out that could go out again
      expect(send).not.toHaveBeenCalled();

      full = false;
      await expect(sender.flush(db, app.now())).resolves.toEqual({ sent: 1, failed: 0 });
      await expect(sender.flush(db, app.now())).resolves.toEqual({ sent: 0, failed: 0 });
      expect(send).toHaveBeenCalledTimes(1);
      expect(db.prepare('SELECT pushed_at IS NOT NULL AS pushed FROM notifications WHERE id = ?').get(laf)).toEqual({ pushed: 1 });
    } finally {
      writes.mockRestore();
      send.mockRestore();
    }
  });

  it('gives a row whose ticket failed back as not pushed, with the reason', async () => {
    harness = await makeApp();
    const { app, db, config } = harness;
    const ali = await registerUser(app, 'ali', { pushToken: 'ExponentPushToken[ali]' });
    harness.advance(MINUTE);
    const laf = queue(harness, ali.me.id);
    const send = vi.spyOn(Expo.prototype, 'sendPushNotificationsAsync').mockImplementation(async (messages) =>
      messages.map(() => ({ status: 'error' as const, message: 'gone', details: { error: 'DeviceNotRegistered' as const } })),
    );
    try {
      await expect(createPushSender(config).flush(db, app.now())).resolves.toEqual({ sent: 0, failed: 1 });
      expect(db.prepare('SELECT pushed_at, push_error FROM notifications WHERE id = ?').get(laf)).toEqual({
        pushed_at: null,
        push_error: 'DeviceNotRegistered',
      });
      expect(db.prepare('SELECT push_token FROM users WHERE id = ?').get(ali.me.id)).toEqual({ push_token: null });
    } finally {
      send.mockRestore();
    }
  });

  /** How many queued rows are in each state: pushed or not, and why not. */
  function queueStates(h: TestApp) {
    return h.db
      .prepare(
        "SELECT pushed_at IS NOT NULL AS pushed, push_error, COUNT(*) AS n FROM notifications WHERE type = 'poke' GROUP BY 1, 2 ORDER BY 3",
      )
      .all();
  }

  it('gives up on a send Expo never answers, and leaves the next chunk to the next pass', async () => {
    harness = await makeApp();
    const { app, db, config } = harness;
    const ali = await registerUser(app, 'ali', { pushToken: 'ExponentPushToken[ali]' });
    harness.advance(MINUTE);
    // two requests: Expo takes a hundred messages at a time
    for (let i = 0; i < 101; i += 1) queue(harness, ali.me.id);
    const send = vi
      .spyOn(Expo.prototype, 'sendPushNotificationsAsync')
      .mockImplementationOnce(() => new Promise<ExpoPushTicket[]>(() => {}))
      .mockImplementation(async (messages) => messages.map(() => ({ status: 'ok' as const, id: 'ticket' })));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const sender = createPushSender(config);
      let settled = false;
      const flushing = sender.flush(db, app.now()).finally(() => {
        settled = true;
      });
      await vi.advanceTimersByTimeAsync(PUSH_SEND_TIMEOUT_MS - 1);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await expect(flushing).resolves.toEqual({ sent: 0, failed: 100 });
      expect(send).toHaveBeenCalledTimes(1);
      // the hundred Expo may or may not have rung are not pushed and never go again
      expect(queueStates(harness)).toEqual([
        { pushed: 0, push_error: null, n: 1 },
        { pushed: 0, push_error: 'timeout', n: 100 },
      ]);
      await expect(sender.flush(db, app.now())).resolves.toEqual({ sent: 1, failed: 0 });
      expect(send).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
      send.mockRestore();
    }
  });

  it('sends again after sends that never answered, instead of queueing behind them for good', async () => {
    harness = await makeApp();
    const { app, db, config } = harness;
    const ali = await registerUser(app, 'ali', { pushToken: 'ExponentPushToken[ali]' });
    // under the SDK's send, so its six request slots are in play
    type Request = (url: string, options: unknown) => Promise<unknown>;
    let answering = false;
    const request = vi
      .spyOn(Expo.prototype as unknown as { requestAsync: Request }, 'requestAsync')
      .mockImplementation(() => (answering ? Promise.resolve([{ status: 'ok', id: 'ticket' }]) : new Promise(() => {})));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const sender = createPushSender(config);
      // six lafs a minute apart, and not one answer
      for (let i = 0; i < 6; i += 1) {
        harness.advance(MINUTE);
        queue(harness, ali.me.id);
        const flushing = sender.flush(db, app.now());
        await vi.advanceTimersByTimeAsync(PUSH_SEND_TIMEOUT_MS);
        await expect(flushing).resolves.toEqual({ sent: 0, failed: 1 });
      }
      // Expo answers again, and the seventh goes out
      answering = true;
      harness.advance(MINUTE);
      queue(harness, ali.me.id);
      const flushing = sender.flush(db, app.now());
      await vi.advanceTimersByTimeAsync(PUSH_SEND_TIMEOUT_MS);
      await expect(flushing).resolves.toEqual({ sent: 1, failed: 0 });
      expect(request).toHaveBeenCalledTimes(7);
    } finally {
      vi.useRealTimers();
      request.mockRestore();
    }
  });

  /** The SDK's own send through the client's own agent, to `url` instead of Expo, once; Expo takes the rest. */
  const sendOnceTo = (url: string) => {
    type Request = (url: string, options: unknown) => Promise<ExpoPushTicket[]>;
    return vi
      .spyOn(Expo.prototype, 'sendPushNotificationsAsync')
      .mockImplementationOnce(function (this: Expo, messages) {
        return (this as unknown as { requestAsync: Request }).requestAsync(url, {
          httpMethod: 'post',
          body: messages,
          shouldCompress: () => false,
        });
      })
      .mockImplementation(async (messages) => messages.map(() => ({ status: 'ok' as const, id: 'ticket' })));
  };

  /** Real time, unlike the faked timers: lets the sockets talk. */
  const until = async (done: () => boolean): Promise<void> => {
    while (!done()) await new Promise((resolve) => setImmediate(resolve));
  };

  it("puts a send back whose TLS handshake nobody answers, before the send's deadline gives it up", async () => {
    harness = await makeApp();
    const { app, db, config } = harness;
    const ali = await registerUser(app, 'ali', { pushToken: 'ExponentPushToken[ali]' });
    harness.advance(MINUTE);
    const laf = queue(harness, ali.me.id);
    // takes the connection and never says a word, not even the TLS handshake's
    const heard: Buffer[] = [];
    const peers: net.Socket[] = [];
    const silent = net.createServer((socket) => {
      socket.on('error', () => {});
      socket.on('data', (chunk: Buffer) => heard.push(chunk));
      peers.push(socket);
    });
    await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
    const { port } = silent.address() as net.AddressInfo;
    const send = sendOnceTo(`https://127.0.0.1:${port}/--/api/v2/push/send`);
    // the sender's own times, not a test's: Node holds a socket's idle timeout
    // back once while the request waits on the handshake, which takes it to the
    // send's deadline
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const sender = createPushSender(config);
      const flushing = sender.flush(db, app.now());
      await until(() => heard.length > 0);
      await vi.advanceTimersByTimeAsync(PUSH_SEND_TIMEOUT_MS);
      // nothing went out but the hello of the handshake: the row waits for the next pass
      await expect(flushing).resolves.toEqual({ sent: 0, failed: 0, deferred: 1 });
      expect(Buffer.concat(heard)[0]).toBe(0x16);
      expect(peers).toHaveLength(1);
      expect(db.prepare('SELECT pushed_at, push_error FROM notifications WHERE id = ?').get(laf)).toEqual({
        pushed_at: null,
        push_error: null,
      });
      await expect(sender.flush(db, app.now())).resolves.toEqual({ sent: 1, failed: 0 });
      expect(send).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
      send.mockRestore();
      for (const peer of peers) peer.destroy();
      await new Promise((resolve) => silent.close(resolve));
    }
  });

  it('puts a send back whose address lookup never answers', async () => {
    harness = await makeApp();
    const { app, db, config } = harness;
    const ali = await registerUser(app, 'ali', { pushToken: 'ExponentPushToken[ali]' });
    harness.advance(MINUTE);
    const laf = queue(harness, ali.me.id);
    // a resolver that never gives up: the socket never gets as far as connecting
    const lookup = vi.spyOn(dns, 'lookup').mockImplementation((() => undefined) as unknown as typeof dns.lookup);
    const send = sendOnceTo('https://koydum.invalid/--/api/v2/push/send');
    try {
      const sender = createPushSender(config, { idleTimeoutMs: 100 });
      await expect(sender.flush(db, app.now())).resolves.toEqual({ sent: 0, failed: 0, deferred: 1 });
      expect(lookup).toHaveBeenCalled();
      expect(db.prepare('SELECT pushed_at, push_error FROM notifications WHERE id = ?').get(laf)).toEqual({
        pushed_at: null,
        push_error: null,
      });
      await expect(sender.flush(db, app.now())).resolves.toEqual({ sent: 1, failed: 0 });
      expect(send).toHaveBeenCalledTimes(2);
    } finally {
      lookup.mockRestore();
      send.mockRestore();
    }
  });

  it.each(['https', 'http'] as const)(
    'never sends twice after a connection that took the request and then went silent (%s)',
    async (scheme) => {
      harness = await makeApp();
      const { app, db, config } = harness;
      const ali = await registerUser(app, 'ali', { pushToken: 'ExponentPushToken[ali]' });
      harness.advance(MINUTE);
      const laf = queue(harness, ali.me.id);
      // reads the whole request and never answers it; over TLS with a key both
      // ends share, so the handshake is done without a certificate
      const key = randomBytes(32);
      const psk = { ciphers: 'PSK-AES128-GCM-SHA256', maxVersion: 'TLSv1.2' as const };
      let heard = '';
      const peers: net.Socket[] = [];
      const listen = (socket: net.Socket): void => {
        socket.on('error', () => {});
        socket.on('data', (chunk: Buffer) => {
          heard += chunk.toString();
        });
        peers.push(socket);
      };
      const silent =
        scheme === 'https' ? tls.createServer({ ...psk, pskCallback: () => key }, listen) : net.createServer(listen);
      await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
      const { port } = silent.address() as net.AddressInfo;
      const connect = https.Agent.prototype.createConnection;
      const secure = vi
        .spyOn(https.Agent.prototype, 'createConnection')
        .mockImplementation(function (this: https.Agent, options, callback) {
          const shared = { ...psk, pskCallback: () => ({ psk: key, identity: 'koydum' }), checkServerIdentity: () => undefined };
          return connect.call(this, { ...options, ...shared }, callback);
        });
      // Expo's own setting for a server of its own: the client's agent is then a plain one
      const baseUrl = process.env.EXPO_BASE_URL;
      if (scheme === 'http') process.env.EXPO_BASE_URL = `http://127.0.0.1:${port}`;
      const send = sendOnceTo(`${scheme}://127.0.0.1:${port}/--/api/v2/push/send`);
      try {
        const sender = createPushSender(config, { idleTimeoutMs: 100 });
        await expect(sender.flush(db, app.now())).resolves.toEqual({ sent: 0, failed: 1 });
        expect(heard).toContain('POST /--/api/v2/push/send');
        expect(pushErrorOf(harness, laf)).toContain('push_timeout');
        await expect(sender.flush(db, app.now())).resolves.toEqual({ sent: 0, failed: 0 });
        expect(send).toHaveBeenCalledTimes(1);
      } finally {
        if (baseUrl === undefined) delete process.env.EXPO_BASE_URL;
        else process.env.EXPO_BASE_URL = baseUrl;
        send.mockRestore();
        secure.mockRestore();
        for (const peer of peers) peer.destroy();
        await new Promise((resolve) => silent.close(resolve));
      }
    },
  );

  /** What node-fetch rejects with when the request never left the machine. */
  const systemError = (code: string, reason: string) =>
    Object.assign(new Error(`request to https://exp.host/--/api/v2/push/send failed, reason: ${reason}`), {
      name: 'FetchError',
      type: 'system',
      code,
      errno: code,
    });
  /** What the SDK rejects with when Expo answers with an HTTP error. */
  const expoAnswered = (statusCode: number) =>
    Object.assign(new Error(`Expo responded with an error with status code ${statusCode}: `), { statusCode });

  it.each([
    ['no DNS answer', systemError('EAI_AGAIN', 'getaddrinfo EAI_AGAIN exp.host')],
    ['no such host', systemError('ENOTFOUND', 'getaddrinfo ENOTFOUND exp.host')],
    ['nobody listening', systemError('ECONNREFUSED', 'connect ECONNREFUSED 127.0.0.1:443')],
    ['too many requests', expoAnswered(429)],
    ['Expo unavailable', expoAnswered(503)],
  ])('tries a send that never reached Expo again on the next pass (%s)', async (_, error) => {
    harness = await makeApp();
    const { app, db, config } = harness;
    const ali = await registerUser(app, 'ali', { pushToken: 'ExponentPushToken[ali]' });
    harness.advance(MINUTE);
    const laf = queue(harness, ali.me.id);
    const send = vi
      .spyOn(Expo.prototype, 'sendPushNotificationsAsync')
      .mockRejectedValueOnce(error)
      .mockImplementation(async (messages) => messages.map(() => ({ status: 'ok' as const, id: 'ticket' })));
    try {
      const sender = createPushSender(config);
      // waiting again, and not failed: an outage writes no line every 30 s
      await expect(sender.flush(db, app.now())).resolves.toEqual({ sent: 0, failed: 0, deferred: 1 });
      expect(db.prepare('SELECT pushed_at, push_error FROM notifications WHERE id = ?').get(laf)).toEqual({
        pushed_at: null,
        push_error: null,
      });
      harness.advance(30_000);
      await expect(sender.flush(db, app.now())).resolves.toEqual({ sent: 1, failed: 0 });
      await expect(sender.flush(db, app.now())).resolves.toEqual({ sent: 0, failed: 0 });
      expect(send).toHaveBeenCalledTimes(2);
    } finally {
      send.mockRestore();
    }
  });

  it.each([
    ['a connection cut after the request went out', systemError('ECONNRESET', 'socket hang up')],
    ['the gateway giving up on Expo', expoAnswered(502)],
    ['an answer that makes no sense', new Error('Expected Expo to respond with 1 ticket but got 0')],
  ])('never sends twice after a failure Expo may have rung (%s)', async (_, error) => {
    harness = await makeApp();
    const { app, db, config } = harness;
    const ali = await registerUser(app, 'ali', { pushToken: 'ExponentPushToken[ali]' });
    harness.advance(MINUTE);
    const laf = queue(harness, ali.me.id);
    const send = vi
      .spyOn(Expo.prototype, 'sendPushNotificationsAsync')
      .mockRejectedValueOnce(error)
      .mockImplementation(async (messages) => messages.map(() => ({ status: 'ok' as const, id: 'ticket' })));
    try {
      const sender = createPushSender(config);
      await expect(sender.flush(db, app.now())).resolves.toEqual({ sent: 0, failed: 1 });
      expect(pushErrorOf(harness, laf)).toBe(error.message);
      harness.advance(30_000);
      await expect(sender.flush(db, app.now())).resolves.toEqual({ sent: 0, failed: 0 });
      expect(send).toHaveBeenCalledTimes(1);
    } finally {
      send.mockRestore();
    }
  });

  it('gives up on a row Expo cannot be reached for once its hour is over', async () => {
    harness = await makeApp();
    const { app, db, config } = harness;
    const ali = await registerUser(app, 'ali', { pushToken: 'ExponentPushToken[ali]' });
    harness.advance(MINUTE);
    const laf = queue(harness, ali.me.id);
    const send = vi
      .spyOn(Expo.prototype, 'sendPushNotificationsAsync')
      .mockRejectedValue(systemError('ENOTFOUND', 'getaddrinfo ENOTFOUND exp.host'));
    try {
      const sender = createPushSender(config);
      await expect(sender.flush(db, app.now())).resolves.toEqual({ sent: 0, failed: 0, deferred: 1 });
      harness.advance(61 * MINUTE);
      await expect(sender.flush(db, app.now())).resolves.toEqual({ sent: 0, failed: 0 });
      expect(pushErrorOf(harness, laf)).toBe('expired');
      expect(send).toHaveBeenCalledTimes(1);
    } finally {
      send.mockRestore();
    }
  });

  it('keeps a row it cannot put back claimed, so it never goes twice', async () => {
    harness = await makeApp();
    const { app, db, config } = harness;
    const ali = await registerUser(app, 'ali', { pushToken: 'ExponentPushToken[ali]' });
    harness.advance(MINUTE);
    const laf = queue(harness, ali.me.id);
    const send = vi
      .spyOn(Expo.prototype, 'sendPushNotificationsAsync')
      .mockRejectedValueOnce(systemError('EAI_AGAIN', 'getaddrinfo EAI_AGAIN exp.host'))
      .mockImplementation(async (messages) => messages.map(() => ({ status: 'ok' as const, id: 'ticket' })));
    // putting the row back fails the way SQLite's writes do on a full disk:
    // stubbed, never a real disk filled
    type Run = (this: { source: string }, ...args: unknown[]) => unknown;
    const proto = Object.getPrototypeOf(db.prepare('SELECT 1')) as { run: Run };
    const run = proto.run;
    const writes = vi.spyOn(proto, 'run').mockImplementation(function (this: { source: string }, ...args: unknown[]) {
      if (/SET pushed_at = NULL WHERE/.test(this.source)) {
        throw Object.assign(new Error('database or disk is full'), { code: 'SQLITE_FULL' });
      }
      return run.apply(this, args);
    });
    try {
      const sender = createPushSender(config);
      await sender.flush(db, app.now());
      harness.advance(30_000);
      await expect(sender.flush(db, app.now())).resolves.toEqual({ sent: 0, failed: 0 });
      expect(send).toHaveBeenCalledTimes(1);
      expect(db.prepare('SELECT pushed_at IS NOT NULL AS pushed, push_error FROM notifications WHERE id = ?').get(laf)).toEqual({
        pushed: 1,
        push_error: null,
      });
    } finally {
      writes.mockRestore();
      send.mockRestore();
    }
  });

  /** Expo taking every message, each ticket named after its row. */
  const ticketsByRow = () =>
    vi
      .spyOn(Expo.prototype, 'sendPushNotificationsAsync')
      .mockImplementation(async (messages) =>
        messages.map((message) => ({ status: 'ok' as const, id: `bilet-${String(message.data?.notificationId)}` })),
      );

  it('reads the receipts a quarter of an hour on, and gives a push Google refused back as not pushed', async () => {
    harness = await makeApp();
    const { app, db, config } = harness;
    const ali = await registerUser(app, 'ali', { pushToken: 'ExponentPushToken[ali]' });
    harness.advance(MINUTE);
    const laf = queue(harness, ali.me.id);
    const davet = queue(harness, ali.me.id);
    const send = ticketsByRow();
    receipts.mockResolvedValue({
      [`bilet-${laf}`]: {
        status: 'error',
        message: "Unable to retrieve the FCM server key for the recipient's app.",
        details: { error: 'InvalidCredentials' },
      },
      [`bilet-${davet}`]: { status: 'ok' },
    });
    try {
      const sender = createPushSender(config);
      await expect(sender.flush(db, app.now())).resolves.toEqual({ sent: 2, failed: 0 });
      // Expo's advice: not there yet
      harness.advance(RECEIPT_DELAY_MS - MINUTE);
      await expect(sender.flush(db, app.now())).resolves.toEqual({ sent: 0, failed: 0 });
      expect(receipts).not.toHaveBeenCalled();

      harness.advance(MINUTE);
      await expect(sender.flush(db, app.now())).resolves.toEqual({
        sent: 0,
        failed: 0,
        undelivered: { InvalidCredentials: 1 },
      });
      expect(receipts).toHaveBeenCalledTimes(1);
      expect([...receipts.mock.calls[0]![0]].sort()).toEqual([`bilet-${laf}`, `bilet-${davet}`].sort());
      expect(db.prepare('SELECT pushed_at, push_error FROM notifications WHERE id = ?').get(laf)).toEqual({
        pushed_at: null,
        push_error: 'InvalidCredentials',
      });
      expect(db.prepare('SELECT pushed_at IS NOT NULL AS pushed FROM notifications WHERE id = ?').get(davet)).toEqual({ pushed: 1 });
      // the key is the owner's to fix: the phone keeps its token
      expect(db.prepare('SELECT push_token FROM users WHERE id = ?').get(ali.me.id)).toEqual({ push_token: 'ExponentPushToken[ali]' });

      // read once, never asked about again
      harness.advance(RECEIPT_CHECK_EVERY_MS);
      await expect(sender.flush(db, app.now())).resolves.toEqual({ sent: 0, failed: 0 });
      expect(receipts).toHaveBeenCalledTimes(1);
    } finally {
      send.mockRestore();
    }
  });

  it('lets go of the token a receipt says is gone, and not one the phone registered since', async () => {
    harness = await makeApp();
    const { app, db, config } = harness;
    const ali = await registerUser(app, 'ali', { pushToken: 'ExponentPushToken[eski]' });
    const veli = await registerUser(app, 'veli', { pushToken: 'ExponentPushToken[veli]' });
    harness.advance(MINUTE);
    const forAli = queue(harness, ali.me.id);
    const forVeli = queue(harness, veli.me.id);
    const send = ticketsByRow();
    const gone = { status: 'error' as const, message: 'not a registered push token', details: { error: 'DeviceNotRegistered' as const } };
    receipts.mockResolvedValue({ [`bilet-${forAli}`]: gone, [`bilet-${forVeli}`]: gone });
    try {
      const sender = createPushSender(config);
      await expect(sender.flush(db, app.now())).resolves.toEqual({ sent: 2, failed: 0 });
      // ali put KOYDUM back on his phone meanwhile, and it registered its new token
      const registered = await authed(app, ali.token)({
        method: 'POST',
        url: '/me/push-token',
        payload: { token: 'ExponentPushToken[yeni]', platform: 'android' },
      });
      expect(registered.statusCode).toBe(200);

      harness.advance(RECEIPT_DELAY_MS);
      await expect(sender.flush(db, app.now())).resolves.toEqual({
        sent: 0,
        failed: 0,
        undelivered: { DeviceNotRegistered: 2 },
      });
      expect(db.prepare('SELECT push_token FROM users WHERE id = ?').get(ali.me.id)).toEqual({ push_token: 'ExponentPushToken[yeni]' });
      expect(db.prepare('SELECT push_token, push_platform FROM users WHERE id = ?').get(veli.me.id)).toEqual({
        push_token: null,
        push_platform: null,
      });
      expect(pushErrorOf(harness, forVeli)).toBe('DeviceNotRegistered');
    } finally {
      send.mockRestore();
    }
  });

  it('asks again after a failed ask, at most every five minutes, and forgets a ticket after a day', async () => {
    harness = await makeApp();
    const { app, db, config } = harness;
    const ali = await registerUser(app, 'ali', { pushToken: 'ExponentPushToken[ali]' });
    harness.advance(MINUTE);
    const laf = queue(harness, ali.me.id);
    const send = ticketsByRow();
    receipts.mockRejectedValue(systemError('EAI_AGAIN', 'getaddrinfo EAI_AGAIN exp.host'));
    try {
      const sender = createPushSender(config);
      await expect(sender.flush(db, app.now())).resolves.toEqual({ sent: 1, failed: 0 });
      harness.advance(RECEIPT_DELAY_MS);
      await expect(sender.flush(db, app.now())).resolves.toEqual({ sent: 0, failed: 0 });
      expect(receipts).toHaveBeenCalledTimes(1);
      expect(db.prepare('SELECT pushed_at IS NOT NULL AS pushed FROM notifications WHERE id = ?').get(laf)).toEqual({ pushed: 1 });

      // the passes in between do not ask
      harness.advance(RECEIPT_CHECK_EVERY_MS - 30_000);
      await sender.flush(db, app.now());
      expect(receipts).toHaveBeenCalledTimes(1);
      harness.advance(30_000);
      await sender.flush(db, app.now());
      expect(receipts).toHaveBeenCalledTimes(2);

      // a day on, Expo has forgotten it too
      harness.advance(RECEIPT_KEEP_MS);
      await sender.flush(db, app.now());
      expect(receipts).toHaveBeenCalledTimes(2);
    } finally {
      send.mockRestore();
    }
  });

  it('leaves the queue alone when the phone sends the same token again', async () => {
    harness = await makeApp();
    const { app, db, config } = harness;
    const ali = await registerUser(app, 'ali');
    expect((await registerToken(harness, ali)).statusCode).toBe(200);

    harness.advance(MINUTE);
    const waiting = queue(harness, ali.me.id);
    // the app registers again on every start
    expect((await registerToken(harness, ali)).statusCode).toBe(200);
    expect(pushErrorOf(harness, waiting)).toBeNull();

    await expect(createPushSender(config).flush(db, app.now())).resolves.toEqual({ sent: 0, failed: 1 });
  });
});
