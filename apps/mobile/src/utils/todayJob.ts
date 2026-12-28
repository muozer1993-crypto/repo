import {
  addDays,
  effectiveDeadline,
  isBeforeOrEqualHHmm,
  localTimeHHmm,
  type Challenge,
  type ChallengeSummary,
  type ChallengeType,
  type Entry,
  type EntrySource,
} from '@koydum/shared';

import { clampToMyDays, cutShortOn, resolveTimezone, safeDayKey, safeDayKeysBetween, safeTodayKey } from '@/utils/datetime';
import { dropFloatNoise } from '@/utils/format';

/**
 * What a çelınc asks of the reader TODAY, worked out in one place.
 *
 * The home screen's first card ("bugün iki işin var") and the çelınc page's
 * first card are two views of the same answer. When each screen read the
 * entries its own way the page could say "Bugün geldin ✅" over "Geç kaldın",
 * and offered "Geldim" long after the hour it could count. Everything here is
 * pure: the clock, the day and the entries come in, so both screens and the
 * tests ask the same question.
 */

/** Rows the phone writes itself (the server's `fanOutDeviceDays`), as opposed to a number somebody typed. */
export const PHONE_SOURCES: ReadonlySet<EntrySource> = new Set(['pedometer', 'health_connect', 'usage_stats']);

/** What the reader's hands have to do for one day of a çelınc. */
export type JobKind =
  /** two answers, one tap (the yes/no types) */
  | 'yesno'
  /** a counter that adds up over the day: a tap adds one, the form takes any number */
  | 'count'
  /** "Geldim", inside the type's hours */
  | 'checkin'
  /** one number a day, typed on the entry form */
  | 'typed'
  /** a focus session, on its own screen */
  | 'focus'
  /** nothing: the phone counts it */
  | 'phone';

/** What this phone counts by itself. `null`: not known yet, read as "it does" so nothing flickers in and out. */
export interface PhoneCounts {
  steps: boolean | null;
  screenTime: boolean | null;
}

/**
 * How a type's day gets its number on THIS phone. Steps and screen time are
 * the phone's to count where it can, and typed by hand where it cannot (no
 * sensor, no permission, an iPhone's screen time).
 */
export function jobKind(type: Pick<ChallengeType, 'metricType' | 'deviceMetric'>, phone: PhoneCounts): JobKind {
  switch (type.metricType) {
    case 'daily_boolean':
      return 'yesno';
    case 'manual_count':
      return 'count';
    case 'checkin_deadline':
      return 'checkin';
    case 'focus_minutes':
      return 'focus';
    case 'auto_steps':
      return phone.steps === false ? 'typed' : 'phone';
    case 'manual_lower_is_better':
      if (type.deviceMetric === 'screen_time') return phone.screenTime === false ? 'typed' : 'phone';
      return 'typed';
    default:
      // a metric a newer server knows and this app does not: nothing it could offer
      return 'phone';
  }
}

/**
 * An entry of the reader's that is still on the phone, waiting for a
 * connection (services/offlineQueue's `PendingEntry.body`, as much of it as
 * matters here). The server has not seen it, so it is in no standing yet.
 */
export interface ParkedEntry {
  dayKey: string;
  value: number;
  source: string;
  clientTime: string;
}

/** One çelınc on one day, as the reader's phone sees it. */
export interface DayContext {
  challenge: Pick<Challenge, 'endsAt' | 'deadlineTime' | 'proofRequired'>;
  type: ChallengeType;
  /** the reader's own entries (`ChallengeDetail.myEntries`) */
  myEntries: readonly Entry[];
  /** what waits in the offline queue for this çelınc; none when left out */
  parked?: readonly ParkedEntry[];
  /** today's key in the zone the server counts the reader's days in on this çelınc */
  today: string;
  /**
   * The days the server scores the reader on (`clampToMyDays`). Empty when
   * they could not be worked out: every day counts then.
   */
  dayKeys: readonly string[];
  tz: string;
  now: Date;
}

/** Today is not one of the reader's days: their first is still to come, or their last has passed. */
export interface OutsideDay {
  state: 'outside';
  side: 'before' | 'after';
}

function outside(ctx: Pick<DayContext, 'dayKeys' | 'today'>, dayKey: string = ctx.today): OutsideDay | null {
  if (ctx.dayKeys.length === 0 || ctx.dayKeys.includes(dayKey)) return null;
  const first = ctx.dayKeys[0];
  return { state: 'outside', side: first !== undefined && dayKey < first ? 'before' : 'after' };
}

function parkedOn(ctx: Pick<DayContext, 'parked'>, dayKey: string): ParkedEntry[] {
  return (ctx.parked ?? []).filter((item) => item.dayKey === dayKey);
}

/**
 * The day context of a çelınc for its reader: the zone, the days and "today"
 * exactly as the çelınc's own page works them out, so a row on the home screen
 * and the page can never disagree about which day it is.
 */
export function dayContextOf(
  summary: Pick<ChallengeSummary, 'challenge' | 'myDays'> & { myEntries: readonly Entry[] },
  type: ChallengeType,
  tz: string,
  now: Date,
  parked?: readonly ParkedEntry[]
): DayContext {
  return {
    challenge: summary.challenge,
    type,
    myEntries: summary.myEntries,
    parked,
    today: safeTodayKey(tz, now),
    dayKeys: clampToMyDays(safeDayKeysBetween(summary.challenge.startsAt, summary.challenge.endsAt, tz), summary.myDays),
    tz,
    now,
  };
}

/* --------------------------------------------------------------- check-in */

export type CheckinToday =
  | OutsideDay
  /** the type's hours have not opened yet: a "Geldim" now would be refused (`checkin_too_early`) */
  | { state: 'early'; opens: string; deadline: string }
  /** "Geldim" counts right now; `cutAt` when the çelınc ends before today's deadline does */
  | { state: 'open'; deadline: string; cutAt: Date | null }
  /** in, and on time */
  | { state: 'done'; entry: Entry }
  /** in, but after the hour: the day is recorded and counts for nothing */
  | { state: 'late'; entry: Entry }
  /** friends upheld an itiraz on today's check-in */
  | { state: 'rejected'; entry: Entry }
  /** the hour passed with no check-in: nothing left to press today */
  | { state: 'missed'; deadline: string }
  /**
   * "Geldim" was pressed with no connection and waits on the phone. A server
   * that slept through it goes by `clientTime`, the moment of the tap, so the
   * day is not lost yet, whatever the clock says now; another tap sends it
   * again with the same time.
   */
  | { state: 'queued'; clientTime: string; deadline: string };

/**
 * Today's check-in, by the server's own rule (services/entries.ts): one a day,
 * refused before the type's `checkinWindowStart`, on time up to the last
 * second of the deadline's minute, and late after it. A late one is a row
 * worth 0, so once the hour has passed there is nothing to gain by pressing:
 * the day is `missed`, and the button goes.
 */
export function checkinToday(ctx: DayContext): CheckinToday {
  const entry = ctx.myEntries.find((e) => e.dayKey === ctx.today);
  if (entry) {
    if (entry.status === 'rejected') return { state: 'rejected', entry };
    return entry.value > 0 && entry.late !== true ? { state: 'done', entry } : { state: 'late', entry };
  }
  const out = outside(ctx);
  if (out) return out;
  const deadline = effectiveDeadline(ctx.type, ctx.challenge.deadlineTime);
  const waiting = parkedOn(ctx, ctx.today).find((item) => item.source === 'checkin');
  if (waiting) return { state: 'queued', clientTime: waiting.clientTime, deadline };
  const local = localTimeHHmm(ctx.now, resolveTimezone(ctx.tz));
  const opens = ctx.type.checkinWindowStart;
  if (opens && local !== opens && isBeforeOrEqualHHmm(local, opens)) return { state: 'early', opens, deadline };
  if (!isBeforeOrEqualHHmm(local, deadline)) return { state: 'missed', deadline };
  // The end can come before today's deadline: in London an Istanbul erken_yat's
  // last evening ends at 20:59, and a 22:30 tap is refused.
  const cutAt = cutShortOn(ctx.challenge.endsAt, ctx.today, ctx.tz, deadline);
  if (cutAt && ctx.now.getTime() > cutAt.getTime()) return { state: 'missed', deadline };
  return { state: 'open', deadline, cutAt };
}

/**
 * The reader's next check-in day after today, when the çelınc has one: the
 * morning a "yarın dürt beni" is about. Null on the last day.
 */
export function nextCheckinDay(ctx: Pick<DayContext, 'challenge' | 'dayKeys' | 'today' | 'tz'>): string | null {
  const tomorrow = addDays(ctx.today, 1);
  if (ctx.dayKeys.length > 0) return ctx.dayKeys.includes(tomorrow) ? tomorrow : null;
  const last = safeDayKey(ctx.challenge.endsAt, ctx.tz);
  return last !== null && tomorrow <= last ? tomorrow : null;
}

/* ----------------------------------------------------------------- yes/no */

export type YesNoDay =
  | OutsideDay
  | { state: 'open' }
  /**
   * Answered: `yes` is the day that counts (value 1), whatever the type calls
   * it. `queued`: the answer shown is still on the phone, the server has an
   * older one or none.
   */
  | { state: 'yes' | 'no'; queued: boolean }
  /** friends upheld an itiraz on it: it counts for nothing and cannot be changed */
  | { state: 'rejected'; entry: Entry };

/**
 * One day of a yes/no çelınc. The server keeps one row a day and takes it
 * again, so an answer can be changed by pressing the other button, today and
 * for yesterday; only a day friends threw out is closed.
 */
export function yesNoDay(
  ctx: Pick<DayContext, 'myEntries' | 'dayKeys' | 'today' | 'parked'>,
  dayKey: string = ctx.today
): YesNoDay {
  const entry = ctx.myEntries.find((e) => e.dayKey === dayKey);
  if (entry?.status === 'rejected') return { state: 'rejected', entry };
  // the last tap is the answer, and one made with no connection is the last
  const waiting = parkedOn(ctx, dayKey).filter((item) => item.source === 'manual');
  const last = waiting[waiting.length - 1];
  if (last) return { state: last.value === 1 ? 'yes' : 'no', queued: true };
  if (entry) return { state: entry.value === 1 ? 'yes' : 'no', queued: false };
  return outside(ctx, dayKey) ?? { state: 'open' };
}

/* ---------------------------------------------------------------- counter */

/** +1 / +5 / +10, scaled down for small caps and up for very generous ones. */
export function quickAdds(maxPerEntry: number): number[] {
  const cap = Math.max(1, Math.floor(maxPerEntry));
  const presets = cap >= 400 ? [10, 25, 50] : cap >= 100 ? [5, 10, 25] : [1, 5, 10];
  return presets.filter((value) => value <= cap);
}

export interface CountToday {
  /** what today adds up to so far, without the rows friends threw out */
  total: number;
  /** how much of the day's cap is left */
  remaining: number;
  /**
   * What one tap adds, the smallest of `quickAdds`. Null when a tap cannot
   * add: the çelınc wants a photo with every entry (the form takes it), or the
   * day's cap is reached.
   */
  step: number | null;
  /** the day's cap is reached: nothing more is taken today */
  full: boolean;
  /** what waits on the phone for a connection on top of `total`, already taken off `remaining` */
  queued: number;
}

/** Today on a counter çelınc (water, floors, pages): entries add up until the type's daily cap. */
export function countToday(ctx: Pick<DayContext, 'challenge' | 'type' | 'myEntries' | 'today' | 'parked'>): CountToday {
  const total = ctx.myEntries
    .filter((entry) => entry.dayKey === ctx.today && entry.status !== 'rejected')
    .reduce((sum, entry) => sum + entry.value, 0);
  const queued = parkedOn(ctx, ctx.today).reduce((sum, item) => sum + item.value, 0);
  // without JavaScript's float noise: 14,4 + 59,7 + 15,9 km left a hair under 10 and blocked a "+10" the server takes
  const remaining = Math.max(0, dropFloatNoise(ctx.type.maxPerDay - total - queued));
  const smallest = quickAdds(ctx.type.maxPerEntry)[0];
  const fits = smallest !== undefined && smallest <= remaining + 1e-9;
  return {
    total: dropFloatNoise(total),
    remaining,
    step: !ctx.challenge.proofRequired && fits && smallest !== undefined ? smallest : null,
    // under a cent left prints as a full day, and the entry form says "tavan doldu"
    full: remaining < 0.01,
    queued: dropFloatNoise(queued),
  };
}

/* ------------------------------------------------------ typed, and focus */

export type TypedToday =
  | OutsideDay
  | { state: 'open' }
  | { state: 'done'; entry: Entry }
  /** today's number was typed with no connection and waits on the phone */
  | { state: 'queued'; value: number }
  /** friends threw today's number out: nothing more can be typed for it */
  | { state: 'rejected'; entry: Entry };

/** Today's one number on a çelınc that is typed (a screen-time declaration, steps on a phone that cannot count). */
export function typedToday(ctx: Pick<DayContext, 'myEntries' | 'dayKeys' | 'today' | 'type' | 'parked'>): TypedToday {
  const entry = ctx.myEntries.find((e) => e.dayKey === ctx.today);
  if (entry?.status === 'rejected') return { state: 'rejected', entry };
  const waiting = parkedOn(ctx, ctx.today);
  const last = waiting[waiting.length - 1];
  if (last) return { state: 'queued', value: last.value };
  if (entry) return { state: 'done', entry };
  // only a yes/no or a screen-time day is cut to the reader's days; a typed step day is not
  const clamped = ctx.type.metricType === 'manual_lower_is_better';
  return (clamped ? outside(ctx) : null) ?? { state: 'open' };
}

export interface FocusToday {
  /** today's minutes the server has, without the sessions friends threw out */
  minutes: number;
  /** minutes of sessions still on the phone, waiting for a connection */
  queued: number;
}

/** Today's focus minutes. */
export function focusToday(ctx: Pick<DayContext, 'myEntries' | 'today' | 'parked'>): FocusToday {
  const minutes = ctx.myEntries
    .filter((entry) => entry.dayKey === ctx.today && entry.status !== 'rejected')
    .reduce((sum, entry) => sum + entry.value, 0);
  const queued = parkedOn(ctx, ctx.today).reduce((sum, item) => sum + item.value, 0);
  return { minutes: dropFloatNoise(minutes), queued: dropFloatNoise(queued) };
}

/* ------------------------------------------------------------ the summary */

/** One çelınc's day, whatever its kind: what the home card's row and its count are made from. */
export type TodayJob =
  | { kind: 'yesno'; day: YesNoDay }
  | { kind: 'count'; day: CountToday }
  | { kind: 'checkin'; day: CheckinToday }
  | { kind: 'typed'; day: TypedToday }
  | { kind: 'focus'; day: FocusToday }
  | { kind: 'phone' };

export function todayJob(ctx: DayContext, phone: PhoneCounts): TodayJob {
  const kind = jobKind(ctx.type, phone);
  switch (kind) {
    case 'yesno':
      return { kind, day: yesNoDay(ctx) };
    case 'count':
      return { kind, day: countToday(ctx) };
    case 'checkin':
      return { kind, day: checkinToday(ctx) };
    case 'typed':
      return { kind, day: typedToday(ctx) };
    case 'focus':
      return { kind, day: focusToday(ctx) };
    default:
      return { kind: 'phone' };
  }
}

/**
 * Whether the reader still owes this çelınc something today: what "bugün iki
 * işin var" counts. A check-in whose hours have not opened yet is owed (it is
 * today's, only later); one whose hour has passed is not, and neither is a day
 * friends threw out. A counter is owed until its first entry of the day. What
 * waits on the phone for a connection is done as far as the reader goes.
 */
export function isOwedToday(job: TodayJob): boolean {
  switch (job.kind) {
    case 'yesno':
    case 'typed':
      return job.day.state === 'open';
    case 'checkin':
      return job.day.state === 'open' || job.day.state === 'early';
    case 'count':
      return job.day.total + job.day.queued <= 0 && !job.day.full;
    case 'focus':
      return job.day.minutes + job.day.queued <= 0;
    default:
      return false;
  }
}

/**
 * Whether a çelınc belongs in the card of things done by hand: every kind but
 * the phone's own, on a day that is the reader's. One whose day is `outside`
 * has nothing to show there.
 */
export function isManualToday(job: TodayJob): boolean {
  if (job.kind === 'phone') return false;
  if (job.kind === 'count' || job.kind === 'focus') return true;
  return job.day.state !== 'outside';
}
