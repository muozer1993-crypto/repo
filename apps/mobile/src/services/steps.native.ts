import * as Application from 'expo-application';
import { Pedometer } from 'expo-sensors';
import { Platform } from 'react-native';

import { StorageKeys, getJson, setJson } from '@/lib/storage';
import { ensureRecording, recordedDailySteps, recordingStartedToday, recordingStatus } from '@/services/recordingSteps';
import type { DailySteps, StepAvailability, StepPermissionToAsk, StepSource } from '@/services/steps';
import { compareVersions } from '@/utils/url';

/**
 * Step counting on device.
 *
 *  - iOS: Core Motion keeps seven days of history, so `getStepCountAsync` gives
 *    us real per-day totals even if the app was never opened.
 *  - Android, three sources read side by side, the largest one per day wins:
 *      1. Health Connect, when granted (Samsung Health, Fit... write into it).
 *      2. Google Play services' Recording API (services/recordingSteps.ts):
 *         counted by the phone all day, app open or not.
 *      3. Counting while the app is in the foreground, persisted per day —
 *         surfaced in the UI as "yaklaşık" when it is all there is. It also
 *         fills the morning of the day recording started. What was walked
 *         with the app in the background arrives as one jump on return; a
 *         jump across midnight is dropped (see startForegroundStepTracking).
 *    Health Connect ships with Android 14+, so a granted one is often empty:
 *    nothing on the phone writes steps into it. It is never trusted over the
 *    other two, only next to them.
 */

export type { DailySteps, StepAvailability, StepPermissionToAsk, StepSource } from '@/services/steps';

const HC_PERMISSIONS = [{ accessType: 'read' as const, recordType: 'Steps' as const }];

/**
 * Health Connect answers reads only while KOYDUM is on screen unless this one
 * is granted too (READ_HEALTH_DATA_IN_BACKGROUND). Without it every read in the
 * 15-minute background task fails and only the phone's own count goes up, so a
 * watch's evening run reached the çelınc only once the app was opened.
 */
const HC_BACKGROUND = [{ accessType: 'read' as const, recordType: 'BackgroundAccessPermission' as const }];

/** Local-midnight boundaries for the day that contains `date`. */
function dayBounds(date: Date): { start: Date; end: Date } {
  const start = new Date(date.getFullYear(), date.getMonth(), date.getDate(), 0, 0, 0, 0);
  const end = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1, 0, 0, 0, 0);
  return { start, end };
}

function localDayKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/* ------------------------------------------------------------------ iOS */

async function iosDailySteps(days: number): Promise<DailySteps[]> {
  const out: DailySteps[] = [];
  const now = new Date();
  // Core Motion only keeps seven days
  const limit = Math.min(days, 7);
  for (let offset = 0; offset < limit; offset += 1) {
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() - offset);
    const { start, end } = dayBounds(day);
    const to = offset === 0 ? now : end;
    try {
      const result = await Pedometer.getStepCountAsync(start, to);
      out.push({ dayKey: localDayKey(day), steps: Math.max(0, Math.round(result.steps)), source: 'pedometer' });
    } catch {
      // a single unreadable day should not lose the others
    }
  }
  return out;
}

/* -------------------------------------------------------------- Android */

type HealthConnect = typeof import('react-native-health-connect');

let healthConnect: HealthConnect | null | undefined;

function loadHealthConnect(): HealthConnect | null {
  if (healthConnect !== undefined) return healthConnect;
  if (Platform.OS !== 'android') {
    healthConnect = null;
    return null;
  }
  try {
    // Required lazily on purpose: in Expo Go the native module is missing and a
    // top-level import would throw before the fallback can take over.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    healthConnect = require('react-native-health-connect') as HealthConnect;
  } catch {
    healthConnect = null;
  }
  return healthConnect;
}

async function healthConnectReady(): Promise<HealthConnect | null> {
  const hc = loadHealthConnect();
  if (!hc) return null;
  try {
    const status = await hc.getSdkStatus();
    if (status !== hc.SdkAvailabilityStatus.SDK_AVAILABLE) return null;
    const initialized = await hc.initialize();
    if (!initialized) return null;
    const granted = await hc.getGrantedPermissions();
    const hasSteps = granted.some(
      (p) => 'recordType' in p && p.recordType === 'Steps' && p.accessType === 'read'
    );
    return hasSteps ? hc : null;
  } catch {
    return null;
  }
}

async function healthConnectDailySteps(hc: HealthConnect, days: number): Promise<DailySteps[]> {
  const out: DailySteps[] = [];
  const now = new Date();
  for (let offset = 0; offset < days; offset += 1) {
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() - offset);
    const { start, end } = dayBounds(day);
    try {
      const result = await hc.aggregateRecord({
        recordType: 'Steps',
        timeRangeFilter: {
          operator: 'between',
          startTime: start.toISOString(),
          endTime: (offset === 0 ? now : end).toISOString(),
        },
      });
      const steps = Math.round(result.COUNT_TOTAL ?? 0);
      // an empty Health Connect answers 0 for every day, so a 0 from it says
      // nothing; the phone's own count speaks for a day nobody wrote in
      if (steps > 0) out.push({ dayKey: localDayKey(day), steps, source: 'health_connect' });
    } catch {
      // ignore this day
    }
  }
  return out;
}

/**
 * Whether anything wrote steps into Health Connect this past week. A granted
 * but empty one must not be reported as the source: the screens would show it
 * as exact, hide "Beyan et", and the zeros would look like a lazy week.
 */
async function healthConnectHasSteps(hc: HealthConnect): Promise<boolean> {
  const now = new Date();
  const { start } = dayBounds(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6));
  try {
    const result = await hc.aggregateRecord({
      recordType: 'Steps',
      timeRangeFilter: { operator: 'between', startTime: start.toISOString(), endTime: now.toISOString() },
    });
    return Math.round(result.COUNT_TOTAL ?? 0) > 0;
  } catch {
    return false;
  }
}

/**
 * The manifest declares the background permission from 1.1.1 on, and Health
 * Connect never grants one the manifest lacks. 1.1.0 runs this same JS (both
 * APKs share the 1.1.0 update runtime), so the APK's own version decides.
 */
function apkDeclaresBackgroundRead(): boolean {
  return compareVersions(Application.nativeApplicationVersion ?? '0', '1.1.1') >= 0;
}

function hasBackgroundRead(granted: readonly object[]): boolean {
  return granted.some((p) => 'recordType' in p && p.recordType === 'BackgroundAccessPermission');
}

/**
 * Its own request, after the Steps one has come back: a Health Connect too old
 * for background reads may refuse the whole request, and asked together that
 * would cost the Steps grant too. Never throws.
 */
async function askHealthConnectBackground(hc: HealthConnect): Promise<boolean> {
  if (!apkDeclaresBackgroundRead()) return false;
  try {
    return hasBackgroundRead(await hc.requestPermission(HC_BACKGROUND));
  } catch {
    return false;
  }
}

/* ------------------------------------- Android foreground-only fallback */

interface StepCache {
  /** dayKey -> steps counted while the app was open */
  days: Record<string, number>;
}

async function readCache(): Promise<StepCache> {
  const cached = await getJson<StepCache>(StorageKeys.stepCache);
  if (!cached || typeof cached.days !== 'object' || cached.days === null) return { days: {} };
  return cached;
}

async function addToCache(deltas: Record<string, number>): Promise<void> {
  const cache = await readCache();
  const next = { ...cache.days };
  for (const [dayKey, delta] of Object.entries(deltas)) {
    if (delta <= 0) continue;
    next[dayKey] = (next[dayKey] ?? 0) + delta;
  }
  // keep a fortnight at most
  const keys = Object.keys(next).sort().slice(-14);
  const trimmed: Record<string, number> = {};
  for (const key of keys) trimmed[key] = next[key];
  await setJson(StorageKeys.stepCache, { days: trimmed });
}

/**
 * The Android step sensor fires roughly once per step — far faster than an
 * AsyncStorage round trip — so the deltas are accumulated in memory and written
 * behind a single chained promise. Two concurrent read-modify-writes would
 * otherwise read the same base value and silently drop most of the steps.
 */
const pendingSteps: Record<string, number> = {};
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let cacheWrites: Promise<void> = Promise.resolve();
const STEP_FLUSH_MS = 2000;

function recordSteps(dayKey: string, delta: number): void {
  if (delta <= 0) return;
  pendingSteps[dayKey] = (pendingSteps[dayKey] ?? 0) + delta;
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    void flushPendingSteps();
  }, STEP_FLUSH_MS);
}

/** Writes whatever the sensor reported since the last flush. */
function flushPendingSteps(): Promise<void> {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  const batch: Record<string, number> = {};
  for (const [dayKey, delta] of Object.entries(pendingSteps)) {
    if (delta > 0) batch[dayKey] = delta;
    delete pendingSteps[dayKey];
  }
  if (Object.keys(batch).length === 0) return cacheWrites;
  cacheWrites = cacheWrites.then(() => addToCache(batch)).catch(() => {});
  return cacheWrites;
}

async function cachedDailySteps(days: number): Promise<DailySteps[]> {
  // whatever the sensor reported in the last couple of seconds counts too
  await flushPendingSteps();
  const cache = await readCache();
  const now = new Date();
  const out: DailySteps[] = [];
  for (let offset = 0; offset < days; offset += 1) {
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() - offset);
    const key = localDayKey(day);
    const steps = cache.days[key];
    if (steps != null) out.push({ dayKey: key, steps: Math.round(steps), source: 'pedometer' });
  }
  return out;
}

/** Set once this run of the app has put the physical activity dialog up. */
let askedThisRun = false;

/**
 * Android's step counter needs ACTIVITY_RECOGNITION from API 29 on, and asking
 * for it is on us: `Pedometer.isAvailableAsync()` only reports whether the
 * hardware exists (SensorProxy.kt: `getDefaultSensor(TYPE_STEP_COUNTER) != null`),
 * so an app that never asks subscribes happily and then counts zero forever.
 *
 * Returns true when we may read steps. Never throws; on iOS the permission is
 * handled by CoreMotion at query time. With `askAgain` false it leaves the
 * dialog alone once this run has shown it (see startForegroundStepTracking).
 */
async function ensureAndroidStepPermission(askAgain = true): Promise<boolean> {
  if (Platform.OS !== 'android') return true;
  try {
    const existing = await Pedometer.getPermissionsAsync();
    if (existing.status === 'granted') return true;
    if (!existing.canAskAgain) return false;
    if (!askAgain && askedThisRun) return false;
    askedThisRun = true;
    const asked = await Pedometer.requestPermissionsAsync();
    return asked.status === 'granted';
  } catch {
    // an older Android with no runtime permission at all answers here
    return true;
  }
}

/**
 * Counts steps while the app is in the foreground (Android fallback).
 * `watchStepCount` reports steps since the subscription started, so we only
 * ever store the delta.
 *
 * The permission check happens first and asynchronously, so the returned
 * unsubscribe function has to survive being called before the subscription
 * exists — hence the `stopped` flag rather than a plain null check. It asks
 * at most once a run: NotificationBridge starts this again whenever its inputs
 * change, and a no on the welcome slide's "Adım izni" (or the home screen's
 * İZİN VER) must not bring the same dialog straight back.
 *
 * expo-sensors lets go of the sensor whenever the app leaves the screen
 * (onHostPause) but keeps its baseline, so the first event after coming back
 * carries everything walked in between. Within one day those are that day's
 * steps. Across midnight they cannot be split, and putting them all on the
 * morning counted the evening twice: once on its own day by the Recording API
 * and again on the next, where the server keeps the larger number for good. So
 * the first event of a new day only moves our baseline. Health Connect and the
 * Recording API hold the real per-day numbers. A phone with neither (Play
 * services too old) loses that jump outright, the evening after the app was
 * put away and the morning before it came back, rather than putting it on the
 * wrong day; its count is "yaklaşık", with Beyan et for the real number. With
 * the app open across midnight only a few steps go. The day starts as the one
 * the subscription was made on, not the day of its first event, so the rule
 * does not lean on when the native side takes its baseline.
 */
export function startForegroundStepTracking(): () => void {
  if (Platform.OS !== 'android') return () => {};
  let last = 0;
  let lastDay = '';
  let stopped = false;
  let subscription: { remove: () => void } | null = null;

  void (async () => {
    if (!(await ensureAndroidStepPermission(false))) return;
    if (stopped) return;
    try {
      lastDay = localDayKey(new Date());
      subscription = Pedometer.watchStepCount((result) => {
        const total = Math.max(0, Math.round(result.steps));
        const day = localDayKey(new Date());
        const delta = total - last;
        last = total;
        if (day !== lastDay) {
          lastDay = day;
          return;
        }
        recordSteps(day, delta);
      });
      if (stopped) {
        subscription.remove();
        subscription = null;
      }
    } catch {
      subscription = null;
    }
  })();

  return () => {
    stopped = true;
    try {
      subscription?.remove();
    } catch {
      // ignore
    }
    subscription = null;
    void flushPendingSteps();
  };
}

/**
 * Per day, the largest of Health Connect, what Play services recorded and what
 * the app counted in the foreground. Each only ever undercounts (Health Connect
 * holds what other apps wrote; recording starts at the first subscribe; the
 * foreground count stops when the app closes), so the largest is the better
 * answer and adding them would double count. A row without a source is the
 * phone's own count. On a tie the earlier list keeps the day. Newest first.
 */
export function mergeLarger(
  window: number,
  ...lists: readonly { dayKey: string; steps: number; source?: StepSource }[][]
): DailySteps[] {
  const best = new Map<string, DailySteps>();
  for (const list of lists) {
    for (const row of list) {
      const current = best.get(row.dayKey);
      if (current && current.steps >= row.steps) continue;
      best.set(row.dayKey, { dayKey: row.dayKey, steps: row.steps, source: row.source ?? 'pedometer' });
    }
  }
  return [...best.values()]
    .sort((a, b) => (a.dayKey < b.dayKey ? 1 : a.dayKey > b.dayKey ? -1 : 0))
    .slice(0, window);
}

/* ----------------------------------------------------------- public API */

export async function getStepAvailability(): Promise<StepAvailability> {
  try {
    if (Platform.OS === 'ios') {
      const available = await Pedometer.isAvailableAsync();
      if (!available) return { available: false, reason: 'no-sensor' };
      const permission = await Pedometer.getPermissionsAsync();
      if (permission.status === 'denied') return { available: false, reason: 'denied' };
      return { available: true, source: 'pedometer', approximate: false };
    }

    const hc = await healthConnectReady();
    if (hc) {
      // recording runs beside Health Connect: getDailySteps takes the larger
      // per day, and Health Connect is only as good as what writes into it
      await ensureRecording();
      if (await healthConnectHasSteps(hc)) return { available: true, source: 'health_connect', approximate: false };
    }
    // granted but empty: the phone's own count below is what gets reported
    const emptyHealthConnect = hc ? { hcEmpty: true as const } : {};

    const recording = await recordingStatus();
    if (recording === 'ok' && (await ensureRecording())) {
      // the day recording starts, the morning before it is missing: keep the
      // "yaklaşık" label and the Beyan et button for that one day
      return { available: true, source: 'pedometer', approximate: await recordingStartedToday(), ...emptyHealthConnect };
    }

    const available = await Pedometer.isAvailableAsync();
    if (!available) return { available: false, reason: 'no-sensor' };
    // the sensor existing is not the same as being allowed to read it
    const permission = await Pedometer.getPermissionsAsync();
    if (permission.status === 'denied') return { available: false, reason: 'denied' };
    return {
      available: true,
      source: 'pedometer',
      approximate: true,
      ...(recording === 'play-services' ? { upgrade: 'play-services' as const } : {}),
      ...emptyHealthConnect,
    };
  } catch (error) {
    return { available: false, reason: 'error', detail: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * The tap path (the welcome slide, home's İZİN VER, Ayarlar's İzin ver). On
 * Android a Health Connect yes is not enough on its own: it may well be empty,
 * so the physical activity permission is asked for right after it, which is
 * what lets the phone count by itself. A no to that one with an empty Health
 * Connect is a no: nothing would be counted, and the callers only show the
 * way to the phone's settings when this answers false. A Health Connect with
 * steps in it is also asked to be read in the background, on a 1.1.1+ APK;
 * whatever that answers, the result stays the Steps one.
 */
export async function requestStepPermission(): Promise<boolean> {
  try {
    let hcGranted = false;
    const hc = Platform.OS === 'android' ? loadHealthConnect() : null;
    if (Platform.OS === 'android') {
      if (hc) {
        try {
          const status = await hc.getSdkStatus();
          if (status === hc.SdkAvailabilityStatus.SDK_AVAILABLE) {
            await hc.initialize();
            const granted = await hc.requestPermission(HC_PERMISSIONS);
            hcGranted = granted.length > 0;
            // an empty one has nothing to read while the app is closed either,
            // so it is spared the extra dialog (Ayarlar offers it later)
            if (hcGranted && (await healthConnectHasSteps(hc))) await askHealthConnectBackground(hc);
          }
        } catch {
          // the sensor permission below still counts
        }
      }
    }
    return await ensureAndroidStepPermission().then(async (ok) => {
      if (Platform.OS === 'android') {
        // the same ACTIVITY_RECOGNITION grant lets Play services record for us
        if (ok) await ensureRecording();
        return ok || (hcGranted && hc !== null && (await healthConnectHasSteps(hc)));
      }
      const result = await Pedometer.requestPermissionsAsync();
      return result.status === 'granted';
    });
  } catch {
    return false;
  }
}

/**
 * Which button Ayarlar's step card still needs. Availability alone cannot say:
 * a phone never asked reads as an available sensor, and so does one that has
 * just said yes, so "İzin ver" stayed up under its own "İzin alındı". Reads
 * only, never asks; a phone that will not answer keeps the button.
 */
export async function stepPermissionToAsk(): Promise<StepPermissionToAsk> {
  try {
    const sensor = await Pedometer.isAvailableAsync();
    if (Platform.OS === 'ios') {
      return sensor && (await Pedometer.getPermissionsAsync()).status !== 'granted' ? 'steps' : null;
    }
    const connected = await healthConnectReady();
    // steps already come from there, exact and per day: nothing left to ask
    if (connected && (await healthConnectHasSteps(connected))) return null;
    if (sensor && !(await androidStepsGranted())) return 'steps';
    return !connected && (await healthConnectOnPhone()) ? 'health-connect' : null;
  } catch {
    return 'steps';
  }
}

async function androidStepsGranted(): Promise<boolean> {
  try {
    return (await Pedometer.getPermissionsAsync()).status === 'granted';
  } catch {
    // an older Android with no runtime permission at all answers here
    return true;
  }
}

/** Health Connect is there and can be asked, whether or not it was. */
async function healthConnectOnPhone(): Promise<boolean> {
  const hc = loadHealthConnect();
  if (!hc) return false;
  try {
    return (await hc.getSdkStatus()) === hc.SdkAvailabilityStatus.SDK_AVAILABLE;
  } catch {
    return false;
  }
}

/**
 * Ayarlar's "Arka planda da okusun": Health Connect is read for steps but not
 * while the app is closed. Phones that granted Steps before 1.1.1 were never
 * asked, and İzin ver leaves out an empty Health Connect. False on a 1.1.0 APK,
 * where the permission cannot be granted, and whenever anything throws.
 */
export async function healthConnectBackgroundMissing(): Promise<boolean> {
  if (!apkDeclaresBackgroundRead()) return false;
  const hc = await healthConnectReady();
  if (!hc) return false;
  try {
    return !hasBackgroundRead(await hc.getGrantedPermissions());
  } catch {
    return false;
  }
}

/** Asks Health Connect for background reads alone; true once they are granted. Never throws. */
export async function requestHealthConnectBackground(): Promise<boolean> {
  const hc = await healthConnectReady();
  return hc ? askHealthConnectBackground(hc) : false;
}

export async function getDailySteps(days: number): Promise<DailySteps[]> {
  const window = Math.max(1, Math.min(days, 14));
  try {
    if (Platform.OS === 'ios') return await iosDailySteps(window);
    const hc = await healthConnectReady();
    const fromHealthConnect = hc ? await healthConnectDailySteps(hc, window) : [];
    const recorded = (await ensureRecording()) ? await recordedDailySteps(window) : [];
    const counted = await cachedDailySteps(window);
    return mergeLarger(window, fromHealthConnect, recorded, counted);
  } catch {
    return [];
  }
}

export async function getTodaySteps(): Promise<number | null> {
  const days = await getDailySteps(1);
  return days.length > 0 ? days[0].steps : null;
}

export async function openHealthConnectSettingsIfPossible(): Promise<boolean> {
  const hc = loadHealthConnect();
  if (!hc) return false;
  try {
    await hc.openHealthConnectSettings();
    return true;
  } catch {
    return false;
  }
}
