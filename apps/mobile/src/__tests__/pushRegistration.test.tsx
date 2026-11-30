/**
 * The push token goes up once per session. A password change clears it on the
 * server (the phones it signed out may hold it) and hands this phone a new
 * session token: the bridge used to remember only the device token, saw the
 * same one again, and left this phone without push until the next login.
 *
 * Once it is up, a foreground only asks /me, and sends it again when the
 * account's slot is empty: an older app's logout on the old phone clears it.
 * A start of a phone that already sent its token for the account leaves the
 * slot alone while the server holds one: after a move it is the new phone's,
 * and the old phone's logout would then clear it.
 *
 * Signed out, a foreground sends a logout's DELETE that the server did not
 * hear again, so a signed-out tablet does not keep the slot.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { Me } from '@koydum/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppState, type AppStateStatus } from 'react-native';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { ToastProvider } from '@/components/Toast';
import { ApiClient } from '@/lib/api';
import { StorageKeys, getJson, setJson } from '@/lib/storage';
import { useAuth } from '@/store/auth';

jest.mock('expo-router', () => ({
  router: { push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: () => false },
  Link: ({ children }: { children: React.ReactNode }) => children,
}));

const mockRegisterForPush = jest.fn(async (_options?: { askAgain?: boolean }) => ({
  token: 'ExponentPushToken[telefon]' as string | null,
  granted: true,
  reason: null,
}));

/** Holds the stored-token read until a test lets it answer; null answers at once. */
let mockSlotRead: Promise<void> | null = null;

jest.mock('@/services/notifications', () => ({
  registerForPush: (options?: { askAgain?: boolean }) => mockRegisterForPush(options),
  installNotificationHandler: () => {},
  addResponseListener: () => ({ remove: () => {} }),
  addReceivedListener: () => ({ remove: () => {} }),
  getInitialRoute: async () => null,
  routeForNotificationData: () => null,
  pushTokenNeedsSending: async (deviceToken: string, hasPushToken: boolean | undefined) => {
    await mockSlotRead;
    return jest.requireActual('@/services/notifications').pushTokenNeedsSending(deviceToken, hasPushToken);
  },
}));

// everything else the bridge starts: none of it is under test here
jest.mock('@/services/steps', () => ({
  startForegroundStepTracking: () => () => {},
  requestStepPermission: async () => true,
  getDailySteps: async () => [],
  getTodaySteps: async () => null,
  getStepAvailability: async () => ({ available: false, reason: 'web' }),
}));
jest.mock('@/services/background', () => ({
  registerBackgroundSync: async () => {},
  setBackgroundHandler: () => {},
}));
jest.mock('@/services/reminders', () => ({
  refreshReminders: async () => 0,
  clearReminders: async () => {},
}));
jest.mock('@/services/stepSync', () => ({ syncStepsNow: async () => ({ days: 0, updated: 0 }) }));
jest.mock('@/services/screenTimeSync', () => ({ syncScreenTimeNow: async () => ({ days: 0, updated: 0 }) }));
jest.mock('@/services/offlineQueue', () => ({
  flushQueue: async () => ({ sent: 0 }),
  readQueue: async () => [],
  clearFailed: async () => {},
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

let setPushToken: jest.SpyInstance;
let appStateListeners: ((state: AppStateStatus) => void)[];
/** What GET /me says about the account's push token at the next foreground. */
let serverHasToken: boolean;
const mockRefreshMe = jest.fn(async () => ({ ...ME, hasPushToken: serverHasToken }) as Me);

/** The session token each POST /me/push-token went up with. */
const sentWith = () => setPushToken.mock.contexts.map((client) => (client as ApiClient).token);

beforeEach(async () => {
  jest.clearAllMocks();
  mockSlotRead = null;
  await AsyncStorage.clear();
  setPushToken = jest.spyOn(ApiClient.prototype, 'setPushToken').mockResolvedValue({ ok: true } as never);
  appStateListeners = [];
  jest.spyOn(AppState, 'addEventListener').mockImplementation((type, listener) => {
    if (type === 'change') appStateListeners.push(listener as (state: AppStateStatus) => void);
    return { remove: () => {} } as ReturnType<typeof AppState.addEventListener>;
  });
  serverHasToken = true;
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

describe('push token registration', () => {
  it('sends the same device token again for the session a password change hands out', async () => {
    renderBridge();
    await settle();
    expect(sentWith()).toEqual(['oturum-1']);

    // the same session coming back (the welcome slides, a foreground) sends nothing
    act(() => useAuth.setState({ onboarding: true }));
    act(() => useAuth.setState({ onboarding: false }));
    await settle();
    act(() => appStateListeners.forEach((listener) => listener('active')));
    await settle();
    expect(sentWith()).toEqual(['oturum-1']);

    // the password sheet's setSession; the server cleared the slot with the change
    serverHasToken = false;
    act(() => useAuth.setState({ token: 'oturum-2' }));
    await settle();
    expect(sentWith()).toEqual(['oturum-1', 'oturum-2']);
    expect(setPushToken).toHaveBeenLastCalledWith({ token: 'ExponentPushToken[telefon]', platform: expect.any(String) });
  });

  it("tries the new session's again at the next foreground when the first one failed", async () => {
    renderBridge();
    await settle();

    setPushToken.mockRejectedValueOnce(new Error('offline'));
    serverHasToken = false;
    act(() => useAuth.setState({ token: 'oturum-2' }));
    await settle();
    expect(sentWith()).toEqual(['oturum-1', 'oturum-2']);

    act(() => appStateListeners.forEach((listener) => listener('active')));
    await settle();
    expect(sentWith()).toEqual(['oturum-1', 'oturum-2', 'oturum-2']);
  });

  it("sends it again when a logout elsewhere emptied the account's slot", async () => {
    renderBridge();
    await settle();
    expect(sentWith()).toEqual(['oturum-1']);

    // the server still has it: a foreground only asks
    const foreground = async () => {
      act(() => appStateListeners.forEach((listener) => listener('active')));
      await settle();
    };
    mockRefreshMe.mockClear();
    await foreground();
    await foreground();
    expect(mockRefreshMe).toHaveBeenCalledTimes(2);
    expect(sentWith()).toEqual(['oturum-1']);

    // an older app's logout on the old phone cleared it; this one comes back
    // and puts its own there again, once
    serverHasToken = false;
    await foreground();
    expect(sentWith()).toEqual(['oturum-1', 'oturum-1']);
    serverHasToken = true;
    await foreground();
    await foreground();
    expect(sentWith()).toEqual(['oturum-1', 'oturum-1']);
    expect(setPushToken).toHaveBeenLastCalledWith({ token: 'ExponentPushToken[telefon]', platform: expect.any(String) });
  });

  it('leaves the slot to the phone holding it when one that already sent its token starts again', async () => {
    // this phone registered this token for the account before; the new phone has the slot since
    await AsyncStorage.setItem('koydum.pushToken', 'ExponentPushToken[telefon]');
    renderBridge();
    await settle();
    expect(sentWith()).toEqual([]);
    act(() => appStateListeners.forEach((listener) => listener('active')));
    await settle();
    expect(sentWith()).toEqual([]);

    // the server lost it: this phone puts its own there
    serverHasToken = false;
    act(() => appStateListeners.forEach((listener) => listener('active')));
    await settle();
    expect(sentWith()).toEqual(['oturum-1']);
  });

  it('stores nothing for a session a logout ended while its POST was out, so the next sign-in sends its own', async () => {
    // a fresh sign-in (the last logout removed the stored token); the account's
    // slot is held, by another phone of his or by this one before
    let landPost!: () => void;
    setPushToken.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          landPost = () => resolve({ ok: true });
        })
    );
    const deletes: string[] = [];
    jest.spyOn(global, 'fetch').mockImplementation(async (_url, init) => {
      if (init?.method === 'DELETE') deletes.push(String(init.body));
      return new Response('{"ok":true,"hasPushToken":true}', { status: 200 });
    });
    renderBridge();
    await settle();
    expect(sentWith()).toEqual(['oturum-1']);

    // "Çıkış yap" while it is out: no stored token to name, so the server clears nothing
    await act(async () => {
      await useAuth.getState().logout();
    });
    await settle();
    expect(deletes).toEqual(['{"token":null}']);

    // it lands after the logout: the token logout removed is not written back
    await act(async () => landPost());
    await settle();
    expect(await AsyncStorage.getItem('koydum.pushToken')).toBeNull();

    // Veli signs in here, his slot held by his own phone: his POST is what
    // takes this phone's token off Mustafa's account on the server
    await act(async () => {
      await useAuth.getState().setSession('oturum-B', { ...ME, id: 'veli' } as Me);
    });
    await settle();
    expect(sentWith()).toEqual(['oturum-1', 'oturum-B']);
  });

  it('sends nothing for a session a logout ended after its /me read', async () => {
    let answer!: () => void;
    mockSlotRead = new Promise((resolve) => {
      answer = resolve;
    });
    jest.spyOn(global, 'fetch').mockImplementation(async () => new Response('{"ok":true}', { status: 200 }));
    renderBridge();
    await settle();

    await act(async () => {
      await useAuth.getState().logout();
    });
    await act(async () => answer());
    await settle();

    // it used to go up with no token at all, and its 401 ran the logout a second time
    expect(sentWith()).toEqual([]);
  });

  it('leaves the token alone when /me could not be read', async () => {
    renderBridge();
    await settle();

    // offline: refreshMe answers null, which says nothing about the slot
    mockRefreshMe.mockResolvedValueOnce(null as unknown as Me);
    act(() => appStateListeners.forEach((listener) => listener('active')));
    await settle();
    expect(sentWith()).toEqual(['oturum-1']);
  });

  it("sends a logout's stored push clear again at a foreground while signed out", async () => {
    // a tablet signed out while the owner's PC slept: its DELETE never got there
    const TABLET = 'ExponentPushToken[tablet]';
    await setJson(StorageKeys.pendingPushClear, { serverUrl: 'http://pc', sessionToken: 'eski', pushToken: TABLET });
    useAuth.setState({ token: null, me: null });
    const fetchMock = jest
      .spyOn(global, 'fetch')
      .mockImplementation(async () => new Response('{"ok":true,"hasPushToken":false}', { status: 200 }));
    renderBridge();
    await settle();
    expect(fetchMock).not.toHaveBeenCalled();

    act(() => appStateListeners.forEach((listener) => listener('active')));
    await settle();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://pc/me/push-token');
    expect(init.method).toBe('DELETE');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer eski');
    expect(JSON.parse(String(init.body))).toEqual({ token: TABLET });
    expect(await getJson(StorageKeys.pendingPushClear)).toBeNull();
  });
});
