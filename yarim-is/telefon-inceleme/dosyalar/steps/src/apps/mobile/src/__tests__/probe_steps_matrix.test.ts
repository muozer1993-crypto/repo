/* eslint-disable import/first */
/**
 * REVIEW PROBE (not part of the repo): walks a simulated Android phone through
 * requestStepPermission() and stepPermissionToAsk() in every constellation and
 * writes the table to a file. The fakes follow the native sources read for the
 * review: expo-sensors PedometerModule.kt + expo-modules-core
 * PermissionsService.kt, react-native-health-connect HealthConnectManager.kt,
 * modules/koydum-steps KoydumStepsModule.kt.
 */

jest.mock('react-native/Libraries/Utilities/Platform', () => ({
  __esModule: true,
  default: { OS: 'android', select: (o: Record<string, unknown>) => o.android ?? o.default },
}));

type Ar = 'never' | 'granted' | 'deniedOnce' | 'blocked';
interface Phone {
  api: number;
  sensor: boolean;
  /** ACTIVITY_RECOGNITION as Android + Expo's "asked" cache hold it */
  ar: Ar;
  hcSdk: 1 | 2 | 3;
  hcStepsGranted: boolean;
  hcBackgroundGranted: boolean;
  /** steps something wrote into Health Connect this week */
  hcSteps: number;
  /** Health Connect stopped showing its dialog (two refusals) */
  hcBlocked: boolean;
  play: 'ok' | 'play-services' | 'unsupported' | 'nomodule';
  // the person's answers
  sayAr: 'yes' | 'no';
  sayHc: 'yes' | 'no';
  // what was put on screen
  shown: string[];
}

const mockPhone: { p: Phone } = {
  p: {
    api: 35,
    sensor: true,
    ar: 'never',
    hcSdk: 1,
    hcStepsGranted: false,
    hcBackgroundGranted: false,
    hcSteps: 0,
    hcBlocked: false,
    play: 'ok',
    sayAr: 'yes',
    sayHc: 'yes',
    shown: [],
  },
};

jest.mock('expo-sensors', () => {
  const read = () => {
    const p = mockPhone.p;
    // PedometerModule.kt: below Q no permission is passed, PermissionsService answers "granted" for an empty set
    if (p.api < 29) return { status: 'granted', canAskAgain: true, granted: true, expires: 'never' };
    if (p.ar === 'granted') return { status: 'granted', canAskAgain: true, granted: true, expires: 'never' };
    if (p.ar === 'never') return { status: 'undetermined', canAskAgain: true, granted: false, expires: 'never' };
    return { status: 'denied', canAskAgain: p.ar !== 'blocked', granted: false, expires: 'never' };
  };
  return {
    Pedometer: {
      isAvailableAsync: jest.fn(async () => mockPhone.p.sensor),
      getPermissionsAsync: jest.fn(async () => read()),
      requestPermissionsAsync: jest.fn(async () => {
        const p = mockPhone.p;
        if (p.api >= 29 && p.ar !== 'granted') {
          if (p.ar === 'blocked') {
            // Android answers at once, no dialog
          } else {
            p.shown.push('AR-dialog');
            if (p.sayAr === 'yes') p.ar = 'granted';
            else p.ar = p.ar === 'never' ? 'deniedOnce' : 'blocked';
          }
        }
        return read();
      }),
      watchStepCount: jest.fn(() => ({ remove: jest.fn() })),
      getStepCountAsync: jest.fn(async () => ({ steps: 0 })),
    },
  };
});

jest.mock('react-native-health-connect', () => {
  const granted = () => {
    const p = mockPhone.p;
    const out: { recordType: string; accessType: string }[] = [];
    if (p.hcStepsGranted) out.push({ recordType: 'Steps', accessType: 'read' });
    if (p.hcBackgroundGranted) out.push({ recordType: 'BackgroundAccessPermission', accessType: 'read' });
    return out;
  };
  return {
    SdkAvailabilityStatus: { SDK_UNAVAILABLE: 1, SDK_UNAVAILABLE_PROVIDER_UPDATE_REQUIRED: 2, SDK_AVAILABLE: 3 },
    getSdkStatus: jest.fn(async () => mockPhone.p.hcSdk),
    initialize: jest.fn(async () => true),
    getGrantedPermissions: jest.fn(async () => granted()),
    requestPermission: jest.fn(async (perms: { recordType: string }[]) => {
      const p = mockPhone.p;
      const wantsSteps = perms.some((x) => x.recordType === 'Steps');
      const wantsBackground = perms.some((x) => x.recordType === 'BackgroundAccessPermission');
      if (wantsSteps && !p.hcStepsGranted) {
        if (!p.hcBlocked) {
          p.shown.push('HC-steps-dialog');
          if (p.sayHc === 'yes') p.hcStepsGranted = true;
        }
      }
      if (wantsBackground && !p.hcBackgroundGranted) {
        p.shown.push('HC-background-dialog');
        if (p.sayHc === 'yes') p.hcBackgroundGranted = true;
      }
      // the platform contract answers the granted ones among those asked for
      return granted().filter((g) => perms.some((x) => x.recordType === g.recordType));
    }),
    aggregateRecord: jest.fn(async () => {
      const p = mockPhone.p;
      if (!p.hcStepsGranted) throw new Error('SecurityException');
      return { COUNT_TOTAL: p.hcSteps, dataOrigins: [] };
    }),
    openHealthConnectSettings: jest.fn(),
  };
});

jest.mock('expo-application', () => ({ __esModule: true, nativeApplicationVersion: '1.1.1' }));

import * as fs from 'fs';

import AsyncStorage from '@react-native-async-storage/async-storage';

import { getStepAvailability, requestStepPermission, stepPermissionToAsk } from '@/services/steps.native';

const core = require('expo-modules-core') as { requireOptionalNativeModule: (name: string) => unknown };
const recording = require('@/services/recordingSteps') as typeof import('@/services/recordingSteps');
const originalRequire = core.requireOptionalNativeModule;

function installRecordingModule() {
  const module = {
    // KoydumStepsModule.status()
    status: async () => {
      const p = mockPhone.p;
      if (p.api >= 29 && p.ar !== 'granted') return 'no-permission';
      return p.play === 'nomodule' ? 'unsupported' : p.play;
    },
    subscribe: async () => (await module.status()) === 'ok',
    dailySteps: async () => [],
  };
  core.requireOptionalNativeModule = (name: string) =>
    name === 'KoydumSteps' ? (mockPhone.p.play === 'nomodule' ? null : module) : originalRequire(name);
  recording.resetRecordingProvider();
}

const OUT = process.env.PROBE_OUT ?? '/tmp/claude-0/s/553709533056/scratchpad/review4/steps/probe_matrix.json';

interface Row {
  state: string;
  before: string | null;
  availabilityBefore: string;
  tap: string | null;
  says: string;
  shown: string[];
  toast: string | null;
  after: string | null;
  availabilityAfter: string;
  arAfter: string;
  hcAfter: string;
  flags: string[];
}

const describeAvailability = (a: Awaited<ReturnType<typeof getStepAvailability>>): string =>
  a.available
    ? `on:${a.source}${a.approximate ? ':approx' : ''}${a.upgrade ? ':' + a.upgrade : ''}${a.hcEmpty ? ':hcEmpty' : ''}`
    : `off:${a.reason}`;

it('walks every constellation', async () => {
  const rows: Row[] = [];
  const apis = [28, 35];
  const sensors = [true, false];
  const ars: Ar[] = ['never', 'granted', 'deniedOnce', 'blocked'];
  const hcs = ['absent', 'installed', 'installed-blocked', 'connected-empty', 'connected-steps'] as const;
  const plays = ['ok', 'play-services', 'unsupported', 'nomodule'] as const;
  const answers: ['yes' | 'no', 'yes' | 'no'][] = [
    ['yes', 'yes'],
    ['yes', 'no'],
    ['no', 'yes'],
    ['no', 'no'],
  ];
  // steps a watch would have written, seen only once Health Connect is connected
  const watch = [0, 4000];

  for (const api of apis)
    for (const sensor of sensors)
      for (const ar of ars)
        for (const hc of hcs)
          for (const play of plays)
            for (const [sayAr, sayHc] of answers)
              for (const w of watch) {
                if (api < 29 && ar !== 'granted') continue; // no runtime permission there
                if ((hc === 'absent' || hc === 'connected-empty' || hc === 'connected-steps') && w !== 0) continue;
                const p: Phone = {
                  api,
                  sensor,
                  ar,
                  hcSdk: hc === 'absent' ? 1 : 3,
                  hcStepsGranted: hc === 'connected-empty' || hc === 'connected-steps',
                  hcBackgroundGranted: false,
                  hcSteps: hc === 'connected-steps' ? 6000 : w,
                  hcBlocked: hc === 'installed-blocked',
                  play,
                  sayAr,
                  sayHc,
                  shown: [],
                };
                mockPhone.p = p;
                installRecordingModule();
                await AsyncStorage.clear();

                const state = `api${api} sensor:${sensor ? 'y' : 'n'} ar:${ar} hc:${hc}${hc.startsWith('installed') ? `(watch:${w})` : ''} play:${play}`;
                const availabilityBefore = describeAvailability(await getStepAvailability());
                const before = await stepPermissionToAsk();
                p.shown = [];
                let tap: string | null = null;
                let toast: string | null = null;
                let granted: boolean | null = null;
                if (before === 'steps') {
                  tap = 'İzin ver';
                  granted = await requestStepPermission();
                } else if (before === 'health-connect') {
                  tap = 'Health Connect’i bağla';
                  granted = await requestStepPermission();
                }
                const shown = [...p.shown];
                const availabilityAfter = describeAvailability(await getStepAvailability());
                const after = await stepPermissionToAsk();
                if (tap === 'İzin ver') toast = granted ? 'İzin alındı' : 'İzin verilmedi';
                if (tap === 'Health Connect’i bağla') toast = after !== 'health-connect' ? 'Health Connect bağlandı' : 'Health Connect bağlanmadı';

                const flags: string[] = [];
                const arMissing = api >= 29 && p.ar !== 'granted';
                if (tap === 'İzin ver' && granted && after === 'steps') flags.push('F1:yes-but-button-stays');
                if (tap === 'İzin ver' && !granted && after !== 'steps') flags.push('F2:no-but-button-gone');
                if (after === null && arMissing && sensor) flags.push('F3:nothing-to-ask-but-activity-permission-missing');
                if (after === null && arMissing && !sensor) flags.push('F3b:null-no-sensor-activity-missing');
                if (tap === 'Health Connect’i bağla' && !shown.includes('HC-steps-dialog')) flags.push('F4:hc-button-showed-no-hc-dialog');
                if (tap === 'Health Connect’i bağla' && shown.includes('AR-dialog')) flags.push('F5:hc-button-raised-activity-dialog');
                if (tap === 'İzin ver' && shown.length === 0) flags.push('F6:izin-ver-showed-nothing');
                if (before === 'health-connect' && availabilityBefore.startsWith('off:')) flags.push('F7:hc-button-while-card-says-off:' + availabilityBefore);
                if (after === 'health-connect' && tap === 'İzin ver' && granted) flags.push('I1:izin-ver-turned-into-hc-button');
                if (before === null && tap === null && availabilityBefore.startsWith('off:')) flags.push('F8:no-button-while-off:' + availabilityBefore);

                rows.push({
                  state,
                  before,
                  availabilityBefore,
                  tap,
                  says: `ar:${sayAr} hc:${sayHc}`,
                  shown,
                  toast,
                  after,
                  availabilityAfter,
                  arAfter: api < 29 ? 'n/a' : p.ar,
                  hcAfter: p.hcStepsGranted ? `connected(${p.hcSteps})` : p.hcSdk === 3 ? 'not-connected' : 'absent',
                  flags,
                });
              }

  // collapse rows that differ only in answers that were never asked for
  const seen = new Set<string>();
  const unique = rows.filter((r) => {
    const key = JSON.stringify([r.state, r.before, r.tap, r.shown, r.toast, r.after, r.arAfter, r.hcAfter, r.availabilityAfter, r.shown.length ? r.says : '']);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const byFlag: Record<string, number> = {};
  for (const r of unique) for (const f of r.flags) byFlag[f.split(':').slice(0, 2).join(':')] = (byFlag[f.split(':').slice(0, 2).join(':')] ?? 0) + 1;
  fs.writeFileSync(OUT, JSON.stringify({ total: rows.length, unique: unique.length, byFlag, rows: unique }, null, 1));
  expect(rows.length).toBeGreaterThan(0);
});

afterAll(() => {
  core.requireOptionalNativeModule = originalRequire;
  recording.resetRecordingProvider();
});
