import type { Entry, Me, ParticipantView } from '@koydum/shared';
import { LIMITS, addDays, todayKey } from '@koydum/shared';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactElement } from 'react';
import { AccessibilityInfo, Animated, RefreshControl, ScrollView, StyleSheet, TextInput } from 'react-native';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { ToastProvider } from '@/components/Toast';
import { PULL_FLUSH_WAIT_MS } from '@/hooks/usePullRefresh';
import { ApiClient, ApiError } from '@/lib/api';
import { clearPendingInvite, readPendingInvite, savePendingInvite } from '@/services/invite';
import type { ScreenTimeAvailability } from '@/services/screenTime';
import type { MoveOutcome } from '@/services/serverMove';
import { Colors, Spacing } from '@/theme';

/**
 * Every list screen has to survive the three states the server actually
 * produces: an empty list, a failed request, and a deep link whose route param
 * never arrived. A throw in any of them is a blank app, so they get rendered
 * here rather than trusted.
 */

/* ------------------------------------------------------------------ mocks */

const searchParams: { id?: string; with?: string; show?: string; day?: string; invite?: string } = {};

/** The last focus effect a screen handed over; nothing navigates here, so tests run it by hand. */
const mockFocus: { effect?: () => void } = {};

jest.mock('expo-router', () => ({
  router: {
    push: jest.fn(),
    replace: jest.fn(),
    back: jest.fn(),
    navigate: jest.fn(),
    canGoBack: () => false,
    canDismiss: jest.fn(() => false),
    dismissAll: jest.fn(),
    dismissTo: jest.fn(),
  },
  useLocalSearchParams: () => searchParams,
  useFocusEffect: (effect: () => void) => {
    mockFocus.effect = effect;
  },
  Link: ({ children }: { children: React.ReactNode }) => children,
}));

/** What the focus screen last asked of usePreventRemove (the real one needs a navigator). */
const mockPreventRemove: { prevent?: boolean } = {};

jest.mock('expo-router/react-navigation', () => ({
  usePreventRemove: (prevent: boolean) => {
    mockPreventRemove.prevent = prevent;
  },
  // no navigator here: a Sheet then counts its screen as always in front
  NavigationContext: require('react').createContext(undefined),
}));

const api: Record<string, jest.Mock> = {};

jest.mock('@/hooks/useApi', () => ({
  useApi: () => api,
}));

const ME: Me = {
  id: 'me-1',
  username: 'deniz',
  displayName: 'Deniz',
  avatarEmoji: '🔥',
  createdAt: '2026-09-01T00:00:00.000Z',
  vulgarityMax: 2,
  // a zone the runtime cannot resolve: the screens must not throw on it
  timezone: 'Mars/Olympus',
  reminderHour: null,
  nudgesEnabled: true,
  recapEnabled: true,
  inviteCode: 'KOY123',
  hasPushToken: false,
  stats: {
    wins: 0, losses: 0, ties: 0, tauntsSent: 0, tauntsReceived: 0,
    stepsSingleDayMax: 0, focusTotalMinutes: 0, checkinsStreakMax: 0,
    disputesWon: 0, challengesPlayed: 0, pokesSent: 0, revengeWins: 0, stepsToday: 0,
  },
  badges: [],
};

/** the profile as /me reads it again; null is what a failed read gives */
const mockRefreshMe = jest.fn(async (): Promise<Me | null> => null);

/** what a 401 leaves behind for the login screen (see store/auth) */
const mockSession = { ended: false, reason: null as string | null };
const mockClearSessionEnded = jest.fn(() => {
  mockSession.ended = false;
  mockSession.reason = null;
});
const mockSetSession = jest.fn(async () => {});
/** the ApiClient the auth screens build from the store */
const mockLogin = jest.fn(async (_body: { username: string; password: string }) => ({
  token: 'token',
  me: { ...ME, timezone: 'Europe/Istanbul' },
}));
/** a sign-up through the same client; each test says what the server answers */
const mockRegister = jest.fn(async (_body: { username: string; password: string }) => ({
  token: 'token',
  me: { ...ME, timezone: 'Europe/Istanbul' },
}));
const mockSetMe = jest.fn(async () => {});
/** the address the screens see; a fresh install sits on the localhost fallback */
const mockServer = { url: 'http://localhost:4000' };
const mockSetServerUrl = jest.fn(async (url: string) => {
  mockServer.url = url;
});
/** what Ayarlar's server sheet runs on its way to another server (the store's own is in logout.test) */
const mockLogout = jest.fn(async () => {});
/** the reader's level, as useLevel answers it; 2 unless a test reads as somebody else */
const mockLevel: { value: 1 | 2 | 3 } = { value: 2 };

/** false once a test logs the reader out mid-read: the store then holds no session */
const mockSignedIn = { value: true };

jest.mock('@/store/auth', () => {
  const state = () => ({
      me: mockSignedIn.value ? ME : null,
      token: mockSignedIn.value ? 'token' : null,
      serverUrl: mockServer.url,
      setServerUrl: mockSetServerUrl,
      logout: mockLogout,
      refreshMe: mockRefreshMe,
      setSession: mockSetSession,
      setMe: mockSetMe,
      client: () => ({ login: mockLogin, register: mockRegister }),
      rememberServerId: jest.fn(async () => {}),
      sessionEnded: mockSession.ended,
      sessionEndReason: mockSession.reason,
      clearSessionEnded: mockClearSessionEnded,
      onboarding: false,
      setOnboarding: jest.fn(),
    });
  const useAuth = (selector: (value: ReturnType<typeof state>) => unknown) => selector(state());
  // as zustand's: what the store holds right now, read outside a render
  useAuth.getState = state;
  return {
    useAuth,
    useLevel: () => mockLevel.value,
    deviceTimezone: () => 'Europe/Istanbul',
    // as the store's: work started for an account acts only while it is still signed in
    stillSignedInAs: (userId: string | null | undefined) =>
      Boolean(userId && state().token && state().me?.id === userId),
  };
});

/** What a pasted address turns out to be for this session (services/serverMove has its own test). */
const mockMoveSession = jest.fn(async (_url: string): Promise<MoveOutcome> => 'unreachable');

jest.mock('@/services/serverMove', () => ({
  ...(jest.requireActual('@/services/serverMove') as typeof import('@/services/serverMove')),
  moveSession: (url: string) => mockMoveSession(url),
}));

jest.mock('@/services/steps', () => jest.requireActual('@/services/steps.native'));

/** What the phone says about the notification permission, read without asking (home's card). */
const mockNotifPermission: { status: 'granted' | 'denied' | 'undetermined' | 'unknown' } = { status: 'granted' };

// Ayarlar asks for push on mount; the real module would load expo-notifications
jest.mock('@/services/notifications', () => ({
  registerForPush: jest.fn(async () => ({ token: null, reason: 'web' })),
  pushPermissionStatus: async () => mockNotifPermission.status,
  pushTokenNeedsSending: (deviceToken: string, hasPushToken: boolean | undefined) =>
    jest.requireActual('@/services/notifications').pushTokenNeedsSending(deviceToken, hasPushToken),
}));

/** The phone's own deadline alerts, as Ayarlar sees them (services/reminders has its own test). */
const mockReminders = {
  enabled: true,
  set: jest.fn(async (on: boolean) => {
    mockReminders.enabled = on;
  }),
  refresh: jest.fn(async (..._args: unknown[]) => 0),
  skipToday: jest.fn(async (_challengeId: string, _tz: string) => {}),
};

jest.mock('@/services/reminders', () => ({
  deviceRemindersEnabled: async () => mockReminders.enabled,
  setDeviceRemindersEnabled: (on: boolean) => mockReminders.set(on),
  refreshReminders: (...args: unknown[]) => mockReminders.refresh(...args),
  skipTodayCheckinReminder: (challengeId: string, tz: string) => mockReminders.skipToday(challengeId, tz),
  clearReminders: async () => {},
}));

/** Android's battery and alarm switches (services/deviceHealth has its own test); null = not Android. */
const mockDeviceHealth: {
  state: { batteryUnrestricted: boolean; exactAlarms: boolean; xiaomi: boolean } | null;
  requestBattery: jest.Mock;
  openAlarms: jest.Mock;
  /** KOYDUM's page in the phone's settings (deviceHealth.test checks it really is Linking.openSettings) */
  openSettings: jest.Mock;
} = {
  state: null,
  requestBattery: jest.fn(async () => true),
  openAlarms: jest.fn(async () => true),
  openSettings: jest.fn(async () => true),
};

jest.mock('@/services/deviceHealth', () => ({
  getBackgroundHealth: async () => (mockDeviceHealth.state ? { ...mockDeviceHealth.state } : null),
  requestBatteryExemption: () => mockDeviceHealth.requestBattery(),
  openExactAlarmSettings: () => mockDeviceHealth.openAlarms(),
  openAppSettings: () => mockDeviceHealth.openSettings(),
}));

/**
 * What the phone says about usage access (services/screenTime has its own
 * test); null leaves the answer to the real service, which on this platform
 * has no module to ask. The rest of the service stays real, so the Android
 * version check is the one the screens run.
 */
const mockScreenTime: { availability: ScreenTimeAvailability | null } = { availability: null };

jest.mock('@/services/screenTime', () => {
  const actual = jest.requireActual('@/services/screenTime') as typeof import('@/services/screenTime');
  return {
    ...actual,
    getScreenTimeAvailability: async () => mockScreenTime.availability ?? actual.getScreenTimeAvailability(),
  };
});

/** The photo the picker hands back, from the camera or the gallery alike (its cache file on a phone). */
const mockPickedPhoto: { uri: string; fileSize?: number } = {
  uri: 'file:///data/user/0/com.koydum.app/cache/ImagePicker/kanit-1.jpeg',
};

jest.mock('expo-image-picker', () => {
  const picked = async () => ({
    canceled: false,
    assets: [
      { uri: mockPickedPhoto.uri, fileName: 'kanit-1.jpeg', width: 1200, height: 900, fileSize: mockPickedPhoto.fileSize },
    ],
  });
  return {
    UIImagePickerPreferredAssetRepresentationMode: { Automatic: 'automatic', Compatible: 'compatible', Current: 'current' },
    requestCameraPermissionsAsync: async () => ({ granted: true }),
    requestMediaLibraryPermissionsAsync: async () => ({ granted: true }),
    launchCameraAsync: picked,
    // a jest.fn, so a test can read what the gallery was asked for
    launchImageLibraryAsync: jest.fn(picked),
  };
});

/* ------------------------------------------------------------------ setup */

const SAFE_AREA = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, left: 0, right: 0, bottom: 34 },
};

/** Mounted trees and their clients, torn down after each test so no refetch timer survives. */
const mounted: { tree: ReactTestRenderer; client: QueryClient }[] = [];

function renderScreen(element: ReactElement): ReactTestRenderer {
  const client = new QueryClient({
    defaultOptions: {
      // a test must not wait on retry backoff, and nothing here should poll
      queries: { retry: false, gcTime: 0, refetchInterval: false, refetchOnWindowFocus: false },
      // a finished mutation otherwise sits in the cache on a five-minute timer
      // that keeps jest from exiting
      mutations: { retry: false, gcTime: 0 },
    },
  });
  let tree!: ReactTestRenderer;
  act(() => {
    tree = create(
      <SafeAreaProvider initialMetrics={SAFE_AREA}>
        <QueryClientProvider client={client}>
          <ToastProvider>{element}</ToastProvider>
        </QueryClientProvider>
      </SafeAreaProvider>
    );
  });
  mounted.push({ tree, client });
  return tree;
}

/** The query client a mounted screen was rendered with. */
function clientOf(tree: ReactTestRenderer): QueryClient {
  const entry = mounted.find((candidate) => candidate.tree === tree);
  if (!entry) throw new Error('screen not mounted');
  return entry.client;
}

afterEach(() => {
  delete mockFocus.effect;
  for (const { tree, client } of mounted.splice(0)) {
    act(() => {
      tree.unmount();
    });
    client.clear();
    client.unmount();
  }
  // a focus timer still running when its screen goes is stored as left; the
  // next test starts with none (the mock storage removes it synchronously)
  void AsyncStorage.removeItem('koydum.focusSession');
});

/** Lets the query settle so the screen renders its resolved state, not the skeleton. */
async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) {
    // each pass drains one macrotask worth of promise chains
     
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

function textIn(node: unknown): string[] {
  if (typeof node === 'string') return [node];
  if (typeof node === 'number') return [String(node)];
  if (Array.isArray(node)) return node.flatMap(textIn);
  if (node && typeof node === 'object' && 'children' in node) {
    return textIn((node as { children: unknown }).children);
  }
  return [];
}

function rendered(tree: ReactTestRenderer): string {
  return textIn(tree.toJSON()).join(' ');
}

const NETWORK_ERROR = new ApiError('network', 'Sunucuya ulaşamadım.', 0);

/** What VoiceOver or TalkBack was handed to read out (the RN jest preset's mock). */
const announced = AccessibilityInfo.announceForAccessibilityWithOptions as jest.Mock;

beforeEach(() => {
  announced.mockClear();
  mockServer.url = 'http://localhost:4000';
  mockLevel.value = 2;
  mockDeviceHealth.state = null;
  mockNotifPermission.status = 'granted';
  delete searchParams.id;
  delete searchParams.with;
  delete searchParams.show;
  delete searchParams.day;
  delete searchParams.invite;
  for (const key of Object.keys(api)) delete api[key];
  Object.assign(api, {
    challenges: jest.fn(async () => []),
    challenge: jest.fn(async () => { throw new ApiError('not_found', 'Bulunamadı.', 404); }),
    results: jest.fn(async () => { throw new ApiError('not_found', 'Bulunamadı.', 404); }),
    inbox: jest.fn(async () => []),
    unreadCount: jest.fn(async () => ({ count: 0, latestId: null })),
    friends: jest.fn(async () => ({ friends: [], incoming: [], outgoing: [] })),
    leaderboard: jest.fn(async () => []),
    userProfile: jest.fn(async () => { throw new ApiError('not_found', 'Bulunamadı.', 404); }),
    searchUsers: jest.fn(async () => []),
    blockedUsers: jest.fn(async () => []),
    syncSteps: jest.fn(async () => ({ updated: 0 })),
  });
});

/* ------------------------------------------------------------------ tests */

function findWith(tree: ReactTestRenderer, key: string, value: string, handler: string) {
  const [node] = tree.root.findAll(
    (candidate) => candidate.props[key] === value && typeof candidate.props[handler] === 'function'
  );
  if (!node) throw new Error(`${key}="${value}" bulunamadı`);
  return node;
}

/**
 * The nearest box around `node` that also holds a text reading `text`: the
 * column the two share, or the row that only puts them side by side.
 */
function closestHolding(node: ReactTestInstance, text: string): ReactTestInstance {
  const reads = (candidate: ReactTestInstance) =>
    typeof candidate.type === 'string' && [candidate.props.children].flat().join('') === text;
  let holder = node.parent;
  while (holder && holder.findAll(reads).length === 0) holder = holder.parent;
  if (!holder) throw new Error(`"${text}" bulunamadı`);
  return holder;
}

function press(tree: ReactTestRenderer, title: string): void {
  act(() => {
    findWith(tree, 'title', title, 'onPress').props.onPress();
  });
}


/* ------------------------------------------------------------------ REVIEW PROBE (the real step service over a simulated Android phone) */

type MockAr = 'never' | 'granted' | 'deniedOnce' | 'blocked';
interface MockPhoneState {
  api: number;
  sensor: boolean;
  ar: MockAr;
  hcSdk: 1 | 2 | 3;
  hcStepsGranted: boolean;
  hcBackgroundGranted: boolean;
  hcSteps: number;
  hcRefusals: number;
  play: 'ok' | 'play-services' | 'unsupported' | 'nomodule';
  sayAr: 'yes' | 'no';
  sayHc: 'yes' | 'no';
  shown: string[];
  hcSettingsOpened: number;
}
const mockPhone: { p: MockPhoneState } = {
  p: {
    api: 35,
    sensor: true,
    ar: 'never',
    hcSdk: 3,
    hcStepsGranted: false,
    hcBackgroundGranted: false,
    hcSteps: 0,
    hcRefusals: 0,
    play: 'ok',
    sayAr: 'yes',
    sayHc: 'yes',
    shown: [],
    hcSettingsOpened: 0,
  },
};

jest.mock('expo-sensors', () => {
  const read = () => {
    const p = mockPhone.p;
    if (p.api < 29 || p.ar === 'granted') return { status: 'granted', canAskAgain: true, granted: true, expires: 'never' };
    if (p.ar === 'never') return { status: 'undetermined', canAskAgain: true, granted: false, expires: 'never' };
    return { status: 'denied', canAskAgain: p.ar !== 'blocked', granted: false, expires: 'never' };
  };
  return {
    Pedometer: {
      isAvailableAsync: jest.fn(async () => mockPhone.p.sensor),
      getPermissionsAsync: jest.fn(async () => read()),
      requestPermissionsAsync: jest.fn(async () => {
        const p = mockPhone.p;
        if (p.api >= 29 && p.ar !== 'granted' && p.ar !== 'blocked') {
          p.shown.push('AR-dialog');
          if (p.sayAr === 'yes') p.ar = 'granted';
          else p.ar = p.ar === 'never' ? 'deniedOnce' : 'blocked';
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
      if (wantsSteps && !p.hcStepsGranted && p.hcRefusals < 2) {
        p.shown.push('HC-steps-dialog');
        if (p.sayHc === 'yes') p.hcStepsGranted = true;
        else p.hcRefusals += 1;
      }
      if (wantsBackground && !p.hcBackgroundGranted) {
        p.shown.push('HC-background-dialog');
        if (p.sayHc === 'yes') p.hcBackgroundGranted = true;
      }
      return granted().filter((g) => perms.some((x) => x.recordType === g.recordType));
    }),
    aggregateRecord: jest.fn(async () => {
      const p = mockPhone.p;
      if (!p.hcStepsGranted) throw new Error('SecurityException');
      return { COUNT_TOTAL: p.hcSteps, dataOrigins: [] };
    }),
    openHealthConnectSettings: jest.fn(() => {
      mockPhone.p.hcSettingsOpened += 1;
    }),
  };
});

jest.mock('expo-application', () => ({ __esModule: true, nativeApplicationVersion: '1.1.1', nativeBuildVersion: '7' }));

describe('PROBE step card over the real step service', () => {
  const RN = () => require('react-native') as typeof import('react-native');
  const core = require('expo-modules-core') as { requireOptionalNativeModule: (name: string) => unknown };
  const originalRequire = core.requireOptionalNativeModule;

  type AppStateListener = (state: string) => void;
  let listeners: AppStateListener[] = [];
  const addEventListener = () => RN().AppState.addEventListener as unknown as jest.Mock;
  let preset: ((...args: unknown[]) => unknown) | undefined;
  let os: { restore: () => void } | undefined;

  function phone(over: Partial<MockPhoneState>): MockPhoneState {
    mockPhone.p = {
      api: 35,
      sensor: true,
      ar: 'never',
      hcSdk: 3,
      hcStepsGranted: false,
      hcBackgroundGranted: false,
      hcSteps: 0,
      hcRefusals: 0,
      play: 'ok',
      sayAr: 'yes',
      sayHc: 'yes',
      shown: [],
      hcSettingsOpened: 0,
      ...over,
    };
    return mockPhone.p;
  }

  beforeEach(async () => {
    os = jest.replaceProperty(RN().Platform, 'OS', 'android');
    listeners = [];
    preset = addEventListener().getMockImplementation();
    addEventListener().mockImplementation((_event: string, handler: AppStateListener) => {
      listeners.push(handler);
      return {
        remove: () => {
          listeners = listeners.filter((candidate) => candidate !== handler);
        },
      };
    });
    const module = {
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
    (require('@/services/recordingSteps') as typeof import('@/services/recordingSteps')).resetRecordingProvider();
    // recording has been running since last week, so the card is not on its first "yaklaşık" day
    await AsyncStorage.setItem('koydum.stepRecordingSince', JSON.stringify('2020-01-01'));
    mockDeviceHealth.openSettings.mockClear();
    mockDeviceHealth.openSettings.mockImplementation(async () => true);
  });

  afterEach(async () => {
    os?.restore();
    if (preset) addEventListener().mockImplementation(preset);
    core.requireOptionalNativeModule = originalRequire;
    (require('@/services/recordingSteps') as typeof import('@/services/recordingSteps')).resetRecordingProvider();
    await AsyncStorage.removeItem('koydum.stepRecordingSince');
  });

  const has = (tree: ReactTestRenderer, title: string) => {
    try {
      findWith(tree, 'title', title, 'onPress');
      return true;
    } catch {
      return false;
    }
  };

  const TOASTS = [
    'İzin alındı',
    'İzin verilmedi',
    'Health Connect bağlandı',
    'Health Connect bağlanmadı',
  ];
  const CARD_LINES = [
    'Sensöre bakıyorum…',
    'Health Connect’ten günlük adımların otomatik geliyor.',
    'Health Connect’e adım yazan bir uygulama yok; adımlarını telefonun kendisi sayıyor.',
    'Adımlarını telefon kendisi sayıyor, uygulama kapalıyken de. Günlük toplam kendiliğinden gelir.',
    'Adımlar uygulama açıkken sayılıyor (yaklaşık). Kesin sonuç için Health Connect kur.',
    'Adımlar şimdilik uygulama açıkken sayılıyor (yaklaşık).',
    'Hareket/aktivite izni verilmemiş. İzni ver, adımların otomatik sayılsın.',
    'Bu cihazda adım sensörü bulamadım. Adımları elle gireceksin.',
    'Adım sensörüne bakarken bir hata çıktı.',
  ];

  function card(tree: ReactTestRenderer) {
    const text = rendered(tree);
    return {
      line: CARD_LINES.filter((l) => text.includes(l)),
      watchHint: text.includes('Kolunda saat ya da bileklik varsa Health Connect’i de bağla'),
      buttons: ['İzin ver', 'Health Connect’i bağla', 'Arka planda da okusun', 'Health Connect’i aç'].filter((b) => has(tree, b)),
      toast: TOASTS.filter((t) => text.includes(t)),
    };
  }

  function tapToast(tree: ReactTestRenderer, startsWith: string): boolean {
    const [toast] = tree.root.findAll(
      (node) =>
        node.props.accessibilityRole === 'button' &&
        typeof node.props.onPress === 'function' &&
        node.findAll((child) => typeof child.props.children === 'string' && child.props.children.startsWith(startsWith)).length > 0
    );
    if (!toast) return false;
    act(() => {
      toast.props.onPress();
    });
    return true;
  }

  async function comeBack(): Promise<void> {
    await act(async () => {
      for (const listener of [...listeners]) listener('active');
    });
    await settle();
  }

  async function open(): Promise<ReactTestRenderer> {
    const SettingsScreen = require('@/app/(app)/settings').default;
    const tree = renderScreen(<SettingsScreen />);
    await settle();
    return tree;
  }

  const log = (name: string, value: unknown) => console.log(`PROBE ${name} ` + JSON.stringify(value));

  it('C1 the phone as reported: activity granted, Health Connect on the phone but not connected', async () => {
    const p = phone({ ar: 'granted', sayHc: 'no' });
    const tree = await open();
    log('C1 on opening Ayarlar', card(tree));
    for (const title of ['İzin ver', 'Health Connect’i bağla']) {
      if (!has(tree, title)) continue;
      for (let i = 1; i <= 3; i++) {
        p.shown = [];
        press(tree, title);
        await settle();
        log(`C1 tap ${i} on "${title}" (says no to Health Connect)`, { shown: [...p.shown], ...card(tree) });
        if (!has(tree, title)) break;
      }
      // the toast's way out
      const tapped = tapToast(tree, 'Dokun, Health Connect’i açayım');
      await settle();
      p.hcStepsGranted = true; // switched on inside Health Connect
      await comeBack();
      log(`C1 after the toast's way to Health Connect and back ("${title}")`, { toastTapped: tapped, hcOpened: p.hcSettingsOpened, ...card(tree) });
      break;
    }
  });

  it('C2 activity granted, Health Connect connected but empty', async () => {
    phone({ ar: 'granted', hcStepsGranted: true });
    const tree = await open();
    log('C2 on opening Ayarlar', card(tree));
    if (has(tree, 'İzin ver')) {
      press(tree, 'İzin ver');
      await settle();
      log('C2 after "İzin ver"', card(tree));
    }
  });

  it('C3 a phone never asked: yes to both', async () => {
    const p = phone({ ar: 'never' });
    const tree = await open();
    log('C3 on opening Ayarlar', card(tree));
    press(tree, 'İzin ver');
    await settle();
    log('C3 after "İzin ver"', { shown: [...p.shown], ...card(tree) });
  });

  it('C4 a phone never asked: yes to activity, no to Health Connect', async () => {
    const p = phone({ ar: 'never', sayHc: 'no' });
    const tree = await open();
    press(tree, 'İzin ver');
    await settle();
    log('C4 after "İzin ver"', { shown: [...p.shown], ...card(tree) });
  });

  it('C5 a phone never asked, no Health Connect on it (Android 13 and older): yes', async () => {
    const p = phone({ ar: 'never', hcSdk: 1, api: 33 });
    const tree = await open();
    log('C5 on opening Ayarlar', card(tree));
    press(tree, 'İzin ver');
    await settle();
    log('C5 after "İzin ver"', { shown: [...p.shown], ...card(tree) });
  });

  it('C6 activity refused for good, then switched on in the phone settings', async () => {
    const p = phone({ ar: 'blocked', hcRefusals: 2 });
    const tree = await open();
    log('C6 on opening Ayarlar', card(tree));
    press(tree, 'İzin ver');
    await settle();
    log('C6 after "İzin ver"', { shown: [...p.shown], ...card(tree) });
    const tapped = tapToast(tree, 'Dokun, ayarları açayım');
    await settle();
    p.ar = 'granted'; // switched on over there
    await comeBack();
    log('C6 back from the settings page', { toastTapped: tapped, settingsOpened: mockDeviceHealth.openSettings.mock.calls.length, ...card(tree) });
  });

  it('C7 Health Connect has a watch writing into it, activity refused', async () => {
    phone({ ar: 'blocked', hcStepsGranted: true, hcSteps: 7000, hcBackgroundGranted: true });
    const tree = await open();
    log('C7 on opening Ayarlar', card(tree));
  });

  it('C8 no step sensor, activity never asked, Play services can record, no Health Connect', async () => {
    const p = phone({ sensor: false, ar: 'never', hcSdk: 1 });
    const tree = await open();
    log('C8 on opening Ayarlar', card(tree));
    if (has(tree, 'İzin ver')) {
      press(tree, 'İzin ver');
      await settle();
      log('C8 after "İzin ver"', { shown: [...p.shown], ...card(tree) });
    }
  });

  it('C9 no Play services (foreground count only), activity granted, Health Connect on the phone', async () => {
    phone({ ar: 'granted', play: 'unsupported' });
    const tree = await open();
    log('C9 on opening Ayarlar', card(tree));
  });

  it('C10 Android 9: no runtime permission, no Health Connect', async () => {
    phone({ api: 28, ar: 'granted', hcSdk: 1 });
    const tree = await open();
    log('C10 on opening Ayarlar', card(tree));
  });
  it('C11 the day the permission is given (recording starts today): yes to activity, no to Health Connect', async () => {
    await AsyncStorage.removeItem('koydum.stepRecordingSince');
    const p = phone({ ar: 'never', sayHc: 'no' });
    const tree = await open();
    log('C11 on opening Ayarlar', card(tree));
    press(tree, 'İzin ver');
    await settle();
    const text = rendered(tree);
    log('C11 after "İzin ver"', { shown: [...p.shown], chip: ['Açık', 'Yaklaşık', 'Kapalı'].filter((c) => text.includes(c)), ...card(tree) });
  });

  it('C12 the day the permission is given, no Health Connect on the phone', async () => {
    await AsyncStorage.removeItem('koydum.stepRecordingSince');
    const p = phone({ ar: 'never', hcSdk: 1, api: 33 });
    const tree = await open();
    press(tree, 'İzin ver');
    await settle();
    log('C12 after "İzin ver"', { shown: [...p.shown], ...card(tree) });
  });
  it('C13 no step sensor, activity refused once, Play services can record, Health Connect on the phone', async () => {
    const p = phone({ sensor: false, ar: 'deniedOnce', sayHc: 'no', sayAr: 'yes' });
    const tree = await open();
    log('C13 on opening Ayarlar', card(tree));
    for (const title of ['İzin ver', 'Health Connect’i bağla']) {
      if (!has(tree, title)) continue;
      press(tree, title);
      await settle();
      log(`C13 after "${title}" (no to Health Connect, yes to activity)`, { shown: [...p.shown], ar: p.ar, ...card(tree) });
      break;
    }
  });

  it('C14 no step sensor, activity refused for good, Play services can record, no Health Connect', async () => {
    const p = phone({ sensor: false, ar: 'blocked', hcSdk: 1, api: 33 });
    const tree = await open();
    log('C14 on opening Ayarlar', card(tree));
    if (has(tree, 'İzin ver')) {
      press(tree, 'İzin ver');
      await settle();
      log('C14 after "İzin ver"', { shown: [...p.shown], ...card(tree) });
      const tapped = tapToast(tree, 'Dokun, ayarları açayım');
      await settle();
      p.ar = 'granted';
      await comeBack();
      log('C14 after the toast, the settings page and back', { toastTapped: tapped, ...card(tree) });
    }
  });
});
