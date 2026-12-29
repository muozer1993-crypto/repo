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

jest.mock('@/services/steps', () => ({
  getDailySteps: jest.fn(async () => []),
  getTodaySteps: jest.fn(async () => 0),
  getStepAvailability: jest.fn(async () => ({ available: false, reason: 'web' })),
  requestStepPermission: jest.fn(async () => false),
  stepPermissionToAsk: jest.fn(async () => null),
  healthConnectBackgroundMissing: jest.fn(async () => false),
  requestHealthConnectBackground: jest.fn(async () => false),
  openHealthConnectSettingsIfPossible: jest.fn(async () => false),
  startForegroundStepTracking: () => () => {},
}));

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


/* ------------------------------------------------------------------ REVIEW PROBE (mocked step service) */

describe('PROBE step card over a mocked step service', () => {
  const stepsSvc = () =>
    require('@/services/steps') as {
      requestStepPermission: jest.Mock;
      stepPermissionToAsk?: jest.Mock;
      getStepAvailability: jest.Mock;
    };
  const notifications = () => require('@/services/notifications') as { registerForPush: jest.Mock };
  const RN = () => require('react-native') as typeof import('react-native');

  type AppStateListener = (state: string) => void;
  let listeners: AppStateListener[] = [];
  let added = 0;
  const addEventListener = () => RN().AppState.addEventListener as unknown as jest.Mock;
  let preset: ((...args: unknown[]) => unknown) | undefined;
  let errors: unknown[][] = [];
  let errorSpy: jest.SpyInstance;

  beforeEach(() => {
    listeners = [];
    added = 0;
    preset = addEventListener().getMockImplementation();
    addEventListener().mockImplementation((_event: string, handler: AppStateListener) => {
      listeners.push(handler);
      added += 1;
      return {
        remove: () => {
          listeners = listeners.filter((candidate) => candidate !== handler);
        },
      };
    });
    mockDeviceHealth.openSettings.mockClear();
    mockDeviceHealth.openSettings.mockImplementation(async () => true);
    errors = [];
    errorSpy = jest.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      errors.push(args);
    });
  });

  afterEach(() => {
    errorSpy.mockRestore();
    if (preset) addEventListener().mockImplementation(preset);
    stepsSvc().stepPermissionToAsk?.mockResolvedValue(null);
    stepsSvc().getStepAvailability.mockResolvedValue({ available: false, reason: 'web' });
    stepsSvc().requestStepPermission.mockResolvedValue(false);
    notifications().registerForPush.mockImplementation(async () => ({ token: null, reason: 'web' }));
  });

  const has = (tree: ReactTestRenderer, title: string) => {
    try {
      findWith(tree, 'title', title, 'onPress');
      return true;
    } catch {
      return false;
    }
  };

  function tapToast(tree: ReactTestRenderer, body: string): void {
    const [toast] = tree.root.findAll(
      (node) =>
        node.props.accessibilityRole === 'button' &&
        typeof node.props.onPress === 'function' &&
        node.findAll((child) => child.props.children === body).length > 0
    );
    if (!toast) throw new Error(`no toast reading "${body}"`);
    act(() => {
      toast.props.onPress();
    });
  }

  const REFUSED = 'Dokun, ayarları açayım: Fiziksel aktivite iznini aç.';

  it('B1 a mount read that never settles: is "İzin ver" there?', async () => {
    // the phone's own permission was never given, so the card has something to ask for
    stepsSvc().stepPermissionToAsk?.mockResolvedValue('steps');
    stepsSvc().getStepAvailability.mockResolvedValue({ available: false, reason: 'denied' });
    // push registration hangs (a token fetch with no network answer)
    notifications().registerForPush.mockImplementation(() => new Promise(() => {}));
    const SettingsScreen = require('@/app/(app)/settings').default;
    const tree = renderScreen(<SettingsScreen />);
    await settle();
    const text = rendered(tree);
    console.log(
      'PROBE B1 ' +
        JSON.stringify({
          izinVer: has(tree, 'İzin ver'),
          cardStillLoading: text.includes('Sensöre bakıyorum…'),
        })
    );
    if (has(tree, 'İzin ver')) {
      // what a tap does while the mount read is still out
      stepsSvc().requestStepPermission.mockResolvedValueOnce(true);
      stepsSvc().stepPermissionToAsk?.mockResolvedValue(null);
      stepsSvc().getStepAvailability.mockResolvedValue({ available: true, source: 'pedometer', approximate: false });
      press(tree, 'İzin ver');
      await settle();
      console.log(
        'PROBE B1 after tap ' +
          JSON.stringify({ toast: rendered(tree).includes('İzin alındı'), cardStillLoading: rendered(tree).includes('Sensöre bakıyorum…') })
      );
    }
  });

  it('B2 the listener openStepSettings adds', async () => {
    if (!stepsSvc().stepPermissionToAsk) {
      console.log('PROBE B2 skipped: no stepPermissionToAsk in this source');
      return;
    }
    stepsSvc().stepPermissionToAsk!.mockResolvedValue('steps');
    stepsSvc().requestStepPermission.mockResolvedValue(false);
    const SettingsScreen = require('@/app/(app)/settings').default;
    const tree = renderScreen(<SettingsScreen />);
    await settle();
    const before = listeners.length;

    press(tree, 'İzin ver');
    await settle();
    // two taps on the toast before its fade-out ends
    tapToast(tree, REFUSED);
    let second = 'no toast left';
    try {
      tapToast(tree, REFUSED);
      second = 'tapped again';
    } catch {
      // the toast is gone after the first tap
    }
    await settle();
    const afterTaps = listeners.length - before;
    const opened = mockDeviceHealth.openSettings.mock.calls.length;

    // a 'background' in between must not take the listener away
    await act(async () => {
      for (const l of [...listeners]) l('background');
    });
    const afterBackground = listeners.length - before;

    const asked = stepsSvc().stepPermissionToAsk!.mock.calls.length;
    stepsSvc().stepPermissionToAsk!.mockResolvedValue(null);
    await act(async () => {
      for (const l of [...listeners]) l('active');
    });
    await settle();
    console.log(
      'PROBE B2 ' +
        JSON.stringify({
          second,
          settingsOpened: opened,
          listenersAfterToastTaps: afterTaps,
          listenersAfterBackground: afterBackground,
          listenersAfterActive: listeners.length - before,
          rereadsOnReturn: stepsSvc().stepPermissionToAsk!.mock.calls.length - asked,
          izinVerAfterReturn: has(tree, 'İzin ver'),
        })
    );
  });

  it('B3 the screen is closed before the person comes back', async () => {
    if (!stepsSvc().stepPermissionToAsk) {
      console.log('PROBE B3 skipped: no stepPermissionToAsk in this source');
      return;
    }
    stepsSvc().stepPermissionToAsk!.mockResolvedValue('steps');
    stepsSvc().requestStepPermission.mockResolvedValue(false);
    const SettingsScreen = require('@/app/(app)/settings').default;
    const tree = renderScreen(<SettingsScreen />);
    await settle();
    const before = listeners.length;
    press(tree, 'İzin ver');
    await settle();
    tapToast(tree, REFUSED);
    await settle();
    const held = listeners.length - before;

    // Ayarlar is closed (back) while the system page is up; the toast provider lives on
    const entry = mounted.find((candidate) => candidate.tree === tree)!;
    act(() => {
      entry.tree.update(
        <SafeAreaProvider initialMetrics={SAFE_AREA}>
          <QueryClientProvider client={entry.client}>
            <ToastProvider>{null}</ToastProvider>
          </QueryClientProvider>
        </SafeAreaProvider>
      );
    });
    await settle();
    const afterUnmount = listeners.length - before;
    const asked = stepsSvc().stepPermissionToAsk!.mock.calls.length;
    let threw: string | null = null;
    try {
      await act(async () => {
        for (const l of [...listeners]) l('active');
      });
      await settle();
    } catch (error) {
      threw = String(error);
    }
    console.log(
      'PROBE B3 ' +
        JSON.stringify({
          listenersHeldWhileAway: held,
          listenersAfterScreenClosed: afterUnmount,
          listenersAfterReturn: listeners.length - before,
          readsAfterUnmount: stepsSvc().stepPermissionToAsk!.mock.calls.length - asked,
          threw,
          consoleErrors: errors.map((e) => String(e[0]).slice(0, 160)),
        })
    );
  });

  it('B4 the settings page will not open', async () => {
    if (!stepsSvc().stepPermissionToAsk) {
      console.log('PROBE B4 skipped: no stepPermissionToAsk in this source');
      return;
    }
    stepsSvc().stepPermissionToAsk!.mockResolvedValue('steps');
    stepsSvc().requestStepPermission.mockResolvedValue(false);
    mockDeviceHealth.openSettings.mockImplementation(async () => false);
    const SettingsScreen = require('@/app/(app)/settings').default;
    const tree = renderScreen(<SettingsScreen />);
    await settle();
    const before = listeners.length;
    press(tree, 'İzin ver');
    await settle();
    tapToast(tree, REFUSED);
    await settle();
    console.log(
      'PROBE B4 ' +
        JSON.stringify({
          listeners: listeners.length - before,
          saysItCouldNotOpen: rendered(tree).includes('Ayarlar açılamadı'),
        })
    );
  });

  it('B5 the web build', async () => {
    const os = jest.replaceProperty(RN().Platform, 'OS', 'web');
    try {
      const SettingsScreen = require('@/app/(app)/settings').default;
      const tree = renderScreen(<SettingsScreen />);
      await settle();
      const text = rendered(tree);
      console.log(
        'PROBE B5 ' +
          JSON.stringify({
            izinVer: has(tree, 'İzin ver'),
            hcBagla: has(tree, 'Health Connect’i bağla'),
            hcAc: has(tree, 'Health Connect’i aç'),
            cardText: text.includes('Tarayıcıda adım sayacı yok. Adım çelınclarında adımını elle girebilirsin.'),
          })
      );
    } finally {
      os.restore();
    }
  });
});
