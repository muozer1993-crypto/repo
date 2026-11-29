import { z } from 'zod';
import {
  ENTRY_SOURCES,
  METRIC_TYPES,
  PUSH_PLATFORMS,
  VULGARITY_LEVELS,
  CHALLENGE_STATUSES,
  type ChallengeType,
  type VulgarityLevel,
} from './types';
import { LIMITS } from './scoring';
import { DAY_KEY_REGEX, HHMM_REGEX, DEFAULT_TIMEZONE, isValidDayKey, isValidHHmm, isValidTimeZone } from './time';
import { countGraphemes, foldUsername, hasVisibleChar, singleLine, stripEscapeSequences, stripInvisible } from './text';
import { deadlineFitsWindow, getChallengeType } from './catalog';

export { DAY_KEY_REGEX, HHMM_REGEX };

// ---------------------------------------------------------------------------
// Primitives
// ---------------------------------------------------------------------------

export const USERNAME_REGEX = /^[a-z0-9_]{3,20}$/;

/**
 * Folded (`foldUsername`), then validated — so `" MuStAfA "` is accepted as `mustafa`
 * and "Şeyma" as `seyma`. Register, login and a friend request by username all go
 * through here, so an older app that lowercases "İsmail" with a combining dot left on
 * the i (i + U+0307) logs in again as soon as the server is updated.
 */
export const UsernameSchema = z
  .string()
  .transform(foldUsername)
  .pipe(
    z
      .string()
      .regex(
        USERNAME_REGEX,
        'Kullanıcı adı 3-20 karakter olmalı: harf, rakam ve alt çizgi. Türkçe harfler kendiliğinden çevrilir (ş→s, ı→i).',
      ),
  );

export const PasswordSchema = z
  .string()
  .min(LIMITS.PASSWORD_MIN, `Şifre en az ${LIMITS.PASSWORD_MIN} karakter olmalı`)
  .max(LIMITS.PASSWORD_MAX, `Şifre en fazla ${LIMITS.PASSWORD_MAX} karakter olabilir`);

/**
 * Invisible characters (zero-width space, soft hyphen, BOM, bidi overrides,
 * control characters...) are removed before the emptiness check —
 * `String.prototype.trim` does not touch them, and a name made only of them would
 * render as nothing in standings, feed and taunts. Line breaks become one space:
 * a name sits in one line of a push. A name of Hangul fillers is refused by
 * `hasVisibleChar`. Names already stored are left as they are.
 */
export const DisplayNameSchema = z
  .string()
  .transform((s) => singleLine(stripInvisible(s)))
  .pipe(
    z
      .string()
      .min(1, { message: 'Görünen ad boş olamaz', abort: true })
      .max(LIMITS.DISPLAY_NAME_MAX, `Görünen ad en fazla ${LIMITS.DISPLAY_NAME_MAX} karakter olabilir`)
      .refine(hasVisibleChar, 'Görünen ad boş olamaz'),
  );

/**
 * "1..4 chars" counted as user-perceived characters (grapheme clusters), so one ZWJ
 * family emoji (👨‍👩‍👧, 8 UTF-16 code units) is a single character. The code-unit cap is
 * only an abuse guard.
 */
export const AvatarEmojiSchema = z
  .string()
  .transform((s) => singleLine(stripInvisible(s)))
  .pipe(
    z
      .string()
      .min(1, { message: 'Avatar boş olamaz', abort: true })
      // Explicit UTF-16 length: zod's own max() does not count code units for emoji.
      .refine((s) => s.length <= LIMITS.AVATAR_EMOJI_MAX_UNITS, { message: 'Avatar çok uzun', abort: true })
      .refine(hasVisibleChar, 'Avatar boş olamaz')
      .refine((s) => countGraphemes(s) <= LIMITS.AVATAR_EMOJI_MAX, `Avatar en fazla ${LIMITS.AVATAR_EMOJI_MAX} karakter`),
  );

export const TimezoneSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .refine(isValidTimeZone, 'Geçersiz saat dilimi');

export const VulgarityLevelSchema = z.union([z.literal(1), z.literal(2), z.literal(3)]) as z.ZodType<VulgarityLevel>;
export const MetricTypeSchema = z.enum(METRIC_TYPES);
export const EntrySourceSchema = z.enum(ENTRY_SOURCES);
export const PushPlatformSchema = z.enum(PUSH_PLATFORMS);
export const ChallengeStatusSchema = z.enum(CHALLENGE_STATUSES);

export const DayKeySchema = z
  .string()
  .regex(DAY_KEY_REGEX, { message: 'Gün formatı YYYY-MM-DD olmalı', abort: true })
  .refine(isValidDayKey, 'Geçersiz tarih');

export const HHmmSchema = z.string().regex(HHMM_REGEX, 'Saat formatı HH:mm olmalı');

/** ISO-8601 date-time; offsets accepted, the server normalises to UTC. */
export const IsoDateTimeSchema = z.iso.datetime({ offset: true, message: 'Geçersiz tarih/saat (ISO-8601 bekleniyor)' });

export const IdSchema = z.string().trim().min(1).max(64);

/** Optional free text: trimmed; empty strings become `undefined`. */
function optionalText(max: number) {
  return z
    .string()
    .trim()
    .max(max, `En fazla ${max} karakter`)
    .optional()
    .transform((v) => (v ? v : undefined));
}

/**
 * `z.array(item)` with its length checked before its items. zod runs `.max()` only
 * after parsing every item, and each bad item is an issue of its own: a long list of
 * `{}` kept the server busy for seconds and came back as megabytes of issues.
 * Counted first, a list that is too long is one issue and none of its items is read.
 */
function boundedArray<T extends z.ZodType>(
  item: T,
  bounds: { max: number; maxMessage?: string; min?: number; minMessage?: string },
) {
  const counted = z.array(z.unknown()).max(bounds.max, bounds.maxMessage);
  return (bounds.min === undefined ? counted : counted.min(bounds.min, bounds.minMessage)).pipe(z.array(item));
}

/**
 * Optional text shown in one line (a title, the stakes, a custom laf that becomes a
 * push): invisible characters dropped and line breaks folded into one space, like
 * a name. Empty strings become `undefined`.
 */
function optionalLine(max: number) {
  return z
    .string()
    .transform((s) => singleLine(stripInvisible(s)))
    .pipe(z.string().max(max, `En fazla ${max} karakter`))
    .optional()
    .transform((v) => (v ? v : undefined));
}

// ---------------------------------------------------------------------------
// Auth / me
// ---------------------------------------------------------------------------

export const RegisterBodySchema = z.object({
  username: UsernameSchema,
  password: PasswordSchema,
  displayName: DisplayNameSchema,
  timezone: TimezoneSchema.default(DEFAULT_TIMEZONE),
  /** Chosen during sign-up; the server stores it so the first taunt already respects it. */
  vulgarityMax: VulgarityLevelSchema.optional(),
});
export type RegisterBody = z.infer<typeof RegisterBodySchema>;

export const LoginBodySchema = z.object({
  username: UsernameSchema,
  password: z.string().min(1, 'Şifre boş olamaz').max(LIMITS.PASSWORD_MAX),
});
export type LoginBody = z.infer<typeof LoginBodySchema>;

/**
 * The current password is only checked against the stored hash, so it gets the
 * login rule (an old account may predate today's minimum); the new one has to
 * pass the sign-up rule.
 */
export const ChangePasswordBodySchema = z.object({
  currentPassword: z.string().min(1, 'Mevcut şifre boş olamaz').max(LIMITS.PASSWORD_MAX),
  newPassword: PasswordSchema,
  /**
   * The push token this phone registered, or null when it has none. The
   * account's push token survives the change only when it is this one: any
   * other belongs to a phone the change signs out. Apps from before this field
   * leave it out, and then the token stays as it was.
   */
  pushToken: z.string().trim().min(1).max(512).nullable().optional(),
});
export type ChangePasswordBody = z.infer<typeof ChangePasswordBodySchema>;

/**
 * `POST /auth/prove`: a new address shows it holds the JWT secret before the
 * phone sends it the token (apps/mobile/src/services/serverMove.ts).
 * `claims` is the token's own `header.payload`, which is not secret; the
 * signature never leaves the phone.
 */
export const ProveBodySchema = z.object({
  claims: z
    .string()
    .max(2048)
    .regex(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/, 'Geçersiz istek'),
  nonce: z
    .string()
    .min(16)
    .max(128)
    .regex(/^[A-Za-z0-9_-]+$/, 'Geçersiz istek'),
});
export type ProveBody = z.infer<typeof ProveBodySchema>;

/** The answer: the address it vouches for, and HMAC(signature, nonce + origin) in base64url. */
export interface ProveResponse {
  origin: string;
  proof: string;
}

/** What the proof's HMAC covers; the server and the phone must build it alike. */
export function proveMessage(nonce: string, origin: string): string {
  return `koydum-prove\n${nonce}\n${origin}`;
}

export const UpdateMeBodySchema = z.object({
  displayName: DisplayNameSchema.optional(),
  avatarEmoji: AvatarEmojiSchema.optional(),
  vulgarityMax: VulgarityLevelSchema.optional(),
  timezone: TimezoneSchema.optional(),
  reminderHour: z.number().int().min(0).max(23).nullable().optional(),
  nudgesEnabled: z.boolean().optional(),
  recapEnabled: z.boolean().optional(),
});
export type UpdateMeBody = z.infer<typeof UpdateMeBodySchema>;

export const PushTokenBodySchema = z.object({
  token: z.string().trim().min(1).max(512),
  platform: PushPlatformSchema,
});
export type PushTokenBody = z.infer<typeof PushTokenBodySchema>;

/**
 * Logout's DELETE /me/push-token: the push token this phone registered (null:
 * none), so only that one is cleared and not the one the account's new phone put
 * there. Apps from before this field send no body, and then the token goes
 * whichever phone it belongs to, as it always did.
 */
export const PushTokenDeleteBodySchema = z.object({
  token: z.string().trim().min(1).max(512).nullable().optional(),
});
export type PushTokenDeleteBody = z.infer<typeof PushTokenDeleteBodySchema>;

export const StepsSyncDaySchema = z.object({
  dayKey: DayKeySchema,
  steps: z.number().int().min(0).max(LIMITS.STEPS_PER_DAY_MAX),
  source: z.enum(['pedometer', 'health_connect']),
});
export type StepsSyncDay = z.infer<typeof StepsSyncDaySchema>;

export const StepsSyncBodySchema = z.object({
  days: boundedArray(StepsSyncDaySchema, {
    max: LIMITS.STEPS_SYNC_DAYS_MAX,
    maxMessage: `En fazla ${LIMITS.STEPS_SYNC_DAYS_MAX} gün`,
  }),
});
export type StepsSyncBody = z.infer<typeof StepsSyncBodySchema>;

/**
 * One day of screen time as the phone itself counted it (Android usage access).
 * Whole minutes; a day has 1440 of them and the phone may not claim more.
 */
export const ScreenTimeSyncDaySchema = z.object({
  dayKey: DayKeySchema,
  minutes: z.number().int().min(0).max(LIMITS.SCREEN_TIME_MINUTES_PER_DAY_MAX),
});
export type ScreenTimeSyncDay = z.infer<typeof ScreenTimeSyncDaySchema>;

export const ScreenTimeSyncBodySchema = z.object({
  days: boundedArray(ScreenTimeSyncDaySchema, {
    max: LIMITS.SCREEN_TIME_SYNC_DAYS_MAX,
    maxMessage: `En fazla ${LIMITS.SCREEN_TIME_SYNC_DAYS_MAX} gün`,
  }),
});
export type ScreenTimeSyncBody = z.infer<typeof ScreenTimeSyncBodySchema>;

// ---------------------------------------------------------------------------
// Friends
// ---------------------------------------------------------------------------

export const FriendRequestBodySchema = z
  .object({
    username: UsernameSchema.optional(),
    inviteCode: z.string().trim().min(1).max(32).optional(),
  })
  .superRefine((v, ctx) => {
    const provided = [v.username, v.inviteCode].filter((x) => x !== undefined).length;
    if (provided !== 1) {
      ctx.addIssue({
        code: 'custom',
        message: 'Kullanıcı adı veya davet kodu — sadece biri',
        path: provided === 0 ? ['username'] : ['inviteCode'],
      });
    }
  });
export type FriendRequestBody = z.infer<typeof FriendRequestBodySchema>;

/**
 * `DELETE /friends/:userId?only=request`: the app's "Geri çek". It only ever takes
 * back my own unanswered request; one accepted while the confirm was open stays a
 * friendship instead of silently ending as a plain DELETE would end it.
 */
export const FriendDeleteQuerySchema = z.object({
  only: z.literal('request').optional(),
});
export type FriendDeleteQuery = z.infer<typeof FriendDeleteQuerySchema>;

// ---------------------------------------------------------------------------
// Challenges
// ---------------------------------------------------------------------------

export interface ChallengeSchemaOptions {
  /** Clock used for the `startsAt >= now - 5min` rule (injectable for tests). */
  now?: () => number;
  /** Catalog lookup for `typeKey` (injectable for tests). Defaults to the shared catalog. */
  resolveType?: (typeKey: string) => ChallengeType | undefined;
}

/** The hour a fall-back adds to a local day (the max-duration check allows it). */
const DST_HOUR_MS = 60 * 60 * 1000;

/**
 * Factory so the server can inject a clock and a catalog. Everything SPEC 1.6 states
 * about the body is enforced here, including "`deadlineTime` required when
 * metricType === 'checkin_deadline'" and that `typeKey` exists in the catalog. Rules
 * that need the database (participants are friends, not self) stay on the server.
 */
export function createChallengeBodySchema(opts: ChallengeSchemaOptions = {}) {
  const now = opts.now ?? (() => Date.now());
  const resolveType = opts.resolveType ?? getChallengeType;
  return z
    .object({
      typeKey: z.string().trim().min(1).max(40),
      title: optionalLine(LIMITS.CHALLENGE_TITLE_MAX),
      startsAt: IsoDateTimeSchema,
      endsAt: IsoDateTimeSchema,
      participantIds: boundedArray(IdSchema, {
        min: LIMITS.PARTICIPANTS_MIN,
        minMessage: 'En az bir kanka seçmelisin',
        max: LIMITS.PARTICIPANTS_MAX,
        maxMessage: `En fazla ${LIMITS.PARTICIPANTS_MAX} kişi`,
      }),
      rewardText: optionalLine(LIMITS.REWARD_TEXT_MAX),
      penaltyText: optionalLine(LIMITS.PENALTY_TEXT_MAX),
      deadlineTime: HHmmSchema.optional(),
      dailyTarget: z.number().positive().optional(),
      proofRequired: z.boolean().optional(),
    })
    .superRefine((v, ctx) => {
      // A çelınc has stakes of ONE kind: something the winner gets, or something
      // the loser does. Both at once turns one bet into two arguments.
      if (v.rewardText && v.penaltyText) {
        ctx.addIssue({
          code: 'custom',
          message: 'Ya ödül ya ceza: ikisi birden olmaz',
          path: ['penaltyText'],
        });
      }
      const type = resolveType(v.typeKey);
      if (!type) {
        ctx.addIssue({ code: 'custom', message: 'Böyle bir çelınc tipi yok', path: ['typeKey'] });
      } else if (type.metricType === 'checkin_deadline' && v.deadlineTime === undefined) {
        // An empty/malformed string is already reported by HHmmSchema; only absence is ours.
        ctx.addIssue({ code: 'custom', message: 'Check-in çelıncı için bir saat seçmelisin', path: ['deadlineTime'] });
      } else if (
        type.metricType === 'checkin_deadline' &&
        isValidHHmm(v.deadlineTime) &&
        !deadlineFitsWindow(type, v.deadlineTime)
      ) {
        // No suffix after the time: 04:00, 05:00 and 19:00 each want a different one.
        ctx.addIssue({
          code: 'custom',
          message: `Check-in saati ${type.checkinWindowStart} sonrası, en geç 23:59 olmalı`,
          path: ['deadlineTime'],
        });
      }

      const start = Date.parse(v.startsAt);
      const end = Date.parse(v.endsAt);
      if (Number.isNaN(start) || Number.isNaN(end)) return; // already reported by IsoDateTimeSchema

      if (start < now() - LIMITS.START_GRACE_MS) {
        ctx.addIssue({ code: 'custom', message: 'Başlangıç geçmişte olamaz', path: ['startsAt'] });
      }
      if (end <= start + LIMITS.MIN_DURATION_MS) {
        ctx.addIssue({ code: 'custom', message: 'Çelınc en az 1 saat sürmeli', path: ['endsAt'] });
      }
      // 60 local days across a fall-back (Europe/Berlin's 25-hour 25 October)
      // are an hour more than 60 × 24 h: the wizard ends a çelınc at the last
      // local midnight, and a 60-day "Hemen" opened in the first hour of a day
      // was refused for the clock change it had no say in
      if (end > start + LIMITS.MAX_DURATION_MS + DST_HOUR_MS) {
        ctx.addIssue({
          code: 'custom',
          message: `Çelınc en fazla ${LIMITS.MAX_DURATION_DAYS} gün sürebilir`,
          path: ['endsAt'],
        });
      }
      if (new Set(v.participantIds).size !== v.participantIds.length) {
        ctx.addIssue({ code: 'custom', message: 'Aynı kanka iki kez seçilemez', path: ['participantIds'] });
      }
    });
}

export const CreateChallengeBodySchema = createChallengeBodySchema();
export type CreateChallengeBody = z.infer<typeof CreateChallengeBodySchema>;

/**
 * Friends a player brings into a çelınc that already exists. Same bounds as
 * the wizard's pick; that they are friends, not already in, and still fit is
 * the server's call.
 */
export const InviteToChallengeBodySchema = z
  .object({
    userIds: boundedArray(IdSchema, {
      min: 1,
      minMessage: 'En az bir kanka seçmelisin',
      max: LIMITS.PARTICIPANTS_MAX,
      maxMessage: `En fazla ${LIMITS.PARTICIPANTS_MAX} kişi`,
    }),
  })
  .refine((v) => new Set(v.userIds).size === v.userIds.length, {
    message: 'Aynı kanka iki kez seçilemez',
    path: ['userIds'],
  });
export type InviteToChallengeBody = z.infer<typeof InviteToChallengeBodySchema>;

/** What `POST /uploads` answers: `/uploads/<name>`. */
const UPLOAD_PATH = /^\/uploads\/[A-Za-z0-9._-]+$/;

/** `https://host:port` in front of a path, whatever the host. */
const HTTP_ORIGIN = /^https?:\/\/[^/?#\\\s]+/i;

/**
 * A proof photo's `/uploads/<name>`: the path itself, or that path behind the
 * http(s) address an older server answered with (its own, `localhost`, a
 * tunnel long gone), whose host is dropped. Null for any other address: every
 * player's phone loads a proof unasked, and one on somebody else's host would
 * tell that host who looked and when.
 */
export function uploadPathOf(url: string): string | null {
  const path = url.replace(HTTP_ORIGIN, '');
  return UPLOAD_PATH.test(path) ? path : null;
}

/** What `POST /uploads` answered, stored as the `/uploads/<name>` path (`uploadPathOf`). */
const ProofUrlSchema = z
  .string()
  .trim()
  .min(1)
  .max(LIMITS.PROOF_URL_MAX)
  .refine((s) => uploadPathOf(s) !== null, 'Geçersiz kanıt adresi')
  .transform((s) => uploadPathOf(s) as string);

/**
 * The 1.0 focus screen's own session id: 'f', `Date.now()` in base36 (8
 * characters from 1972 to 2059) and at most 8 base36 characters of
 * `Math.random()`, none when it rolls 0. Those APKs never get a JS update, and
 * a 400 there threw the finished session's minutes away.
 */
const LEGACY_FOCUS_SESSION_ID = /^f[0-9a-z]{8,16}$/;

export const EntryBodySchema = z.object({
  dayKey: DayKeySchema,
  value: z.number().finite().min(0, 'Değer negatif olamaz'),
  source: EntrySourceSchema,
  note: optionalText(LIMITS.NOTE_MAX),
  proofUrl: ProofUrlSchema.optional(),
  clientTime: IsoDateTimeSchema,
  /** Focus sessions: idempotency key. A UUID, or the id the 1.0 focus screen made. */
  sessionId: z
    .union([z.uuid(), z.string().regex(LEGACY_FOCUS_SESSION_ID)], { error: 'Geçersiz oturum kimliği' })
    .optional(),
});
export type EntryBody = z.infer<typeof EntryBodySchema>;

export const DisputeBodySchema = z.object({
  reason: z.string().trim().min(1, 'Sebep boş olamaz').max(LIMITS.DISPUTE_REASON_MAX),
});
export type DisputeBody = z.infer<typeof DisputeBodySchema>;

/** The owner's answer to an itiraz: the photo that backs the entry. */
export const EntryProofBodySchema = z.object({
  proofUrl: ProofUrlSchema,
});
export type EntryProofBody = z.infer<typeof EntryProofBodySchema>;

export const PokeBodySchema = z.object({
  toUserId: IdSchema,
  templateId: z.string().trim().min(1).max(64).optional(),
});
export type PokeBody = z.infer<typeof PokeBodySchema>;

export const TauntBodySchema = z
  .object({
    toUserId: IdSchema,
    templateId: z.string().trim().min(1).max(64).optional(),
    customBody: optionalLine(LIMITS.CUSTOM_TAUNT_MAX),
  })
  .superRefine((v, ctx) => {
    const provided = [v.templateId, v.customBody].filter((x) => x !== undefined).length;
    if (provided !== 1) {
      ctx.addIssue({
        code: 'custom',
        message: 'Bir şablon seç ya da kendi lafını yaz — ikisi birden olmaz',
        path: provided === 0 ? ['templateId'] : ['customBody'],
      });
    }
  });
export type TauntBody = z.infer<typeof TauntBodySchema>;

/**
 * The owner reads a reason in a console (`npm run yonet -- sikayetler`), where an
 * escape sequence in it cleared or hid the listing: escape sequences and invisible
 * characters go, and line breaks fold into one space, as in a name.
 */
export const ReportBodySchema = z.object({
  reason: z
    .string()
    .transform((s) => singleLine(stripInvisible(stripEscapeSequences(s))))
    .pipe(z.string().min(1, 'Sebep boş olamaz').max(LIMITS.REPORT_REASON_MAX)),
});
export type ReportBody = z.infer<typeof ReportBodySchema>;

/**
 * `{ ids }` or `{ all }` (SPEC 1.6 — both optional). At least one key must be present;
 * `{ ids: [] }` and `{ all: false }` are valid no-ops so a client that has nothing new
 * to mark does not get a 400.
 */
export const InboxReadBodySchema = z
  .object({
    ids: boundedArray(IdSchema, { max: 500 }).optional(),
    all: z.boolean().optional(),
  })
  .refine((v) => v.all !== undefined || v.ids !== undefined, {
    message: 'ids listesi ya da all alanı gerekli',
    path: ['ids'],
  });
export type InboxReadBody = z.infer<typeof InboxReadBodySchema>;

// ---------------------------------------------------------------------------
// Query strings
// ---------------------------------------------------------------------------

export const InboxQuerySchema = z.object({
  before: IsoDateTimeSchema.optional(),
  limit: z.coerce.number().int().min(1).max(LIMITS.INBOX_PAGE_MAX).default(LIMITS.INBOX_PAGE_DEFAULT),
});
export type InboxQuery = z.infer<typeof InboxQuerySchema>;

/**
 * A page of a çelınc's entries older than `before` (SPEC 2.2). `beforeId`
 * breaks the tie between rows written in the same millisecond; it means
 * nothing without the instant it belongs to.
 */
export const ChallengeFeedQuerySchema = z
  .object({
    before: IsoDateTimeSchema.optional(),
    beforeId: IdSchema.optional(),
    userId: IdSchema.optional(),
    limit: z.coerce.number().int().min(1).max(LIMITS.FEED_PAGE_MAX).default(LIMITS.FEED_PAGE),
  })
  .refine((v) => v.beforeId === undefined || v.before !== undefined, {
    message: 'beforeId ile birlikte before da gerekli',
    path: ['before'],
  });
export type ChallengeFeedQuery = z.infer<typeof ChallengeFeedQuerySchema>;

/** `?status=active,pending` → `['active', 'pending']` (omitted → all statuses). */
export const ChallengeListQuerySchema = z.object({
  status: z
    .string()
    .trim()
    .optional()
    .transform((s) => (s ? s.split(',').map((x) => x.trim()).filter(Boolean) : []))
    .pipe(z.array(ChallengeStatusSchema)),
});
export type ChallengeListQuery = z.infer<typeof ChallengeListQuerySchema>;

/**
 * A leading @ is dropped: the app copies and shares a username as "@seyma", and a
 * search for that found nobody. A bare "@" is as empty as no query at all.
 */
export const UserSearchQuerySchema = z.object({
  q: z
    .string()
    .trim()
    .transform((s) => s.replace(/^@+/, '').trim())
    .pipe(z.string().min(1).max(40)),
});
export type UserSearchQuery = z.infer<typeof UserSearchQuerySchema>;
