/**
 * Schema migrations, embedded as strings so the server works from any cwd
 * (no filesystem reads — SPEC 2).
 *
 * Migrations are applied in array order inside one transaction and recorded in
 * `_migrations`; adding a new entry at the end is the only supported change.
 */

export interface Migration {
  id: string;
  sql: string;
}

const INIT = `
CREATE TABLE IF NOT EXISTS users (
  id            TEXT PRIMARY KEY,
  username      TEXT NOT NULL UNIQUE,
  display_name  TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  avatar_emoji  TEXT NOT NULL DEFAULT '🍆',
  vulgarity_max INTEGER NOT NULL DEFAULT 2,
  timezone      TEXT NOT NULL DEFAULT 'Europe/Istanbul',
  invite_code   TEXT NOT NULL UNIQUE,
  push_token    TEXT,
  push_platform TEXT,
  reminder_hour INTEGER DEFAULT 20,
  created_at    TEXT NOT NULL,
  last_seen_at  TEXT,
  deleted_at    TEXT
);

CREATE TABLE IF NOT EXISTS friendships (
  id           TEXT PRIMARY KEY,
  requester_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  addressee_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status       TEXT NOT NULL DEFAULT 'pending',
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  UNIQUE(requester_id, addressee_id)
);

CREATE TABLE IF NOT EXISTS challenges (
  id             TEXT PRIMARY KEY,
  creator_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type_key       TEXT NOT NULL,
  metric_type    TEXT NOT NULL,
  direction      TEXT NOT NULL,
  unit           TEXT NOT NULL,
  title          TEXT NOT NULL,
  starts_at      TEXT NOT NULL,
  ends_at        TEXT NOT NULL,
  status         TEXT NOT NULL DEFAULT 'pending',
  reward_text    TEXT,
  penalty_text   TEXT,
  deadline_time  TEXT,
  daily_target   REAL,
  proof_required INTEGER NOT NULL DEFAULT 0,
  created_at     TEXT NOT NULL,
  finalized_at   TEXT,
  winner_id      TEXT REFERENCES users(id) ON DELETE SET NULL,
  is_tie         INTEGER NOT NULL DEFAULT 0,
  rematch_of_id  TEXT REFERENCES challenges(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS challenge_participants (
  challenge_id TEXT NOT NULL REFERENCES challenges(id) ON DELETE CASCADE,
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status       TEXT NOT NULL DEFAULT 'invited',
  invited_at   TEXT NOT NULL,
  joined_at    TEXT,
  final_score  REAL,
  final_rank   INTEGER,
  PRIMARY KEY (challenge_id, user_id)
);

-- \`late\` is not in the SPEC table list but the Entry API shape carries it
-- (check-ins recorded after the deadline); storing it keeps the flag stable
-- across restarts instead of re-deriving it from value + source.
CREATE TABLE IF NOT EXISTS entries (
  id           TEXT PRIMARY KEY,
  challenge_id TEXT NOT NULL REFERENCES challenges(id) ON DELETE CASCADE,
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day_key      TEXT NOT NULL,
  value        REAL NOT NULL DEFAULT 0,
  source       TEXT NOT NULL,
  note         TEXT,
  proof_url    TEXT,
  status       TEXT NOT NULL DEFAULT 'ok',
  client_time  TEXT,
  session_id   TEXT,
  late         INTEGER NOT NULL DEFAULT 0,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS steps_daily (
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day_key    TEXT NOT NULL,
  steps      INTEGER NOT NULL DEFAULT 0,
  source     TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, day_key)
);

CREATE TABLE IF NOT EXISTS disputes (
  id         TEXT PRIMARY KEY,
  entry_id   TEXT NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
  by_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reason     TEXT NOT NULL,
  status     TEXT NOT NULL DEFAULT 'open',
  created_at TEXT NOT NULL,
  UNIQUE(entry_id, by_user_id)
);

CREATE TABLE IF NOT EXISTS taunts (
  id           TEXT PRIMARY KEY,
  challenge_id TEXT NOT NULL REFERENCES challenges(id) ON DELETE CASCADE,
  from_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  to_user_id   TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  template_id  TEXT,
  level        INTEGER NOT NULL DEFAULT 1,
  title        TEXT NOT NULL,
  body         TEXT NOT NULL,
  created_at   TEXT NOT NULL,
  UNIQUE(challenge_id, from_user_id, to_user_id)
);

CREATE TABLE IF NOT EXISTS pokes (
  id           TEXT PRIMARY KEY,
  challenge_id TEXT NOT NULL REFERENCES challenges(id) ON DELETE CASCADE,
  from_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  to_user_id   TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS notifications (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type       TEXT NOT NULL,
  title      TEXT NOT NULL,
  body       TEXT NOT NULL,
  data       TEXT NOT NULL DEFAULT '{}',
  read_at    TEXT,
  created_at TEXT NOT NULL,
  pushed_at  TEXT,
  push_error TEXT
);

CREATE TABLE IF NOT EXISTS badges (
  user_id   TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  badge_key TEXT NOT NULL,
  earned_at TEXT NOT NULL,
  PRIMARY KEY (user_id, badge_key)
);

CREATE TABLE IF NOT EXISTS reports (
  id          TEXT PRIMARY KEY,
  reporter_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reported_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reason      TEXT NOT NULL,
  created_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS reminders_sent (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day_key TEXT NOT NULL,
  PRIMARY KEY (user_id, day_key)
);
`;

const INDEXES = `
CREATE INDEX IF NOT EXISTS idx_users_username           ON users(username);
CREATE INDEX IF NOT EXISTS idx_users_invite_code        ON users(invite_code);

CREATE INDEX IF NOT EXISTS idx_friendships_requester    ON friendships(requester_id, status);
CREATE INDEX IF NOT EXISTS idx_friendships_addressee    ON friendships(addressee_id, status);

CREATE INDEX IF NOT EXISTS idx_challenges_status_starts ON challenges(status, starts_at);
CREATE INDEX IF NOT EXISTS idx_challenges_status_ends   ON challenges(status, ends_at);
CREATE INDEX IF NOT EXISTS idx_challenges_creator       ON challenges(creator_id);
CREATE INDEX IF NOT EXISTS idx_challenges_winner        ON challenges(winner_id);
CREATE INDEX IF NOT EXISTS idx_challenges_rematch_of    ON challenges(rematch_of_id);

CREATE INDEX IF NOT EXISTS idx_participants_user        ON challenge_participants(user_id);
CREATE INDEX IF NOT EXISTS idx_participants_user_status ON challenge_participants(user_id, status);

CREATE INDEX IF NOT EXISTS idx_entries_challenge_user_day ON entries(challenge_id, user_id, day_key);
CREATE INDEX IF NOT EXISTS idx_entries_challenge_day       ON entries(challenge_id, day_key);
CREATE INDEX IF NOT EXISTS idx_entries_user                ON entries(user_id, day_key);
CREATE INDEX IF NOT EXISTS idx_entries_challenge_created   ON entries(challenge_id, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_entries_session       ON entries(challenge_id, user_id, session_id) WHERE session_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_steps_daily_user          ON steps_daily(user_id, day_key);

CREATE INDEX IF NOT EXISTS idx_disputes_entry            ON disputes(entry_id);
CREATE INDEX IF NOT EXISTS idx_disputes_by_user          ON disputes(by_user_id, status);

CREATE INDEX IF NOT EXISTS idx_taunts_challenge          ON taunts(challenge_id);
CREATE INDEX IF NOT EXISTS idx_taunts_to_user            ON taunts(to_user_id);
CREATE INDEX IF NOT EXISTS idx_taunts_from_user          ON taunts(from_user_id);

CREATE INDEX IF NOT EXISTS idx_pokes_pair                ON pokes(challenge_id, from_user_id, to_user_id, created_at);

CREATE INDEX IF NOT EXISTS idx_notifications_user_created ON notifications(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_notifications_unread       ON notifications(user_id, read_at);
CREATE INDEX IF NOT EXISTS idx_notifications_push_queue   ON notifications(pushed_at, push_error);

CREATE INDEX IF NOT EXISTS idx_badges_user               ON badges(user_id);
CREATE INDEX IF NOT EXISTS idx_reports_reported          ON reports(reported_id);
`;

/**
 * The timezone a participant's day keys are measured in, frozen when they join.
 *
 * `users.timezone` is editable at any time (PATCH /me), and both the check-in
 * verdict and the day window are read from it — so without this snapshot a player
 * could hop to a zone where the deadline has not passed yet and turn a late
 * check-in into an on-time one. NULL means "not pinned": the code falls back to
 * `users.timezone` for rows written before this migration.
 */
const PARTICIPANT_TIMEZONE = `
ALTER TABLE challenge_participants ADD COLUMN timezone TEXT;
`;

/**
 * Which çelınclar a mid-day nudge has covered, per person per local day. It
 * started as one nudge per çelınc, with the primary key as the rate limit; the
 * cap is now one per person (`sendNudges`), and any row for their day says that
 * day's nudge is gone.
 */
const NUDGES_SENT = `
CREATE TABLE IF NOT EXISTS nudges_sent (
  challenge_id TEXT NOT NULL REFERENCES challenges(id) ON DELETE CASCADE,
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day_key      TEXT NOT NULL,
  PRIMARY KEY (challenge_id, user_id, day_key)
);
`;

/**
 * Daily screen time as the phone reported it, the way `steps_daily` keeps steps:
 * one row per person per local day, overwritten on every sync. The challenge
 * entries are derived from this (`POST /me/screen-time`), so a çelınc that
 * starts tomorrow still finds today's reading here.
 */
const SCREEN_TIME_DAILY = `
CREATE TABLE IF NOT EXISTS screen_time_daily (
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day_key    TEXT NOT NULL,
  minutes    INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, day_key)
);
CREATE INDEX IF NOT EXISTS idx_screen_time_daily_user ON screen_time_daily(user_id, day_key);
`;

/**
 * One weekly recap per person per week. `week_key` is the local Sunday that ends
 * the week, so the primary key is the rate limit; `sent_at` is where the next
 * recap starts counting, so a çelınc that finishes late on Sunday night lands in
 * the following week instead of falling between the two.
 */
const RECAPS_SENT = `
CREATE TABLE IF NOT EXISTS recaps_sent (
  user_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  week_key TEXT NOT NULL,
  sent_at  TEXT NOT NULL,
  PRIMARY KEY (user_id, week_key)
);
`;

/**
 * The reminder a winner gets when a loser is still waiting for their "KOYDUM
 * MU?". The primary key is the claim, per çelınc and stage: stage 1 is the only
 * one today, and the column lets a later, second reminder claim its own slot
 * without another migration.
 */
const TAUNT_FOLLOWUPS = `
CREATE TABLE IF NOT EXISTS taunt_followups (
  challenge_id TEXT NOT NULL REFERENCES challenges(id) ON DELETE CASCADE,
  stage        INTEGER NOT NULL,
  created_at   TEXT NOT NULL,
  PRIMARY KEY (challenge_id, stage)
);
`;

/**
 * What the reader can switch off without muting the app. On Android every
 * notification rides the one "koydum" channel, so the phone's own switch would
 * take the taunts down with the nudges; these two are the server-sent ones
 * nobody asked for. Taunts, pokes, invites and results have no column on purpose.
 */
const NOTIFICATION_PREFS = `
ALTER TABLE users ADD COLUMN nudges_enabled INTEGER NOT NULL DEFAULT 1;
ALTER TABLE users ADD COLUMN recap_enabled  INTEGER NOT NULL DEFAULT 1;
`;

/**
 * When a disputed entry is thrown out unless its owner adds a photo. Set once,
 * when the open itirazlar first make a majority; before, it was derived on
 * every pass from the live player count, so somebody leaving shrank the
 * majority and put an old itiraz's clock hours in the past (the entry went on
 * the next pass, with no warning). NULL: not on the clock. Existing rows start
 * NULL and the scheduler's first pass arms the ones a majority disputes, with
 * a full window from then (`syncDisputeClocks`).
 */
const ENTRY_ANSWER_BY = `
ALTER TABLE entries ADD COLUMN answer_by TEXT;
`;

/**
 * Set on an itiraz that friends won on a typed number and filed again on the
 * phone's reading that took that day's place (`fanOutDeviceDays` restores a
 * rejected typed day). The row is reused (one per person per entry), so this
 * is what keeps the first win in `disputesWon` and the day closed to typing.
 */
const DISPUTE_WON_BEFORE = `
ALTER TABLE disputes ADD COLUMN won_before INTEGER NOT NULL DEFAULT 0;
`;

/**
 * When the owner's answer clock started. `syncDisputeClocks` measures a running
 * clock against the players who were in at its start, and read that start off
 * `answer_by` minus the 12 hours. A window that ran out while the server slept
 * is moved to an hour after it wakes (`resolveDisputes`), and the start read
 * that way would move with it, past a friend who joined in between: the
 * majority would grow by one who cast no vote and the clock would stop without
 * a word. Read only while `answer_by` is set; NULL on a clock from before this.
 */
const ENTRY_ANSWER_FROM = `
ALTER TABLE entries ADD COLUMN answer_from TEXT;
`;

/**
 * Which tokens of a user still work: every token carries the number it was
 * signed with (`ver`), and a password change or an owner reset bumps it, so the
 * phones still signed in with the old password are out. Tokens are otherwise
 * stateless, and a session left on a friend's phone outlived any new password.
 * Existing rows start at 0, which is what a token from before this reads as,
 * so the upgrade itself signs nobody out.
 */
const TOKEN_VERSION = `
ALTER TABLE users ADD COLUMN token_version INTEGER NOT NULL DEFAULT 0;
`;

/**
 * The nudge cap is one per person per local day across all their çelınclar, so
 * the scheduler asks "any row for this person today?" on every pass. The
 * primary key leads with the çelınc and cannot answer that without reading the
 * whole table, which only grows.
 */
const NUDGES_SENT_USER_DAY = `
CREATE INDEX IF NOT EXISTS idx_nudges_sent_user_day ON nudges_sent(user_id, day_key);
`;

/**
 * When this server was not running: the owner's PC asleep, switched off or its
 * window closed (`startScheduler` writes them down from its beats, kept in
 * `server_state`). A check-in a phone parked while nobody could hear it counts
 * at the moment it was tapped if that moment is inside one of these
 * (`validateAndUpsertEntry`); outside them the server was up, and its own clock
 * decides.
 */
const SERVER_PAUSES = `
CREATE TABLE IF NOT EXISTS server_pauses (
  started_at TEXT NOT NULL,
  ended_at   TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS server_state (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`;

/**
 * Who called an invitee in. Any player may bring a friend into a running
 * çelınc (`POST /challenges/:id/invite`), and the newcomer is usually somebody
 * else's kanka than the creator's: their "Reddet" goes to whoever asked, and
 * the home card names that person. NULL means the creator: the wizard's and a
 * rematch's invitees, and every row from before this.
 */
const PARTICIPANT_INVITED_BY = `
ALTER TABLE challenge_participants ADD COLUMN invited_by TEXT;
`;

/**
 * Who said no to whom: `user_id` ended a friendship with `other_id`, turned
 * down their request ("Reddet") or blocked them. A friendship row is deleted
 * on all three, and an invite code from an account under a week old is
 * accepted on the spot (`POST /friends/request`): the people somebody removes
 * or turns down are mostly such new accounts, and the code they came by is
 * still in their link. With a row here that code only asks again. The row goes
 * once `user_id` asks or accepts `other_id` themselves.
 */
const FRIEND_REFUSALS = `
CREATE TABLE IF NOT EXISTS friend_refusals (
  user_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  other_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  at       TEXT NOT NULL,
  PRIMARY KEY (user_id, other_id)
);
`;

/**
 * The beat a server from before 014 never wrote. Without it the first start
 * of the new version finds no last beat, writes down no pause, and a "Geldim"
 * a phone parked while the old one was off for the update is judged at its
 * arrival: a late 0, or refused as not today's after a night. Every signed-in
 * request (the phones' background inbox polls too) leaves `users.last_seen_at`
 * at most a minute behind it (`plugins/auth.ts`), so the newest of these three
 * (all stored as toISOString(), so the strings compare as the instants do) is
 * about when the old server last answered, and no tap after it was heard.
 * A database at 014 or later already holds the key and keeps it (OR IGNORE); a
 * new one, a test's included, has empty tables here, so MAX is NULL and nothing
 * is written. `startScheduler` then writes the pause as after any stop.
 */
const SEED_LAST_BEAT = `
INSERT OR IGNORE INTO server_state (key, value)
SELECT 'last_beat', t FROM (
  SELECT MAX(t) AS t FROM (
    SELECT MAX(last_seen_at) AS t FROM users
    UNION ALL SELECT MAX(updated_at) FROM entries
    UNION ALL SELECT MAX(created_at) FROM notifications
  )
) WHERE t IS NOT NULL;
`;

/**
 * The requests and invites answered before an answer read their row in Gelen
 * (`markAnsweredRead`): the badge an owner's friends already carry counted
 * every one of them, and would have gone on counting them until somebody found
 * "Hepsini okundu yap". Read once here, as the answer would have read them: a
 * kanka isteği that is no longer waiting (accepted, turned down, or gone with a
 * block), a çelınc daveti or rematch whose reader is no longer `invited` in it.
 * An invite still waiting stays unread, and so does one to a çelınc that was
 * called off or ran out unanswered: nobody answered those. `json_valid` first:
 * a row this cannot read must not stop the server from starting.
 */
const READ_ANSWERED_REQUESTS = `
UPDATE notifications SET read_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
 WHERE read_at IS NULL AND (
   (type = 'friend_request'
     AND (CASE WHEN json_valid(data) THEN json_extract(data, '$.friendshipId') END) IS NOT NULL
     AND NOT EXISTS (
       SELECT 1 FROM friendships f
        WHERE f.id = (CASE WHEN json_valid(notifications.data) THEN json_extract(notifications.data, '$.friendshipId') END)
          AND f.status = 'pending'))
   OR (type IN ('challenge_invite', 'rematch')
     AND EXISTS (
       SELECT 1 FROM challenge_participants p
        WHERE p.challenge_id = (CASE WHEN json_valid(notifications.data) THEN json_extract(notifications.data, '$.challengeId') END)
          AND p.user_id = notifications.user_id
          AND p.status <> 'invited'))
 );
`;

/**
 * Whether the server that sent an invite checked the invitee's check-in days
 * against the creator's (`checkinDaysShort`). This one refuses such an invite
 * when it is sent; an older one did not, so every invite into a check-in
 * çelınc still waiting when this version first starts is marked 0. Accepting
 * one that comes up short ends it (POST /challenges/:id/accept), where an
 * invite this server sent stays open: its invitee only moved since, and may
 * move back.
 */
const UNCHECKED_INVITES = `
ALTER TABLE challenge_participants ADD COLUMN days_checked INTEGER NOT NULL DEFAULT 1;
UPDATE challenge_participants SET days_checked = 0
 WHERE status = 'invited'
   AND challenge_id IN (SELECT id FROM challenges WHERE metric_type = 'checkin_deadline' AND status IN ('pending', 'active'));
`;

/**
 * The çelınclar an older server finished. It scored a friend abroad on every
 * day of `challengeWindow` in their own zone and stored those results; this
 * version trims a friend's days to the creator's count (`scoringWindow`) and
 * read those finished çelınclar with the trim, so the screens put "5 gün"
 * next to a stored score of 6. Every one already finished when this version
 * first starts was finished by such a server, and keeps its whole window
 * (`challenges.scored_whole_window` 1). A çelınc still running moves onto the
 * new count, so it is not marked, and one this version finishes was scored
 * with the trim.
 */
const WHOLE_WINDOW_RESULTS = `
ALTER TABLE challenges ADD COLUMN scored_whole_window INTEGER NOT NULL DEFAULT 0;
UPDATE challenges SET scored_whole_window = 1 WHERE status = 'finished';
`;

/**
 * Each player's `days` when the çelınc finished, stored next to `final_score`
 * and `final_rank` (`finalizeChallenge`): with all three, a finished çelınc's
 * standings are read, not scored again on every list poll (`computeStandings`).
 * A row finished before this stays NULL and is scored as before.
 */
const PARTICIPANT_FINAL_DAYS = `
ALTER TABLE challenge_participants ADD COLUMN final_days INTEGER;
`;

/**
 * A player's pokes, counted for `pokesSent` (services/stats.ts) on every GET
 * /me, every entry write and once per kanka in GET /leaderboard. The only
 * other index on pokes leads with the çelınc, so the count read all of it.
 */
const POKES_FROM = `
CREATE INDEX IF NOT EXISTS idx_pokes_from ON pokes(from_user_id);
`;

export const MIGRATIONS: Migration[] = [
  { id: '001_init', sql: INIT },
  { id: '002_indexes', sql: INDEXES },
  { id: '003_participant_timezone', sql: PARTICIPANT_TIMEZONE },
  { id: '004_nudges_sent', sql: NUDGES_SENT },
  { id: '005_screen_time_daily', sql: SCREEN_TIME_DAILY },
  { id: '006_recaps_sent', sql: RECAPS_SENT },
  { id: '007_taunt_followups', sql: TAUNT_FOLLOWUPS },
  { id: '008_notification_prefs', sql: NOTIFICATION_PREFS },
  { id: '009_entry_answer_by', sql: ENTRY_ANSWER_BY },
  { id: '010_dispute_won_before', sql: DISPUTE_WON_BEFORE },
  { id: '011_entry_answer_from', sql: ENTRY_ANSWER_FROM },
  { id: '012_token_version', sql: TOKEN_VERSION },
  { id: '013_nudges_sent_user_day', sql: NUDGES_SENT_USER_DAY },
  { id: '014_server_pauses', sql: SERVER_PAUSES },
  { id: '015_participant_invited_by', sql: PARTICIPANT_INVITED_BY },
  { id: '016_friend_refusals', sql: FRIEND_REFUSALS },
  { id: '017_seed_last_beat', sql: SEED_LAST_BEAT },
  { id: '018_read_answered_requests', sql: READ_ANSWERED_REQUESTS },
  { id: '019_unchecked_invites', sql: UNCHECKED_INVITES },
  { id: '020_whole_window_results', sql: WHOLE_WINDOW_RESULTS },
  { id: '021_participant_final_days', sql: PARTICIPANT_FINAL_DAYS },
  { id: '022_pokes_from', sql: POKES_FROM },
];
