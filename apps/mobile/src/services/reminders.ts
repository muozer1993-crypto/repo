import { addDays, getChallengeType, type ChallengeSummary } from '@koydum/shared';
import { Platform } from 'react-native';

import type { ApiClient } from '@/lib/api';
import { StorageKeys, getItem, removeItem, setItem } from '@/lib/storage';
import { localNotifications, type LocalNotifications } from '@/services/expoNotifications';
import { ANDROID_CHANNEL_ID, ensureAndroidChannel, installNotificationHandler } from '@/services/notifications';
import { currentOwnerId, ownerOfToken } from '@/services/offlineQueue';
import { saveChallengeDetail, syncSavedWithList } from '@/services/savedDetails';
import {
  addPokeWish,
  forgetPokeWishes,
  pokeWishes,
  prunePokeWishes,
  removePokeWish,
  type PokeWish,
} from '@/services/tomorrowPoke';
import {
  clampToMyDays,
  cutShortOn,
  resolveTimezone,
  safeDayKey,
  safeDayKeysBetween,
  safeTodayKey,
  zonedInstant,
} from '@/utils/datetime';
import { ASKED_POKE_MINUTES, askedPokeInstant } from '@/utils/tomorrowPoke';

/**
 * Local reminders scheduled on the device itself.
 *
 * The server sends the social notifications ("Mustafa sana koydu"), but two
 * nudges only make sense on the phone because they depend on a wall clock the
 * server would have to guess at, and they must fire even when push is
 * unavailable (Expo Go on Android, no project id, permission denied):
 *
 *  - a check-in challenge whose deadline is at 07:00 needs a poke at 06:30 on
 *    every day it still runs, and none once today's check-in is in;
 *  - a challenge that ends tonight needs a "son saat" warning;
 *  - a step challenge needs a poke right after its end, while the phones'
 *    hour still takes the last day the phone has not sent yet.
 *
 * Only çelınclar the reader accepted get them: the list also carries the ones
 * they were merely invited to, and an unanswered invite has no deadline to miss.
 * Nor does one still waiting for a second yes: it has not started.
 *
 * A fourth rings only for somebody who asked: "Yarın 06.45’te dürt beni" on a
 * check-in çelınc's card, a quarter of an hour before the next day's deadline
 * and on top of that day's own half-hour poke. Every refresh clears what is
 * scheduled and plans it again from the list, which knows nothing of it, so
 * the wish is kept on the phone (services/tomorrowPoke) and planned with the
 * rest; the same switch, cap and logout apply to it.
 *
 * `expo-notifications` is reached through `services/expoNotifications` rather
 * than imported: the barrel throws at import time in Expo Go on Android, and a
 * reminder is never worth taking the app down for.
 *
 * Ayarlar can switch them off ("Saatli çelınc uyarıları"). The switch lives on
 * the phone, not on the account, because only the phone schedules them.
 */

export const REMINDER_KIND = 'koydum.reminder' as const;

type NotificationRequest = Parameters<LocalNotifications['scheduleNotificationAsync']>[0];

interface ScheduledReminder {
  identifier: string;
  challengeId: string;
  kind: 'checkin' | 'last_hour';
}

/** The notification API, but only once it is usable and permitted. */
async function ready(): Promise<LocalNotifications | null> {
  if (Platform.OS === 'web') return null;
  const api = localNotifications();
  if (!api) return null;
  try {
    installNotificationHandler();
    const permission = await api.getPermissionsAsync();
    if (permission.status !== 'granted') return null;
  } catch {
    return null;
  }
  try {
    // Only push registration used to create the channel, and the headless task
    // never registers: reminders scheduled before it existed were never shown.
    await ensureAndroidChannel();
  } catch {
    // one created by an earlier run still carries them
  }
  return api;
}

/** Every reminder this app scheduled, so we can replace them wholesale. */
async function listOurs(api: LocalNotifications): Promise<ScheduledReminder[]> {
  try {
    const scheduled = await api.getAllScheduledNotificationsAsync();
    return scheduled
      .map((item) => {
        const data = item.content.data as Record<string, unknown> | null;
        if (!data || data.kind !== REMINDER_KIND) return null;
        return {
          identifier: item.identifier,
          challengeId: typeof data.challengeId === 'string' ? data.challengeId : '',
          kind: data.reminder === 'checkin' ? ('checkin' as const) : ('last_hour' as const),
        };
      })
      .filter((item): item is ScheduledReminder => item !== null);
  } catch {
    return [];
  }
}

export async function cancelAllReminders(): Promise<void> {
  if (Platform.OS === 'web') return;
  const api = localNotifications();
  if (!api) return;
  for (const reminder of await listOurs(api)) {
    try {
      await api.cancelScheduledNotificationAsync(reminder.identifier);
    } catch {
      // ignore
    }
  }
}

export interface ReminderChallenge {
  id: string;
  title: string;
  startsAt: string;
  endsAt: string;
  metricType: string;
  /** "HH:mm" for check-in challenges */
  deadlineTime: string | null;
  /** "HH:mm" a check-in type's slot opens at (erken_yat's 19:00); none: from midnight */
  windowStart?: string | null;
  /** true when the reader has already done today's check-in */
  doneToday: boolean;
  /**
   * The zone the reader's days are counted in on this çelınc (`myTimezone`):
   * the deadline is that zone's 23:00, not the one the phone moved to since.
   */
  tz: string;
  /** the reader's scored days (`ChallengeSummary.myDays`); absent from an older server */
  myDays?: ChallengeSummary['myDays'];
  /**
   * The days the reader asked a later poke for on top of this çelınc's own
   * (services/tomorrowPoke), each with the deadline the card showed them.
   */
  asked?: readonly Pick<PokeWish, 'day' | 'deadline'>[];
}

const MINUTES_BEFORE_DEADLINE = 30;
/** Check-in slots set per çelınc; every foreground and background run tops them up. */
const CHECKIN_DAYS_AHEAD = 14;
/** iOS keeps only an app's 64 soonest local notifications and drops the rest without a word. */
const MAX_SCHEDULED = 60;
/**
 * How long after a step çelınc's end the "send your last steps" tap comes. Not
 * on the dot: a reading the server gets before its own end does not tell it the
 * last day is in, and a phone clock a minute fast would send just that.
 */
const STEPS_ENDED_PING_MS = 2 * 60_000;

/** One per çelınc and check-in day, so a single day can be taken back. */
function checkinIdentifier(challengeId: string, dayKey: string): string {
  return `koydum-checkin-${challengeId}-${dayKey}`;
}

/** The poke the reader asked for that day, beside the çelınc's own: either can be taken back alone. */
function askedIdentifier(challengeId: string, dayKey: string): string {
  return `koydum-asked-${challengeId}-${dayKey}`;
}

/**
 * Today's slots the reader checked in for on this phone. A refresh that read
 * the list just before the check-in landed would put the slot right back.
 * Keyed by the identifier, so yesterday's entries never match again, until a
 * logout (`clearReminders`) forgets them with the alarms.
 */
const checkedInHere = new Set<string>();

/**
 * What the last list read in this run of the app knew of the çelınclar it
 * sets reminders for, and whose list it was. A poke asked for on a çelınc's
 * card is checked against it there and then (`askedRing`): the card knows the
 * day and the hour, not where the çelınc ends.
 */
let lastList: { ownerId: string | null; byId: Map<string, ReminderChallenge> } | null = null;

/** False once the reader switched the alerts off in Ayarlar; on until then. */
export async function deviceRemindersEnabled(): Promise<boolean> {
  return (await getItem(StorageKeys.deviceRemindersOff)) !== '1';
}

/** Stores the switch only; `refreshReminders` is what acts on it. */
export async function setDeviceRemindersEnabled(enabled: boolean): Promise<void> {
  if (enabled) await removeItem(StorageKeys.deviceRemindersOff);
  else await setItem(StorageKeys.deviceRemindersOff, '1');
}

let refreshQueue: Promise<unknown> = Promise.resolve();

/** The list sets the reminders; a detail fills a check-in copy the phone does not have yet. */
type ReminderClient = Pick<ApiClient, 'challenges'> & Partial<Pick<ApiClient, 'challenge'>>;

/**
 * Asks the server for the reader's open çelınclar and schedules what they need,
 * or clears every reminder, without asking anything, when the alerts are off.
 *
 * One run at a time: the bridge refreshes on every foreground and Ayarlar right
 * after the switch flips, and a run still waiting on the list would otherwise
 * schedule after the one that has just cleared everything.
 *
 * `tz` is the account's zone. Each çelınc counts in its own `myTimezone`, the
 * one pinned when the reader joined; `tz` is only for an older server's list.
 */
export function refreshReminders(
  client: ReminderClient,
  level: 1 | 2 | 3,
  tz: string
): Promise<number> {
  const run = refreshQueue.then(() => refresh(client, level, tz));
  refreshQueue = run.catch(() => undefined);
  return run;
}

/**
 * Clears every reminder after whatever refresh is still running (logout). A
 * refresh waiting on the list holds the old account's token, and that request
 * still succeeds: cancelling straight away would leave its fourteen days of
 * check-in alarms to be scheduled right after, with nothing left to clear them.
 */
export function clearReminders(): Promise<void> {
  const run = refreshQueue.then(() => {
    // The slots the leaving account checked in for here: a çelınc two
    // accounts on this phone share has the same slots for both, and the next
    // one's poke for today was never set. Cleared in the queue, so a "Geldim"
    // that answers while a refresh ahead of this still runs is forgotten too.
    checkedInHere.clear();
    return cancelAllReminders();
  });
  refreshQueue = run.catch(() => undefined);
  return run;
}

/**
 * The check-in copies kept for a cold morning (services/savedDetails) follow
 * the same list the reminders were just set from, so the screen a reminder
 * opens while the PC sleeps shows the yeses that set it. A çelınc with no copy
 * yet (said yes to on the home card) is read once. Never in the reminders' way.
 */
async function keepSavedCopies(client: ReminderClient, summaries: ChallengeSummary[]): Promise<void> {
  try {
    const missing = await syncSavedWithList(summaries);
    if (!client.challenge) return;
    for (const id of missing) await saveChallengeDetail(await client.challenge(id));
  } catch {
    // the next refresh tries again; the screen saves its own read meanwhile
  }
}

async function refresh(client: ReminderClient, level: 1 | 2 | 3, tz: string): Promise<number> {
  if (!(await deviceRemindersEnabled())) {
    await cancelAllReminders();
    return 0;
  }
  const summaries = await client.challenges('active,pending');
  const reminders: ReminderChallenge[] = summaries
    .filter((summary) => summary.me?.status === 'accepted')
    // A `pending` çelınc with the reader alone in it takes no check-in (the
    // server answers `challenge_not_active`) and is cancelled at its end if
    // nobody joins: "30 dakikan kaldı" and "Skorunu girmediysen yersin" rang
    // every morning for a race that had not started. The yes that makes it two
    // is picked up by the refresh it sets off (the yes itself on this phone, a
    // kanka's arriving as a push or through the poll), or else the next one
    // (foreground, background task, drain).
    .filter(
      (summary) =>
        !(
          summary.challenge.status === 'pending' &&
          summary.participants.filter((p) => p.status === 'accepted').length < 2
        )
    )
    .map((summary) => {
      // this çelınc's days as the server counts them (see refreshReminders)
      const zone = resolveTimezone(summary.myTimezone, tz);
      return {
        id: summary.challenge.id,
        title: summary.challenge.title,
        startsAt: summary.challenge.startsAt,
        endsAt: summary.challenge.endsAt,
        metricType: summary.challenge.metricType,
        deadlineTime: summary.challenge.deadlineTime,
        windowStart: getChallengeType(summary.challenge.typeKey)?.checkinWindowStart ?? null,
        doneToday: safeDayKey(summary.me?.lastEntryAt, zone) === safeTodayKey(zone),
        tz: zone,
        myDays: summary.myDays,
      };
    });
  const scheduled = await syncReminders(reminders, level);
  await keepSavedCopies(client, summaries);
  return scheduled;
}

/**
 * Takes back today's check-in poke once the server has the reader's check-in.
 * Without it a check-in at 06:05 still got "30 dakikan kaldı" at 06:30,
 * because nothing refreshed the reminders in between. A parked one keeps it:
 * it has not counted yet, and the poke brings the app (and the queue) back.
 * `tz` is the çelınc's zone (`useChallengeTimezone`), the one its slots are keyed by.
 *
 * Waits its turn behind a refresh that may be about to schedule that very slot.
 */
export function skipTodayCheckinReminder(challengeId: string, tz: string): Promise<void> {
  const identifier = checkinIdentifier(challengeId, safeTodayKey(tz));
  checkedInHere.add(identifier);
  const run = refreshQueue.then(async () => {
    if (Platform.OS === 'web') return;
    const api = localNotifications();
    if (!api) return;
    try {
      await api.cancelScheduledNotificationAsync(identifier);
    } catch {
      // not scheduled (or already rung): nothing to take back
    }
  });
  refreshQueue = run.catch(() => undefined);
  return run;
}

/**
 * Replaces every scheduled reminder with the ones the given challenges need.
 * Safe to call on every refresh: it is idempotent by construction.
 */
export async function syncReminders(
  challenges: ReminderChallenge[],
  level: 1 | 2 | 3,
  now: Date = new Date()
): Promise<number> {
  const api = await ready();
  if (!api) return 0;
  await cancelAllReminders();

  const channel = Platform.OS === 'android' ? { channelId: ANDROID_CHANNEL_ID } : {};
  const planned: { at: number; request: NotificationRequest }[] = [];
  for (const challenge of challenges) {
    for (const slot of checkinSlots(challenge, now)) {
      const identifier = checkinIdentifier(challenge.id, slot.dayKey);
      if (checkedInHere.has(identifier)) continue;
      planned.push({
        at: slot.at.getTime(),
        request: {
          identifier,
          content: {
            title:
              level === 1 ? 'Check-in vakti' : level === 2 ? 'Süre doluyor lan' : 'Koş lan koş 🍆',
            body:
              level !== 1
                ? `${challenge.title}: ${MINUTES_BEFORE_DEADLINE} dakikan kaldı. Check-in yapmazsan bugün sayılmaz.`
                : slot.cut
                  ? `${challenge.title}: çelınc bitiyor. Check-in için ${MINUTES_BEFORE_DEADLINE} dakikan kaldı.`
                  : `${challenge.title}: check-in saati ${challenge.deadlineTime}. ${MINUTES_BEFORE_DEADLINE} dakikan kaldı.`,
            data: { kind: REMINDER_KIND, reminder: 'checkin', challengeId: challenge.id, type: 'reminder' },
            sound: true,
          },
          trigger: { type: api.SchedulableTriggerInputTypes.DATE, date: slot.at, ...channel },
        },
      });
    }

    const endsIn = new Date(challenge.endsAt).getTime() - now.getTime();
    // A step çelınc has nothing to type: what decides it is what the phones
    // send by the end of the hour after it (LIMITS.DEVICE_SETTLE_MS), and an
    // iPhone seldom lets the background task run. One left shut lost its last
    // evening, and with it the race, without a word.
    const steps = challenge.metricType === 'auto_steps';
    const afterEnd = steps && lastDayEndsWithIt(challenge);
    // one hour before the end, but only if that moment is still in the future
    const secondsUntilLastHour = Math.floor((endsIn - 60 * 60_000) / 1000);
    if (Number.isFinite(secondsUntilLastHour) && secondsUntilLastHour > 60) {
      planned.push({
        at: now.getTime() + secondsUntilLastHour * 1000,
        request: {
          content: {
            title: level === 1 ? 'Son bir saat' : 'SON 1 SAAT ⏳',
            body: steps
              ? lastHourStepsBody(challenge.title, level, afterEnd ? 'Bitince' : 'Bitmeden')
              : level === 1
                ? `${challenge.title} bir saat sonra bitiyor. Girişlerini kontrol et.`
                : `${challenge.title} bir saat sonra bitiyor. Skorunu girmediysen gir, sonra ağlama.`,
            data: { kind: REMINDER_KIND, reminder: 'last_hour', challengeId: challenge.id, type: 'reminder' },
            sound: true,
          },
          trigger: {
            type: api.SchedulableTriggerInputTypes.TIME_INTERVAL,
            seconds: secondsUntilLastHour,
            ...channel,
          },
        },
      });
    }

    // Right after the end, the tap that sends the last day: it opens the
    // çelınc, and the app syncs on the way to the front and again on that
    // screen while the result waits. A refresh inside those two minutes sets
    // it again rather than letting the clear before it swallow it.
    const secondsUntilEnded = Math.floor((endsIn + STEPS_ENDED_PING_MS) / 1000);
    if (afterEnd && Number.isFinite(secondsUntilEnded) && secondsUntilEnded > 0) {
      planned.push({
        at: now.getTime() + secondsUntilEnded * 1000,
        request: {
          content: {
            title: level === 1 ? 'Son adımlarını gönder' : level === 2 ? 'Adımlarını yolla ⏳' : 'Adımları yolla 🍆',
            body:
              level === 1
                ? `${challenge.title} bitti. Son adımlarının da sayılması için bir saat içinde dokun.`
                : level === 2
                  ? `${challenge.title} bitti. Bir saat içinde dokun, son adımların gitsin.`
                  : `${challenge.title} bitti. Bir saat içinde dokun, yoksa son adımların yanar, boşuna yürümüş olursun.`,
            data: { kind: REMINDER_KIND, reminder: 'last_hour', challengeId: challenge.id, type: 'reminder' },
            sound: true,
          },
          trigger: {
            type: api.SchedulableTriggerInputTypes.TIME_INTERVAL,
            seconds: secondsUntilEnded,
            ...channel,
          },
        },
      });
    }
  }

  // soonest first: whatever the cap leaves out, a later refresh puts back
  planned.sort((a, b) => a.at - b.at);
  let scheduled = 0;
  for (const { request } of planned.slice(0, MAX_SCHEDULED)) {
    if (await schedule(api, request)) scheduled += 1;
  }
  return scheduled;
}

/**
 * When a check-in çelınc should be poked: 30 minutes before the deadline on
 * each remaining day, counted in the çelınc's zone like the server counts it,
 * or 30 minutes before the end on a day the end cuts before its deadline.
 *
 * This used to be one repeating daily alarm, which knew nothing about the
 * çelınc's window: it kept ringing every morning after the end until the app
 * was next opened. One dated alarm per day cannot outlive the end. A cancel
 * still needs a refresh to take back the days left: the bridge replans on a
 * challenge_cancelled it hears (a push while the app is open, the poll) and on
 * every foreground and background run, so a closed phone, an iPhone above all,
 * can ring for a cancelled çelınc until one of those.
 */
function checkinSlots(challenge: ReminderChallenge, now: Date): { dayKey: string; at: Date; cut: boolean }[] {
  const { tz } = challenge;
  if (challenge.metricType !== 'checkin_deadline' || !challenge.deadlineTime) return [];
  const deadline = minusMinutes(challenge.deadlineTime, 0);
  const at = minusMinutes(challenge.deadlineTime, MINUTES_BEFORE_DEADLINE);
  const open = minusMinutes(challenge.windowStart ?? '00:00', 0);
  const startsAt = Date.parse(challenge.startsAt);
  const endsAt = Date.parse(challenge.endsAt);
  if (!deadline || !at || !open || !Number.isFinite(startsAt) || !Number.isFinite(endsAt)) return [];
  // a 00:10 deadline is poked at 23:40 the evening before
  const eveningBefore = at.hour * 60 + at.minute > deadline.hour * 60 + deadline.minute;

  const today = safeTodayKey(tz, now);
  // not a sliver of a day the server does not score the reader on (`myDays`)
  const days = clampToMyDays(safeDayKeysBetween(challenge.startsAt, challenge.endsAt, tz), challenge.myDays)
    .filter((dayKey) => dayKey > today || (dayKey === today && !challenge.doneToday))
    .slice(0, CHECKIN_DAYS_AHEAD);

  const slots: { dayKey: string; at: Date; cut: boolean }[] = [];
  for (const dayKey of days) {
    const slot = zonedInstant(eveningBefore ? addDays(dayKey, -1) : dayKey, at.hour, at.minute, tz);
    if (!slot) continue;
    // A day the end cuts before its deadline is poked before the end: in
    // London an Istanbul erken_yat's last evening ends at 20:59, and its
    // 22:30 poke would never ring. Not before the slot opens, and not at all
    // when the end comes first: that day has no check-in.
    const cut = cutShortOn(challenge.endsAt, dayKey, tz, challenge.deadlineTime) !== null;
    let time = slot.getTime();
    if (cut) {
      const opens = zonedInstant(dayKey, open.hour, open.minute, tz);
      if (!opens || endsAt <= opens.getTime()) continue;
      time = Math.max(Math.ceil(endsAt / 60_000) * 60_000 - MINUTES_BEFORE_DEADLINE * 60_000, opens.getTime());
    }
    if (time > now.getTime() && time >= startsAt && time < endsAt) slots.push({ dayKey, at: new Date(time), cut });
  }
  return slots;
}

/**
 * Whether the reader's last day of the çelınc is over when it ends. The app
 * snaps an end to the last millisecond of a day in the creator's zone; a reader
 * counted in another zone has that day cut in half, and the server keeps a cut
 * day as it stood at the end (`dayOverByEnd`): only a sync before it counts.
 */
function lastDayEndsWithIt({ endsAt, tz }: ReminderChallenge): boolean {
  const end = Date.parse(endsAt);
  return safeDayKey(new Date(end), tz) !== safeDayKey(new Date(end + 1), tz);
}

/** "Son 1 saat" for a step çelınc: when to open the app, since there is no score to type. */
function lastHourStepsBody(title: string, level: 1 | 2 | 3, when: 'Bitince' | 'Bitmeden'): string {
  if (level === 1) return `${title} bir saat sonra bitiyor. ${when} uygulamayı bir kez aç, son adımların da sayılsın.`;
  if (level === 2) return `${title} bir saat sonra bitiyor. ${when} uygulamayı bir aç, son adımların gitsin.`;
  return `${title} bir saat sonra bitiyor. ${when} uygulamayı açmazsan son adımların yanar, boşuna yürümüş olursun.`;
}

async function schedule(api: LocalNotifications, request: NotificationRequest): Promise<boolean> {
  try {
    await api.scheduleNotificationAsync(request);
    return true;
  } catch {
    return false;
  }
}

/** "07:00" minus 30 minutes → { hour: 6, minute: 30 }; wraps around midnight. */
export function minusMinutes(hhmm: string, minutes: number): { hour: number; minute: number } | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(hhmm);
  if (!match) return null;
  const total = Number(match[1]) * 60 + Number(match[2]) - minutes;
  const wrapped = ((total % 1440) + 1440) % 1440;
  return { hour: Math.floor(wrapped / 60), minute: wrapped % 60 };
}
