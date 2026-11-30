/* eslint-disable import/first -- the jest.mock call must run before the hooks are imported */
/**
 * A yes, a no, a walk-out or a cancel, and a pull's flush that sent a parked
 * entry, re-plan the phone's own reminders. One still out when its account
 * signs out must not: its client still holds the old token, the server still
 * takes it, and the check-in alarms logout had just cleared came back for two
 * weeks on a phone that account may have handed on.
 */
const mockLog: string[] = [];
jest.mock('@/services/reminders', () => ({
  refreshReminders: async (client: { token: string | null }) => {
    mockLog.push(`refresh(${client.token})`);
    return 0;
  },
  clearReminders: async () => {
    mockLog.push('clear');
  },
}));

import type { Me } from '@koydum/shared';
import { QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

import { useChallengeAction, useFlushQueue } from '@/hooks/queries';
import { queryClient } from '@/lib/query';
import { StorageKeys, setJson } from '@/lib/storage';
import { enqueueEntry, readQueue, removeFromQueue } from '@/services/offlineQueue';
import { useAuth } from '@/store/auth';

const A = { id: 'user-A', username: 'ayse', displayName: 'Ayşe', vulgarityMax: 2, timezone: 'Europe/Istanbul' } as Me;

const settle = async () => {
  for (let i = 0; i < 20; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setImmediate(resolve));
    });
  }
};

/** A POST to a path ending in `slowPath` answers when the returned call says so; anything else at once. */
function answerLate(slowPath: string): () => void {
  let answer: (() => void) | null = null;
  global.fetch = jest.fn(async (url: string, init: RequestInit) => {
    if (init.method === 'POST' && url.endsWith(slowPath)) {
      return new Promise<Response>((resolve) => {
        answer = () => resolve(new Response(JSON.stringify({ entry: { id: 'e-1' }, standings: [] }), { status: 201 }));
      });
    }
    return new Response('{"ok":true}', { status: 200 });
  }) as unknown as typeof fetch;
  return () => answer?.();
}

/** A "Geldim" parked while the PC slept: the next pull's flush sends it. */
async function parkCheckIn(): Promise<void> {
  const body = { dayKey: '2026-11-29', value: 1, source: 'checkin' as const, clientTime: '2026-11-29T03:40:00.000Z' };
  await enqueueEntry('c-1', body, 'c-1:2026-11-29:checkin:', undefined, 'Sabah Kalkma', A.id);
}

describe("the phone's reminders, re-planned by a write still out at logout", () => {
  /** As the root layout's Stack.Protected: the signed-in screens go in the same render as the token. */
  function SignedIn({ children }: { children: ReactNode }) {
    const token = useAuth((s) => s.token);
    return token ? children : null;
  }

  /** The hooks as a çelınc screen holds them: its pull's flush and its Varım / Ayrıl buttons. */
  const seen: { flush?: ReturnType<typeof useFlushQueue>; action?: ReturnType<typeof useChallengeAction> } = {};

  function Probe() {
    seen.flush = useFlushQueue();
    seen.action = useChallengeAction('c-1');
    return null;
  }

  let tree: ReactTestRenderer | null = null;

  function render(): void {
    act(() => {
      tree = create(
        <QueryClientProvider client={queryClient}>
          <SignedIn>
            <Probe />
          </SignedIn>
        </QueryClientProvider>
      );
    });
  }

  beforeAll(() => {
    // no five-minute timer left behind each mutation to keep jest from exiting
    const defaults = queryClient.getDefaultOptions();
    queryClient.setDefaultOptions({ ...defaults, mutations: { ...defaults.mutations, gcTime: Infinity } });
  });

  beforeEach(async () => {
    mockLog.splice(0);
    for (const item of await readQueue()) await removeFromQueue(item.id);
    useAuth.setState({ token: 'tokA', me: A, serverUrl: 'http://pc' });
    await setJson(StorageKeys.me, A);
  });

  afterEach(() => {
    if (tree) act(() => tree?.unmount());
    tree = null;
    queryClient.clear();
  });

  it("are not planned again for the signed-out account when a pull's flush lands after the logout", async () => {
    await parkCheckIn();
    const land = answerLate('/entries');
    render();
    // pull-to-refresh: the screen waits a few seconds, the flush runs on (a photo can take two minutes)
    act(() => seen.flush!.mutate());
    await settle();

    // "Çıkış yap": the screens go and the alarms are cleared
    await act(async () => {
      await useAuth.getState().logout();
    });
    await settle();
    await act(async () => land());
    await settle();

    expect(await readQueue()).toEqual([]); // it did go up
    expect(mockLog).toEqual(['clear']);
  });

  it('are not planned again when a walk-out lands after the logout', async () => {
    const land = answerLate('/challenges/c-1/leave');
    render();
    act(() => seen.action!.mutate('leave'));
    await settle();

    await act(async () => {
      await useAuth.getState().logout();
    });
    await settle();
    await act(async () => land());
    await settle();

    expect(global.fetch).toHaveBeenCalledWith('http://pc/challenges/c-1/leave', expect.objectContaining({ method: 'POST' }));
    expect(mockLog).toEqual(['clear']);
  });

  it('are still planned for the account that pulled, across a renewal of its token', async () => {
    await parkCheckIn();
    const land = answerLate('/entries');
    render();
    act(() => seen.flush!.mutate());
    await settle();

    // back from the çelınc screen, and the weekly renewal swaps the token: the same account
    act(() => tree?.unmount());
    tree = null;
    act(() => useAuth.setState({ token: 'tokA-yeni' }));
    await act(async () => land());
    await settle();

    // the client it started with: a renewal leaves the old token good on the server
    expect(mockLog).toEqual(['refresh(tokA)']);
  });
});
