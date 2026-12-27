/**
 * An entry the server refuses for good is told to the user once, by name, and
 * only then let go. The background handler drains the queue too while the app
 * is alive but off screen; its toast reached nobody and the entry was gone.
 */
import { addDays, type Me } from '@koydum/shared';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { AppState, type AppStateStatus } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { ToastProvider } from '@/components/Toast';
import { useAddEntry, type AddEntryResult } from '@/hooks/queries';
import { ApiClient, ApiError } from '@/lib/api';
import { qk } from '@/lib/query';
import { StorageKeys, setJson } from '@/lib/storage';
import { enqueueEntry, flushQueue, readQueue } from '@/services/offlineQueue';
import { useAuth } from '@/store/auth';
import { safeTodayKey } from '@/utils/datetime';
import { toBase64Url, utf8 } from '@/utils/hmac';

jest.mock('expo-router', () => ({
  router: { push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: () => false },
  Link: ({ children }: { children: React.ReactNode }) => children,
}));

jest.mock('@/services/notifications', () => ({
  registerForPush: async () => ({ token: null, granted: true, reason: 'no-fcm' as const }),
  installNotificationHandler: () => {},
  addResponseListener: () => ({ remove: () => {} }),
  addReceivedListener: () => ({ remove: () => {} }),
  getInitialRoute: async () => null,
  routeForNotificationData: () => null,
}));

jest.mock('@/services/steps', () => ({
  startForegroundStepTracking: () => () => {},
  requestStepPermission: async () => true,
  getDailySteps: async () => [],
  getTodaySteps: async () => null,
  getStepAvailability: async () => ({ available: false, reason: 'web' }),
}));

// the handler NotificationBridge installs for the OS's periodic run
const mockBackground: { handler: (() => Promise<void>) | null } = { handler: null };
jest.mock('@/services/background', () => ({
  registerBackgroundSync: async () => {},
  setBackgroundHandler: (handler: (() => Promise<void>) | null) => {
    mockBackground.handler = handler;
  },
}));
const mockRefreshReminders = jest.fn(async () => 0);
jest.mock('@/services/reminders', () => ({
  refreshReminders: () => mockRefreshReminders(),
  clearReminders: async () => {},
}));
jest.mock('@/services/stepSync', () => ({ syncStepsNow: async () => ({ days: 0, updated: 0 }) }));
jest.mock('@/services/screenTimeSync', () => ({ syncScreenTimeNow: async () => ({ days: 0, updated: 0 }) }));
jest.mock('@/services/inboxNotifier', () => ({
  deliverNewInbox: async () => ({ surface: 'system', items: [] }),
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

/** A session token as our server signs it: `{ sub, ver }`. */
function tokenFor(me: Me): string {
  const part = (value: object) => toBase64Url(utf8(JSON.stringify(value)));
  return `${part({ alg: 'HS256', typ: 'JWT' })}.${part({ sub: me.id, ver: 0 })}.c2lnbmF0dXJl`;
}

const mounted: { tree: ReactTestRenderer; client: QueryClient }[] = [];

function render(client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })): ReactTestRenderer {
  const { NotificationBridge } = require('@/providers/NotificationBridge');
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
  return tree;
}

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

/** Every string drawn on screen. */
function texts(tree: ReactTestRenderer): string[] {
  return tree.root
    .findAll((node) => typeof node.props.children === 'string')
    .map((node) => node.props.children as string);
}

const appState = AppState as unknown as { currentState: unknown };
const realState = appState.currentState;
let appStateListeners: ((state: AppStateStatus) => void)[];
let addEntry: jest.SpyInstance;

beforeEach(async () => {
  await AsyncStorage.clear();
  appStateListeners = [];
  jest.spyOn(AppState, 'addEventListener').mockImplementation((type, listener) => {
    if (type === 'change') appStateListeners.push(listener as (state: AppStateStatus) => void);
    return { remove: () => {} } as ReturnType<typeof AppState.addEventListener>;
  });
  addEntry = jest
    .spyOn(ApiClient.prototype, 'addEntry')
    .mockRejectedValue(new ApiError('too_late', 'Süre bitti, artık giriş yok.', 400));
  useAuth.setState({ token: 'tok', me: ME, onboarding: false, serverUrl: 'http://192.168.1.20:4000' });
});

afterEach(() => {
  jest.restoreAllMocks();
  appState.currentState = realState;
  for (const { tree, client } of mounted.splice(0)) {
    act(() => {
      tree.unmount();
    });
    client.clear();
  }
});

describe('a parked entry the server refuses for good', () => {
  it('waits while the app is off screen, then names the çelınc and the day', async () => {
    appState.currentState = 'active';
    const tree = render();
    await settle();

    // off screen: the entry is refused by the background run
    appState.currentState = 'background';
    const yesterday = addDays(safeTodayKey('Europe/Istanbul'), -1);
    await enqueueEntry(
      'c1',
      { dayKey: yesterday, value: 3, source: 'manual', clientTime: new Date().toISOString() },
      'c1:gun',
      undefined,
      'Adım savaşı'
    );
    expect(mockBackground.handler).not.toBeNull();
    await act(async () => {
      await mockBackground.handler?.();
    });
    await settle();

    expect(addEntry).toHaveBeenCalledTimes(1);
    const waiting = await readQueue();
    expect(waiting.map((item) => item.failedReason)).toEqual(['Süre bitti, artık giriş yok.']);
    expect(texts(tree)).not.toContain('Bir giriş gönderilemedi');

    // back on screen: told once, by name, then let go
    appState.currentState = 'active';
    act(() => {
      for (const listener of appStateListeners) listener('active');
    });
    await settle();

    expect(texts(tree)).toContain('Bir giriş gönderilemedi');
    expect(texts(tree)).toContain('“Adım savaşı” · Dün: Süre bitti, artık giriş yok.');
    expect(await readQueue()).toEqual([]);
  });

  it('names a çelınc parked before titles were kept from the cached list', async () => {
    appState.currentState = 'active';
    const day = { dayKey: '2026-09-08', value: 3, source: 'manual', clientTime: '2026-09-08T10:00:00.000Z' };
    await enqueueEntry('c2', day, 'c2:gun');
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    client.setQueryData(['challenges', 'all'], [{ challenge: { id: 'c2', title: 'Su içme' } }]);
    const tree = render(client);
    await settle();

    expect(texts(tree)).toContain('“Su içme” · 8 Eylül: Süre bitti, artık giriş yok.');
  });

  it("tells a step count an older app parked as 12,43 to be typed again, in the server's words", async () => {
    // before the form read "12.430" as thousands it parked 12.43; the server now
    // refuses the fraction instead of crowning the friend who walked less
    addEntry.mockRejectedValue(new ApiError('not_whole', 'Küsurat olmaz, tam sayı yaz.', 400));
    appState.currentState = 'active';
    const day = { dayKey: '2026-09-08', value: 12.43, source: 'manual', clientTime: '2026-09-08T10:00:00.000Z' };
    await enqueueEntry('c3', day, 'c3:gun', undefined, 'Adım savaşı');
    const tree = render();
    await settle();

    expect(addEntry).toHaveBeenCalledWith('c3', expect.objectContaining({ value: 12.43 }));
    expect(texts(tree)).toContain('“Adım savaşı” · 8 Eylül: Küsurat olmaz, tam sayı yaz.');
    expect(await readQueue()).toEqual([]);
  });
});

describe('a refusal parked by one account on a shared phone', () => {
  const AYSE = { ...ME, id: 'u1', username: 'ayse', displayName: 'Ayşe' } as Me;
  const MEHMET = { ...ME, id: 'u2', username: 'mehmet', displayName: 'Mehmet' } as Me;

  async function signIn(token: string, me: Me): Promise<void> {
    await act(async () => {
      await useAuth.getState().logout();
    });
    await act(async () => {
      await useAuth.getState().setSession(token, me);
    });
    await settle();
  }

  it('is told only to its owner, and kept for her until then', async () => {
    appState.currentState = 'active';
    useAuth.setState({ token: 'tok1', me: AYSE });
    await setJson(StorageKeys.me, AYSE);
    const tree = render();
    await settle();

    // refused by the flush after one of her writes, which tells nobody
    const yesterday = addDays(safeTodayKey('Europe/Istanbul'), -1);
    await enqueueEntry(
      'c1',
      { dayKey: yesterday, value: 3, source: 'manual', clientTime: new Date().toISOString() },
      'c1:gun',
      undefined,
      'Ayşe ile Selin sigarayı bırakıyor'
    );
    await act(async () => {
      await flushQueue(useAuth.getState().client());
    });
    expect(addEntry).toHaveBeenCalledTimes(1);

    // she hands the phone over without leaving the app
    await signIn('tok2', MEHMET);
    expect(texts(tree).filter((text) => text.includes('gönderilemedi') || text.includes('Ayşe ile Selin'))).toEqual([]);
    expect((await readQueue()).map((item) => [item.id, item.failedReason])).toEqual([
      ['u1/c1:gun', 'Süre bitti, artık giriş yok.'],
    ]);

    // back on her own account: told by name, then let go
    await signIn('tok1', AYSE);
    expect(texts(tree)).toContain('Bir giriş gönderilemedi');
    expect(texts(tree)).toContain('“Ayşe ile Selin sigarayı bırakıyor” · Dün: Süre bitti, artık giriş yok.');
    expect(await readQueue()).toEqual([]);
  });

  // The flush that carries her entry can outlast her session (a photo going
  // up through the tunnel takes minutes): the drain that started it told the
  // answer to whoever held the phone by then, and cleared it.
  describe('whose answer comes only after she signed out', () => {
    const told = (tree: ReactTestRenderer) =>
      texts(tree).filter((text) => text.includes('gönderilemedi') || text.includes('Ayşe ile Selin'));

    /** Ayşe signed in, her entry on its way, the server slow to answer it. */
    async function leaveWaiting(): Promise<{ tree: ReactTestRenderer; refuse: () => void }> {
      appState.currentState = 'active';
      await signIn(tokenFor(AYSE), AYSE);
      const yesterday = addDays(safeTodayKey('Europe/Istanbul'), -1);
      await enqueueEntry(
        'c1',
        { dayKey: yesterday, value: 3, source: 'manual', clientTime: new Date().toISOString() },
        'c1:gun',
        undefined,
        'Ayşe ile Selin sigarayı bırakıyor',
        AYSE.id
      );
      const answer: { refuse: (() => void) | null } = { refuse: null };
      addEntry.mockImplementation(
        () =>
          new Promise((_resolve, reject) => {
            answer.refuse = () => reject(new ApiError('too_late', 'Süre bitti, artık giriş yok.', 400));
          })
      );
      const tree = render();
      await settle();
      expect(addEntry).toHaveBeenCalledTimes(1);
      return { tree, refuse: () => answer.refuse?.() };
    }

    async function refusedFor(tree: ReactTestRenderer, refuse: () => void): Promise<void> {
      await act(async () => {
        refuse();
      });
      await settle();
      expect(told(tree)).toEqual([]);
      expect((await readQueue()).map((item) => [item.ownerId, item.failedReason])).toEqual([
        [AYSE.id, 'Süre bitti, artık giriş yok.'],
      ]);
    }

    it('is kept for her, not told to the friend who signed in meanwhile', async () => {
      const { tree, refuse } = await leaveWaiting();
      await signIn(tokenFor(MEHMET), MEHMET);

      await refusedFor(tree, refuse);

      await signIn(tokenFor(AYSE), AYSE);
      expect(told(tree)).toEqual([
        'Bir giriş gönderilemedi',
        '“Ayşe ile Selin sigarayı bırakıyor” · Dün: Süre bitti, artık giriş yok.',
      ]);
      expect(await readQueue()).toEqual([]);
    });

    it('is kept for her on a phone nobody is signed in to', async () => {
      const { tree, refuse } = await leaveWaiting();
      await act(async () => {
        await useAuth.getState().logout();
      });
      await settle();

      await refusedFor(tree, refuse);

      await signIn(tokenFor(AYSE), AYSE);
      expect(told(tree)).toEqual([
        'Bir giriş gönderilemedi',
        '“Ayşe ile Selin sigarayı bırakıyor” · Dün: Süre bitti, artık giriş yok.',
      ]);
      expect(await readQueue()).toEqual([]);
    });
  });
});

describe('a parked check-in that gets through', () => {
  it("puts the phone's reminders right again, as only a sent check-in takes its poke back", async () => {
    appState.currentState = 'active';
    addEntry.mockResolvedValue({ entry: null, standings: [] });
    const today = safeTodayKey('Europe/Istanbul');
    await enqueueEntry('c4', { dayKey: today, value: 1, source: 'checkin', clientTime: new Date().toISOString() }, 'c4:gun');
    mockRefreshReminders.mockClear();
    render();
    await settle();

    expect(await readQueue()).toEqual([]);
    // once beside the drain, once after it, when the server has the check-in
    expect(mockRefreshReminders).toHaveBeenCalledTimes(2);
  });
});

describe('an entry written while a Wi-Fi login page answers for the server', () => {
  it('is parked with its çelınc, not shown as an error nor taken for sent', async () => {
    addEntry.mockRestore();
    const realFetch = global.fetch;
    (global as unknown as { fetch: unknown }).fetch = jest.fn(async () =>
      new Response('<html>Misafir Wi-Fi girişi</html>', { status: 200, headers: { 'Content-Type': 'text/html' } })
    );
    try {
      // a finished mutation lingers five minutes by default and keeps Jest from exiting
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { gcTime: 0 } },
      });
      client.setQueryData(qk.challenge('c3'), { challenge: { id: 'c3', title: 'Sabah koşusu' } });
      const hook: { add: ReturnType<typeof useAddEntry>['mutateAsync'] | null } = { add: null };
      function Probe() {
        hook.add = useAddEntry('c3').mutateAsync;
        return null;
      }
      let tree!: ReactTestRenderer;
      act(() => {
        tree = create(
          <QueryClientProvider client={client}>
            <Probe />
          </QueryClientProvider>
        );
      });

      let result: AddEntryResult | undefined;
      await act(async () => {
        result = await hook.add?.({ dayKey: '2026-09-08', value: 3, source: 'manual', clientTime: '2026-09-08T10:00:00.000Z' });
      });

      expect(result?.queued).toBe(true);
      const [item] = await readQueue();
      expect(item?.challengeId).toBe('c3');
      expect(item?.challengeTitle).toBe('Sabah koşusu');
      act(() => {
        tree.unmount();
      });
      client.clear();
    } finally {
      (global as unknown as { fetch: unknown }).fetch = realFetch;
    }
  });
});

// On the web every tab of the browser shares the stored profile, and the one
// there may be another tab's account: this tab's parked entries and refusals
// are the ones of the account its token is for.
describe('two accounts in two tabs of one browser', () => {
  const AYLA = { ...ME, id: 'u-ayla', username: 'ayla', displayName: 'Ayla' } as Me;
  const CEM = { ...ME, id: 'u-cem', username: 'cem', displayName: 'Cem' } as Me;

  it("tells this tab only its own account's refusal, whoever's profile is stored", async () => {
    appState.currentState = 'active';
    // Ayla's tab stored her profile last and had an entry refused
    await setJson(StorageKeys.me, AYLA);
    const yesterday = addDays(safeTodayKey('Europe/Istanbul'), -1);
    const day = { dayKey: yesterday, value: 7, source: 'manual', clientTime: new Date().toISOString() };
    await enqueueEntry('c1', day, 'c1:gun', undefined, 'Ayla su içiyor', AYLA.id);
    await flushQueue(new ApiClient({ baseUrl: 'http://192.168.1.20:4000', token: tokenFor(AYLA) }));
    expect((await readQueue()).map((item) => item.failedReason)).toEqual(['Süre bitti, artık giriş yok.']);

    // Cem's tab comes to the front
    useAuth.setState({ token: tokenFor(CEM), me: CEM });
    const tree = render();
    await settle();

    expect(texts(tree).filter((text) => text.includes('gönderilemedi') || text.includes('Ayla su içiyor'))).toEqual([]);
    expect((await readQueue()).map((item) => [item.ownerId, item.failedReason])).toEqual([
      [AYLA.id, 'Süre bitti, artık giriş yok.'],
    ]);
  });

  it("parks this tab's write under the account its token is for", async () => {
    addEntry.mockRestore();
    const realFetch = global.fetch;
    (global as unknown as { fetch: unknown }).fetch = jest.fn(async () => {
      throw new TypeError('Network request failed');
    });
    try {
      await setJson(StorageKeys.me, AYLA);
      useAuth.setState({ token: tokenFor(CEM), me: CEM });
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { gcTime: 0 } },
      });
      const hook: { add: ReturnType<typeof useAddEntry>['mutateAsync'] | null } = { add: null };
      function Probe() {
        hook.add = useAddEntry('c3').mutateAsync;
        return null;
      }
      let tree!: ReactTestRenderer;
      act(() => {
        tree = create(
          <QueryClientProvider client={client}>
            <Probe />
          </QueryClientProvider>
        );
      });
      let result: AddEntryResult | undefined;
      await act(async () => {
        result = await hook.add?.({ dayKey: '2026-09-08', value: 3, source: 'manual', clientTime: '2026-09-08T10:00:00.000Z' });
      });

      expect(result?.queued).toBe(true);
      expect((await readQueue()).map((item) => [item.ownerId, item.body.value])).toEqual([[CEM.id, 3]]);
      act(() => {
        tree.unmount();
      });
      client.clear();
    } finally {
      (global as unknown as { fetch: unknown }).fetch = realFetch;
    }
  });
});
