/**
 * Domain types for KOYDUM — shared between the Fastify server and the Expo app.
 *
 * Enumerations are declared as `as const` tuples so that zod schemas (schemas.ts)
 * and UI pickers can iterate them; the union types are derived from the tuples so
 * there is a single source of truth.
 */

// ---------------------------------------------------------------------------
// 1.1 Enums
// ---------------------------------------------------------------------------

export const METRIC_TYPES = [
  'auto_steps',
  'focus_minutes',
  'checkin_deadline',
  'manual_count',
  'manual_lower_is_better',
  'daily_boolean',
] as const;
export type MetricType = (typeof METRIC_TYPES)[number];

export const DIRECTIONS = ['higher', 'lower'] as const;
export type Direction = (typeof DIRECTIONS)[number];

export const VULGARITY_LEVELS = [1, 2, 3] as const;
export type VulgarityLevel = (typeof VULGARITY_LEVELS)[number];

export const CHALLENGE_STATUSES = ['pending', 'active', 'finished', 'cancelled'] as const;
export type ChallengeStatus = (typeof CHALLENGE_STATUSES)[number];

export const PARTICIPANT_STATUSES = ['invited', 'accepted', 'declined', 'left'] as const;
export type ParticipantStatus = (typeof PARTICIPANT_STATUSES)[number];

/**
 * Where an entry's number came from. The three device sources (`pedometer`,
 * `health_connect`, `usage_stats`) are written by the phone's own sensors and
 * counters, never typed; the server treats them as trustworthy and lets them
 * overwrite a typed value for the same day, never the other way round.
 */
export const ENTRY_SOURCES = ['pedometer', 'health_connect', 'manual', 'focus', 'checkin', 'usage_stats'] as const;
export type EntrySource = (typeof ENTRY_SOURCES)[number];

export const ENTRY_STATUSES = ['ok', 'disputed', 'rejected'] as const;
export type EntryStatus = (typeof ENTRY_STATUSES)[number];

export const FRIENDSHIP_STATUSES = ['pending', 'accepted', 'blocked'] as const;
export type FriendshipStatus = (typeof FRIENDSHIP_STATUSES)[number];

export const NOTIFICATION_TYPES = [
  'friend_request',
  'friend_accepted',
  'challenge_invite',
  'challenge_started',
  'challenge_cancelled',
  'challenge_finished',
  'taunt',
  'poke',
  'dispute',
  'entry_rejected',
  'reminder',
  'badge',
  'rematch',
  /** the mid-day "o ne lan, sana fark koymuş" poke the server sends by itself */
  'nudge',
  /** Sunday evening: the week's score, "haftanın kralı" and the step count */
  'recap',
  /**
   * to whoever called the invitee in (the creator, unless a player used "Kanka
   * ekle"): a no ("Ali tırstı, reddetti")
   */
  'challenge_declined',
  /**
   * to the players still in: somebody walked out mid-çelınc ("Ali havlu
   * attı"), or took their yes back before the start ("Ali vazgeçti")
   */
  'challenge_left',
  /**
   * somebody said yes ("Ali kabul etti"): to the creator (and whoever called
   * them in) before the start, to every other player once it runs. An older
   * app shows it with the 🔔 icon.
   */
  'challenge_accepted',
] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

/**
 * `data` of a `recap` notification: the numbers the inbox card draws. The text
 * lines are already written at the reader's level, so the phone never has to
 * know how to phrase "haftanın kralı".
 */
export interface RecapData {
  /** Monday and Sunday of the week, as local day keys of the reader. */
  weekStart: string;
  weekEnd: string;
  wins: number;
  losses: number;
  ties: number;
  steps: number;
  /** çelınclar still running when the recap was written */
  active: number;
  /** "👑 Haftanın kralı ..." and friends, ready to show */
  highlights: string[];
}

/**
 * `reply` is the loser's one answer to the winner's laf, written by the loser to
 * {winner}: the template keeps {winner} the real winner and {loser} the sender.
 */
export const TAUNT_CONTEXTS = ['win', 'win_big', 'win_close', 'tie', 'poke', 'streak', 'revenge', 'reply'] as const;
export type TauntContext = (typeof TAUNT_CONTEXTS)[number];

export const DISPUTE_STATUSES = ['open', 'upheld', 'dismissed'] as const;
export type DisputeStatus = (typeof DISPUTE_STATUSES)[number];

export const PUSH_PLATFORMS = ['ios', 'android', 'web'] as const;
export type PushPlatform = (typeof PUSH_PLATFORMS)[number];

export const CHALLENGE_CATEGORIES = [
  'hareket',
  'ekran',
  'uyku',
  'beslenme',
  'zihin',
  'kotu_aliskanlik',
  'diger',
] as const;
export type ChallengeCategory = (typeof CHALLENGE_CATEGORIES)[number];

// ---------------------------------------------------------------------------
// 1.2 ChallengeType (catalog)
// ---------------------------------------------------------------------------

export interface ChallengeType {
  key: string;
  nameTr: string;
  emoji: string;
  metricType: MetricType;
  unitTr: string;
  direction: Direction;
  descriptionTr: string;
  descriptionPoliteTr: string;
  howMeasuredTr: string;
  defaultDurationDays: number;
  /** "HH:mm" local time — only meaningful for `checkin_deadline`. */
  defaultDeadlineTime?: string;
  /**
   * "HH:mm" local time — `checkin_deadline` only: a check-in before this hour is
   * refused. Without it a "yattım" at 02:00 counts as an on-time bedtime and
   * blocks the real one that evening.
   */
  checkinWindowStart?: string;
  suggestedRewardTr: string;
  antiCheatTr: string;
  proofRequired: boolean;
  category: ChallengeCategory;
  /** Anti-abuse cap for a single manual value. */
  maxPerEntry: number;
  /** Cap for the daily sum. */
  maxPerDay: number;
  /**
   * A count with no fractions (steps, push-ups, pages, minutes): the server
   * refuses 12,43 adım (400 `not_whole`) and the entry form reads "12.430" as
   * twelve thousand. Absent where half a unit means something (0,5 km, bardak).
   */
  wholeNumbers?: true;
  /** lower-is-better only: value assumed for unreported days. */
  missingDayPenalty?: number;
  /**
   * Which phone reading fills this type in without typing, when the platform
   * can give it: `steps` (pedometer / Health Connect, `POST /me/steps`) or
   * `screen_time` (Android usage access, `POST /me/screen-time`). Absent means
   * the number is always entered by hand.
   */
  deviceMetric?: DeviceMetric;
  /**
   * `daily_boolean` only: the question above the two buttons and what each
   * button says, without its ✅/❌. Value 1 (`yesTr`) is the day that counts: the
   * clean day of an abstinence type, the done day of the others. A shared
   * "Yaptım / Yapmadım" read backwards in "Dumansız Günler": somebody who did not
   * smoke pressed "Yapmadım" and lost a day they never broke.
   */
  askTr?: string;
  yesTr?: string;
  noTr?: string;
}

/** The phone readings the server knows how to fan out into challenges. */
export const DEVICE_METRICS = ['steps', 'screen_time'] as const;
export type DeviceMetric = (typeof DEVICE_METRICS)[number];

// ---------------------------------------------------------------------------
// 1.4 Taunts (types only — data + helpers live in taunts.ts)
// ---------------------------------------------------------------------------

export interface TauntTemplate {
  id: string;
  level: VulgarityLevel;
  context: TauntContext;
  title: string;
  body: string;
  /**
   * Only for çelınclar of these metrics. A line about walking ("kalk da iki
   * dolaş", "10 bin adım at") lands wrong on a screen-time or bedtime çelınc, so
   * such templates name the metrics they make sense for. Absent = any çelınc.
   */
  metrics?: readonly MetricType[];
}

/** Placeholder values for `renderTaunt`. Numbers are pre-formatted strings (tr-TR). */
export interface TauntVars {
  winner: string;
  loser: string;
  metric: string;
  winnerScore: string;
  loserScore: string;
  diff: string;
  unit: string;
  challenge: string;
}

// ---------------------------------------------------------------------------
// 1.5 Copy (types only — data lives in copy.ts)
// ---------------------------------------------------------------------------

export const MICROCOPY_KEYS = [
  'home_empty',
  'create_challenge_cta',
  'invite_friends_cta',
  'challenge_pending_you',
  'challenge_active_leading',
  'challenge_active_tie',
  'challenge_active_losing',
  'challenge_finished_won',
  'challenge_finished_lost',
  'shame_screen_title',
  'shame_screen_subtitle',
  'taunt_picker_title',
  'taunt_sent_confirmation',
  'poke_button',
  'rematch_button',
  'add_friend_empty',
  'focus_start',
  'focus_abandoned',
  'focus_done',
  'checkin_late',
  'checkin_ok',
  'proof_needed',
  'dispute_button',
  'profile_record',
  'onboarding_1',
  'onboarding_2',
  'onboarding_3',
  'onboarding_4',
  'notification_daily_reminder',
  'login_title',
  'register_title',
  'settings_vulgarity_label',
  'logout_confirm',
] as const;
export type MicrocopyKey = (typeof MICROCOPY_KEYS)[number];

/** One microcopy entry: the same message at the three vulgarity levels. */
export interface MicrocopyEntry {
  level1: string;
  level2: string;
  level3: string;
}

/**
 * Badges come in ladders, not as one flat wall. A family is a single thing you
 * can get better at, and its rungs unlock one after another: you only ever see
 * what you have earned plus the one rung above it, so the profile shows a
 * climb instead of a grid of grey squares on day one.
 */
export const BADGE_FAMILIES = [
  'koyus',
  'yiyis',
  'adim',
  'odak',
  'erken',
  'itiraz',
  'rovans',
] as const;
export type BadgeFamily = (typeof BADGE_FAMILIES)[number];

/** What each ladder is called on the profile. */
export const BADGE_FAMILY_LABELS_TR: Record<BadgeFamily, string> = {
  koyus: 'Koyuş',
  yiyis: 'Yiyiş',
  adim: 'Adım',
  odak: 'Odak',
  erken: 'Erken kalkma',
  itiraz: 'İtiraz',
  rovans: 'Rövanş',
};

export interface BadgeDef {
  key: string;
  nameTr: string;
  emoji: string;
  /**
   * What a "Nazik" (level 1) reader sees instead, where `nameTr` / `emoji` are
   * level-3 words (the koyuş ladder). Left out, every level reads the same.
   * Read both through `badgeTitle`.
   */
  namePoliteTr?: string;
  emojiPolite?: string;
  descriptionTr: string;
  /** Machine rule, e.g. `wins>=3` (see SPEC 1.5). */
  rule: string;
  /** The ladder this rung belongs to. */
  family: BadgeFamily;
  /** 1-based position on that ladder. */
  tier: number;
}

/** Stat keys that badge rules may reference (SPEC 1.5). */
export interface BadgeStats {
  wins: number;
  losses: number;
  ties: number;
  tauntsSent: number;
  tauntsReceived: number;
  stepsSingleDayMax: number;
  focusTotalMinutes: number;
  checkinsStreakMax: number;
  disputesWon: number;
  challengesPlayed: number;
  pokesSent: number;
  /** Finished rematches won after losing the original, a tie finished behind included (SPEC 1.5, the `rovans_*` ladder). */
  revengeWins: number;
}
export type BadgeStatKey = keyof BadgeStats;

/** Full user stats as returned by the API (SPEC 1.7). */
export interface UserStats extends BadgeStats {
  stepsToday: number;
}

// ---------------------------------------------------------------------------
// 1.7 API response types
// ---------------------------------------------------------------------------

export interface PublicUser {
  id: string;
  username: string;
  displayName: string;
  avatarEmoji: string;
  createdAt: string;
}

export interface Me extends PublicUser {
  vulgarityMax: VulgarityLevel;
  timezone: string;
  reminderHour: number | null;
  /** The mid-day "sana fark koymuş" nudge; taunts, pokes, invites and results cannot be switched off. */
  nudgesEnabled: boolean;
  /** The Sunday evening weekly recap. */
  recapEnabled: boolean;
  inviteCode: string;
  hasPushToken: boolean;
  /**
   * Whether the account's push slot holds this phone's device token, answered
   * only to a GET /me that names it (the `X-Push-Token` header; Ayarlar does).
   * `hasPushToken` says the slot is taken, not by whom: after a move, or with a
   * tablet signed in too, it is another device's, and this phone hears nothing.
   */
  pushTokenIsThisPhone?: boolean;
  stats: UserStats;
  badges: string[];
}

/** `GET /users/:id` — public profile with public stats. */
export interface PublicProfile extends PublicUser {
  stats: Pick<UserStats, 'wins' | 'losses' | 'challengesPlayed'>;
  badges: string[];
}

export interface Challenge {
  id: string;
  creatorId: string;
  typeKey: string;
  metricType: MetricType;
  direction: Direction;
  unit: string;
  title: string;
  startsAt: string;
  endsAt: string;
  status: ChallengeStatus;
  rewardText: string | null;
  penaltyText: string | null;
  /** "HH:mm" local — only for `checkin_deadline`. */
  deadlineTime: string | null;
  dailyTarget: number | null;
  proofRequired: boolean;
  createdAt: string;
  finalizedAt: string | null;
  winnerId: string | null;
  isTie: boolean;
  rematchOfId: string | null;
  /**
   * When the çelınc stops taking players (ISO): the server's own
   * `acceptClosesAt`, from which it refuses an accept or an invite. The app
   * hides "Kabul", "Varım" and "Kanka ekle" by it rather than by a copy of the
   * rule. `null` for dates the server cannot read; an older server leaves it
   * out, and the app falls back to the shared `acceptClosesAt`.
   */
  acceptClosesAt?: string | null;
}

export interface ParticipantView {
  user: PublicUser;
  status: ParticipantStatus;
  score: number;
  days: number;
  rank: number;
  lastEntryAt: string | null;
  isWinner: boolean;
  /**
   * When this player's phone last reported (`POST /me/steps`,
   * `/me/screen-time`), on a running çelınc the phone counts: every sync
   * stamps it, whether or not a number moved. The app flags a rival whose
   * phone went quiet, so an 8-hour-old count does not read like a live one.
   * Null for a player whose phone never reported (they type), and on every
   * other çelınc. Older servers leave it out.
   */
  lastSyncAt?: string | null;
  /**
   * Who called this player in: any player may bring a friend into a running
   * çelınc, and everybody the wizard or a rematch invited was called by the
   * creator. Null for the creator. Older servers leave it out; the creator is
   * the inviter then.
   */
  invitedBy?: string | null;
  /**
   * The zone this player's days and check-in deadlines are counted in (pinned
   * when they said yes), for an accepted player; null for everybody else.
   * Shown to the others when it is not theirs: a rival pinned on Tokyo time
   * beats a 07:00 deadline at 00:30 Istanbul, and that is something to itiraz
   * about only once it can be seen. Older servers leave it out.
   */
  timezone?: string | null;
}

export interface ChallengeSummary {
  challenge: Challenge;
  participants: ParticipantView[];
  me: ParticipantView | null;
  unreadTaunts: number;
  /**
   * The zone the reader's days are counted in on this çelınc: the one pinned
   * when they joined, their profile's for an invite not answered yet. A change
   * of `me.timezone` (a login after travel, "Cihazdan güncelle") does not move
   * it, so the app counts "today" with this one, or it would send a day the
   * server refuses. Null when the reader has no row in it. Older servers leave
   * it out; the app falls back to `me.timezone` then.
   */
  myTimezone?: string | null;
  /**
   * The reader's first and last scored day on this çelınc, in `myTimezone`.
   * On a yes/no or screen-time çelınc a friend in another zone than the
   * creator's would count one day more between `startsAt` and `endsAt` (a
   * sliver the creator's end cut short); the server refuses it, so the rules
   * card's "N gün", the entry form's days and the detail's "Bugün" leave it
   * out too. Null when the reader has no row in it. Older servers leave it
   * out; the app counts every day between start and end then.
   */
  myDays?: { first: string; last: string } | null;
}

export interface Entry {
  id: string;
  challengeId: string;
  userId: string;
  dayKey: string;
  value: number;
  source: EntrySource;
  note: string | null;
  proofUrl: string | null;
  status: EntryStatus;
  createdAt: string;
  /** Set on check-in entries recorded after the deadline. */
  late?: boolean;
}

export interface FeedItem {
  id: string;
  userId: string;
  displayName: string;
  dayKey: string;
  value: number;
  source: EntrySource;
  status: EntryStatus;
  createdAt: string;
  /**
   * When the row last changed. A phone writes one row a day, at its first sync
   * after midnight, and rewrites it as later readings come in (steps only ever
   * up), so on a phone's row this is how fresh the number is, where
   * `createdAt` is just past midnight. An itiraz's turns move it too. Older
   * servers leave it out.
   */
  updatedAt?: string;
  proofUrl: string | null;
  /**
   * What the owner wrote with the entry ("Kütüphanede bitirdim"), for the
   * friends deciding whether to believe it. Older servers leave it out.
   */
  note?: string | null;
  /**
   * Set while a majority disputes this entry: the moment it is thrown out
   * unless its owner adds a photo first. Older servers leave it out.
   */
  answerBy?: string | null;
  /**
   * Set while the entry is disputed but one itiraz is not a majority yet
   * (four players and up): `open` itirazlar of players still in, `needed`
   * the majority that starts the owner's clock. The feed shows "İtiraz 1/5".
   * Older servers leave it out.
   */
  disputeVotes?: { open: number; needed: number } | null;
}

/**
 * Where a page of the feed stops: the `createdAt` and `id` of its last row,
 * the feed's own order. The next page is the rows after it.
 */
export interface FeedCursor {
  before: string;
  beforeId: string;
}

/** `GET /challenges/:id/feed`: newest first; `next` is null on the last page. */
export interface FeedPage {
  items: FeedItem[];
  next: FeedCursor | null;
}

export interface Dispute {
  id: string;
  entryId: string;
  byUserId: string;
  reason: string;
  status: DisputeStatus;
  createdAt: string;
}

export interface Taunt {
  id: string;
  challengeId: string;
  fromUserId: string;
  toUserId: string;
  level: VulgarityLevel;
  title: string;
  body: string;
  createdAt: string;
}

export interface CanTaunt {
  toUserId: string;
  done: boolean;
}

export interface ChallengeDetail extends ChallengeSummary {
  myEntries: Entry[];
  feed: FeedItem[];
  disputes: Dispute[];
  taunts: Taunt[];
  /**
   * Who the reader may still have a word with once the çelınc is finished:
   * the losers for the winner, the other co-leaders for a player sharing first
   * place in a tie, never anybody across a block. `done` = already sent.
   */
  canTaunt: CanTaunt[];
  /**
   * True when `canTaunt` lists a tie's co-leaders too. Older servers leave it
   * out and list nobody for a tie, so the app cannot tell a co-leader behind a
   * block from that and offers every co-leader as before.
   */
  canTauntCoversTie?: boolean;
  canPoke: boolean;
  /**
   * While a çelınc is still running, talking is a privilege: only whoever is
   * ahead gets entries here, and only for the people they are actually ahead
   * of. `done` means that one is still inside the poke cooldown.
   */
  pokeTargets: CanTaunt[];
  /**
   * Until when an itiraz may be filed (ISO), by the server's own rule: the
   * end, plus the phones' hour on a çelınc the phone counts, and that hour
   * starts again when the owner's PC wakes past the end; half an hour after a
   * phone's sync moved a number in it, when that is later. The app hides its
   * itiraz chip by it. `null` for dates the server cannot read; an older server leaves
   * it out, and the app falls back to the end plus `LIMITS.DEVICE_SETTLE_MS`.
   */
  disputesCloseAt?: string | null;
  /**
   * Set when the çelınc has entries older than the `LIMITS.FEED_PAGE` newest
   * in `feed`: where `GET /challenges/:id/feed` goes on from them. The server
   * hands it out because `feed` also carries every disputed row however old,
   * so its last item is not where the newest stop. `null` when `feed` already
   * reaches the first entry; an older server leaves it out.
   */
  feedCursor?: FeedCursor | null;
  /**
   * Only on a çelınc scored by days (check-in, yes/no) that is running or
   * finished: every accepted player's days, for the people × days table of the
   * çelınc screen. `null` on any other type, and on one that has not started
   * or was called off; an older server leaves it out, and the app then works
   * the table out from `feed` while that still reaches the first entry. The
   * list (`GET /challenges`) never carries it.
   */
  dayGrid?: DayGrid | null;
}

/**
 * The days of a çelınc scored by days, player by player. The totals in
 * `participants` say how many days somebody has; this says which. The server
 * builds it from the very days and entries it scores, each player's in the
 * zone they play in (`ParticipantView.timezone`), which the app cannot do for
 * anybody but its reader.
 */
export interface DayGrid {
  /**
   * Every day key an accepted player is scored on, oldest first: the days of
   * all their zones together, so a friend abroad can add one at either end.
   */
  days: string[];
  /** the accepted players, in the order of `participants` */
  rows: DayGridRow[];
}

export interface DayGridRow {
  userId: string;
  /**
   * One character per entry of `DayGrid.days`:
   * `y` the day counts for them (a check-in in time, the answer that scores;
   *     a row friends are disputing still counts);
   * `n` it does not: a late check-in, the other answer (which can still be
   *     changed while the day is open), a day thrown out by itiraz, or a day
   *     that closed with nothing written. A check-in day closes at its
   *     deadline in the player's zone, a yes/no day once it is older than
   *     yesterday there, and every day when the çelınc stops taking entries;
   * `o` still open: nothing written, and the day has not come or can still
   *     be written. A finished çelınc has none;
   * `-` not one of their days: their zone's days leave it out, or it had
   *     closed before they could first write (a late yes, a çelınc that
   *     started late) and they wrote nothing on it.
   * The number of `y` is the player's `score`.
   */
  marks: string;
}

/** `GET /challenges/:id/results` */
export interface ChallengeResults {
  challenge: Challenge;
  standings: ParticipantView[];
  taunts: Taunt[];
  /** Only for the winner: rendered previews (one list per loser is done client side). */
  tauntTemplatesForWinner?: TauntTemplate[];
  /**
   * Only for the winner: per loser id, what their taunt is about — `revenge`,
   * `streak`, or the margin (`win_big` / `win` / `win_close`). The picker offers
   * that pool; an older server leaves it out and the app falls back to the margin.
   */
  tauntContexts?: Record<string, TauntContext>;
  /**
   * Only for an accepted player: the others a rematch opened by the reader would
   * not invite because they said no to the reader and have not taken it back
   * (they ended the friendship, turned the reader's kanka request down, or
   * blocked them and lifted the block since). It is over when they ask the
   * reader to be kanka or accept them. A rematch asks everybody else who
   * played, friend or not; deleted accounts and anybody across a block are
   * left out of it too, but not listed. In the order of `standings`. An older
   * server asked the reader's friends only and lists everybody who is not one.
   */
  rematchLeftOut?: string[];
  /**
   * Only for an accepted player of a check-in çelınc: the players a rematch the
   * reader opened now would still leave out because their zone gets fewer
   * check-in deadlines in it than the reader's (a clock change inside its
   * window). They can open their own. Nobody is in both this and
   * `rematchLeftOut`. An older server leaves it out.
   */
  rematchZoneShort?: string[];
  /**
   * Only for an accepted player: the rematch of this çelınc they are already in,
   * or invited to and can still accept (their own first), so the results screen
   * links to it instead of opening a second one. `null` when there is none; an
   * older server leaves it out.
   */
  rematch?: RematchView | null;
  /**
   * Only for an accepted player: how many a rematch opened by the reader now
   * would invite, the length of `rematchInvitees`. 0 means nobody (the server
   * would answer 400 `no_participants`, or `checkin_days_short` when everybody
   * who could be asked is in `rematchZoneShort`).
   */
  rematchInvitable?: number;
  /**
   * Only for an accepted player: exactly whom a rematch opened by the reader
   * now would invite, in the order of `standings`. The server reads it off
   * the plan its POST acts on, so it also leaves out what the app cannot see
   * (a deleted account, a block). An older server leaves it out, and the app
   * then takes the accepted players that are neither in `rematchLeftOut` nor
   * in `rematchZoneShort`.
   */
  rematchInvitees?: string[];
}

/** A rematch that already exists, as the original's results screen points at it. */
export interface RematchView {
  id: string;
  /** never `cancelled`: a rematch nobody can join does not count */
  status: ChallengeStatus;
  creatorId: string;
  creatorName: string;
  myStatus: 'accepted' | 'invited';
}

export interface Notification {
  id: string;
  type: NotificationType;
  title: string;
  body: string;
  data: Record<string, unknown>;
  readAt: string | null;
  createdAt: string;
  /** Whether the server delivered it via push (see SPEC 3.5). */
  pushed?: boolean;
}

export interface FriendRequestView {
  id: string;
  user: PublicUser;
}

export interface FriendsView {
  friends: PublicUser[];
  incoming: FriendRequestView[];
  outgoing: FriendRequestView[];
}

/** A running çelınc the reader could call a new kanka into. */
export interface InvitableChallenge {
  id: string;
  title: string;
  endsAt: string;
}

/** `POST /friends/:friendshipId/accept` */
export interface FriendAcceptResult {
  status: 'accepted';
  friendshipId: string;
  /** null once the requester's account is gone */
  user: PublicUser | null;
  /**
   * The çelınclar the accepter plays in that could still take the requester,
   * soonest end first: the newcomer is usually who a running group çelınc was
   * waiting for. Older servers leave it out.
   */
  invitable?: InvitableChallenge[];
}

export interface LeaderboardEntry {
  user: PublicUser;
  wins: number;
  losses: number;
  rank: number;
}

export interface AuthResponse {
  token: string;
  me: Me;
}

export interface UnreadCount {
  count: number;
  latestId: string | null;
}

/** Error envelope: `{ error: { code, message } }` (message in Turkish). */
export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    issues?: unknown;
  };
}
