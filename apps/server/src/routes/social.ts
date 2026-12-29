/**
 * The social half of a challenge: poking during the race, taunting after it,
 * asking for a rematch, the results screen and the friends leaderboard.
 *
 *   POST /challenges/:id/poke
 *   POST /challenges/:id/taunt
 *   POST /challenges/:id/rematch
 *   GET  /challenges/:id/results
 *   GET  /leaderboard
 */
import type { FastifyInstance } from 'fastify';
import {
  DEFAULT_TIMEZONE,
  LIMITS,
  PokeBodySchema,
  TauntBodySchema,
  acceptClosesAt,
  addDays,
  dayKeyInTz,
  effectiveDeadline,
  hhmmToMinutes,
  isBeforeOrEqualHHmm,
  isValidTimeZone,
  localInstant,
  localTimeHHmm,
  nextDayStartTime,
  startOfDayInTz,
  type Challenge,
  type ChallengeDetail,
  type ChallengeResults,
  type ChallengeStatus,
  type LeaderboardEntry,
  type PublicUser,
  type RematchView,
  type Taunt,
  type VulgarityLevel,
} from '@koydum/shared';
import { badRequest, conflict, forbidden, notFound, parseBody, type HttpError } from '../errors.js';
import { newId, nowIso, type ChallengeRow, type Database, type ParticipantRow, type UserRow } from '../db/index.js';
import { toPublicUser, toTaunt } from '../serialize.js';
import {
  assertRoomForAnotherChallenge,
  challengeWindow,
  checkinDaysShort,
  computeStandings,
  creatorTimezone,
  dayOverByEnd,
  joinBlock,
  participantTimezone,
  typeForChallenge,
} from '../services/challenges.js';
import { notify } from '../services/notifications.js';
import { toChallenge } from '../serialize.js';
import { computeUserStats } from '../services/stats.js';
import {
  buildSummary,
  getParticipant,
  getUserRow,
  levelOf,
  rematchCopy,
  requireAcceptedMembership,
  requireChallengeRow,
  pokeTargetList,
  requireMembership,
  tauntsForUser,
} from '../services/challengeViews.js';
import { assertNotBlocked, isBlockedBetween, refusedBy } from '../services/friends.js';
import {
  sendPoke,
  sendTaunt,
  tauntContextsForWinner,
  tauntPreviewsForWinner,
  type TauntMode,
} from '../services/taunts.js';

interface IdParams {
  id: string;
}

export interface PokeResponse {
  ok: true;
  poke: { id: string; challengeId: string; fromUserId: string; toUserId: string; createdAt: string };
  title: string;
  body: string;
  level: VulgarityLevel;
}

export interface TauntResponse {
  ok: true;
  taunt: Taunt;
}

/**
 * Accepted participant of this challenge, or a 404 that does not leak membership.
 *
 * A participant who has since deleted their account is still part of the history of
 * a finished challenge (`softDeleteUser` only pulls people out of pending/active
 * ones), so the anonymised row is returned rather than a 404 — otherwise the winner
 * could never taunt a line-up that includes a deleted friend.
 */
function requireTarget(db: Database, challenge: ChallengeRow, userId: string): UserRow {
  const row = db
    .prepare("SELECT * FROM challenge_participants WHERE challenge_id = ? AND user_id = ? AND status = 'accepted'")
    .get(challenge.id, userId) as { user_id: string } | undefined;
  if (!row) throw notFound('participant_not_found', 'Bu kişi çelıncta değil.');
  const user = getUserRow(db, userId);
  if (!user) throw notFound('participant_not_found', 'Bu kişi çelıncta değil.');
  return user;
}

/**
 * What gives the caller (`me`, their row in this finished çelınc) the right to
 * talk to `toUserId` after the whistle, or the 403 that says why not.
 *
 * "KOYDUM MU?" is the winner's. Two smaller rights sit next to it, so the
 * comeback does not move to WhatsApp: a loser may answer the winner, only once
 * the winner's laf has landed and only once (`sendTaunt` keeps it to one row);
 * and in a tie the players sharing first place may have a go at each other.
 * Whoever finished behind a tie has nothing to talk about, and a loser has
 * nobody to answer but the winner. Neither right touches the winner's reminder
 * (`sendTauntFollowups`), which only counts taunts sent BY the winner.
 */
function tauntModeFor(db: Database, challenge: ChallengeRow, me: ParticipantRow, toUserId: string): TauntMode {
  if (challenge.winner_id !== null && challenge.winner_id === me.user_id) return 'win';
  const notWinner = () => forbidden('not_winner', 'Laf sokma hakkı kazananın.');
  if (me.status !== 'accepted') throw notWinner();
  if (challenge.is_tie) {
    if (me.final_rank !== 1) throw notWinner();
    return 'tie';
  }
  if (!challenge.winner_id || toUserId !== challenge.winner_id) throw notWinner();
  const spoke = db
    .prepare('SELECT 1 FROM taunts WHERE challenge_id = ? AND from_user_id = ? AND to_user_id = ?')
    .get(challenge.id, challenge.winner_id, me.user_id);
  if (!spoke) {
    // a block between us is why the winner has not spoken, and never will: say so
    assertNotBlocked(db, me.user_id, toUserId);
    throw forbidden('not_winner', 'Önce o konuşsun, sonra cevap verirsin.');
  }
  return 'reply';
}

/**
 * Who a rematch of `challenge` opened by `meId` invites, and who of the old
 * line-up it leaves out because they said no to `meId`.
 *
 * Everybody who played is asked, the opener's friend or not. It used to be the
 * opener's friends only, the gate of POST /challenges: Ali was kanka with Veli
 * and with Can, who had only met in Ali's çelınc, so Veli's rematch asked Ali
 * alone. Can, who had won it, was left out without a word and could open a
 * second rematch next to Veli's. Having played it together is the reason to be
 * asked again. POST /challenges and "Kanka çağır" still take friends only:
 * there nothing links the two.
 *
 * Three kinds of player are not asked. A deleted account, and anybody with a
 * block between them and the opener, either way: neither is named anywhere,
 * since a block placed on me must not show. And a player who said no to the
 * opener and has not taken it back (`refusedBy`: they ended the friendship,
 * turned the opener's request down, or blocked them, which a lifted block
 * leaves standing). An explicit no is still a no, or ending a friendship would
 * not keep the other one's çelınclar, and their pushes, away. Only these are
 * `refused`, the results screen's "rövanşa çağrılmaz" note; the no is over once
 * that player asks the opener to be kanka or accepts them (`forgetRefusal`).
 * The opener's own no to somebody does not count here: asking is theirs to do.
 */
function rematchLineUp(
  db: Database,
  challenge: ChallengeRow,
  meId: string,
): { invitees: UserRow[]; refused: string[] } {
  const previous = db
    .prepare("SELECT user_id FROM challenge_participants WHERE challenge_id = ? AND status = 'accepted' ORDER BY user_id ASC")
    .all(challenge.id) as { user_id: string }[];

  const invitees: UserRow[] = [];
  const refused: string[] = [];
  for (const row of previous) {
    if (row.user_id === meId) continue;
    const user = db.prepare('SELECT * FROM users WHERE id = ? AND deleted_at IS NULL').get(row.user_id) as
      | UserRow
      | undefined;
    if (!user || isBlockedBetween(db, meId, user.id)) continue;
    if (refusedBy(db, user.id, meId)) {
      refused.push(user.id);
      continue;
    }
    invitees.push(user);
  }
  return { invitees, refused };
}

/**
 * The rematch of `challengeId` that `meId` is already in or invited to, their
 * own first, else the newest somebody else opened.
 *
 * Both players get a big "Rövanş" button, and when both tapped it the same
 * players were invited twice and the group split across two identical
 * çelınclar. With this the second tap leads to the first one instead. A
 * rematch nobody can join does not count: one turned down (and so cancelled),
 * one I declined or walked out of, or one I was never invited to (I said no
 * to its creator, a block, a zone short of its deadlines: `rematchLineUp`,
 * `rematchPlan`). Then I may still open my own. Neither does an
 * invite I can no longer take, the accept route's own refusals: past its
 * `acceptClosesAt` or over (I never played it, so I could not rematch from its
 * result either), or one a block came between since, with its creator, with
 * whoever called me in or with a player already in it (`joinBlock`; opening
 * mine leaves the blocked one out), or a check-in one my profile's zone gives
 * fewer deadlines than its creator's (`checkinDaysShort`: a New York friend
 * asked into an Istanbul erken_yat after 07:00 there has six evenings to
 * seven, and as its creator he has seven). It would only lead to a closed door
 * and keep me from opening mine.
 */
function findRematch(db: Database, challengeId: string, meId: string, now: Date): RematchView | null {
  const myRow = db.prepare('SELECT timezone FROM users WHERE id = ?').get(meId) as { timezone: string | null } | undefined;
  const rows = db
    .prepare(
      `SELECT c.*, u.display_name AS creator_name, p.status AS my_status, p.invited_by AS my_invited_by
         FROM challenges c
         JOIN challenge_participants p ON p.challenge_id = c.id AND p.user_id = ?
         JOIN users u ON u.id = c.creator_id
        WHERE c.rematch_of_id = ? AND c.status <> 'cancelled' AND p.status IN ('accepted', 'invited')
        ORDER BY (c.creator_id = ?) DESC, c.created_at DESC`,
    )
    .all(meId, challengeId, meId) as (ChallengeRow & {
    status: ChallengeStatus;
    creator_name: string;
    my_status: 'accepted' | 'invited';
    my_invited_by: string | null;
  })[];
  const row = rows.find(
    (r) =>
      r.my_status === 'accepted' ||
      ((r.status === 'pending' || r.status === 'active') &&
        now.getTime() < acceptClosesAt(r.starts_at, r.ends_at) &&
        joinBlock(db, r, meId, r.my_invited_by) === null &&
        !checkinDaysShort(r, typeForChallenge(r), creatorTimezone(db, r), participantTimezone(undefined, myRow))),
  );
  if (!row) return null;
  return {
    id: row.id,
    status: row.status,
    creatorId: row.creator_id,
    creatorName: row.creator_name,
    myStatus: row.my_status,
  };
}

/**
 * 400 `checkin_days_short` for a rematch whose every player `rematchPlan` left
 * out. The wizard's "Eksik günle eklenemez" read as if the finished çelınc,
 * where they had all their days, was short, and as if nothing could be done:
 * that player can open it, with their own days the bar. No suffix after the
 * name (`invitedShortError`).
 */
function rematchShortError(first: ShortInvitee): HttpError {
  const name = first.user.display_name;
  const days = first.days === 0 ? 'hiçbir güne denk gelmiyor' : `${first.days} güne denk geliyor`;
  return badRequest(
    'checkin_days_short',
    `Saat farkı yüzünden şimdi açılacak rövanşın check-in saati ${name} için ${days}, sende ${first.creatorDays} gün. Rövanşı ${name} açsın.`,
  );
}

/**
 * When a rematch asked for at `now` starts: in `REMATCH_START_DELAY_MS`, unless
 * it is a check-in çelınc whose deadline is gone by then in the creator's zone.
 * Its first day could not be played (erken_kus asked for at 22:00 started at
 * 22:05, its 07:00 long past) yet counted among the days, so "5 gün" came back
 * as four mornings. It starts the next day when the window opens instead
 * (`nextDayStartTime`), as the wizard's "Yarın" does.
 */
function rematchStartsAt(challenge: ChallengeRow, zone: string, now: Date): Date {
  const soon = new Date(now.getTime() + LIMITS.REMATCH_START_DELAY_MS);
  if (challenge.metric_type !== 'checkin_deadline') return soon;
  const tz = isValidTimeZone(zone) ? zone : DEFAULT_TIMEZONE;
  const type = typeForChallenge(challenge);
  if (isBeforeOrEqualHHmm(localTimeHHmm(soon, tz), effectiveDeadline(type, challenge.deadline_time))) return soon;
  const opens = hhmmToMinutes(nextDayStartTime(type));
  return localInstant(addDays(dayKeyInTz(soon, tz), 1), Math.floor(opens / 60), opens % 60, tz);
}

/**
 * When a rematch starting at `startsAt` ends: as many local days as the
 * original had, ending on the last millisecond of a day in the creator's zone,
 * the way the wizard snaps an end. `startsAt + duration` used to end it at
 * whatever time of day the button was tapped, and a phone reading of that half
 * day after the whistle would carry steps walked after the end.
 *
 * The original's days are counted in the zone its own creator's wizard snapped
 * it in (their pinned zone); a day its end cut in half (an old 24-hour-step
 * çelınc) is not counted, so "7 gün" stays 7. A rematch opened minutes before
 * midnight would be too short to be legal, so it runs to the end of the next
 * day instead.
 */
function rematchEndsAt(challenge: ChallengeRow, originalTz: string, zone: string, startsAt: Date): string {
  const tz = isValidTimeZone(zone) ? zone : DEFAULT_TIMEZONE;
  const days = challengeWindow(challenge, originalTz);
  const last = days.at(-1);
  const complete = last !== undefined && dayOverByEnd(challenge, originalTz, last);
  const dayCount = Math.max(1, days.length - (complete ? 0 : 1));
  const lastKey = addDays(dayKeyInTz(startsAt, tz), dayCount - 1);
  const endOf = (key: string) => startOfDayInTz(addDays(key, 1), tz).getTime() - 1;
  let end = endOf(lastKey);
  if (end - startsAt.getTime() <= LIMITS.MIN_DURATION_MS) end = endOf(addDays(lastKey, 1));
  return new Date(end).toISOString();
}

/**
 * The rematch `me` would open from `challenge` at `now`: when it runs and who
 * it invites. The results screen's list and count (`rematchInvitees`,
 * `rematchInvitable`) and the POST read the same plan, so the button never
 * promises an invite the tap leaves out, nor leaves out one it promised.
 *
 * Its start is `rematchStartsAt`'s, unless that window would give a player in
 * another zone fewer check-in deadlines than the creator (`checkinDaysShort`,
 * as accept checks it): an Istanbul erken_yat asked for at 14:00 ends at 15:59
 * on its last day in New York, six evenings there to seven. Then it starts at
 * the creator's next local midnight, whose whole days give every zone as many
 * deadlines, and Mert is asked into Ali's rematch instead of opening a second
 * one that splits the group. Only a player still short there (a clock change
 * inside the window) is left out (`short`); they can open their own. Somebody
 * `rematchLineUp` already left out is in neither list and moves no start.
 */
function rematchPlan(
  db: Database,
  challenge: ChallengeRow,
  me: UserRow,
  now: Date,
): { startsAt: Date; endsAt: string; invitees: UserRow[]; refused: string[]; short: ShortInvitee[] } {
  const lineUp = rematchLineUp(db, challenge, me.id);
  const type = typeForChallenge(challenge);
  const originalTz = creatorTimezone(db, challenge);
  const myTz = participantTimezone(undefined, me);
  const at = (startsAt: Date) => {
    const endsAt = rematchEndsAt(challenge, originalTz, me.timezone, startsAt);
    const window = { starts_at: startsAt.toISOString(), ends_at: endsAt, deadline_time: challenge.deadline_time };
    const short: ShortInvitee[] = [];
    for (const user of lineUp.invitees) {
      const days = checkinDaysShort(window, type, myTz, participantTimezone(undefined, user));
      if (days) short.push({ user, ...days });
    }
    return { startsAt, endsAt, short };
  };
  let chosen = at(rematchStartsAt(challenge, me.timezone, now));
  if (chosen.short.length > 0) {
    const tz = isValidTimeZone(me.timezone) ? me.timezone : DEFAULT_TIMEZONE;
    const soon = new Date(now.getTime() + LIMITS.REMATCH_START_DELAY_MS);
    const midnight = at(startOfDayInTz(addDays(dayKeyInTz(soon, tz), 1), tz));
    if (midnight.short.length < chosen.short.length) chosen = midnight;
  }
  const left = new Set(chosen.short.map((entry) => entry.user.id));
  return {
    ...chosen,
    invitees: lineUp.invitees.filter((user) => !left.has(user.id)),
    refused: lineUp.refused,
  };
}

/** A player a check-in rematch leaves out: their deadlines in its window next to the creator's. */
interface ShortInvitee {
  user: UserRow;
  days: number;
  creatorDays: number;
}

export default async function socialRoutes(app: FastifyInstance): Promise<void> {
  const { db } = app;

  // -------------------------------------------------------------------------
  // POST /challenges/:id/poke
  // -------------------------------------------------------------------------
  app.post('/challenges/:id/poke', { preHandler: app.authenticate }, async (request, reply): Promise<PokeResponse> => {
    const me = request.user;
    const { id } = request.params as IdParams;
    const body = parseBody(PokeBodySchema, request.body);

    const challenge = requireChallengeRow(db, id);
    requireAcceptedMembership(db, challenge, me.id);
    if (challenge.status !== 'active') throw badRequest('challenge_not_active', 'Sadece devam eden çelıncta dürtebilirsin.');
    // past the end an `active` çelınc only waits for its result
    if (app.now().getTime() >= Date.parse(challenge.ends_at)) {
      throw badRequest('challenge_ended', 'Süre bitti, artık dürtemezsin. Sonuç birazdan.');
    }
    if (body.toUserId === me.id) throw badRequest('self_poke', 'Kendini dürtemezsin.');

    const target = requireTarget(db, challenge, body.toUserId);
    assertNotBlocked(db, me.id, target.id);
    // Talking mid-çelınc is earned: you may only say it to somebody you are
    // actually ahead of. The client hides the button, but the rule lives here.
    const allowed = pokeTargetList(db, challenge, me.id, app.now());
    if (!allowed.some((entry) => entry.toUserId === target.id)) {
      // shown as it is at every level, so in level 1's words ("dürt", as the
      // other refusals here say), not the innuendo's "sok"
      throw forbidden('not_ahead', 'Önde olan konuşur. Önce öne geç, sonra dürt.');
    }
    const result = sendPoke(db, {
      challenge,
      from: me.row,
      to: target,
      templateId: body.templateId,
      now: app.now(),
    });

    void reply.code(201);
    return {
      ok: true,
      poke: {
        id: result.poke.id,
        challengeId: result.poke.challenge_id,
        fromUserId: result.poke.from_user_id,
        toUserId: result.poke.to_user_id,
        createdAt: result.poke.created_at,
      },
      title: result.title,
      body: result.body,
      level: result.level,
    };
  });

  // -------------------------------------------------------------------------
  // POST /challenges/:id/taunt
  // -------------------------------------------------------------------------
  app.post('/challenges/:id/taunt', { preHandler: app.authenticate }, async (request, reply): Promise<TauntResponse> => {
    const me = request.user;
    const { id } = request.params as IdParams;
    const body = parseBody(TauntBodySchema, request.body);

    const challenge = requireChallengeRow(db, id);
    const membership = requireMembership(db, challenge, me.id);

    // a result still waiting (the phones' hour, an itiraz) keeps everybody quiet
    if (challenge.status !== 'finished') {
      throw badRequest('challenge_not_finished', 'Çelınc bitmeden laf sokamazsın.');
    }
    const mode = tauntModeFor(db, challenge, membership, body.toUserId);
    if (body.toUserId === me.id) throw badRequest('self_taunt', 'Kendine koyamazsın.');

    const target = requireTarget(db, challenge, body.toUserId);
    // a tie is between the ones sharing first place, not at whoever finished behind
    if (mode === 'tie' && getParticipant(db, challenge.id, target.id)?.final_rank !== 1) {
      throw forbidden('not_winner', 'Berabere bitti, laf sadece berabere kalanlar arasında.');
    }
    assertNotBlocked(db, me.id, target.id);

    const { taunt } = sendTaunt(db, {
      challenge,
      from: me.row,
      to: target,
      templateId: body.templateId,
      customBody: body.customBody,
      mode,
      now: app.now(),
    });

    void reply.code(201);
    return { ok: true, taunt: toTaunt(taunt) };
  });

  // -------------------------------------------------------------------------
  // POST /challenges/:id/rematch
  // -------------------------------------------------------------------------
  app.post('/challenges/:id/rematch', { preHandler: app.authenticate }, async (request, reply): Promise<Challenge> => {
    const me = request.user;
    const now = app.now();
    const { id } = request.params as IdParams;

    const challenge = requireChallengeRow(db, id);
    requireAcceptedMembership(db, challenge, me.id);
    if (challenge.status !== 'finished') {
      throw badRequest('challenge_not_finished', 'Rövanş sadece biten çelınc için istenir.');
    }

    // One rematch per group: when a rival already opened one I am in or invited
    // to, a second would invite the same players twice. The results screen
    // links to it; this is for a tap that raced the other side's.
    const existing = findRematch(db, challenge.id, me.id, now);
    if (existing && existing.creatorId !== me.id) {
      throw conflict(
        'rematch_exists',
        existing.status === 'finished'
          ? 'Bu çelıncın rövanşı zaten oynandı. Yenisini onun sonucundan aç.'
          : existing.myStatus === 'invited'
            ? `${existing.creatorName} rövanşı zaten açtı, davet sende.`
            : `${existing.creatorName} rövanşı zaten açtı, sen de içindesin.`,
      );
    }

    // A rematch that was turned down (and so cancelled) does not count, nor
    // one I opened and walked out of (findRematch's rule, which the results
    // screen goes by): its "Rövanş" must not dead-end on one I am not in.
    const duplicate = db
      .prepare(
        `SELECT c.id FROM challenges c
           JOIN challenge_participants p ON p.challenge_id = c.id AND p.user_id = ?
          WHERE c.rematch_of_id = ? AND c.creator_id = ? AND c.status <> 'cancelled'
            AND p.status IN ('accepted', 'invited')`,
      )
      .get(me.id, challenge.id, me.id) as { id: string } | undefined;
    if (duplicate) throw conflict('already_rematched', 'Bu çelınc için zaten rövanş açtın.');

    // Same settings, same number of days; only the calendar moves, to a start
    // that gives every player as many check-in deadlines as me (`rematchPlan`).
    const plan = rematchPlan(db, challenge, me.row, now);
    const startsAt = plan.startsAt.toISOString();
    const endsAt = plan.endsAt;
    const createdAt = nowIso(now);
    const rematchId = newId();
    const invitees = plan.invitees;
    if (invitees.length === 0) {
      const first = plan.short[0];
      if (first) throw rematchShortError(first);
      throw badRequest('no_participants', 'Rövanş için davet edilecek kimse kalmadı.');
    }

    const run = db.transaction(() => {
      assertRoomForAnotherChallenge(db, me.id);
      db.prepare(
        `INSERT INTO challenges (id, creator_id, type_key, metric_type, direction, unit, title, starts_at, ends_at,
                                 status, reward_text, penalty_text, deadline_time, daily_target, proof_required,
                                 created_at, finalized_at, winner_id, is_tie, rematch_of_id)
         VALUES (@id, @creator_id, @type_key, @metric_type, @direction, @unit, @title, @starts_at, @ends_at,
                 'pending', @reward_text, @penalty_text, @deadline_time, @daily_target, @proof_required,
                 @created_at, NULL, NULL, 0, @rematch_of_id)`,
      ).run({
        id: rematchId,
        creator_id: me.id,
        type_key: challenge.type_key,
        metric_type: challenge.metric_type,
        direction: challenge.direction,
        unit: challenge.unit,
        title: challenge.title,
        starts_at: startsAt,
        ends_at: endsAt,
        reward_text: challenge.reward_text,
        penalty_text: challenge.penalty_text,
        // a deadline stored before the window check would carry its 0-0 into the rematch
        deadline_time:
          challenge.metric_type === 'checkin_deadline'
            ? effectiveDeadline(typeForChallenge(challenge), challenge.deadline_time)
            : challenge.deadline_time,
        daily_target: challenge.daily_target,
        proof_required: challenge.proof_required,
        created_at: createdAt,
        rematch_of_id: challenge.id,
      });

      const insertParticipant = db.prepare(
        `INSERT INTO challenge_participants (challenge_id, user_id, status, invited_at, joined_at, final_score, final_rank, timezone)
         VALUES (?, ?, ?, ?, ?, NULL, NULL, ?)`,
      );
      insertParticipant.run(rematchId, me.id, 'accepted', createdAt, createdAt, me.row.timezone);

      for (const user of invitees) {
        insertParticipant.run(rematchId, user.id, 'invited', createdAt, null, null);
        // Every invitee played the original (`rematchLineUp`). Behind a shared
        // first place is a loss, as in the Karne; a NULL rank predates final_rank
        // and counts as the tie it always was.
        const rank = getParticipant(db, challenge.id, user.id)?.final_rank ?? 1;
        const role = challenge.winner_id === user.id ? 'won' : challenge.is_tie && rank === 1 ? 'tie' : 'lost';
        const copy = rematchCopy(levelOf(user), me.row.display_name, challenge.title, role);
        notify(db, {
          userId: user.id,
          type: 'rematch',
          title: copy.title,
          body: copy.body,
          data: { challengeId: rematchId, rematchOfId: challenge.id, fromUserId: me.id },
          createdAt,
        });
      }
    });
    run();

    void reply.code(201);
    // SPEC 2.2: the rematch answers with the new Challenge so the caller can
    // navigate straight to it.
    return toChallenge(requireChallengeRow(db, rematchId));
  });

  // -------------------------------------------------------------------------
  // GET /challenges/:id/results
  // -------------------------------------------------------------------------
  app.get('/challenges/:id/results', { preHandler: app.authenticate }, async (request): Promise<ChallengeResults> => {
    const me = request.user;
    const { id } = request.params as IdParams;
    const challenge = requireChallengeRow(db, id);
    requireMembership(db, challenge, me.id);

    const summary = buildSummary(db, challenge, me.id, app.now());
    const results: ChallengeResults = {
      challenge: summary.challenge,
      standings: summary.participants,
      taunts: tauntsForUser(db, challenge.id, me.id),
    };

    if (challenge.status === 'finished' && challenge.winner_id === me.id) {
      // Previews are rendered against the runner-up; the picker re-renders per loser.
      // A loser who deleted their account stays in the history of a finished
      // challenge, so the anonymised row is used ("Silinen kanka") instead of 404ing
      // the whole results screen.
      const runnerUp = summary.participants.find((p) => p.status === 'accepted' && p.user.id !== me.id);
      const loser = runnerUp ? getUserRow(db, runnerUp.user.id) : undefined;
      results.tauntTemplatesForWinner = tauntPreviewsForWinner(db, challenge, me.row, loser, app.now(), summary.participants);
      // each loser's own context: the picker would otherwise only know the margin
      results.tauntContexts = tauntContextsForWinner(db, challenge, me.id, summary.participants);
    }
    if (challenge.status === 'finished' && summary.me?.status === 'accepted') {
      // The plan the POST would act on at this moment, so what the screen draws
      // (who is asked, who is not and why) is what a tap does. Each list in
      // the order of the standings: the plan's own is by user id, random UUIDs.
      const plan = rematchPlan(db, challenge, me.row, app.now());
      const place = new Map(summary.participants.map((p, index) => [p.user.id, index]));
      const inStandingsOrder = (ids: string[]): string[] =>
        [...ids].sort((a, b) => (place.get(a) ?? place.size) - (place.get(b) ?? place.size));
      results.rematchLeftOut = inStandingsOrder(plan.refused);
      results.rematchZoneShort = inStandingsOrder(plan.short.map((entry) => entry.user.id));
      results.rematchInvitees = inStandingsOrder(plan.invitees.map((user) => user.id));
      // nobody to invite: the button would only earn a 400 `no_participants`
      // or `checkin_days_short`
      results.rematchInvitable = results.rematchInvitees.length;
      results.rematch = findRematch(db, challenge.id, me.id, app.now());
    }

    return results;
  });

  // -------------------------------------------------------------------------
  // GET /leaderboard
  // -------------------------------------------------------------------------
  app.get('/leaderboard', { preHandler: app.authenticate }, async (request): Promise<LeaderboardEntry[]> => {
    const me = request.user;
    const now = app.now();

    const friends = db
      .prepare(
        `SELECT u.* FROM users u
           JOIN friendships f ON f.status = 'accepted'
            AND ((f.requester_id = ? AND f.addressee_id = u.id) OR (f.addressee_id = ? AND f.requester_id = u.id))
          WHERE u.deleted_at IS NULL`,
      )
      .all(me.id, me.id) as UserRow[];

    const people: UserRow[] = [me.row, ...friends.filter((u) => u.id !== me.id)];
    const scored = people.map((user) => {
      const stats = computeUserStats(db, user.id, now);
      const publicUser: PublicUser = toPublicUser(user);
      return { user: publicUser, wins: stats.wins, losses: stats.losses };
    });

    // What counts is whether you put it on someone, not how much you talked
    // about it: wins first, then whoever has eaten fewer of them.
    scored.sort((a, b) => {
      if (b.wins !== a.wins) return b.wins - a.wins;
      if (a.losses !== b.losses) return a.losses - b.losses;
      return a.user.displayName.localeCompare(b.user.displayName, 'tr');
    });

    // Competition ranking: equal (wins, losses) share a rank (1, 1, 3).
    const entries: LeaderboardEntry[] = [];
    let rank = 1;
    for (let i = 0; i < scored.length; i++) {
      const current = scored[i];
      const previous = i > 0 ? scored[i - 1] : undefined;
      if (previous && (previous.wins !== current.wins || previous.losses !== current.losses)) rank = i + 1;
      entries.push({ ...current, rank });
    }
    return entries;
  });
}
