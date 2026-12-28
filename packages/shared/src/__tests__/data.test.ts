import { describe, expect, it } from 'vitest';

import {
  BADGE_FAMILIES,
  BADGES,
  CHALLENGE_TYPES,
  METRIC_TYPES,
  MICROCOPY,
  MICROCOPY_KEYS,
  TAGLINE,
  TAUNTS,
} from '../index';
import {
  badgeEarned,
  badgeLadder,
  badgeLevel,
  badgeStatKey,
  badgeTarget,
  badgeTitle,
  evaluateBadges,
  t,
} from '../copy';
import {
  CATEGORY_LABELS_TR,
  MORNING_CHECKIN_TYPE_KEYS,
  deadlineFitsWindow,
  effectiveDeadline,
  getChallengeType,
  nextDayStartTime,
  requireChallengeType,
} from '../catalog';
import { containsBanned } from '../banned';
import { pickTaunt, renderTaunt, resolveTauntForRecipient, tauntsAtLevel, tauntsFor } from '../taunts';
import type { BadgeStats, TauntContext, VulgarityLevel } from '../types';

const CONTEXTS: TauntContext[] = ['win', 'win_big', 'win_close', 'tie', 'poke', 'streak', 'revenge', 'reply'];
const LEVELS: VulgarityLevel[] = [1, 2, 3];

const emptyStats: BadgeStats = {
  wins: 0,
  losses: 0,
  ties: 0,
  tauntsSent: 0,
  tauntsReceived: 0,
  stepsSingleDayMax: 0,
  focusTotalMinutes: 0,
  checkinsStreakMax: 0,
  disputesWon: 0,
  challengesPlayed: 0,
  pokesSent: 0,
  revengeWins: 0,
};

describe('challenge catalog', () => {
  it('has enough types and unique snake_case keys', () => {
    expect(CHALLENGE_TYPES.length).toBeGreaterThanOrEqual(16);
    const keys = CHALLENGE_TYPES.map((c) => c.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const key of keys) expect(key).toMatch(/^[a-z][a-z0-9_]*$/);
  });

  it('names no hour in a check-in description: the çelınc may set another one', () => {
    // the rules card puts the description right above "⏰ Her gün saat 06:30 olmadan…"
    const hourWords = /(bir|iki|üç|dört|beş|altı|yedi|sekiz|dokuz|on)(den|dan|ten|tan) önce/i;
    const checkins = CHALLENGE_TYPES.filter((type) => type.metricType === 'checkin_deadline');
    expect(checkins.length).toBeGreaterThan(0);
    for (const type of checkins) {
      for (const text of [type.descriptionTr, type.descriptionPoliteTr ?? '']) {
        expect(text, type.key).not.toMatch(/\d{1,2}[:.]\d{2}/);
        expect(text, type.key).not.toMatch(hourWords);
      }
    }
  });

  it('keeps direction consistent with the metric type', () => {
    for (const type of CHALLENGE_TYPES) {
      const expected = type.metricType === 'manual_lower_is_better' ? 'lower' : 'higher';
      expect({ key: type.key, direction: type.direction }).toEqual({ key: type.key, direction: expected });
    }
  });

  it('gives every check-in type a deadline and every lower-is-better type a penalty', () => {
    for (const type of CHALLENGE_TYPES) {
      if (type.metricType === 'checkin_deadline') {
        expect(type.defaultDeadlineTime).toMatch(/^\d{2}:\d{2}$/);
        // the fallback effectiveDeadline() hands out has to be one a check-in can meet
        expect({ key: type.key, fits: deadlineFitsWindow(type, type.defaultDeadlineTime!) }).toEqual({ key: type.key, fits: true });
      }
      if (type.metricType === 'manual_lower_is_better') {
        expect(type.missingDayPenalty).toBeGreaterThan(0);
      }
    }
  });

  it('bounds every type with sane caps', () => {
    for (const type of CHALLENGE_TYPES) {
      expect(type.maxPerEntry).toBeGreaterThan(0);
      expect(type.maxPerDay).toBeGreaterThanOrEqual(type.maxPerEntry);
      expect(type.defaultDurationDays).toBeGreaterThanOrEqual(1);
      expect(type.defaultDurationDays).toBeLessThanOrEqual(60);
    }
  });

  it('marks the counts that have no fraction, and only those', () => {
    // a step, a push-up, a floor, a page, a minute; 0,5 km, half a glass and
    // half a portion mean something
    const whole = CHALLENGE_TYPES.filter((type) => type.wholeNumbers).map((type) => type.key);
    expect(whole.sort()).toEqual(
      ['adim_yarisi', 'dil_pratigi', 'ekran_suresi_beyani', 'kitap_sayfa', 'merdiven_kati', 'sinav_sayisi'].sort()
    );
  });

  it('labels every category it uses', () => {
    for (const type of CHALLENGE_TYPES) {
      expect(CATEGORY_LABELS_TR[type.category]).toBeTruthy();
    }
  });

  it('reads a check-in deadline outside the window as the type default', () => {
    const erkenYat = requireChallengeType('erken_yat');
    expect(effectiveDeadline(erkenYat, '23:30')).toBe('23:30');
    expect(effectiveDeadline(erkenYat, '00:00')).toBe('23:00');
    expect(effectiveDeadline(erkenYat, '19:00')).toBe('23:00');
    expect(effectiveDeadline(erkenYat, null)).toBe('23:00');
    expect(effectiveDeadline(erkenYat, '7:00')).toBe('23:00');
    const erkenKus = requireChallengeType('erken_kus');
    expect(effectiveDeadline(erkenKus, '06:30')).toBe('06:30');
    expect(effectiveDeadline(erkenKus, '03:59')).toBe('07:00');
  });

  it("starts a check-in çelınc on a later day when its window opens, so the first deadline can be met", () => {
    expect(nextDayStartTime(requireChallengeType('erken_kus'))).toBe('04:00');
    expect(nextDayStartTime(requireChallengeType('yatak_toplama'))).toBe('05:00');
    // its 19:00 window is far off: the 09:00 every çelınc started at stays
    expect(nextDayStartTime(requireChallengeType('erken_yat'))).toBe('09:00');
    expect(nextDayStartTime(requireChallengeType('adim_yarisi'))).toBe('09:00');
    expect(nextDayStartTime(undefined)).toBe('09:00');
    for (const type of CHALLENGE_TYPES) {
      if (type.metricType !== 'checkin_deadline') continue;
      // the first day's deadline is still ahead when it starts
      expect({ key: type.key, early: nextDayStartTime(type) <= type.defaultDeadlineTime! }).toEqual({ key: type.key, early: true });
    }
  });

  it('counts only the morning check-ins as getting up', () => {
    // the "erken kalkma" ladder reads these; an Erken Yatma Sözü night is not a morning
    expect([...MORNING_CHECKIN_TYPE_KEYS].sort()).toEqual(['erken_kus', 'yatak_toplama']);
  });

  it('gives every yes/no type its own question and answers, and the rules name those buttons', () => {
    // a shared "Yaptım / Yapmadım" read backwards in "Dumansız Günler": no
    // cigarette, "Yapmadım", a clean day thrown away
    const booleans = CHALLENGE_TYPES.filter((type) => type.metricType === 'daily_boolean');
    expect(booleans.length).toBeGreaterThan(0);
    for (const type of booleans) {
      expect(type.askTr, type.key).toMatch(/\?$/);
      expect(type.yesTr, type.key).toBeTruthy();
      expect(type.noTr, type.key).toBeTruthy();
      // the screen adds the ✅ / ❌ itself
      expect(`${type.yesTr}${type.noTr}`, type.key).not.toMatch(/[✅❌]/u);
      expect(type.howMeasuredTr, type.key).toContain(`'${type.yesTr}'`);
      expect(type.howMeasuredTr, type.key).toContain(`'${type.noTr}'`);
    }
    for (const type of CHALLENGE_TYPES) {
      if (type.yesTr === 'Yaptım') continue;
      for (const text of [type.descriptionTr, type.descriptionPoliteTr, type.howMeasuredTr]) {
        expect(text, type.key).not.toMatch(/'Yap(tı|madı)m'/);
      }
    }
  });

  it('tells a step çelınc that an Android counts with the app closed, unless its Play services are old', () => {
    // the Recording API counts on every phone with current Play services; only
    // the oldest count just while KOYDUM is open (README, "Adım sayımı")
    const rules = getChallengeType('adim_yarisi')?.howMeasuredTr ?? '';
    expect(rules).not.toContain('kurulu değilse adımlar sadece uygulama açıkken');
    expect(rules).toContain('uygulama kapalıyken de sayar');
    expect(rules).toContain('Play hizmetleri eski bir telefonda adımlar sadece uygulama açıkken sayılır');
  });

  it('looks types up by key', () => {
    const first = CHALLENGE_TYPES[0];
    expect(getChallengeType(first.key)).toEqual(first);
    expect(getChallengeType('yok_boyle_bir_sey')).toBeUndefined();
    expect(() => requireChallengeType('yok_boyle_bir_sey')).toThrow();
    // Object.prototype's members are no types
    for (const key of ['constructor', 'toString', '__proto__', 'hasOwnProperty', 'valueOf']) {
      expect(getChallengeType(key)).toBeUndefined();
      expect(() => requireChallengeType(key)).toThrow(/Unknown challenge type/);
    }
  });
});

describe('taunts', () => {
  it('covers every context at every level', () => {
    for (const context of CONTEXTS) {
      for (const level of LEVELS) {
        expect(TAUNTS.filter((x) => x.context === context && x.level === level).length).toBeGreaterThan(0);
      }
    }
  });

  it('has unique ids and stays inside the notification size budget', () => {
    const ids = TAUNTS.map((x) => x.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const taunt of TAUNTS) {
      expect(taunt.title.length).toBeLessThanOrEqual(30);
      expect(taunt.body.length).toBeLessThanOrEqual(160);
    }
  });

  it('names the winner somewhere: the title or the body has to say who is talking', () => {
    for (const taunt of TAUNTS) {
      expect(`${taunt.title} ${taunt.body}`, taunt.id).toContain('{winner}');
    }
  });

  it('only uses known placeholders', () => {
    const allowed = new Set([
      'winner', 'loser', 'metric', 'winnerScore', 'loserScore', 'diff', 'unit', 'challenge',
    ]);
    for (const taunt of TAUNTS) {
      for (const match of `${taunt.title} ${taunt.body}`.matchAll(/\{([a-zA-Z]+)\}/g)) {
        expect({ id: taunt.id, key: match[1], known: allowed.has(match[1]) }).toEqual({
          id: taunt.id,
          key: match[1],
          known: true,
        });
      }
    }
  });

  it('never ships banned content', () => {
    for (const taunt of TAUNTS) {
      expect({ id: taunt.id, banned: containsBanned(`${taunt.title} ${taunt.body}`) }).toEqual({
        id: taunt.id,
        banned: false,
      });
    }
  });

  it('renders every placeholder it is given', () => {
    const rendered = renderTaunt(
      { title: 'KOYDUM MU?', body: '{winner} sana {diff} {unit} fark attı. {loser} yedin.' },
      {
        winner: 'Mustafa',
        loser: 'Ali',
        metric: 'adım',
        winnerScore: '12.430',
        loserScore: '4.201',
        diff: '8.229',
        unit: 'adım',
        challenge: 'Adım Yarışı',
      }
    );
    expect(rendered.body).toBe('Mustafa sana 8.229 adım fark attı. Ali yedin.');
  });

  it('picks deterministically with a seed', () => {
    expect(pickTaunt('win', 3, 7).id).toBe(pickTaunt('win', 3, 7).id);
  });

  it('never returns a template above the recipient ceiling', () => {
    for (const level of LEVELS) {
      expect(tauntsFor('win', level).every((x) => x.level <= level)).toBe(true);
    }
    const harsh = TAUNTS.find((x) => x.level === 3 && x.context === 'win');
    const resolved = resolveTauntForRecipient(harsh?.id, 'win', 1, 3);
    expect(resolved.level).toBeLessThanOrEqual(1);
  });

  it('gives the loser an answer at every level, addressed to the winner and signed by them', () => {
    for (const level of LEVELS) {
      const pool = TAUNTS.filter((x) => x.context === 'reply' && x.level === level);
      expect(pool.length, `level ${level}`).toBeGreaterThanOrEqual(2);
      for (const template of pool) {
        // the reader is the winner: the line talks to them and the title says who answered
        expect(template.body, template.id).toContain('{winner}');
        expect(template.title, template.id).toContain('{loser}');
        expect(template.metrics, template.id).toBeUndefined();
      }
    }
  });

  it('gives a tie\'s co-leaders lines to each other at every level, signed by the sender', () => {
    for (const level of LEVELS) {
      const pool = TAUNTS.filter((x) => x.context === 'tie' && x.level === level);
      expect(pool.length, `level ${level}`).toBeGreaterThanOrEqual(2);
      for (const template of pool) {
        // {winner} is the sender in a tie, {loser} the one reading it
        expect(template.title, template.id).toContain('{winner}');
        expect(template.body, template.id).toContain('{loser}');
        // one person talking to one, not the app announcing to both
        expect(template.body, template.id).not.toMatch(/açın|oynayın|İsterseniz/);
      }
    }
  });
});

describe('taunts fit the çelınc they land on', () => {
  const WALKING = /yürü|koştur|dolaş|dolan|telefonu evde|gez(iyo|meye)|koltu[kğ]|kanepe|terlik|ayakkabı|buzdolab|tuvalet|bakkal|ekme[kğ]|adım at/i;
  const CONTEXTS: TauntContext[] = ['win', 'win_big', 'win_close', 'tie', 'poke', 'streak', 'revenge', 'reply'];
  const OTHER_METRICS = ['focus_minutes', 'checkin_deadline', 'daily_boolean', 'manual_count', 'manual_lower_is_better'] as const;

  it('never offers a walking line on a çelınc that is not about steps', () => {
    for (const metric of OTHER_METRICS) {
      for (const context of CONTEXTS) {
        for (const template of tauntsFor(context, 3, metric)) {
          expect(WALKING.test(`${template.title} ${template.body}`), `${metric}/${template.id}`).toBe(false);
        }
      }
    }
  });

  it('still leaves every pool non-empty for every metric and level', () => {
    for (const metric of [...OTHER_METRICS, 'auto_steps'] as const) {
      for (const context of CONTEXTS) {
        for (const level of [1, 2, 3] as VulgarityLevel[]) {
          expect(tauntsFor(context, level, metric).length, `${metric}/${context}/${level}`).toBeGreaterThan(0);
        }
      }
    }
  });

  it('never says "sabahtan beri": a score is the whole çelınc, not today', () => {
    // on day 4 of a step çelınc it is four days of steps, on a check-in it is
    // days, on screen time a daily average
    for (const template of TAUNTS) {
      expect(`${template.title} ${template.body}`, template.id).not.toMatch(/sabahtan/i);
    }
  });

  it('never calls a poke\'s çelınc lost: the one poked is behind now and can still turn it', () => {
    // and "bugün" is wrong for a çelınc that runs a week
    for (const template of TAUNTS.filter((candidate) => candidate.context === 'poke')) {
      expect(`${template.title} ${template.body}`, template.id).not.toMatch(/belli oldu|bugün zoka/i);
    }
  });

  it('never tells a screen-time player to add more', () => {
    for (const context of CONTEXTS) {
      for (const template of tauntsFor(context, 3, 'manual_lower_is_better')) {
        expect(`${template.title} ${template.body}`, template.id).not.toMatch(/\bekle/i);
      }
    }
  });

  it('leaves the sender at least five pokes to choose from on every çelınc, at every level', () => {
    for (const metric of METRIC_TYPES) {
      for (const level of [1, 2, 3] as VulgarityLevel[]) {
        expect(tauntsAtLevel('poke', level, metric).length, `${metric}/${level}`).toBeGreaterThanOrEqual(5);
      }
    }
  });

  it('names an untitled çelınc once: its title is the type name, the same as {metric}', () => {
    // created without a title, a çelınc is called by its type's name, so l2_poke_02
    // read "Su Bardağı Yarışı bitmedi, Su Bardağı Yarışı tarafında bir hareket göreyim."
    const name = 'Su Bardağı Yarışı';
    for (const template of TAUNTS) {
      const { title, body } = renderTaunt(template, {
        winner: 'Can',
        loser: 'Ali',
        metric: name,
        winnerScore: '12',
        loserScore: '4',
        diff: '8',
        unit: 'bardak',
        challenge: name,
      });
      expect(`${title} ${body}`.split(name).length - 1, template.id).toBeLessThanOrEqual(1);
    }
  });

  it('swaps a requested walking line for one that fits', () => {
    const swapped = resolveTauntForRecipient('l3_poke_07', 'poke', 3, 1, 'manual_lower_is_better');
    expect(swapped.id).not.toBe('l3_poke_07');
    expect(swapped.context).toBe('poke');
    expect(resolveTauntForRecipient('l3_poke_07', 'poke', 3, 1, 'auto_steps').id).toBe('l3_poke_07');
  });
});

describe('copy and badges', () => {
  it('defines all microcopy keys at three levels', () => {
    for (const key of MICROCOPY_KEYS) {
      const entry = MICROCOPY[key];
      expect(entry).toBeDefined();
      expect(entry.level1.length).toBeGreaterThan(0);
      expect(entry.level2.length).toBeGreaterThan(0);
      expect(entry.level3.length).toBeGreaterThan(0);
    }
    expect(t('home_empty', 1)).toBe(MICROCOPY.home_empty.level1);
    expect(t('home_empty', 3)).toBe(MICROCOPY.home_empty.level3);
    expect(TAGLINE.level2.length).toBeGreaterThan(0);
  });

  it('explains both permissions on the last welcome slide, at every level', () => {
    expect(MICROCOPY_KEYS).toContain('onboarding_4');
    for (const level of [1, 2, 3] as const) {
      expect(t('onboarding_4', level)).toMatch(/bildirim/i);
      expect(t('onboarding_4', level)).toMatch(/adım/i);
    }
  });

  it('keeps polite copy free of the loud words', () => {
    for (const key of MICROCOPY_KEYS) {
      expect({ key, level1: MICROCOPY[key].level1 }).toEqual({
        key,
        level1: expect.not.stringMatching(/\b(lan|koydum|sapla|yedin)\b/i) as unknown as string,
      });
    }
  });

  it('awards no badge on an empty profile', () => {
    expect(evaluateBadges(emptyStats)).toEqual([]);
  });

  it('evaluates every badge rule against a known stat key', () => {
    const loaded: BadgeStats = {
      wins: 999,
      losses: 999,
      ties: 999,
      tauntsSent: 999,
      tauntsReceived: 999,
      stepsSingleDayMax: 999_999,
      focusTotalMinutes: 999_999,
      checkinsStreakMax: 999,
      disputesWon: 999,
      challengesPlayed: 999,
      pokesSent: 999,
      revengeWins: 999,
    };
    for (const badge of BADGES) {
      expect({ key: badge.key, earned: badgeEarned(badge, loaded) }).toEqual({ key: badge.key, earned: true });
    }
    expect(evaluateBadges(loaded).length).toBe(BADGES.length);
  });

  it('only references stat keys that SPEC 1.5 defines', () => {
    const known = new Set(Object.keys(emptyStats));
    for (const badge of BADGES) {
      for (const clause of badge.rule.split('&&')) {
        const key = /^[a-zA-Z_]+/.exec(clause.trim())?.[0] ?? '';
        expect({ badge: badge.key, key, known: known.has(key) }).toEqual({ badge: badge.key, key, known: true });
      }
    }
  });

  it('the rövanş ladder is driven by the revengeWins stat (SPEC 1.5)', () => {
    expect(evaluateBadges({ ...emptyStats, wins: 10, losses: 10 })).not.toContain('rovans_1');
    expect(evaluateBadges({ ...emptyStats, revengeWins: 2 })).not.toContain('rovans_1');
    expect(evaluateBadges({ ...emptyStats, revengeWins: 3 })).toContain('rovans_1');
    expect(evaluateBadges({ ...emptyStats, revengeWins: 10 })).toContain('rovans_2');
  });

  it('awards exactly the badges whose threshold is met', () => {
    const earned = evaluateBadges({ ...emptyStats, wins: 5 });
    expect(earned).toContain('koyus_1');
    expect(earned).toContain('koyus_2');
    expect(earned).not.toContain('koyus_3');
  });

  it('every badge sits on a ladder with unique, consecutive rungs', () => {
    for (const family of BADGE_FAMILIES) {
      const tiers = BADGES.filter((badge) => badge.family === family)
        .map((badge) => badge.tier)
        .sort((a, b) => a - b);
      expect({ family, tiers }).toEqual({
        family,
        tiers: tiers.map((_, index) => index + 1),
      });
    }
    expect(new Set(BADGES.map((badge) => badge.key)).size).toBe(BADGES.length);
  });

  it('a higher rung always asks for more than the one below it', () => {
    for (const family of BADGE_FAMILIES) {
      const ladder = BADGES.filter((badge) => badge.family === family).sort(
        (a, b) => a.tier - b.tier
      );
      for (let i = 1; i < ladder.length; i += 1) {
        expect({
          family,
          tier: ladder[i].tier,
          climbs: badgeTarget(ladder[i]) > badgeTarget(ladder[i - 1]),
        }).toEqual({ family, tier: ladder[i].tier, climbs: true });
        expect(badgeStatKey(ladder[i])).toBe(badgeStatKey(ladder[i - 1]));
      }
    }
  });

  it('shows earned rungs plus exactly one locked rung per ladder', () => {
    const fresh = badgeLadder(emptyStats);
    // nothing earned: one rung per family, all of them the first
    expect(fresh.every((rung) => !rung.earned && rung.next && rung.badge.tier === 1)).toBe(true);
    expect(fresh).toHaveLength(BADGE_FAMILIES.length);

    const climbing = badgeLadder({ ...emptyStats, wins: 5 });
    const koyus = climbing.filter((rung) => rung.badge.family === 'koyus');
    expect(koyus.map((rung) => rung.badge.key)).toEqual(['koyus_1', 'koyus_2', 'koyus_3']);
    expect(koyus.map((rung) => rung.earned)).toEqual([true, true, false]);
    // "Saplama Mühendisi" has not been earned the right to be seen yet
    expect(climbing.some((rung) => rung.badge.key === 'koyus_4')).toBe(false);
  });

  it('reports how far along the next rung is', () => {
    const rung = badgeLadder({ ...emptyStats, wins: 3 }).find(
      (item) => item.badge.key === 'koyus_2'
    );
    expect(rung).toBeDefined();
    expect({ current: rung?.current, target: rung?.target }).toEqual({ current: 3, target: 5 });
    expect(rung?.progress).toBeCloseTo(0.6);
  });

  it('never hands a "Nazik" reader a level-3 badge name', () => {
    for (const badge of BADGES) {
      expect({ key: badge.key, ...badgeTitle(badge, 1) }).toEqual({
        key: badge.key,
        name: expect.not.stringMatching(/apla|koy|🍆/iu) as unknown as string,
        emoji: expect.not.stringMatching(/🍆/u) as unknown as string,
      });
    }
    expect(badgeTitle(BADGES.find((badge) => badge.key === 'koyus_1')!, 1)).toEqual({ name: 'İlk Zafer', emoji: '🏆' });
    // the other levels keep the name people screenshot; the key never changes
    expect(badgeTitle(BADGES.find((badge) => badge.key === 'koyus_1')!, 2)).toEqual({ name: 'Çırak Saplamacı', emoji: '🍆' });
    expect(badgeTitle(BADGES.find((badge) => badge.key === 'adim_1')!, 1)).toEqual({ name: 'Yola Çıktın', emoji: '🥾' });
  });

  it('reports how high each ladder has been climbed', () => {
    const earned = evaluateBadges({ ...emptyStats, wins: 20 });
    expect(badgeLevel('koyus', earned)).toBe(3);
    expect(badgeLevel('adim', earned)).toBe(0);
  });
});
