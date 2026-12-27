/**
 * The bridge's step and screen-time syncs refresh what they moved once. Each
 * helper used to refresh the list, the open details and /me on its own, so a
 * foreground of an Android phone with step and usage access read them all
 * twice, and a background run while the app was alive downloaded them twice
 * for nobody to see.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { Me } from '@koydum/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppState, type AppStateStatus } from 'react-native';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { ToastProvider } from '@/components/Toast';
import { ApiClient } from '@/lib/api';
import { syncScreenTimeNow } from '@/services/screenTimeSync';
import { syncStepsNow } from '@/services/stepSync';
import { useAuth } from '@/store/auth';

jest.mock('expo-router', () => ({
  router: { push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: () => false },
  Link: ({ children }: { children: React.ReactNode }) => children,
}));

// no push token, so the push effect never reads /me
jest.mock('@/services/notifications', () => ({
  registerForPush: async () => ({ token: null, granted: false, reason: 'simulator' }),
  installNotificationHandler: () => {},
  addResponseListener: () => ({ remove: () => {} }),
  addReceivedListener: () => ({ remove: () => {} }),
  getInitialRoute: async () => null,
  routeForNotificationData: () => null,
  pushTokenNeedsSending: async () => false,
}));

/** What the phone can read: steps on every day, screen time with usage access. */
const mockDevice = {
  steps: [] as { dayKey: string; steps: number; source: 'pedometer' }[],
  screenTime: false,
};
jest.mock('@/services/steps', () => ({
  startForegroundStepTracking: () => () => {},
  getDailySteps: async () => mockDevice.steps,
}));
jest.mock('@/services/screenTime', () => ({
  getScreenTimeAvailability: async () =>
    mockDevice.screenTime ? { available: true, source: 'usage_stats' } : { available: false, reason: 'ios' },
  getDailyScreenMinutes: async () => [{ dayKey: '2026-11-29', minutes: 180 }],
}));

const mockBackground: { handler: (() => Promise<void>) | null } = { handler: null };
jest.mock('@/services/background', () => ({
  registerBackgroundSync: async () => {},
  setBackgroundHandler: (handler: (() => Promise<void>) | null) => {
    mockBackground.handler = handler;
  },
}));
jest.mock('@/services/reminders', () => ({
  refreshReminders: async () => 0,
  clearReminders: async () => {},
}));
jest.mock('@/services/offlineQueue', () => ({
  flushQueue: async () => ({ sent: 0 }),
  readQueue: async () => [],
  clearFailed: async () => {},
  currentOwnerId: async () => 'me-1',
  ownerOfToken: async () => 'me-1',
}));
jest.mock('@/services/inboxNotifier', () => ({
  deliverNewInbox: async () => ({ surface: 'in-app', items: [] }),
}));
jest.mock('@/services/invite', () => ({
  ...jest.requireActual('@/services/invite'),
  applyPendingInvite: async () => null,
}));

const ME = {
  id: 'me-1',
  username: 'mustafa',
  displayName: 'Mustafa',
  avatarEmoji: '🔥',
  vulgarityMax: 2,
  timezone: 'Europe/Istanbul',
} as Me;

const mounted: { tree: ReactTestRenderer; client: QueryClient }[] = [];

function renderBridge(): void {
  const { NotificationBridge } = require('@/providers/NotificationBridge');
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  let tree!: ReactTestRenderer;
  act(() => {
    tree = create(
      <SafeAreaProvider
        initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, left: 0, right: 0, bottom: 34 } }}>
        <QueryClientProvider client={client}>
          <ToastProvider>
            <NotificationBridge />
          </ToastProvider>
        </QueryClientProvider>
      </SafeAreaProvider>
    );
  });
  mounted.push({ tree, client });
}

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

let appStateListeners: ((state: AppStateStatus) => void)[];
let invalidate: jest.SpyInstance;
const mockRefreshMe = jest.fn(async () => ME);

/** the çelınc refreshes since the last look, as `[key, refetchType]` */
const challengeRefreshes = () =>
  invalidate.mock.calls
    .map(([filters]) => filters as { queryKey?: unknown[]; refetchType?: string })
    .filter((filters) => filters.queryKey?.[0] === 'challenges' || filters.queryKey?.[0] === 'challenge')
    .map((filters) => [filters.queryKey![0], filters.refetchType]);

async function foreground(): Promise<void> {
  act(() => appStateListeners.forEach((listener) => listener('active')));
  await settle();
}

beforeEach(async () => {
  jest.clearAllMocks();
  await AsyncStorage.clear();
  mockDevice.steps = [{ dayKey: '2026-11-29', steps: 8200, source: 'pedometer' }];
  mockDevice.screenTime = true;
  mockBackground.handler = null;
  jest.spyOn(ApiClient.prototype, 'syncSteps').mockResolvedValue({ updated: 1 });
  jest.spyOn(ApiClient.prototype, 'syncScreenTime').mockResolvedValue({ updated: 1 });
  invalidate = jest.spyOn(QueryClient.prototype, 'invalidateQueries');
  appStateListeners = [];
  jest.spyOn(AppState, 'addEventListener').mockImplementation((type, listener) => {
    if (type === 'change') appStateListeners.push(listener as (state: AppStateStatus) => void);
    return { remove: () => {} } as ReturnType<typeof AppState.addEventListener>;
  });
  useAuth.setState({
    token: 'oturum-1',
    me: ME,
    onboarding: false,
    serverUrl: 'http://192.168.1.20:4000',
    refreshMe: mockRefreshMe,
  });
});

afterEach(() => {
  jest.restoreAllMocks();
  for (const { tree, client } of mounted.splice(0)) {
    act(() => {
      tree.unmount();
    });
    client.clear();
  }
});

describe("the bridge's device syncs", () => {
  it('refresh the list, the details and me once per foreground when both metrics went up', async () => {
    renderBridge();
    await settle();
    invalidate.mockClear();
    mockRefreshMe.mockClear();

    await foreground();
    expect(ApiClient.prototype.syncSteps).toHaveBeenCalledTimes(2);
    expect(ApiClient.prototype.syncScreenTime).toHaveBeenCalledTimes(2);
    expect(challengeRefreshes()).toEqual([
      ['challenges', 'active'],
      ['challenge', 'active'],
    ]);
    expect(mockRefreshMe).toHaveBeenCalledTimes(1);
  });

  // `updated` counts rows, not news: a sync that changed no çelınc can still
  // have crossed 7.500 for the "Yola Çıktın" badge that me carries
  it('still refresh once with only steps sent, whatever the server says it updated', async () => {
    mockDevice.screenTime = false;
    jest.spyOn(ApiClient.prototype, 'syncSteps').mockResolvedValue({ updated: 0 });
    renderBridge();
    await settle();
    expect(challengeRefreshes()).toEqual([
      ['challenges', 'active'],
      ['challenge', 'active'],
    ]);
    expect(mockRefreshMe).toHaveBeenCalledTimes(1);
  });

  it('refresh nothing when the phone had nothing to send', async () => {
    mockDevice.steps = [];
    mockDevice.screenTime = false;
    renderBridge();
    await settle();
    await foreground();
    expect(ApiClient.prototype.syncSteps).not.toHaveBeenCalled();
    expect(challengeRefreshes()).toEqual([]);
    expect(mockRefreshMe).not.toHaveBeenCalled();
  });

  // nothing is on screen: the data is marked stale, and the next foreground fetches it
  it('only mark the çelınc data stale from the background handler', async () => {
    renderBridge();
    await settle();
    invalidate.mockClear();
    mockRefreshMe.mockClear();

    await act(async () => {
      await mockBackground.handler!();
    });
    expect(challengeRefreshes()).toEqual([
      ['challenges', 'none'],
      ['challenge', 'none'],
    ]);
    expect(mockRefreshMe).toHaveBeenCalledTimes(1);
  });
});

// the home header, the detail's Senkronla, deviceSyncNow and the headless task
// leave the option out and keep refreshing on their own
describe('the sync helpers', () => {
  const client = new ApiClient({ baseUrl: 'http://192.168.1.20:4000', token: 'oturum-1' });

  it.each([
    ['syncStepsNow', syncStepsNow],
    ['syncScreenTimeNow', syncScreenTimeNow],
  ])('%s refreshes the list, the detail and me unless told not to', async (_name, sync) => {
    const queryClient = new QueryClient();
    const refreshMe = jest.fn(async () => undefined);

    await sync({ client, queryClient, refreshMe });
    expect(challengeRefreshes()).toEqual([
      ['challenges', undefined],
      ['challenge', undefined],
    ]);
    expect(refreshMe).toHaveBeenCalledTimes(1);

    invalidate.mockClear();
    refreshMe.mockClear();
    expect(await sync({ client, queryClient, refreshMe, invalidate: false })).toEqual({ updated: 1, days: 1 });
    expect(challengeRefreshes()).toEqual([]);
    expect(refreshMe).not.toHaveBeenCalled();
  });
});
