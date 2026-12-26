/**
 * Taunts ("KOYDUM MU?") and pokes.
 *
 * The single rule that matters: the RECIPIENT's `vulgarity_max` always wins. A level
 * 3 winner writing to a level 1 friend gets a level 1 template — `resolveTauntForRecipient`
 * both clamps the level and swaps the template for one of the same context that the
 * recipient allows. Custom text is clamped the same way and additionally goes through
 * the shared content filter (`containsBanned`).
 */
import {
  LIMITS,
  clampLevel,
  containsBanned,
  formatScore,
  getTaunt,
  maskSparedSurnames,
  renderTaunt,
  TAUNT_PLACEHOLDER,
  pickTaunt,
  resolveTauntForRecipient,
  tauntContextForMargin,
  tauntsFor,
  winMargin,
  type ChallengeType,
  type ParticipantView,
  type TauntContext,
  type TauntTemplate,
  type TauntVars,
  type VulgarityLevel,
} from '@koydum/shared';
import { newId, nowIso, type ChallengeRow, type Database, type PokeRow, type TauntRow, type UserRow } from '../db/index.js';
import { badRequest, conflict, tooMany } from '../errors.js';
import { notify } from './notifications.js';
import { awardBadges } from './stats.js';
import { computeStandings, typeForChallenge } from './challenges.js';
import { levelOf } from './challengeViews.js';

/**
 * Text that runs into a placeholder ("ana{loser}", "x.{loser}") or out of one
 * ("{winner}lar", "{winner}.ne"): the filter reads the name's word and those
 * letters as one word. An apostrophe is how Turkish hangs a suffix on a name
 * ("{loser}'a") and keeps the two apart.
 */
const GLUED_BEFORE = /[\p{L}\p{N}][^\s\p{L}\p{N}'\u2019]*$/u;
const GLUED_AFTER = /^[^\s\p{L}\p{N}'\u2019]*[\p{L}\p{N}]/u;

/**
 * A custom laf as the filter reads it: every placeholder filled like
 * `renderTaunt` does, the names and the title as they are, only their spared
 * surnames ("Topal", "Kıroğlu") read as a neutral word, or "{loser}'a koydum"
 * would refuse every laf to Veli Topal. Not the word letters are glued to:
 * "{loser}lar" for a Topal is the slur again.
 */
function bodyForCheck(body: string, vars: TauntVars): string {
  return body.replace(TAUNT_PLACEHOLDER, (match, key: keyof TauntVars, offset: number) => {
    const value = vars[key];
    if (key !== 'winner' && key !== 'loser' && key !== 'challenge') return value;
    return maskSparedSurnames(value, {
      keepFirst: GLUED_BEFORE.test(body.slice(0, offset)),
      keepLast: GLUED_AFTER.test(body.slice(offset + match.length)),
    });
  });
}

/**
 * Stable non-cryptographic hash (djb2), so an automatic template pick is the same
 * every time the same pair looks at the same challenge — and reproducible in tests.
 */
export function seedFrom(...parts: string[]): number {
  let hash = 5381;
  for (const part of parts) {
    for (let i = 0; i < part.length; i++) hash = ((hash * 33) ^ part.charCodeAt(i)) >>> 0;
  }
  return hash;
}

function scoreOf(standings: ParticipantView[], userId: string): number {
  return standings.find((p) => p.user.id === userId)?.score ?? 0;
}

/** Placeholder values for `renderTaunt` — real names, real scores, tr-TR numbers. */
export function tauntVars(
  type: ChallengeType,
  challenge: ChallengeRow,
  from: UserRow,
  to: UserRow,
  standings: ParticipantView[],
): TauntVars {
  const fromScore = scoreOf(standings, from.id);
  const toScore = scoreOf(standings, to.id);
  return {
    winner: from.display_name,
    loser: to.display_name,
    metric: type.nameTr,
    winnerScore: formatScore(fromScore),
    loserScore: formatScore(toScore),
    diff: formatScore(Math.abs(fromScore - toScore)),
    unit: type.unitTr,
    challenge: challenge.title,
  };
}

/** Wins in a row over the same player, this one included, that make a taunt a `streak` one. */
const STREAK_TAUNT_MIN = 3;

/**
 * `win_big` / `win_close` / `win`, or `revenge` when the winner got this loser
 * back for the original (`avengedAgainst`) — a repeat winner has nothing to avenge.
 * Otherwise `streak` once the winner has taken `STREAK_TAUNT_MIN` in a row off
 * this loser: a third straight win is a better story than its margin.
 */
export function tauntContextFor(
  type: ChallengeType,
  winnerScore: number,
  loserScore: number,
  revenge = false,
  streak = 0,
): TauntContext {
  if (revenge) return 'revenge';
  if (streak >= STREAK_TAUNT_MIN) return 'streak';
  return tauntContextForMargin(winMargin(type, winnerScore, loserScore));
}

/**
 * How many finished çelınclar in a row `winnerId` has won with `loserId` in the
 * line-up (both accepted), counting back from `challenge` itself. Only an outright
 * win counts: a tie, a loss or a third player taking it breaks the run, because
 * every streak line says "üst üste kazandı" and has to be true when it lands.
 *
 * Counting back from this çelınc rather than from the newest one keeps a taunt
 * sent late about an older win from borrowing wins that came after it.
 */
export function winStreakAgainst(db: Database, challenge: ChallengeRow, winnerId: string, loserId: string): number {
  const rows = db
    .prepare(
      `SELECT c.winner_id, c.is_tie FROM challenges c
         JOIN challenge_participants w ON w.challenge_id = c.id AND w.user_id = @winnerId AND w.status = 'accepted'
         JOIN challenge_participants l ON l.challenge_id = c.id AND l.user_id = @loserId AND l.status = 'accepted'
        WHERE c.status = 'finished' AND (@upTo IS NULL OR c.finalized_at <= @upTo)
        ORDER BY c.id = @id DESC, c.finalized_at DESC, c.created_at DESC`,
    )
    .iterate({ winnerId, loserId, upTo: challenge.finalized_at, id: challenge.id }) as IterableIterator<{
    winner_id: string | null;
    is_tie: number;
  }>;
  let streak = 0;
  for (const row of rows) {
    if (row.is_tie || row.winner_id !== winnerId) break;
    streak += 1;
  }
  return streak;
}

/**
 * Whether `winnerId` winning this rematch pays `loserId` back: both played the
 * original (accepted) and the loser finished AHEAD of the winner there. Every
 * revenge line says "geçen sefer yemişti … hesap kapandı", so it has to be true
 * of this pair: not of a friend brought in later, nor of a group rival the
 * winner already beat last time, nor of one who shared their place.
 *
 * A row from before `final_rank` was written falls back to the original's result:
 * revenge only on its outright winner.
 */
function avengedAgainst(db: Database, challenge: ChallengeRow, winnerId: string, loserId: string): boolean {
  if (!challenge.rematch_of_id) return false;
  const row = db
    .prepare(
      `SELECT o.winner_id, o.is_tie, w.final_rank AS w_rank, l.final_rank AS l_rank FROM challenges o
         JOIN challenge_participants w ON w.challenge_id = o.id AND w.user_id = @winnerId AND w.status = 'accepted'
         JOIN challenge_participants l ON l.challenge_id = o.id AND l.user_id = @loserId AND l.status = 'accepted'
        WHERE o.id = @originalId AND o.status = 'finished'`,
    )
    .get({ winnerId, loserId, originalId: challenge.rematch_of_id }) as
    | { winner_id: string | null; is_tie: number; w_rank: number | null; l_rank: number | null }
    | undefined;
  if (!row) return false;
  if (row.w_rank !== null && row.l_rank !== null) return row.l_rank < row.w_rank;
  return !row.is_tie && row.winner_id === loserId;
}

/** The context of the taunt `winnerId` sends `loserId`: revenge, then a streak, then the margin. */
function contextAgainst(
  db: Database,
  type: ChallengeType,
  challenge: ChallengeRow,
  standings: ParticipantView[],
  winnerId: string,
  loserId: string,
): TauntContext {
  return tauntContextFor(
    type,
    scoreOf(standings, winnerId),
    scoreOf(standings, loserId),
    avengedAgainst(db, challenge, winnerId, loserId),
    winStreakAgainst(db, challenge, winnerId, loserId),
  );
}

/**
 * Per accepted loser, the context the winner's taunt will be written in. The
 * picker shows that pool, so a rematch won back or a third win in a row offers
 * its own lines instead of the plain margin ones.
 */
export function tauntContextsForWinner(
  db: Database,
  challenge: ChallengeRow,
  winnerId: string,
  standings: ParticipantView[],
): Record<string, TauntContext> {
  const type = typeForChallenge(challenge);
  const contexts: Record<string, TauntContext> = {};
  for (const participant of standings) {
    if (participant.status !== 'accepted' || participant.user.id === winnerId) continue;
    contexts[participant.user.id] = contextAgainst(db, type, challenge, standings, winnerId, participant.user.id);
  }
  return contexts;
}

/**
 * Who is talking after the whistle. `win` is the winner's "KOYDUM MU?"; `reply`
 * is a loser's one answer to it; `tie` is one co-leader of a tie at another.
 * The route decides which one applies (social.ts); this file only writes it.
 */
export type TauntMode = 'win' | 'reply' | 'tie';

/** Title of a typed laf: "SANA SAPLADI" is only true coming from the winner. */
function customTitle(mode: TauntMode, level: VulgarityLevel, sender: string): string {
  if (mode === 'reply') {
    if (level === 1) return `${sender} cevap verdi`;
    if (level === 3) return `${sender} lafı geri soktu 🍆`;
    return `${sender} boş durmadı`;
  }
  if (mode === 'tie') {
    if (level === 1) return `${sender} bir mesaj bıraktı`;
    if (level === 3) return `${sender} laf soktu 🍆`;
    return `${sender} laf attı`;
  }
  if (level === 1) return `${sender} bir mesaj bıraktı`;
  if (level === 3) return `${sender} SANA SAPLADI 🍆`;
  return `${sender} laf soktu`;
}

export interface SendTauntInput {
  challenge: ChallengeRow;
  from: UserRow;
  to: UserRow;
  templateId?: string;
  customBody?: string;
  /** `win` when left out */
  mode?: TauntMode;
  now: Date;
}

export interface SendTauntResult {
  taunt: TauntRow;
  template: TauntTemplate | null;
}

/**
 * Writes one taunt, notifies the target and refreshes both users' badges.
 * Caller has already checked that `from` may talk to `to` in this `mode`.
 *
 * One row per (challenge, from, to) in every mode, so a loser's answer is the
 * one row going the other way and nothing more.
 */
export function sendTaunt(db: Database, input: SendTauntInput): SendTauntResult {
  const { challenge, from, to, templateId, customBody, now } = input;
  const mode = input.mode ?? 'win';

  const already = db
    .prepare('SELECT id FROM taunts WHERE challenge_id = ? AND from_user_id = ? AND to_user_id = ?')
    .get(challenge.id, from.id, to.id) as { id: string } | undefined;
  if (already) {
    if (mode === 'reply') throw conflict('already_replied', 'Cevabını verdin, bir tane yeter.');
    throw conflict('already_taunted', mode === 'tie' ? 'Bu kankaya zaten laf attın.' : 'Bu kankaya zaten koydun.');
  }

  const type = typeForChallenge(challenge);
  const standings = computeStandings(db, challenge, now);
  // a reply is written by the loser, but {winner} stays the real winner
  const vars =
    mode === 'reply'
      ? tauntVars(type, challenge, to, from, standings)
      : tauntVars(type, challenge, from, to, standings);
  const recipientMax = levelOf(to);
  const context: TauntContext =
    mode === 'reply' ? 'reply' : mode === 'tie' ? 'tie' : contextAgainst(db, type, challenge, standings, from.id, to.id);
  const seed = seedFrom(challenge.id, from.id, to.id);
  // A reply or a tie only speaks from its own pool: "Ali koydu" in a tie, or the
  // winner's gloat sent back by the loser, would be a lie. The winner's picker
  // keeps its older freedom (an old client may pick a margin line for a revenge).
  const asked = templateId !== undefined ? getTaunt(templateId) : undefined;
  const requestedId = mode === 'win' || asked?.context === context ? templateId : undefined;

  let level: VulgarityLevel;
  let title: string;
  let body: string;
  let template: TauntTemplate | null = null;

  if (customBody !== undefined) {
    if (containsBanned(customBody)) {
      throw badRequest('banned_content', 'Bu laf fazla ağır. Aile, tehdit ve nefret içeren sözler yasak.');
    }
    level = clampLevel(levelOf(from), recipientMax);
    const rendered = renderTaunt({ title: customTitle(mode, level, from.display_name), body: customBody }, vars);
    // The placeholders expand to names and a title people typed, one of them
    // the sender's own; the finished sentence is what the recipient reads, so it
    // is checked with them in it ("Karını" + "{winner} sikerim"), see `bodyForCheck`.
    // The title is the sender's name and a space, then words of ours.
    const checkedTitle = customTitle(mode, level, maskSparedSurnames(from.display_name));
    if (containsBanned(bodyForCheck(customBody, vars)) || containsBanned(checkedTitle)) {
      throw badRequest('banned_content', 'Bu laf fazla ağır. Aile, tehdit ve nefret içeren sözler yasak.');
    }
    title = rendered.title;
    body = rendered.body;
  } else {
    // The line swapped out keeps the level the sender picked it at, as far as
    // the recipient allows: a "Nazik" sender's answer must not land as the
    // harshest line the winner takes.
    template =
      asked && requestedId === undefined
        ? pickTaunt(context, clampLevel(asked.level, recipientMax), seed, type.metricType)
        : resolveTauntForRecipient(requestedId, context, recipientMax, seed, type.metricType);
    level = clampLevel(template.level, recipientMax);
    const rendered = renderTaunt(template, vars);
    title = rendered.title;
    body = rendered.body;
  }

  const iso = nowIso(now);
  const row: TauntRow = {
    id: newId(),
    challenge_id: challenge.id,
    from_user_id: from.id,
    to_user_id: to.id,
    template_id: template?.id ?? null,
    level,
    title,
    body,
    created_at: iso,
  };

  const run = db.transaction(() => {
    db.prepare(
      `INSERT INTO taunts (id, challenge_id, from_user_id, to_user_id, template_id, level, title, body, created_at)
       VALUES (@id, @challenge_id, @from_user_id, @to_user_id, @template_id, @level, @title, @body, @created_at)`,
    ).run(row);
    notify(db, {
      userId: to.id,
      type: 'taunt',
      title,
      body,
      // who said it: the winner, a loser answering or a co-leader of a tie
      data: { challengeId: challenge.id, tauntId: row.id, fromUserId: from.id },
      createdAt: iso,
    });
  });
  run();

  // tauntsSent / tauntsReceived are derived from the taunts table, so recomputing
  // stats here is what "bumps" them — and it hands out loudmouth / thick_skin.
  awardBadges(db, from.id, now);
  awardBadges(db, to.id, now);

  return { taunt: row, template };
}

/**
 * Rendered previews the winner sees in the taunt picker (SPEC 2.2 results).
 * `known` is the standings the caller already has (the results route's summary).
 */
export function tauntPreviewsForWinner(
  db: Database,
  challenge: ChallengeRow,
  winner: UserRow,
  loser: UserRow | undefined,
  now: Date = new Date(),
  known?: ParticipantView[],
): TauntTemplate[] {
  const type = typeForChallenge(challenge);
  if (!loser) return [];
  const standings = known ?? computeStandings(db, challenge, now);
  const vars = tauntVars(type, challenge, winner, loser, standings);
  const context = contextAgainst(db, type, challenge, standings, winner.id, loser.id);
  return tauntsFor(context, 3, type.metricType).map((template) => ({
    ...template,
    ...renderTaunt(template, vars),
  }));
}

// ---------------------------------------------------------------------------
// Pokes
// ---------------------------------------------------------------------------

export interface SendPokeInput {
  challenge: ChallengeRow;
  from: UserRow;
  to: UserRow;
  templateId?: string;
  now: Date;
}

export interface SendPokeResult {
  poke: PokeRow;
  title: string;
  body: string;
  level: VulgarityLevel;
  template: TauntTemplate;
}

/**
 * One poke per (challenge, from, to) per `LIMITS.POKE_COOLDOWN_MS` (2 hours) —
 * otherwise the "dürt" button becomes a notification firehose.
 */
export function sendPoke(db: Database, input: SendPokeInput): SendPokeResult {
  const { challenge, from, to, templateId, now } = input;

  const last = db
    .prepare(
      'SELECT * FROM pokes WHERE challenge_id = ? AND from_user_id = ? AND to_user_id = ? ORDER BY created_at DESC LIMIT 1',
    )
    .get(challenge.id, from.id, to.id) as PokeRow | undefined;
  if (last) {
    // A row from the future (a clock stepped back by NTP, a container restored from a
    // snapshot) would otherwise be reported as "525720 dakika sonra tekrar dene".
    // Negative elapsed time means the cooldown cannot be trusted: treat it as expired,
    // and clamp the remaining minutes to the cooldown itself either way.
    const elapsed = now.getTime() - Date.parse(last.created_at);
    if (Number.isFinite(elapsed) && elapsed >= 0 && elapsed < LIMITS.POKE_COOLDOWN_MS) {
      const remaining = Math.min(LIMITS.POKE_COOLDOWN_MS, LIMITS.POKE_COOLDOWN_MS - elapsed);
      const minutes = Math.max(1, Math.ceil(remaining / 60000));
      throw tooMany('poke_cooldown', `Bu kankayı az önce dürttün. ${minutes} dakika sonra tekrar dene.`);
    }
  }

  const type = typeForChallenge(challenge);
  const standings = computeStandings(db, challenge, now);
  const vars = tauntVars(type, challenge, from, to, standings);
  const recipientMax = levelOf(to);
  // A poke only speaks from the poke pool: a win, revenge or reply line in a
  // race still running would announce a result that has not happened.
  const requestedId = templateId !== undefined && getTaunt(templateId)?.context === 'poke' ? templateId : undefined;
  const template = resolveTauntForRecipient(
    requestedId,
    'poke',
    recipientMax,
    seedFrom(challenge.id, from.id, to.id, last?.id ?? ''),
    type.metricType,
  );
  const level = clampLevel(template.level, recipientMax);
  const { title, body } = renderTaunt(template, vars);

  const iso = nowIso(now);
  const poke: PokeRow = {
    id: newId(),
    challenge_id: challenge.id,
    from_user_id: from.id,
    to_user_id: to.id,
    created_at: iso,
  };

  const run = db.transaction(() => {
    db.prepare(
      'INSERT INTO pokes (id, challenge_id, from_user_id, to_user_id, created_at) VALUES (@id, @challenge_id, @from_user_id, @to_user_id, @created_at)',
    ).run(poke);
    notify(db, {
      userId: to.id,
      type: 'poke',
      title,
      body,
      data: { challengeId: challenge.id, pokeId: poke.id, fromUserId: from.id },
      createdAt: iso,
    });
  });
  run();

  awardBadges(db, from.id, now);

  return { poke, title, body, level, template };
}
