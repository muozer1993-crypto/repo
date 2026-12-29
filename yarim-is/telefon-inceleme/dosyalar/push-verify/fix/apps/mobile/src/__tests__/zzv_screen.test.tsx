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

/* ------------------------------------------------------------- verifier probes */

function vFindWith(tree: ReactTestRenderer, key: string, value: string, handler: string) {
  const [node] = tree.root.findAll(
    (candidate) => candidate.props[key] === value && typeof candidate.props[handler] === 'function'
  );
  if (!node) throw new Error(`${key}="${value}" bulunamadı`);
  return node;
}
function vHas(tree: ReactTestRenderer, title: string): boolean {
  try {
    vFindWith(tree, 'title', title, 'onPress');
    return true;
  } catch {
    return false;
  }
}
function vPress(tree: ReactTestRenderer, title: string): void {
  act(() => {
    vFindWith(tree, 'title', title, 'onPress').props.onPress();
  });
}
/** The text of the Bildirimler card only: from its label to the next card's label. */
function vPushCard(tree: ReactTestRenderer): string {
  const all = rendered(tree);
  const from = all.indexOf('BİLDİRİMLER ');
  const to = all.indexOf('ADIM SAYACI');
  return all.slice(from, to).trim();
}
/** Whatever toast is up: the texts inside the pressable that carries accessibilityRole button and a border. */
function vToast(tree: ReactTestRenderer): string {
  const nodes = tree.root.findAll(
    (node) =>
      typeof node.type === 'string' &&
      node.props.accessibilityRole === 'button' &&
      Array.isArray(node.props.style) === false &&
      false
  );
  void nodes;
  const all = rendered(tree);
  const titles = [
    'Sunucuya haber veremedim',
    'İzin verilmedi',
    'Tamamdır',
    'İzin alındı',
    'Yine olmadı',
    'Ayarlar açılamadı',
  ];
  const found = titles.filter((title) => all.includes(title));
  return found.length ? found.join(' + ') : '(no toast)';
}

const vOut: string[] = [];
const vSay = (line: string) => vOut.push(line);

describe('VERIFIER push card probes', () => {
  const storage = () => require('@/lib/storage') as typeof import('@/lib/storage');
  const notifications = () => require('@/services/notifications') as { registerForPush: jest.Mock };

  type AppStateListener = Parameters<(typeof import('react-native'))['AppState']['addEventListener']>[1];
  let appStateListeners: AppStateListener[] = [];
  const addEventListener = () =>
    (require('react-native') as typeof import('react-native')).AppState.addEventListener as unknown as jest.Mock;
  let preset: ((...args: unknown[]) => unknown) | undefined;

  beforeEach(() => {
    appStateListeners = [];
    preset = addEventListener().getMockImplementation();
    addEventListener().mockImplementation((_event: string, handler: AppStateListener) => {
      appStateListeners.push(handler);
      return {
        remove: () => {
          appStateListeners = appStateListeners.filter((candidate) => candidate !== handler);
        },
      };
    });
    mockDeviceHealth.openSettings.mockClear();
    notifications().registerForPush.mockClear();
    mockSignedIn.value = true;
  });

  afterEach(async () => {
    if (preset) addEventListener().mockImplementation(preset);
    notifications().registerForPush.mockResolvedValue({ token: null, reason: 'web' });
    const { StorageKeys, removeItem } = storage();
    await removeItem(StorageKeys.pushToken);
    mockSignedIn.value = true;
  });

  afterAll(() => {
    // eslint-disable-next-line no-console
    console.log('VERIFIER\n' + vOut.join('\n'));
  });

  async function comeBack(): Promise<void> {
    await act(async () => {
      for (const listener of [...appStateListeners]) listener('active');
    });
    await settle();
  }

  async function mountSettings(): Promise<ReactTestRenderer> {
    const SettingsScreen = require('@/app/(app)/settings').default;
    const tree = renderScreen(<SettingsScreen />);
    await settle();
    return tree;
  }

  it('V1 the reported state: a build without Firebase, permission granted', async () => {
    notifications().registerForPush.mockResolvedValue({ token: null, granted: true, reason: 'no-fcm' });
    const tree = await mountSettings();
    const before = rendered(tree);
    vSay(`V1 card: ${vPushCard(tree)}`);
    vSay(`V1 "Tekrar dene" drawn: ${vHas(tree, 'Tekrar dene')}; "Ayarları aç" drawn: ${vHas(tree, 'Ayarları aç')}`);
    if (vHas(tree, 'Tekrar dene')) {
      const calls = notifications().registerForPush.mock.calls.length;
      vPress(tree, 'Tekrar dene');
      await settle();
      const after = rendered(tree);
      vSay(`V1 after a tap: registerForPush calls ${calls} -> ${notifications().registerForPush.mock.calls.length}, last args ${JSON.stringify(notifications().registerForPush.mock.calls.at(-1))}`);
      vSay(`V1 after a tap: whole screen text identical to before: ${after === before}; toast: ${vToast(tree)}`);
    }
  });

  it('V2 refused, then the tap is answered yes on a build without Firebase', async () => {
    notifications().registerForPush.mockResolvedValue({ token: null, granted: false, reason: 'denied' });
    const tree = await mountSettings();
    vSay(`V2 card: ${vPushCard(tree)}`);
    vSay(`V2 buttons: Tekrar dene=${vHas(tree, 'Tekrar dene')} Ayarları aç=${vHas(tree, 'Ayarları aç')}`);
    notifications().registerForPush.mockResolvedValue({ token: null, granted: true, reason: 'no-fcm' });
    vPress(tree, 'Tekrar dene');
    await settle();
    vSay(`V2 after yes: toast=${vToast(tree)}; card: ${vPushCard(tree)}`);
    vSay(`V2 after yes: buttons Tekrar dene=${vHas(tree, 'Tekrar dene')} Ayarları aç=${vHas(tree, 'Ayarları aç')}`);
  });

  it('V3 refused, the tap is refused again', async () => {
    notifications().registerForPush.mockResolvedValue({ token: null, granted: false, reason: 'denied' });
    const tree = await mountSettings();
    const before = rendered(tree);
    vPress(tree, 'Tekrar dene');
    await settle();
    vSay(`V3 after a refused tap: toast=${vToast(tree)}; screen text identical: ${rendered(tree) === before}`);
  });

  it('V4 a card with no button is not read again when the app comes back to the front', async () => {
    notifications().registerForPush.mockResolvedValue({ token: null, granted: true, reason: 'no-fcm' });
    const tree = await mountSettings();
    const callsBefore = notifications().registerForPush.mock.calls.length;
    vSay(`V4 AppState listeners of the screen tree while idle: ${appStateListeners.length}`);
    // notifications switched off in the phone's settings while Ayarlar stays open
    notifications().registerForPush.mockResolvedValue({ token: null, granted: false, reason: 'denied' });
    await comeBack();
    vSay(`V4 registerForPush calls before/after coming back: ${callsBefore}/${notifications().registerForPush.mock.calls.length}`);
    vSay(`V4 card after coming back: ${vPushCard(tree)}`);
    vSay(`V4 buttons after coming back: Tekrar dene=${vHas(tree, 'Tekrar dene')} Ayarları aç=${vHas(tree, 'Ayarları aç')}`);
    if (vHas(tree, 'Tekrar dene')) {
      vPress(tree, 'Tekrar dene');
      await settle();
      vSay(`V4 after a tap on the old button: card: ${vPushCard(tree)}; Ayarları aç=${vHas(tree, 'Ayarları aç')}`);
    }
  });

  it('V5 a working token while the slot read is out', async () => {
    const { StorageKeys, setItem } = storage();
    await setItem(StorageKeys.pushToken, 'ExponentPushToken[bu]');
    notifications().registerForPush.mockResolvedValue({ token: 'ExponentPushToken[bu]', granted: true });
    let answer!: (me: unknown) => void;
    api.me = jest.fn(() => new Promise((resolve) => { answer = resolve; }));
    api.setPushToken = jest.fn(async () => ({ ok: true }));
    const tree = await mountSettings();
    vSay(`V5 while /me is out: card: ${vPushCard(tree)}; Tekrar dene=${vHas(tree, 'Tekrar dene')}`);
    await act(async () => {
      answer({ ...ME, hasPushToken: true, pushTokenIsThisPhone: true });
    });
    await settle();
    vSay(`V5 after /me said this phone: card: ${vPushCard(tree)}; Tekrar dene=${vHas(tree, 'Tekrar dene')}; POSTs=${api.setPushToken.mock.calls.length}`);
  });

  it('V6 a send the server turned down', async () => {
    const { StorageKeys, setItem } = storage();
    await setItem(StorageKeys.pushToken, 'ExponentPushToken[bu]');
    notifications().registerForPush.mockResolvedValue({ token: 'ExponentPushToken[bu]', granted: true });
    api.me = jest.fn(async () => ({ ...ME, hasPushToken: true, pushTokenIsThisPhone: false }));
    for (const [code, status, message] of [
      ['rate_limited', 429, 'Çok hızlısın, biraz bekle.'],
      ['validation', 400, 'Geçersiz istek.'],
      ['internal', 500, 'Sunucuda bir şey ters gitti.'],
      ['network', 0, 'Sunucuya ulaşamadım.'],
    ] as const) {
      api.setPushToken = jest.fn(async () => {
        throw new ApiError(code, message, status);
      });
      const tree = await mountSettings();
      vSay(`V6 ${status}: card before: ${vPushCard(tree).slice(0, 40)}…; Tekrar dene=${vHas(tree, 'Tekrar dene')}`);
      if (vHas(tree, 'Tekrar dene')) {
        vPress(tree, 'Tekrar dene');
        await settle();
        const all = rendered(tree);
        vSay(`V6 ${status}: toast=${vToast(tree)}; says "Bağlantın gelince bir daha bas."=${all.includes('Bağlantın gelince bir daha bas.')}; shows server message=${all.includes(message)}`);
      }
    }
  });

  it('V7 a 401 on the send ends the session: is a toast still raised?', async () => {
    const { StorageKeys, setItem } = storage();
    await setItem(StorageKeys.pushToken, 'ExponentPushToken[bu]');
    notifications().registerForPush.mockResolvedValue({ token: 'ExponentPushToken[bu]', granted: true });
    api.me = jest.fn(async () => ({ ...ME, hasPushToken: true, pushTokenIsThisPhone: false }));
    api.setPushToken = jest.fn(async () => {
      // what lib/api + store/auth do on a 401: the session is gone before the throw reaches the caller
      mockSignedIn.value = false;
      throw new ApiError('unauthorized', 'Oturumun kapandı.', 401);
    });
    const tree = await mountSettings();
    if (vHas(tree, 'Tekrar dene')) {
      vPress(tree, 'Tekrar dene');
      await settle();
      vSay(`V7 after a 401 that signed out: toast=${vToast(tree)}`);
    } else {
      vSay('V7 no button');
    }
  });

  it('V8 the row that held the buttons, when it holds none', async () => {
    notifications().registerForPush.mockResolvedValue({ token: null, granted: true, reason: 'no-fcm' });
    const tree = await mountSettings();
    const flat = (style: unknown): Record<string, unknown> => (StyleSheet.flatten(style as never) ?? {}) as Record<string, unknown>;
    const rows = tree.root.findAll((node) => {
      if (typeof node.type !== 'string') return false;
      const style = flat(node.props.style);
      return style.flexDirection === 'row' && style.flexWrap === 'wrap' && style.marginTop === Spacing.md && style.gap === Spacing.sm;
    });
    const empty = rows.filter((row) => row.children.length === 0);
    vSay(`V8 button rows on the screen: ${rows.length}; with nothing in them: ${empty.length}; marginTop of an empty one: ${empty[0] ? flat(empty[0].props.style).marginTop : '-'}`);
  });

  it('V9 while the first read is still out', async () => {
    notifications().registerForPush.mockImplementation(() => new Promise(() => {}));
    const tree = await mountSettings();
    vSay(`V9 card: ${vPushCard(tree)}; Tekrar dene=${vHas(tree, 'Tekrar dene')}`);
  });

  it('V10 an error card: every tap says something', async () => {
    notifications().registerForPush.mockResolvedValue({ token: null, granted: false, reason: 'error', detail: 'Fetching the token failed: java.io.IOException: SERVICE_NOT_AVAILABLE' });
    const tree = await mountSettings();
    vSay(`V10 card: ${vPushCard(tree)}; Tekrar dene=${vHas(tree, 'Tekrar dene')}`);
    vPress(tree, 'Tekrar dene');
    await settle();
    const all = rendered(tree);
    vSay(`V10 toast=${vToast(tree)}; body "Biraz sonra bir daha dene."=${all.includes('Biraz sonra bir daha dene.')}`);
  });

  it('V11 the button while a try runs', async () => {
    notifications().registerForPush.mockResolvedValue({ token: null, granted: false, reason: 'denied' });
    const tree = await mountSettings();
    let finish!: (value: unknown) => void;
    notifications().registerForPush.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    vPress(tree, 'Tekrar dene');
    await settle();
    const button = vFindWith(tree, 'title', 'Tekrar dene', 'onPress');
    vSay(`V11 during the try: loading=${String(button.props.loading)}`);
    await act(async () => {
      finish({ token: null, granted: false, reason: 'denied' });
    });
    await settle();
    vSay(`V11 after: loading=${String(vFindWith(tree, 'title', 'Tekrar dene', 'onPress').props.loading)} toast=${vToast(tree)}`);
  });

  it('V12 the slot on another phone, the tap takes it', async () => {
    const { StorageKeys, setItem } = storage();
    await setItem(StorageKeys.pushToken, 'ExponentPushToken[bu]');
    notifications().registerForPush.mockResolvedValue({ token: 'ExponentPushToken[bu]', granted: true });
    api.me = jest.fn(async () => ({ ...ME, hasPushToken: true, pushTokenIsThisPhone: false }));
    api.setPushToken = jest.fn(async () => ({ ok: true }));
    const tree = await mountSettings();
    vSay(`V12 card: ${vPushCard(tree).slice(0, 60)}; Tekrar dene=${vHas(tree, 'Tekrar dene')}`);
    vPress(tree, 'Tekrar dene');
    await settle();
    vSay(`V12 toast=${vToast(tree)}; POSTs=${api.setPushToken.mock.calls.length}; card: ${vPushCard(tree).slice(0, 60)}; Tekrar dene=${vHas(tree, 'Tekrar dene')}`);
  });

  it('V13 a tap while the mount read of /me is still out, the slot on another phone', async () => {
    const { StorageKeys, setItem } = storage();
    await setItem(StorageKeys.pushToken, 'ExponentPushToken[bu]');
    notifications().registerForPush.mockResolvedValue({ token: 'ExponentPushToken[bu]', granted: true });
    let answer!: (me: unknown) => void;
    api.me = jest.fn(() => new Promise((resolve) => { answer = resolve; }));
    api.setPushToken = jest.fn(async () => ({ ok: true }));
    const tree = await mountSettings();
    if (!vHas(tree, 'Tekrar dene')) {
      vSay('V13 no "Tekrar dene" while the mount read is out: the tap cannot happen');
      await act(async () => {
        answer({ ...ME, hasPushToken: true, pushTokenIsThisPhone: false });
      });
      await settle();
      vSay(`V13 after the mount read lands: card: ${vPushCard(tree).slice(0, 110)}; Tekrar dene=${vHas(tree, 'Tekrar dene')}`);
      return;
    }
    vPress(tree, 'Tekrar dene');
    await settle();
    vSay(`V13 after the tap: toast=${vToast(tree)}; card: ${vPushCard(tree).slice(0, 60)}`);
    await act(async () => {
      // the mount's read, answered as the server stood before the tap
      answer({ ...ME, hasPushToken: true, pushTokenIsThisPhone: false });
    });
    await settle();
    vSay(`V13 after the mount read lands: card: ${vPushCard(tree).slice(0, 110)}; Tekrar dene=${vHas(tree, 'Tekrar dene')}`);
  });
});
