import { describe, expect, it } from 'vitest';
import {
  ChallengeFeedQuerySchema,
  ChallengeListQuerySchema,
  ChangePasswordBodySchema,
  CreateChallengeBodySchema,
  DayKeySchema,
  DisputeBodySchema,
  EntryBodySchema,
  EntryProofBodySchema,
  FriendRequestBodySchema,
  InboxQuerySchema,
  InboxReadBodySchema,
  InviteToChallengeBodySchema,
  LoginBodySchema,
  PokeBodySchema,
  PushTokenBodySchema,
  PushTokenDeleteBodySchema,
  RegisterBodySchema,
  ReportBodySchema,
  ScreenTimeSyncBodySchema,
  StepsSyncBodySchema,
  TauntBodySchema,
  UpdateMeBodySchema,
  USERNAME_REGEX,
  UserSearchQuerySchema,
  createChallengeBodySchema,
  uploadPathOf,
} from '../schemas';
import { getChallengeType } from '../catalog';

const ZWJ = String.fromCharCode(0x200d);
const ZWSP = String.fromCharCode(0x200b);

function issuePaths(result: { success: boolean; error?: { issues: { path: PropertyKey[] }[] } }): string[] {
  return result.success ? [] : (result.error?.issues ?? []).map((i) => i.path.join('.'));
}

describe('RegisterBody', () => {
  it('lowercases and trims the username and defaults the timezone', () => {
    const r = RegisterBodySchema.safeParse({ username: '  MuStAfa_01 ', password: 'secret1', displayName: ' Musti ' });
    expect(r.success).toBe(true);
    expect(r.data).toEqual({ username: 'mustafa_01', password: 'secret1', displayName: 'Musti', timezone: 'Europe/Istanbul' });
  });

  it('folds Turkish letters and spaces instead of refusing them', () => {
    const parse = (username: string) =>
      RegisterBodySchema.safeParse({ username, password: 'secret1', displayName: 'Şeyma' }).data?.username;
    expect(parse('Şeyma')).toBe('seyma');
    expect(parse('İbrahim')).toBe('ibrahim');
    expect(parse('has space')).toBe('hasspace');
  });

  it('rejects bad usernames even after folding', () => {
    expect(RegisterBodySchema.safeParse({ username: 'ab', password: 'secret1', displayName: 'x' }).success).toBe(false);
    expect(RegisterBodySchema.safeParse({ username: 'a.b', password: 'secret1', displayName: 'x' }).success).toBe(false);
    expect(RegisterBodySchema.safeParse({ username: 'ali-veli', password: 'secret1', displayName: 'x' }).success).toBe(false);
    expect(RegisterBodySchema.safeParse({ username: '🍆🍆🍆', password: 'secret1', displayName: 'x' }).success).toBe(false);
    // "ş ı" folds to two letters, still too short
    expect(RegisterBodySchema.safeParse({ username: 'ş ı', password: 'secret1', displayName: 'x' }).success).toBe(false);
    expect(RegisterBodySchema.safeParse({ username: 'a'.repeat(21), password: 'secret1', displayName: 'x' }).success).toBe(false);
    expect(USERNAME_REGEX.test('ok_name1')).toBe(true);
  });

  it('enforces password and displayName limits', () => {
    expect(issuePaths(RegisterBodySchema.safeParse({ username: 'okname', password: '12345', displayName: 'x' }))).toEqual(['password']);
    expect(issuePaths(RegisterBodySchema.safeParse({ username: 'okname', password: 'a'.repeat(73), displayName: 'x' }))).toEqual(['password']);
    expect(issuePaths(RegisterBodySchema.safeParse({ username: 'okname', password: 'secret1', displayName: '   ' }))).toEqual(['displayName']);
    expect(issuePaths(RegisterBodySchema.safeParse({ username: 'okname', password: 'secret1', displayName: 'x'.repeat(31) }))).toEqual(['displayName']);
  });

  it('rejects display names made only of invisible characters and strips them elsewhere', () => {
    const invisible = ZWSP + String.fromCharCode(0x200c, 0xfeff, 0xad);
    expect(issuePaths(RegisterBodySchema.safeParse({ username: 'okname', password: 'secret1', displayName: invisible }))).toEqual(['displayName']);
    expect(issuePaths(RegisterBodySchema.safeParse({ username: 'okname', password: 'secret1', displayName: ZWJ + ZWJ }))).toEqual(['displayName']);
    expect(issuePaths(RegisterBodySchema.safeParse({ username: 'okname', password: 'secret1', displayName: ` ${ZWSP} ` }))).toEqual(['displayName']);
    expect(RegisterBodySchema.safeParse({ username: 'okname', password: 'secret1', displayName: `${invisible}Ali${invisible}` }).data?.displayName).toBe('Ali');
    const family = `Ali 👨${ZWJ}👩${ZWJ}👧`;
    expect(RegisterBodySchema.safeParse({ username: 'okname', password: 'secret1', displayName: family }).data?.displayName).toBe(family);
  });

  it('refuses names that draw nothing and keeps the rest to one plain line', () => {
    const name = (displayName: string) => RegisterBodySchema.safeParse({ username: 'okname', password: 'secret1', displayName });
    // the "görünmez nick": Hangul fillers and the blank braille pattern
    expect(issuePaths(name(String.fromCharCode(0x3164)))).toEqual(['displayName']);
    expect(issuePaths(name(String.fromCharCode(0x2800, 0x2800)))).toEqual(['displayName']);
    expect(issuePaths(name(String.fromCharCode(0xffa0)))).toEqual(['displayName']);
    expect(issuePaths(name(`${String.fromCharCode(0x202e)}\n`))).toEqual(['displayName']);
    // a right-to-left override would turn the rest of every push line backwards
    expect(name(`Ali${String.fromCharCode(0x202e)}`).data?.displayName).toBe('Ali');
    expect(name(`A${String.fromCharCode(0)}B`).data?.displayName).toBe('AB');
    expect(name('Ali\n\nVeli').data?.displayName).toBe('Ali Veli');
    expect(name('Şükrü İğneci').data?.displayName).toBe('Şükrü İğneci');
    expect(UpdateMeBodySchema.safeParse({ displayName: String.fromCharCode(0x3164) }).success).toBe(false);
  });

  it('rejects unknown timezones', () => {
    expect(issuePaths(RegisterBodySchema.safeParse({ username: 'okname', password: 'secret1', displayName: 'x', timezone: 'Mars/Base' }))).toEqual(['timezone']);
    expect(RegisterBodySchema.safeParse({ username: 'okname', password: 'secret1', displayName: 'x', timezone: 'America/New_York' }).success).toBe(true);
  });
});

describe('LoginBody', () => {
  it('normalises the username and requires a password', () => {
    expect(LoginBodySchema.parse({ username: 'ADMIN', password: 'x' })).toEqual({ username: 'admin', password: 'x' });
    // a capitalised İ, typed now or lowercased by the 1.0 app into i + U+0307
    expect(LoginBodySchema.parse({ username: 'İsmail', password: 'x' }).username).toBe('ismail');
    expect(LoginBodySchema.parse({ username: 'İsmail'.toLowerCase(), password: 'x' }).username).toBe('ismail');
    expect(LoginBodySchema.parse({ username: '@ismail', password: 'x' }).username).toBe('ismail');
    expect(LoginBodySchema.safeParse({ username: 'admin', password: '' }).success).toBe(false);
  });
});

describe('ChangePasswordBody', () => {
  it('lets an old short password through but holds the new one to the sign-up rule', () => {
    expect(ChangePasswordBodySchema.parse({ currentPassword: '123', newPassword: 'yenisifre' })).toEqual({
      currentPassword: '123',
      newPassword: 'yenisifre',
    });
    expect(issuePaths(ChangePasswordBodySchema.safeParse({ currentPassword: '', newPassword: 'yenisifre' }))).toEqual(['currentPassword']);
    expect(issuePaths(ChangePasswordBodySchema.safeParse({ currentPassword: 'eski123', newPassword: '12345' }))).toEqual(['newPassword']);
    expect(issuePaths(ChangePasswordBodySchema.safeParse({ currentPassword: 'eski123', newPassword: 'a'.repeat(73) }))).toEqual(['newPassword']);
  });
});

describe('UpdateMeBody', () => {
  it('accepts partial updates including null reminderHour', () => {
    expect(UpdateMeBodySchema.parse({})).toEqual({});
    expect(UpdateMeBodySchema.parse({ reminderHour: null })).toEqual({ reminderHour: null });
    expect(UpdateMeBodySchema.parse({ vulgarityMax: 3, avatarEmoji: '🍆', reminderHour: 20 })).toEqual({ vulgarityMax: 3, avatarEmoji: '🍆', reminderHour: 20 });
  });

  it('rejects out-of-range values', () => {
    expect(UpdateMeBodySchema.safeParse({ vulgarityMax: 4 }).success).toBe(false);
    expect(UpdateMeBodySchema.safeParse({ vulgarityMax: 0 }).success).toBe(false);
    expect(UpdateMeBodySchema.safeParse({ reminderHour: 24 }).success).toBe(false);
    expect(UpdateMeBodySchema.safeParse({ reminderHour: 1.5 }).success).toBe(false);
    expect(UpdateMeBodySchema.safeParse({ avatarEmoji: 'toolong' }).success).toBe(false);
  });

  it('counts the avatar in graphemes (1..4 visible characters), not UTF-16 code units', () => {
    const family = `👨${ZWJ}👩${ZWJ}👧`; // 8 code units, one character
    expect(family.length).toBe(8);
    expect(UpdateMeBodySchema.safeParse({ avatarEmoji: family }).data).toEqual({ avatarEmoji: family });
    expect(UpdateMeBodySchema.safeParse({ avatarEmoji: '👍🏽' }).success).toBe(true);
    expect(UpdateMeBodySchema.safeParse({ avatarEmoji: '🇹🇷' }).success).toBe(true);
    expect(UpdateMeBodySchema.safeParse({ avatarEmoji: '🍆🔥💀👑' }).success).toBe(true);
    expect(UpdateMeBodySchema.safeParse({ avatarEmoji: 'abcd' }).success).toBe(true);
    expect(issuePaths(UpdateMeBodySchema.safeParse({ avatarEmoji: '🍆🔥💀👑🍑' }))).toEqual(['avatarEmoji']);
    expect(issuePaths(UpdateMeBodySchema.safeParse({ avatarEmoji: 'abcde' }))).toEqual(['avatarEmoji']);
    expect(issuePaths(UpdateMeBodySchema.safeParse({ avatarEmoji: ZWSP }))).toEqual(['avatarEmoji']);
    expect(issuePaths(UpdateMeBodySchema.safeParse({ avatarEmoji: '   ' }))).toEqual(['avatarEmoji']);
    expect(UpdateMeBodySchema.safeParse({ avatarEmoji: ` ${ZWSP}🍆 ` }).data).toEqual({ avatarEmoji: '🍆' });
    expect(issuePaths(UpdateMeBodySchema.safeParse({ avatarEmoji: String.fromCharCode(0x3164) }))).toEqual(['avatarEmoji']);
    expect(UpdateMeBodySchema.safeParse({ avatarEmoji: `🍆\n🔥` }).data).toEqual({ avatarEmoji: '🍆 🔥' });
    // Code-unit abuse guard: four skin-toned families are 4 graphemes but 76 code units.
    const heavy = `👨🏻${ZWJ}👩🏻${ZWJ}👧🏻${ZWJ}👦🏻`;
    expect(UpdateMeBodySchema.safeParse({ avatarEmoji: heavy.repeat(3) }).success).toBe(true);
    expect(UpdateMeBodySchema.safeParse({ avatarEmoji: heavy.repeat(4) }).success).toBe(false);
  });

  it('keeps the tag characters of a subdivision flag in an avatar and a name', () => {
    // invisible on their own, but they make 🏴 Scotland's flag; only the banned-word filter drops them
    const scotland = '\u{1F3F4}\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F}';
    expect(UpdateMeBodySchema.parse({ avatarEmoji: scotland, displayName: `Ali ${scotland}` })).toEqual({
      avatarEmoji: scotland,
      displayName: `Ali ${scotland}`,
    });
  });
});

describe('PushTokenBody / StepsSyncBody', () => {
  it('validates push token bodies', () => {
    expect(PushTokenBodySchema.safeParse({ token: 'ExponentPushToken[abc]', platform: 'ios' }).success).toBe(true);
    expect(PushTokenBodySchema.safeParse({ token: '', platform: 'ios' }).success).toBe(false);
    expect(PushTokenBodySchema.safeParse({ token: 'x', platform: 'windows' }).success).toBe(false);
  });

  it("validates logout's push token body, which older apps leave out", () => {
    expect(PushTokenDeleteBodySchema.safeParse({ token: 'ExponentPushToken[abc]' }).data).toEqual({
      token: 'ExponentPushToken[abc]',
    });
    expect(PushTokenDeleteBodySchema.safeParse({ token: null }).success).toBe(true);
    expect(PushTokenDeleteBodySchema.safeParse({}).data).toEqual({});
    expect(PushTokenDeleteBodySchema.safeParse({ token: '' }).success).toBe(false);
    expect(PushTokenDeleteBodySchema.safeParse({ token: 'x'.repeat(513) }).success).toBe(false);
  });

  it('validates steps sync bodies', () => {
    const day = { dayKey: '2024-05-01', steps: 1234, source: 'pedometer' };
    expect(StepsSyncBodySchema.safeParse({ days: [day] }).success).toBe(true);
    expect(StepsSyncBodySchema.safeParse({ days: [{ ...day, steps: 100001 }] }).success).toBe(false);
    expect(StepsSyncBodySchema.safeParse({ days: [{ ...day, steps: 10.5 }] }).success).toBe(false);
    expect(StepsSyncBodySchema.safeParse({ days: [{ ...day, source: 'manual' }] }).success).toBe(false);
    expect(StepsSyncBodySchema.safeParse({ days: [{ ...day, dayKey: '2024-02-30' }] }).success).toBe(false);
    expect(StepsSyncBodySchema.safeParse({ days: Array.from({ length: 15 }, () => day) }).success).toBe(false);
  });

  // Each bad item used to be an issue of its own, all of them parsed before the
  // length was looked at: a body of `{}`s held the server for seconds.
  it('counts a capped list before reading its items', () => {
    const junk = Array.from({ length: 1000 }, () => ({}));
    const cases = [
      { result: StepsSyncBodySchema.safeParse({ days: junk }), message: 'En fazla 14 gün' },
      { result: ScreenTimeSyncBodySchema.safeParse({ days: junk }), message: 'En fazla 14 gün' },
      { result: InviteToChallengeBodySchema.safeParse({ userIds: junk }), message: 'En fazla 15 kişi' },
      { result: InboxReadBodySchema.safeParse({ ids: junk }), message: undefined },
    ];
    for (const { result, message } of cases) {
      expect(result.error?.issues).toHaveLength(1);
      expect(result.error?.issues[0]?.code).toBe('too_big');
      if (message) expect(result.error?.issues[0]?.message).toBe(message);
    }
    const create = createChallengeBodySchema().safeParse({ participantIds: junk });
    expect(create.error?.issues.filter((i) => i.path[0] === 'participantIds')).toEqual([
      expect.objectContaining({ code: 'too_big', message: 'En fazla 15 kişi' }),
    ]);
    // within the cap the items are still checked, each with its own path
    expect(issuePaths(StepsSyncBodySchema.safeParse({ days: [{}] }))).toEqual(['days.0.dayKey', 'days.0.steps', 'days.0.source']);
  });
});

describe('FriendRequestBody', () => {
  it('requires exactly one of username / inviteCode', () => {
    expect(FriendRequestBodySchema.safeParse({ username: 'Ali' }).data).toEqual({ username: 'ali' });
    expect(FriendRequestBodySchema.safeParse({ username: 'Şeyma' }).data).toEqual({ username: 'seyma' });
    // as the app copies and shares it
    expect(FriendRequestBodySchema.safeParse({ username: '@Şeyma' }).data).toEqual({ username: 'seyma' });
    expect(FriendRequestBodySchema.safeParse({ inviteCode: 'K7X2' }).success).toBe(true);
    expect(FriendRequestBodySchema.safeParse({}).success).toBe(false);
    expect(FriendRequestBodySchema.safeParse({ username: 'ali', inviteCode: 'K7X2' }).success).toBe(false);
  });
});

describe('CreateChallengeBody', () => {
  const now = Date.parse('2024-05-01T10:00:00Z');
  const schema = createChallengeBodySchema({ now: () => now });
  const iso = (offsetMs: number) => new Date(now + offsetMs).toISOString();
  const H = 3600 * 1000;
  const D = 24 * H;
  const base = { typeKey: 'adim_yarisi', startsAt: iso(0), endsAt: iso(7 * D), participantIds: ['u1', 'u2'] };

  it('accepts a valid body and strips empty optional text', () => {
    const r = schema.safeParse({ ...base, title: '  ', rewardText: ' Bira ', deadlineTime: '07:30', dailyTarget: 10, proofRequired: true });
    expect(r.success).toBe(true);
    expect(r.data).toMatchObject({ typeKey: 'adim_yarisi', rewardText: 'Bira', deadlineTime: '07:30', dailyTarget: 10, proofRequired: true });
    expect(r.data?.title).toBeUndefined();
  });

  it('allows startsAt up to 5 minutes in the past but not more', () => {
    expect(schema.safeParse({ ...base, startsAt: iso(-4 * 60 * 1000), endsAt: iso(D) }).success).toBe(true);
    expect(issuePaths(schema.safeParse({ ...base, startsAt: iso(-6 * 60 * 1000), endsAt: iso(D) }))).toEqual(['startsAt']);
  });

  it('requires endsAt > startsAt + 1h', () => {
    expect(issuePaths(schema.safeParse({ ...base, endsAt: iso(H) }))).toEqual(['endsAt']);
    expect(issuePaths(schema.safeParse({ ...base, endsAt: iso(30 * 60 * 1000) }))).toEqual(['endsAt']);
    expect(schema.safeParse({ ...base, endsAt: iso(H + 60 * 1000) }).success).toBe(true);
  });

  it('requires endsAt <= startsAt + 60 days, and the hour a fall-back adds to them', () => {
    expect(schema.safeParse({ ...base, endsAt: iso(60 * D) }).success).toBe(true);
    expect(schema.safeParse({ ...base, endsAt: iso(60 * D + H) }).success).toBe(true);
    const tooLong = schema.safeParse({ ...base, endsAt: iso(60 * D + H + 1000) });
    expect(issuePaths(tooLong)).toEqual(['endsAt']);
    expect(tooLong.error?.issues[0]?.message).toBe('Çelınc en fazla 60 gün sürebilir');
  });

  // The wizard's 60-day "Hemen" at 00:00 in Berlin on 24 October ends at the last
  // millisecond of 22 December: 60 local days, and the 25-hour 25 October in them.
  it('takes 60 local days across a clock change', () => {
    const berlin = Date.parse('2026-10-23T22:00:00.000Z');
    const atMidnight = createChallengeBodySchema({ now: () => berlin });
    expect(
      atMidnight.safeParse({
        ...base,
        startsAt: '2026-10-23T22:00:00.000Z',
        endsAt: '2026-12-22T22:59:59.999Z',
      }).success,
    ).toBe(true);
  });

  it('enforces participant count and uniqueness', () => {
    expect(issuePaths(schema.safeParse({ ...base, participantIds: [] }))).toEqual(['participantIds']);
    expect(issuePaths(schema.safeParse({ ...base, participantIds: ['a', 'a'] }))).toEqual(['participantIds']);
    expect(issuePaths(schema.safeParse({ ...base, participantIds: Array.from({ length: 16 }, (_, i) => `u${i}`) }))).toEqual(['participantIds']);
    expect(schema.safeParse({ ...base, participantIds: Array.from({ length: 15 }, (_, i) => `u${i}`) }).success).toBe(true);
  });

  it('validates optional fields', () => {
    expect(issuePaths(schema.safeParse({ ...base, deadlineTime: '25:00' }))).toEqual(['deadlineTime']);
    expect(issuePaths(schema.safeParse({ ...base, title: 'x'.repeat(41) }))).toEqual(['title']);
    expect(issuePaths(schema.safeParse({ ...base, rewardText: 'x'.repeat(81) }))).toEqual(['rewardText']);
    expect(issuePaths(schema.safeParse({ ...base, dailyTarget: 0 }))).toEqual(['dailyTarget']);
    // shown in one line (a card, a push): line breaks fold, invisible characters go
    const oneLine = schema.safeParse({ ...base, title: ` Adım\n\nsavaşı${String.fromCharCode(0x202e)} `, penaltyText: 'Kaybeden\nçay ısmarlar' });
    expect(oneLine.data).toMatchObject({ title: 'Adım savaşı', penaltyText: 'Kaybeden çay ısmarlar' });
    expect(schema.safeParse({ ...base, title: `${ZWSP}\n` }).data?.title).toBeUndefined();
    // the length is counted after the fold
    expect(schema.safeParse({ ...base, title: `${'x'.repeat(20)}\n\n\n${'x'.repeat(19)}` }).success).toBe(true);
    expect(issuePaths(schema.safeParse({ ...base, startsAt: 'yesterday' }))).toEqual(['startsAt']);
  });

  it('rejects typeKeys that are not in the catalog', () => {
    expect(issuePaths(schema.safeParse({ ...base, typeKey: 'yok_boyle_bir_sey' }))).toEqual(['typeKey']);
    expect(issuePaths(schema.safeParse({ ...base, typeKey: 'yok_boyle_bir_sey', startsAt: 'yesterday' }))).toEqual(['startsAt', 'typeKey']);
    for (const typeKey of ['constructor', 'toString', '__proto__']) {
      expect(issuePaths(schema.safeParse({ ...base, typeKey }))).toEqual(['typeKey']);
    }
  });

  it('requires deadlineTime when the type is a checkin_deadline (SPEC 1.6)', () => {
    expect(getChallengeType('erken_kus')?.metricType).toBe('checkin_deadline');
    expect(issuePaths(schema.safeParse({ ...base, typeKey: 'erken_kus' }))).toEqual(['deadlineTime']);
    expect(issuePaths(schema.safeParse({ ...base, typeKey: 'erken_kus', deadlineTime: '' }))).toEqual(['deadlineTime']);
    expect(schema.safeParse({ ...base, typeKey: 'erken_kus', deadlineTime: '07:30' }).success).toBe(true);
    expect(schema.safeParse({ ...base, typeKey: 'su_bardak' }).success).toBe(true);
  });

  it("refuses a check-in deadline the type's window never reaches", () => {
    // erken_yat opens at 19:00: at 00:00 every check-in is too early or late, the çelınc ends 0-0
    expect(issuePaths(schema.safeParse({ ...base, typeKey: 'erken_yat', deadlineTime: '00:00' }))).toEqual(['deadlineTime']);
    expect(issuePaths(schema.safeParse({ ...base, typeKey: 'erken_yat', deadlineTime: '19:00' }))).toEqual(['deadlineTime']);
    expect(schema.safeParse({ ...base, typeKey: 'erken_yat', deadlineTime: '23:30' }).success).toBe(true);
    expect(schema.safeParse({ ...base, typeKey: 'erken_yat', deadlineTime: '23:59' }).success).toBe(true);
    // erken_kus opens at 04:00
    expect(issuePaths(schema.safeParse({ ...base, typeKey: 'erken_kus', deadlineTime: '03:00' }))).toEqual(['deadlineTime']);
    expect(schema.safeParse({ ...base, typeKey: 'erken_kus', deadlineTime: '07:00' }).success).toBe(true);

    const refused = schema.safeParse({ ...base, typeKey: 'erken_yat', deadlineTime: '00:30' });
    expect(refused.error?.issues[0]?.message).toBe('Check-in saati 19:00 sonrası, en geç 23:59 olmalı');
    // only check-in types have a window; others never read the field
    expect(schema.safeParse({ ...base, deadlineTime: '00:00' }).success).toBe(true);
  });

  it('accepts an injected catalog lookup', () => {
    const custom = createChallengeBodySchema({
      now: () => now,
      resolveType: (key) => (key === 'custom_checkin' ? { ...getChallengeType('erken_kus')!, key } : undefined),
    });
    expect(issuePaths(custom.safeParse({ ...base, typeKey: 'custom_checkin' }))).toEqual(['deadlineTime']);
    expect(custom.safeParse({ ...base, typeKey: 'custom_checkin', deadlineTime: '06:00' }).success).toBe(true);
    expect(issuePaths(custom.safeParse({ ...base, typeKey: 'adim_yarisi' }))).toEqual(['typeKey']);
  });

  it('the default export uses the real clock', () => {
    const realNow = Date.now();
    const body = { ...base, startsAt: new Date(realNow).toISOString(), endsAt: new Date(realNow + D).toISOString() };
    expect(CreateChallengeBodySchema.safeParse(body).success).toBe(true);
    expect(CreateChallengeBodySchema.safeParse({ ...body, startsAt: '2020-01-01T00:00:00Z' }).success).toBe(false);
  });
});

describe('InviteToChallengeBody', () => {
  it('takes one to fifteen distinct friends', () => {
    expect(InviteToChallengeBodySchema.safeParse({ userIds: ['u-1'] }).success).toBe(true);
    const fifteen = Array.from({ length: 15 }, (_, i) => `u-${i}`);
    expect(InviteToChallengeBodySchema.safeParse({ userIds: fifteen }).success).toBe(true);
    expect(issuePaths(InviteToChallengeBodySchema.safeParse({ userIds: [...fifteen, 'u-99'] }))).toEqual(['userIds']);
    expect(issuePaths(InviteToChallengeBodySchema.safeParse({ userIds: [] }))).toEqual(['userIds']);
    expect(issuePaths(InviteToChallengeBodySchema.safeParse({ userIds: ['u-1', 'u-1'] }))).toEqual(['userIds']);
    expect(InviteToChallengeBodySchema.safeParse({}).success).toBe(false);
  });
});

describe('EntryBody', () => {
  const ok = { dayKey: '2024-05-01', value: 12, source: 'manual', clientTime: '2024-05-01T10:00:00.000Z' };

  it('accepts valid entries with optional fields', () => {
    const r = EntryBodySchema.safeParse({ ...ok, note: ' 2 bardak ', proofUrl: 'http://localhost:4000/uploads/a.jpg', sessionId: '123e4567-e89b-12d3-a456-426614174000' });
    expect(r.success).toBe(true);
    expect(r.data?.note).toBe('2 bardak');
    expect(r.data?.proofUrl).toBe('/uploads/a.jpg');
    expect(EntryBodySchema.safeParse({ ...ok, note: '' }).data?.note).toBeUndefined();
    // a note is read under the entry, not in a push line: it keeps its line breaks
    expect(EntryBodySchema.safeParse({ ...ok, note: '2 bardak\n1 çay' }).data?.note).toBe('2 bardak\n1 çay');
    expect(EntryBodySchema.safeParse({ ...ok, clientTime: '2024-05-01T13:00:00+03:00' }).success).toBe(true);
    expect(EntryBodySchema.safeParse({ ...ok, value: 0 }).success).toBe(true);
    expect(EntryBodySchema.safeParse({ ...ok, proofUrl: '/uploads/a.jpg' }).success).toBe(true);
  });

  it('rejects negative, non-finite and malformed values', () => {
    expect(issuePaths(EntryBodySchema.safeParse({ ...ok, value: -1 }))).toEqual(['value']);
    expect(issuePaths(EntryBodySchema.safeParse({ ...ok, value: Number.POSITIVE_INFINITY }))).toEqual(['value']);
    expect(issuePaths(EntryBodySchema.safeParse({ ...ok, value: Number.NaN }))).toEqual(['value']);
    expect(issuePaths(EntryBodySchema.safeParse({ ...ok, value: '12' }))).toEqual(['value']);
    expect(issuePaths(EntryBodySchema.safeParse({ ...ok, dayKey: '01-05-2024' }))).toEqual(['dayKey']);
    expect(issuePaths(EntryBodySchema.safeParse({ ...ok, source: 'watch' }))).toEqual(['source']);
    expect(issuePaths(EntryBodySchema.safeParse({ ...ok, clientTime: '2024-05-01' }))).toEqual(['clientTime']);
    expect(issuePaths(EntryBodySchema.safeParse({ ...ok, sessionId: 'not-a-uuid' }))).toEqual(['sessionId']);
    expect(issuePaths(EntryBodySchema.safeParse({ ...ok, note: 'x'.repeat(121) }))).toEqual(['note']);
    expect(issuePaths(EntryBodySchema.safeParse({ ...ok, proofUrl: 'javascript:alert(1)' }))).toEqual(['proofUrl']);
  });

  it('keeps a proof address only as its /uploads/ path, whatever host was in front, and refuses every other address', () => {
    const proof = (proofUrl: string) => EntryBodySchema.safeParse({ ...ok, proofUrl });
    // what POST /uploads answers, and what older servers answered: their own address, localhost, a dead tunnel
    for (const [sent, stored] of [
      ['/uploads/a.jpg', '/uploads/a.jpg'],
      ['/uploads/0b9e2c1a-7d3f-4c2e-9a1b-5f6e7d8c9b0a.webp', '/uploads/0b9e2c1a-7d3f-4c2e-9a1b-5f6e7d8c9b0a.webp'],
      ['http://localhost:4000/uploads/a.jpg', '/uploads/a.jpg'],
      ['https://old-words.trycloudflare.com/uploads/ekran-2.jpg', '/uploads/ekran-2.jpg'],
      ['HTTP://192.168.1.20:4000/uploads/p_1.png', '/uploads/p_1.png'],
      ['https://x-logger.example/uploads/a.jpg', '/uploads/a.jpg'],
    ]) {
      expect(proof(sent!).data?.proofUrl, sent).toBe(stored);
      expect(uploadPathOf(sent!), sent).toBe(stored);
    }
    // anything else every player's phone would load from wherever it points
    for (const sent of [
      'https://x-logger.example/p.jpg',
      'http://tracker.example/p.jpg?viewer=all',
      '//x-logger.example/uploads/a.jpg',
      '/\\x-logger.example/uploads/a.jpg',
      'https:///uploads/a.jpg',
      '/uploads/a.jpg?c=1',
      'https://koydum.example/uploads/a.jpg#x',
      '/uploads/../x.jpg',
      '/uploads/',
      '/elsewhere/x.jpg',
      'uploads/a.jpg',
      'data:image/png;base64,AAAA',
    ]) {
      expect(issuePaths(proof(sent)), sent).toEqual(['proofUrl']);
      expect(proof(sent).error?.issues[0]?.message, sent).toBe('Geçersiz kanıt adresi');
      expect(uploadPathOf(sent), sent).toBeNull();
    }
  });

  it('takes the session id a 1.0 focus screen makes, which never gets a JS update', () => {
    const focus = { ...ok, source: 'focus' };
    // the 1.0 expression, as it runs on those phones
    const legacy = `f${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
    expect(EntryBodySchema.safeParse({ ...focus, sessionId: legacy }).data?.sessionId).toBe(legacy);
    // Math.random() rolled 0: only the clock follows the 'f'
    expect(EntryBodySchema.safeParse({ ...focus, sessionId: `f${Date.now().toString(36)}` }).success).toBe(true);
    expect(EntryBodySchema.safeParse({ ...focus, sessionId: 'fmwkucho8lckwax6x' }).success).toBe(true);
    expect(EntryBodySchema.safeParse({ ...focus, sessionId: '123e4567-e89b-12d3-a456-426614174000' }).success).toBe(true);

    // lowercase base36 only, and no longer than the clock and the random part
    for (const sessionId of ['f-abc', 'F123456789', 'fMWKUCHO8', 'f1234567', `f${'a'.repeat(17)}`, `f${'a'.repeat(30)}`]) {
      expect(issuePaths(EntryBodySchema.safeParse({ ...focus, sessionId }))).toEqual(['sessionId']);
    }
  });

  it('DayKeySchema rejects impossible dates', () => {
    expect(DayKeySchema.safeParse('2024-02-29').success).toBe(true);
    expect(DayKeySchema.safeParse('2023-02-29').success).toBe(false);
  });
});

describe('small bodies', () => {
  it('DisputeBody / ReportBody', () => {
    expect(DisputeBodySchema.safeParse({ reason: ' sahte ' }).data).toEqual({ reason: 'sahte' });
    expect(DisputeBodySchema.safeParse({ reason: '' }).success).toBe(false);
    expect(DisputeBodySchema.safeParse({ reason: 'x'.repeat(141) }).success).toBe(false);
    expect(ReportBodySchema.safeParse({ reason: 'x'.repeat(300) }).success).toBe(true);
    expect(ReportBodySchema.safeParse({ reason: 'x'.repeat(301) }).success).toBe(false);
    // the owner reads it in a console: no escape sequence, one line
    expect(ReportBodySchema.safeParse({ reason: ' spam\u001b[8m\nkötü\u200b ' }).data).toEqual({ reason: 'spam kötü' });
    expect(ReportBodySchema.safeParse({ reason: '\u001b[2J\u001b[H' }).success).toBe(false);
  });

  it('EntryProofBody takes the same addresses an entry photo does', () => {
    expect(EntryProofBodySchema.safeParse({ proofUrl: ' /uploads/a.jpg ' }).data).toEqual({ proofUrl: '/uploads/a.jpg' });
    expect(EntryProofBodySchema.safeParse({ proofUrl: 'https://koydum.example/uploads/a.jpg' }).data).toEqual({ proofUrl: '/uploads/a.jpg' });
    expect(issuePaths(EntryProofBodySchema.safeParse({ proofUrl: 'https://x-logger.example/p.jpg' }))).toEqual(['proofUrl']);
    expect(issuePaths(EntryProofBodySchema.safeParse({}))).toEqual(['proofUrl']);
    expect(issuePaths(EntryProofBodySchema.safeParse({ proofUrl: 'javascript:alert(1)' }))).toEqual(['proofUrl']);
  });

  it('PokeBody', () => {
    expect(PokeBodySchema.safeParse({ toUserId: 'u1' }).success).toBe(true);
    expect(PokeBodySchema.safeParse({ toUserId: 'u1', templateId: 'poke_1' }).success).toBe(true);
    expect(PokeBodySchema.safeParse({}).success).toBe(false);
  });

  it('TauntBody requires exactly one of templateId / customBody', () => {
    expect(TauntBodySchema.safeParse({ toUserId: 'u1', templateId: 'win_1' }).success).toBe(true);
    expect(TauntBodySchema.safeParse({ toUserId: 'u1', customBody: 'Yedin mi lan' }).data).toEqual({ toUserId: 'u1', customBody: 'Yedin mi lan' });
    expect(TauntBodySchema.safeParse({ toUserId: 'u1' }).success).toBe(false);
    expect(TauntBodySchema.safeParse({ toUserId: 'u1', customBody: '   ' }).success).toBe(false);
    expect(TauntBodySchema.safeParse({ toUserId: 'u1', templateId: 'win_1', customBody: 'x' }).success).toBe(false);
    expect(TauntBodySchema.safeParse({ toUserId: 'u1', customBody: 'x'.repeat(141) }).success).toBe(false);
    // a custom laf becomes a push body: one line, no direction overrides
    expect(TauntBodySchema.safeParse({ toUserId: 'u1', customBody: `Yedin\nmi${String.fromCharCode(0x202e)} lan` }).data?.customBody).toBe('Yedin mi lan');
    expect(TauntBodySchema.safeParse({ toUserId: 'u1', customBody: `${ZWSP}\n` }).success).toBe(false);
  });

  it('InboxReadBody', () => {
    expect(InboxReadBodySchema.safeParse({ ids: ['n1'] }).data).toEqual({ ids: ['n1'] });
    expect(InboxReadBodySchema.safeParse({ all: true }).success).toBe(true);
    // SPEC 1.6: both keys optional — an empty list / all:false is a valid no-op, not a 400
    expect(InboxReadBodySchema.safeParse({ ids: [] }).data).toEqual({ ids: [] });
    expect(InboxReadBodySchema.safeParse({ all: false }).data).toEqual({ all: false });
    expect(issuePaths(InboxReadBodySchema.safeParse({}))).toEqual(['ids']);
    expect(InboxReadBodySchema.safeParse({ ids: 'n1' }).success).toBe(false);
    expect(InboxReadBodySchema.safeParse({ ids: Array.from({ length: 501 }, (_, i) => `n${i}`) }).success).toBe(false);
  });
});

describe('query schemas', () => {
  it('InboxQuery coerces limit and applies the default', () => {
    expect(InboxQuerySchema.parse({})).toEqual({ limit: 30 });
    expect(InboxQuerySchema.parse({ limit: '10', before: '2024-05-01T00:00:00Z' })).toEqual({ limit: 10, before: '2024-05-01T00:00:00Z' });
    expect(InboxQuerySchema.safeParse({ limit: '1000' }).success).toBe(false);
  });

  it('ChallengeFeedQuery takes a page size up to FEED_PAGE_MAX, and an id only with its instant', () => {
    expect(ChallengeFeedQuerySchema.parse({})).toEqual({ limit: 40 });
    const cursor = { before: '2026-01-05T08:59:20.000Z', beforeId: 'e-1' };
    expect(ChallengeFeedQuerySchema.parse({ ...cursor, userId: 'u-1', limit: '80' })).toEqual({ ...cursor, userId: 'u-1', limit: 80 });
    expect(ChallengeFeedQuerySchema.parse({ before: cursor.before })).toEqual({ before: cursor.before, limit: 40 });
    expect(issuePaths(ChallengeFeedQuerySchema.safeParse({ beforeId: 'e-1' }))).toEqual(['before']);
    expect(ChallengeFeedQuerySchema.safeParse({ limit: '101' }).success).toBe(false);
    expect(ChallengeFeedQuerySchema.safeParse({ before: 'dün' }).success).toBe(false);
  });

  it('ChallengeListQuery splits comma-separated statuses', () => {
    expect(ChallengeListQuerySchema.parse({})).toEqual({ status: [] });
    expect(ChallengeListQuerySchema.parse({ status: 'active, pending' })).toEqual({ status: ['active', 'pending'] });
    expect(ChallengeListQuerySchema.safeParse({ status: 'active,bogus' }).success).toBe(false);
  });

  it('UserSearchQuery drops the @ a shared username comes with', () => {
    expect(UserSearchQuerySchema.parse({ q: '@seyma' })).toEqual({ q: 'seyma' });
    expect(UserSearchQuerySchema.parse({ q: ' @ seyma ' })).toEqual({ q: 'seyma' });
    expect(UserSearchQuerySchema.parse({ q: '@@Şeyma' })).toEqual({ q: 'Şeyma' });
    // what is left is searched as typed: the folding is the route's
    expect(UserSearchQuerySchema.parse({ q: 'Özge Çağ' })).toEqual({ q: 'Özge Çağ' });
    expect(UserSearchQuerySchema.safeParse({ q: '@' }).success).toBe(false);
    expect(UserSearchQuerySchema.safeParse({ q: ' @@ ' }).success).toBe(false);
    expect(UserSearchQuerySchema.safeParse({ q: '' }).success).toBe(false);
    expect(UserSearchQuerySchema.safeParse({ q: `@${'a'.repeat(40)}` }).success).toBe(true);
    expect(UserSearchQuerySchema.safeParse({ q: 'a'.repeat(41) }).success).toBe(false);
  });
});

describe('register accepts an optional vulgarity level', () => {
  const base = {
    username: 'mustafa',
    password: 'koydum123',
    displayName: 'Mustafa',
    timezone: 'Europe/Istanbul',
  };

  it('defaults to undefined when the field is absent', () => {
    const parsed = RegisterBodySchema.parse(base);
    expect(parsed.vulgarityMax).toBeUndefined();
  });

  it('keeps a valid level', () => {
    expect(RegisterBodySchema.parse({ ...base, vulgarityMax: 3 }).vulgarityMax).toBe(3);
  });

  it('rejects a level outside 1..3', () => {
    expect(RegisterBodySchema.safeParse({ ...base, vulgarityMax: 4 }).success).toBe(false);
    expect(RegisterBodySchema.safeParse({ ...base, vulgarityMax: 0 }).success).toBe(false);
  });
});
