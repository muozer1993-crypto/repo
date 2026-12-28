/**
 * The one-tap writes the home screen's today card and the çelınc page share
 * (hooks/today.ts): what each sends, what it tells the reader, and that the
 * server's answer is on screen before the refetch it sets off.
 */
import type { ChallengeDetail, Entry } from '@koydum/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { AppState, type AppStateStatus } from 'react-native';

import { useCheckin, useNow, useParkedEntries, usePhoneCounts, useQuickAdd, useYesNo } from '@/hooks/today';
import { qk } from '@/lib/query';
import type { ParkedEntry, PhoneCounts } from '@/utils/todayJob';

const mockMutate = jest.fn();
const mockAddEntryOptions = jest.fn();
jest.mock('@/hooks/queries', () => ({
  useAddEntry: (_id: string, options?: { append?: boolean }) => {
    mockAddEntryOptions(options);
    return { mutateAsync: mockMutate, isPending: false };
  },
}));

const mockToast = jest.fn();
jest.mock('@/components/Toast', () => ({ useToast: () => mockToast }));

const mockPending = jest.fn(async (..._args: unknown[]): Promise<unknown[]> => []);
jest.mock('@/services/offlineQueue', () => ({
  pendingForChallenge: (...args: unknown[]) => mockPending(...args),
}));

const mockSkip = jest.fn(async (..._args: unknown[]) => {});
jest.mock('@/services/reminders', () => ({
  skipTodayCheckinReminder: (...args: unknown[]) => mockSkip(...args),
}));

const mockSteps = jest.fn(async (): Promise<unknown> => ({ available: true, source: 'pedometer', approximate: false }));
jest.mock('@/services/steps', () => ({ getStepAvailability: () => mockSteps() }));
const mockScreen = jest.fn(async (): Promise<unknown> => ({ available: false, reason: 'ios' }));
jest.mock('@/services/screenTime', () => ({ getScreenTimeAvailability: () => mockScreen() }));

const mockAuth = { token: 'token-1', me: { id: 'me-1', vulgarityMax: 2 } };
jest.mock('@/store/auth', () => {
  const useAuth = (selector: (state: typeof mockAuth) => unknown) => selector(mockAuth);
  useAuth.getState = () => mockAuth;
  return { useAuth, useLevel: () => mockAuth.me.vulgarityMax };
});

const TODAY = '2026-06-10';
const TZ = 'Europe/Istanbul';

function entry(overrides: Partial<Entry> = {}): Entry {
  return {
    id: 'e-new',
    challengeId: 'c1',
    userId: 'me-1',
    dayKey: TODAY,
    value: 1,
    source: 'manual',
    note: null,
    proofUrl: null,
    status: 'ok',
    createdAt: '2026-06-10T03:30:00.000Z',
    ...overrides,
  };
}

function detailWith(myEntries: Entry[]): ChallengeDetail {
  return { challenge: { id: 'c1', title: 'Sabah' }, participants: [], myEntries } as unknown as ChallengeDetail;
}

const mounted: ReactTestRenderer[] = [];
const clients: QueryClient[] = [];

/** Renders a hook and hands back its latest value. */
function renderHook<T>(hook: () => T, client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } })) {
  const seen: { current: T | undefined } = { current: undefined };
  function Probe() {
    seen.current = hook();
    return null;
  }
  clients.push(client);
  act(() => {
    mounted.push(
      create(
        <QueryClientProvider client={client}>
          <Probe />
        </QueryClientProvider>
      )
    );
  });
  return { result: seen as { current: T }, client };
}

async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

beforeEach(() => {
  jest.clearAllMocks();
  mockPending.mockImplementation(async () => []);
  mockAuth.me.vulgarityMax = 2;
});

afterEach(() => {
  act(() => {
    for (const tree of mounted.splice(0)) tree.unmount();
  });
  for (const client of clients.splice(0)) client.clear();
});

describe('useCheckin', () => {
  it('sends today’s "Geldim", shows it at once and takes the poke back', async () => {
    const saved = entry({ source: 'checkin' });
    mockMutate.mockResolvedValue({ entry: saved, standings: null, queued: false });
    const { result, client } = renderHook(() => useCheckin('c1', TZ));
    client.setQueryData(qk.challenge('c1'), detailWith([]));

    await act(async () => {
      await result.current.send(TODAY);
    });

    expect(mockMutate).toHaveBeenCalledWith(expect.objectContaining({ dayKey: TODAY, value: 1, source: 'checkin' }));
    expect(client.getQueryData<ChallengeDetail>(qk.challenge('c1'))?.myEntries).toEqual([saved]);
    expect(mockSkip).toHaveBeenCalledWith('c1', TZ);
    expect(mockToast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Geldin!', kind: 'success' }));
  });

  it('says "Geç kaldın" and nothing else for a check-in the server took as late', async () => {
    mockMutate.mockResolvedValue({ entry: entry({ source: 'checkin', value: 0, late: true }), standings: null, queued: false });
    const { result } = renderHook(() => useCheckin('c1', TZ));

    await act(async () => {
      await result.current.send(TODAY);
    });

    expect(mockToast).toHaveBeenCalledTimes(1);
    expect(mockToast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Geç kaldın', kind: 'danger' }));
  });

  it('keeps the first tap’s time when a parked "Geldim" is pressed again', async () => {
    mockPending.mockImplementation(async () => [
      { id: 'p1', challengeId: 'c1', body: { dayKey: TODAY, value: 1, source: 'checkin', clientTime: '2026-06-10T03:50:00.000Z' } },
    ]);
    mockMutate.mockResolvedValue({ entry: null, standings: null, queued: true });
    const { result } = renderHook(() => useCheckin('c1', TZ));

    await act(async () => {
      await result.current.send(TODAY);
    });

    expect(mockPending).toHaveBeenCalledWith('c1', 'token-1');
    expect(mockMutate).toHaveBeenCalledWith(expect.objectContaining({ clientTime: '2026-06-10T03:50:00.000Z' }));
    // not in yet: the poke stays, it is what brings the app and the queue back
    expect(mockSkip).not.toHaveBeenCalled();
    expect(mockToast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Check-in gitmedi, sırada', kind: 'danger' }));
  });

  it('does not reuse the time of a "Geldim" parked for another day', async () => {
    mockPending.mockImplementation(async () => [
      { id: 'p1', challengeId: 'c1', body: { dayKey: '2026-06-09', value: 1, source: 'checkin', clientTime: '2026-06-09T03:50:00.000Z' } },
    ]);
    mockMutate.mockResolvedValue({ entry: null, standings: null, queued: true });
    const { result } = renderHook(() => useCheckin('c1', TZ));

    await act(async () => {
      await result.current.send(TODAY);
    });

    const sent = mockMutate.mock.calls[0]?.[0] as { clientTime: string };
    expect(sent.clientTime).not.toBe('2026-06-09T03:50:00.000Z');
  });

  it('says so when the server refuses', async () => {
    mockMutate.mockRejectedValue(new Error('boom'));
    const { result } = renderHook(() => useCheckin('c1', TZ));

    await act(async () => {
      await result.current.send(TODAY);
    });

    expect(mockToast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Check-in olmadı', kind: 'danger' }));
  });
});

describe('useYesNo', () => {
  it('writes the answer over the day’s older one', async () => {
    const older = entry({ id: 'e-old', value: 0 });
    const other = entry({ id: 'e-y', dayKey: '2026-06-09', value: 1 });
    const saved = entry({ id: 'e-old', value: 1 });
    mockMutate.mockResolvedValue({ entry: saved, standings: null, queued: false });
    const { result, client } = renderHook(() => useYesNo('c1'));
    client.setQueryData(qk.challenge('c1'), detailWith([older, other]));

    await act(async () => {
      await result.current.send(TODAY, 1);
    });

    expect(mockMutate).toHaveBeenCalledWith(expect.objectContaining({ dayKey: TODAY, value: 1, source: 'manual' }));
    expect(client.getQueryData<ChallengeDetail>(qk.challenge('c1'))?.myEntries).toEqual([other, saved]);
    expect(mockToast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Tamamdır', kind: 'success' }));
    expect(result.current.busy).toBeNull();
  });

  it('tells a lost day that the other button still works', async () => {
    mockMutate.mockResolvedValue({ entry: entry({ value: 0 }), standings: null, queued: false });
    const { result } = renderHook(() => useYesNo('c1'));

    await act(async () => {
      await result.current.send(TODAY, 0);
    });

    expect(mockToast).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Gün yandı', body: 'Yanlış bastıysan diğerine dokun, değiştirebilirsin.', kind: 'info' })
    );
  });

  it('keeps the eggplant away from a "Nazik" reader', async () => {
    mockAuth.me.vulgarityMax = 1;
    mockMutate.mockResolvedValue({ entry: entry({ value: 1 }), standings: null, queued: false });
    const { result } = renderHook(() => useYesNo('c1'));

    await act(async () => {
      await result.current.send(TODAY, 1);
    });

    const shown = JSON.stringify(mockToast.mock.calls);
    expect(shown).toContain('Kaydedildi');
    expect(shown).not.toContain('🍆');
    expect(shown).not.toContain('lan');
  });

  it('says the answer is waiting when there is no connection', async () => {
    mockMutate.mockResolvedValue({ entry: null, standings: null, queued: true });
    const { result, client } = renderHook(() => useYesNo('c1'));
    client.setQueryData(qk.challenge('c1'), detailWith([]));

    await act(async () => {
      await result.current.send(TODAY, 1);
    });

    expect(mockToast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Sıraya alındı', kind: 'info' }));
    expect(client.getQueryData<ChallengeDetail>(qk.challenge('c1'))?.myEntries).toEqual([]);
  });
});

describe('useQuickAdd', () => {
  it('adds an entry of its own to the day, replay-safe', async () => {
    const first = entry({ id: 'e-1', value: 1 });
    const saved = entry({ id: 'e-2', value: 1 });
    mockMutate.mockResolvedValue({ entry: saved, standings: null, queued: false });
    const { result, client } = renderHook(() => useQuickAdd('c1', { unitTr: 'bardak' }));
    client.setQueryData(qk.challenge('c1'), detailWith([first]));

    await act(async () => {
      await result.current.add(TODAY, 1);
    });

    expect(mockAddEntryOptions).toHaveBeenCalledWith({ append: true });
    const sent = mockMutate.mock.calls[0]?.[0] as { sessionId?: string; value: number; source: string };
    expect(sent).toEqual(expect.objectContaining({ dayKey: TODAY, value: 1, source: 'manual' }));
    expect(typeof sent.sessionId).toBe('string');
    // both glasses stand: the day adds up
    expect(client.getQueryData<ChallengeDetail>(qk.challenge('c1'))?.myEntries).toEqual([first, saved]);
    expect(mockToast).toHaveBeenCalledWith(expect.objectContaining({ title: '+1 bardak', kind: 'success' }));
  });

  it('stays quiet on success where the row shows the total itself', async () => {
    mockMutate.mockResolvedValue({ entry: entry({ id: 'e-2' }), standings: null, queued: false });
    const { result } = renderHook(() => useQuickAdd('c1', { unitTr: 'bardak' }, { quiet: true }));

    await act(async () => {
      await result.current.add(TODAY, 1);
    });

    expect(mockToast).not.toHaveBeenCalled();
  });

  it('still speaks up when the tap was parked or refused', async () => {
    mockMutate.mockResolvedValueOnce({ entry: null, standings: null, queued: true });
    const { result } = renderHook(() => useQuickAdd('c1', { unitTr: 'bardak' }, { quiet: true }));

    await act(async () => {
      await result.current.add(TODAY, 1);
    });
    expect(mockToast).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'Sıraya alındı' }));

    mockMutate.mockRejectedValueOnce(new Error('boom'));
    await act(async () => {
      await result.current.add(TODAY, 1);
    });
    expect(mockToast).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'Giriş gitmedi', kind: 'danger' }));
  });
});

describe('useParkedEntries', () => {
  it('reads what waits on the phone for this çelınc', async () => {
    mockPending.mockImplementation(async () => [
      { id: 'p1', challengeId: 'c1', body: { dayKey: TODAY, value: 1, source: 'checkin', clientTime: '2026-06-10T03:50:00.000Z', note: 'x' } },
    ]);
    const { result } = renderHook<readonly ParkedEntry[]>(() => useParkedEntries('c1'));
    expect(result.current).toEqual([]);
    await settle();

    expect(mockPending).toHaveBeenCalledWith('c1', 'token-1');
    expect(result.current).toEqual([{ dayKey: TODAY, value: 1, source: 'checkin', clientTime: '2026-06-10T03:50:00.000Z' }]);
  });

  it('is read again with the detail: its key sits under the çelınc’s', async () => {
    const { result, client } = renderHook<readonly ParkedEntry[]>(() => useParkedEntries('c1'));
    await settle();
    expect(result.current).toEqual([]);

    mockPending.mockImplementation(async () => [
      { id: 'p1', challengeId: 'c1', body: { dayKey: TODAY, value: 0, source: 'manual', clientTime: '2026-06-10T09:00:00.000Z' } },
    ]);
    await act(async () => {
      await client.invalidateQueries({ queryKey: qk.challenge('c1') });
    });
    await settle();

    expect(result.current).toEqual([{ dayKey: TODAY, value: 0, source: 'manual', clientTime: '2026-06-10T09:00:00.000Z' }]);
  });
});

describe('usePhoneCounts', () => {
  it('does not know before the phone has answered, then says what it counts', async () => {
    const { result } = renderHook<PhoneCounts>(() => usePhoneCounts());
    expect(result.current).toEqual({ steps: null, screenTime: null });
    await settle();
    expect(result.current).toEqual({ steps: true, screenTime: false });
  });

  it('reads a phone that cannot be asked as one that does not count', async () => {
    mockSteps.mockRejectedValueOnce(new Error('no sensor service'));
    const { result } = renderHook<PhoneCounts>(() => usePhoneCounts());
    await settle();
    expect(result.current).toEqual({ steps: false, screenTime: false });
  });

  it('asks again when the app comes back to the front', async () => {
    const listeners: ((state: AppStateStatus) => void)[] = [];
    // swapped by hand: restoring a spy on the test setup's own mock would leave it returning nothing
    const original = AppState.addEventListener;
    AppState.addEventListener = ((_type: string, listener: (state: AppStateStatus) => void) => {
      listeners.push(listener);
      return { remove: () => {} };
    }) as typeof AppState.addEventListener;
    try {
      mockSteps.mockResolvedValueOnce({ available: false, reason: 'denied' });
      const { result } = renderHook<PhoneCounts>(() => usePhoneCounts());
      await settle();
      expect(result.current.steps).toBe(false);

      // the permission was given in the system's settings meanwhile
      await act(async () => {
        for (const listener of listeners) listener('active');
      });
      await settle();
      expect(result.current.steps).toBe(true);
    } finally {
      AppState.addEventListener = original;
    }
  });
});

describe('useNow', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('moves on by itself, so a deadline passes on a screen left open', () => {
    jest.setSystemTime(new Date('2026-06-10T03:59:40.000Z'));
    const { result } = renderHook<Date>(() => useNow(30_000));
    expect(result.current.toISOString()).toBe('2026-06-10T03:59:40.000Z');

    act(() => {
      jest.advanceTimersByTime(30_000);
    });
    expect(result.current.toISOString()).toBe('2026-06-10T04:00:10.000Z');
  });
});
