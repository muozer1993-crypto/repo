/* eslint-disable import/first -- the jest.mock call must run before the hooks are imported */
/**
 * A profile change (PATCH /me) answers with the profile of the session it went
 * out with. One still out when its account signs out and another one signs in
 * must not put the old account back on the phone: the offline queue takes its
 * owner from the stored profile. One for the token the phone holds is that
 * session's own, even over another account's profile left in storage (a
 * second web tab writes into the same storage).
 */
jest.mock('@/services/reminders', () => ({
  clearReminders: async () => {},
  refreshReminders: async () => 0,
}));

import type { Me } from '@koydum/shared';
import { QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

import { useUpdateMe } from '@/hooks/queries';
import { queryClient } from '@/lib/query';
import { StorageKeys, getJson, setJson } from '@/lib/storage';
import { useAuth } from '@/store/auth';

const A = { id: 'user-A', username: 'ayse', displayName: 'Ayşe' } as Me;
const B = { id: 'user-B', username: 'veli', displayName: 'Veli' } as Me;

const settle = async () => {
  for (let i = 0; i < 20; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setImmediate(resolve));
    });
  }
};

/**
 * PATCH /me answers, when the returned call says so, with the account its
 * token belongs to and the change applied; anything else answers at once.
 */
function answerLate(): () => void {
  let answer: (() => void) | null = null;
  global.fetch = jest.fn(async (url: string, init: RequestInit) => {
    if (init.method === 'PATCH' && url.endsWith('/me')) {
      const auth = (init.headers as Record<string, string>).Authorization;
      const profile = { ...(auth === 'Bearer tokB' ? B : A), ...JSON.parse(String(init.body)) };
      return new Promise<Response>((resolve) => {
        answer = () => resolve(new Response(JSON.stringify(profile), { status: 200 }));
      });
    }
    return new Response('{"ok":true}', { status: 200 });
  }) as unknown as typeof fetch;
  return () => answer?.();
}

describe('a profile change', () => {
  /** As the root layout's Stack.Protected: the signed-in screens go in the same render as the token. */
  function SignedIn({ children }: { children: ReactNode }) {
    const token = useAuth((s) => s.token);
    return token ? children : null;
  }

  /** The hook as Ayarlar and Ben hold it. */
  const seen: { update?: ReturnType<typeof useUpdateMe> } = {};

  function Probe() {
    seen.update = useUpdateMe();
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
    useAuth.setState({ token: 'tokA', me: A, serverUrl: 'http://pc' });
    await setJson(StorageKeys.me, A);
  });

  afterEach(() => {
    if (tree) act(() => tree?.unmount());
    tree = null;
    queryClient.clear();
  });

  it("does not put the old account back when it lands after another account's sign-in", async () => {
    const land = answerLate();
    render();
    // Ayşe renames herself in Ayarlar on a slow tunnel
    act(() => seen.update!.mutate({ displayName: 'Ayşe K.' }));
    await settle();

    // she signs out and Veli signs in while the answer is on its way
    await act(async () => {
      await useAuth.getState().logout();
      await useAuth.getState().setSession('tokB', B);
    });
    await settle();
    await act(async () => land());
    await settle();

    expect(global.fetch).toHaveBeenCalledWith(
      'http://pc/me',
      expect.objectContaining({ method: 'PATCH', headers: expect.objectContaining({ Authorization: 'Bearer tokA' }) })
    );
    expect(useAuth.getState().me).toEqual(B);
    expect(await getJson(StorageKeys.me)).toEqual(B);
  });

  it("for the token the phone holds replaces another account's profile left in storage", async () => {
    // what the phone loaded after a second tab wrote Ayşe's profile over Veli's session
    useAuth.setState({ token: 'tokB', me: A });
    const land = answerLate();
    render();
    act(() => seen.update!.mutate({ displayName: 'Veli K.' }));
    await settle();
    await act(async () => land());
    await settle();

    expect(useAuth.getState().me).toEqual({ ...B, displayName: 'Veli K.' });
    expect(await getJson(StorageKeys.me)).toEqual({ ...B, displayName: 'Veli K.' });
  });
});
