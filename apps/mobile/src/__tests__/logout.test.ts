/* eslint-disable import/first -- the jest.mock call must run before the store is imported */
/**
 * Logging out takes the account's phone-side alarms with it: a phone handed
 * to someone else, or signed into another account, must not keep ringing
 * "30 dakikan kaldı" for the old account's check-ins for two more weeks.
 *
 * And the server's 401 logs out only the session it was about: a password
 * change retires every older token, this phone's included, and a request still
 * out with it must not sign out the phone that just changed it.
 */
const mockClearReminders = jest.fn(async () => {});
jest.mock('@/services/reminders', () => ({ clearReminders: () => mockClearReminders() }));

import type { Me } from '@koydum/shared';

import { ApiClient } from '@/lib/api';
import { StorageKeys, getItem, getJson, removeItem, setItem, setJson } from '@/lib/storage';
import { createSession, saveSession, tick } from '@/services/focus';
import { enqueueEntry, flushQueue, readQueue, removeFromQueue } from '@/services/offlineQueue';
import { flushPendingPushClear } from '@/services/pushClear';
import { useAuth } from '@/store/auth';
import { clockSkewMs, noteServerTime } from '@/utils/serverClock';

const ME = { id: 'me-1', username: 'mustafa', displayName: 'Mustafa' } as Me;

describe('logout', () => {
  it("cancels the phone's own reminders", async () => {
    useAuth.setState({ token: 'tok', me: ME });
    global.fetch = jest.fn(async () => new Response('{}', { status: 200 })) as unknown as typeof fetch;

    await useAuth.getState().logout();

    expect(useAuth.getState().token).toBeNull();
    expect(mockClearReminders).toHaveBeenCalledTimes(1);
  });

  it('takes the check-in çelıncs kept for a start with no connection with it', async () => {
    // the next account on this phone must never be drawn this one's çelınc
    await setJson(StorageKeys.savedDetails, { ownerId: ME.id, details: [{ challenge: { id: 'c-1' }, participants: [] }] });
    useAuth.setState({ token: 'tok', me: ME });

    await useAuth.getState().logout();

    expect(await getItem(StorageKeys.savedDetails)).toBeNull();
  });

  it('takes a focus session left on the phone with it', async () => {
    // 45 minutes, posted, left on the 🎉 screen with back instead of "Bitir":
    // the next account to open the same çelınc's timer posted them again as its own
    const now = Date.now();
    await saveSession(tick(createSession('c-1', 45, 'session-1', now - 45 * 60_000, ME.id), now));
    useAuth.setState({ token: 'tok', me: ME });

    await useAuth.getState().logout();

    expect(await getItem(StorageKeys.focusSession)).toBeNull();
  });

  it("asks the server to clear only this phone's push token", async () => {
    // a friend moved to a new phone and is signing out of the old one: the
    // account's push token may be the new phone's by now
    await setItem(StorageKeys.pushToken, 'ExponentPushToken[x]');
    useAuth.setState({ token: 'tok', me: ME });
    const fetchMock = jest.fn(async () => new Response('{"ok":true,"hasPushToken":true}', { status: 200 }));
    global.fetch = fetchMock as unknown as typeof fetch;
    const clear = jest.spyOn(ApiClient.prototype, 'clearPushToken');

    await useAuth.getState().logout();

    expect(clear).toHaveBeenCalledWith('ExponentPushToken[x]');
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toMatch(/\/me\/push-token$/);
    expect(init.method).toBe('DELETE');
    expect(JSON.parse(String(init.body))).toEqual({ token: 'ExponentPushToken[x]' });
    // the session's copy is gone all the same
    expect(await getItem(StorageKeys.pushToken)).toBeNull();
    clear.mockRestore();
  });

  it('sends null when this phone never registered a push token', async () => {
    useAuth.setState({ token: 'tok', me: ME });
    const fetchMock = jest.fn(async () => new Response('{"ok":true,"hasPushToken":true}', { status: 200 }));
    global.fetch = fetchMock as unknown as typeof fetch;

    await useAuth.getState().logout();

    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    // null, never a missing body: that clears whatever the server holds
    expect(JSON.parse(String(init.body))).toEqual({ token: null });
  });

  it('still logs out when cancelling the alarms fails', async () => {
    mockClearReminders.mockRejectedValueOnce(new Error('no module'));
    useAuth.setState({ token: 'tok', me: ME });

    await useAuth.getState().logout();

    expect(useAuth.getState().token).toBeNull();
  });
});

describe("a logout's push clear the server did not hear", () => {
  const TABLET = 'ExponentPushToken[tablet]';
  const settle = async () => {
    for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setImmediate(resolve));
  };

  beforeEach(async () => {
    await removeItem(StorageKeys.pendingPushClear);
  });

  it('is kept and sent again later, so the slot does not stay with a signed-out tablet', async () => {
    await setItem(StorageKeys.pushToken, TABLET);
    useAuth.setState({ token: 'tok', me: ME });
    const serverUrl = useAuth.getState().serverUrl;
    // the owner's PC is asleep: nothing answers
    global.fetch = jest.fn(async () => {
      throw new TypeError('Network request failed');
    }) as unknown as typeof fetch;

    await useAuth.getState().logout();
    await settle();
    expect(await getJson(StorageKeys.pendingPushClear)).toEqual({ serverUrl, sessionToken: 'tok', pushToken: TABLET });

    // the next start, or a foreground while signed out: the PC is up again
    const fetchMock = jest.fn(async () => new Response('{"ok":true,"hasPushToken":true}', { status: 200 }));
    global.fetch = fetchMock as unknown as typeof fetch;
    await flushPendingPushClear();
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toMatch(/\/me\/push-token$/);
    expect(init.method).toBe('DELETE');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer tok');
    expect(JSON.parse(String(init.body))).toEqual({ token: TABLET });
    expect(await getJson(StorageKeys.pendingPushClear)).toBeNull();
  });

  it('goes with a sign-in on this phone, and with the server turning the session down', async () => {
    const entry = { serverUrl: 'http://pc', sessionToken: 'tok', pushToken: TABLET };
    await setJson(StorageKeys.pendingPushClear, entry);
    await useAuth.getState().setSession('yeni', ME);
    await settle();
    expect(await getJson(StorageKeys.pendingPushClear)).toBeNull();

    // signed out again, and the old session is dead by now (a password change)
    await removeItem(StorageKeys.token);
    await setJson(StorageKeys.pendingPushClear, entry);
    global.fetch = jest.fn(
      async () => new Response('{"error":{"code":"unauthorized","message":"Oturum kapandı."}}', { status: 401 })
    ) as unknown as typeof fetch;
    await flushPendingPushClear();
    expect(await getJson(StorageKeys.pendingPushClear)).toBeNull();
  });

  it("is kept over a reply that is not the server's: a sleeping PC's tunnel, a login page, a 5xx", async () => {
    const entry = { serverUrl: 'https://eski.trycloudflare.com', sessionToken: 'tok', pushToken: TABLET };
    await removeItem(StorageKeys.token);
    const replies = [
      () => new Response('<html>error code: 1033</html>', { status: 530 }),
      () => new Response('<html>Giriş yap</html>', { status: 404 }),
      () => new Response('{"error":{"code":"internal","message":"Sunucuda bir şeyler ters gitti."}}', { status: 500 }),
    ];
    for (const reply of replies) {
      await setJson(StorageKeys.pendingPushClear, entry);
      global.fetch = jest.fn(async () => reply()) as unknown as typeof fetch;
      await flushPendingPushClear();
      expect(await getJson(StorageKeys.pendingPushClear)).toEqual(entry);
    }
  });

  it('is sent again by the next start, signed out', async () => {
    await removeItem(StorageKeys.token);
    await setJson(StorageKeys.pendingPushClear, { serverUrl: 'http://pc', sessionToken: 'tok', pushToken: TABLET });
    useAuth.setState({ token: null, me: null, hydrated: false });
    const fetchMock = jest.fn(async () => new Response('{"ok":true,"hasPushToken":false}', { status: 200 }));
    global.fetch = fetchMock as unknown as typeof fetch;

    await useAuth.getState().hydrate();
    await settle();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://pc/me/push-token');
    expect(init.method).toBe('DELETE');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer tok');
    expect(JSON.parse(String(init.body))).toEqual({ token: TABLET });
    expect(await getJson(StorageKeys.pendingPushClear)).toBeNull();
  });
});

describe('a 401 from the server', () => {
  const REASON = 'Şifren değişti, bu telefondaki oturum kapandı. Yeni şifreyle gir.';

  function answer401(body: unknown) {
    global.fetch = jest.fn(
      async () => new Response(body === null ? '' : JSON.stringify(body), { status: 401 })
    ) as unknown as typeof fetch;
  }

  beforeEach(() => {
    mockClearReminders.mockClear();
    useAuth.setState({ token: 'eski', me: ME, sessionEnded: false, sessionEndReason: null });
  });

  it('leaves alone the session that replaced the token it was about', async () => {
    const before = useAuth.getState().client();
    // the password sheet's answer landed while this request was out
    useAuth.setState({ token: 'yeni' });
    answer401({ error: { code: 'unauthorized', message: REASON } });

    await expect(before.me()).rejects.toMatchObject({ status: 401 });

    expect(useAuth.getState().token).toBe('yeni');
    expect(useAuth.getState().sessionEnded).toBe(false);
    expect(mockClearReminders).not.toHaveBeenCalled();
  });

  it("signs out the session it was about, keeping the server's reason for the login screen", async () => {
    answer401({ error: { code: 'unauthorized', message: REASON } });

    await expect(useAuth.getState().client().me()).rejects.toMatchObject({ status: 401 });

    expect(useAuth.getState().token).toBeNull();
    expect(useAuth.getState().sessionEnded).toBe(true);
    expect(useAuth.getState().sessionEndReason).toBe(REASON);
    expect(mockClearReminders).toHaveBeenCalledTimes(1);

    useAuth.getState().clearSessionEnded();
    expect(useAuth.getState().sessionEndReason).toBeNull();
  });

  // On the web every tab shares the stored session: the tab that changed the
  // password stored its new token, and a request this older tab still had out
  // came back 401 and took it away, so that tab was signed out on its next load
  it('leaves the stored session to the tab that stored a newer one', async () => {
    await setJson(StorageKeys.token, 'yeni');
    await setJson(StorageKeys.me, ME);
    answer401({ error: { code: 'unauthorized', message: REASON } });

    await expect(useAuth.getState().client().me()).rejects.toMatchObject({ status: 401 });
    await new Promise((resolve) => setImmediate(resolve));

    // this tab is signed out, the other tab's session stays
    expect(useAuth.getState().token).toBeNull();
    expect(useAuth.getState().sessionEnded).toBe(true);
    expect(await getJson(StorageKeys.token)).toBe('yeni');
    expect(await getJson(StorageKeys.me)).toEqual(ME);
    await removeItem(StorageKeys.token);
    await removeItem(StorageKeys.me);
  });

  it('forgets the stored session when it is the one the server ended', async () => {
    await setJson(StorageKeys.token, 'eski');
    await setJson(StorageKeys.me, ME);
    answer401({ error: { code: 'unauthorized', message: REASON } });

    await expect(useAuth.getState().client().me()).rejects.toMatchObject({ status: 401 });
    await new Promise((resolve) => setImmediate(resolve));

    expect(await getItem(StorageKeys.token)).toBeNull();
    expect(await getItem(StorageKeys.me)).toBeNull();
  });

  it('keeps the session over a 401 that is not our envelope', async () => {
    answer401(null); // a proxy in the way: it says nothing about our token

    await expect(useAuth.getState().client().me()).rejects.toMatchObject({ status: 401, code: 'not_koydum' });

    expect(useAuth.getState().token).toBe('eski');
    expect(useAuth.getState().sessionEnded).toBe(false);
    expect(mockClearReminders).not.toHaveBeenCalled();
  });

  it('keeps no reason from a 401 of ours that is not about the session', async () => {
    answer401({ error: { code: 'bad_credentials', message: 'Kullanıcı adı ya da şifre yanlış.' } });

    await expect(useAuth.getState().client().me()).rejects.toMatchObject({ status: 401 });

    expect(useAuth.getState().token).toBeNull();
    expect(useAuth.getState().sessionEnded).toBe(true);
    expect(useAuth.getState().sessionEndReason).toBeNull();
  });
});

describe('a profile read that answers after its session ended', () => {
  const A = { id: 'user-A', username: 'ayse', displayName: 'Ayşe' } as Me;
  const B = { id: 'user-B', username: 'veli', displayName: 'Veli' } as Me;
  const settle = async () => {
    for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
  };

  /** GET /me with `token` waits for the returned call (a slow tunnel); every other request answers at once. */
  function slowProfileFor(token: string, profile: Me, entryPosts: string[] = []): () => void {
    let answer: (() => void) | null = null;
    global.fetch = jest.fn(async (url: string, init: RequestInit) => {
      const auth = (init.headers as Record<string, string>).Authorization;
      if (url.endsWith('/me') && init.method === 'GET' && auth === `Bearer ${token}`) {
        return new Promise<Response>((resolve) => {
          answer = () => resolve(new Response(JSON.stringify(profile), { status: 200 }));
        });
      }
      if (url.endsWith('/entries')) {
        entryPosts.push(auth);
        return new Response(JSON.stringify({ entry: { id: 'e-1' }, standings: [] }), { status: 201 });
      }
      return new Response('{"ok":true}', { status: 200 });
    }) as unknown as typeof fetch;
    return () => answer?.();
  }

  beforeEach(async () => {
    for (const item of await readQueue()) await removeFromQueue(item.id);
    useAuth.setState({ token: 'tokA', me: A });
    await setJson(StorageKeys.me, A);
  });

  it("does not put the old account back over the next one's session, nor send its parked entries", async () => {
    // Ayşe parked an entry while the PC slept
    await enqueueEntry('c-1', { dayKey: '2026-11-29', value: 3, source: 'manual', clientTime: 'x' }, 'k', undefined, 'Su', A.id);
    const entryPosts: string[] = [];
    const answer = slowProfileFor('tokA', A, entryPosts);
    const read = useAuth.getState().refreshMe();
    await settle();

    // she signs out and Veli signs in, while her /me is still on its way
    await useAuth.getState().logout();
    await useAuth.getState().setSession('tokB', B);
    answer();

    expect(await read).toBeNull();
    expect(useAuth.getState().me?.id).toBe(B.id);
    expect((await getJson<Me>(StorageKeys.me))?.id).toBe(B.id);
    // the queue's owner is the stored profile: Ayşe's entry waits for her
    const flushed = await flushQueue(useAuth.getState().client());
    expect(flushed.sent).toBe(0);
    expect(entryPosts).toEqual([]);
    expect((await readQueue()).map((item) => item.ownerId)).toEqual([A.id]);
  });

  it('leaves no profile behind on a phone signed out meanwhile', async () => {
    const answer = slowProfileFor('tokA', A);
    const read = useAuth.getState().refreshMe();
    await settle();

    await useAuth.getState().logout();
    answer();

    expect(await read).toBeNull();
    expect(useAuth.getState().me).toBeNull();
    expect(await getJson(StorageKeys.me)).toBeNull();
    // a profile change's answer (PATCH /me) the same way
    await useAuth.getState().setMe(A, 'tokA');
    expect(useAuth.getState().me).toBeNull();
    expect(await getJson(StorageKeys.me)).toBeNull();
  });

  it('still takes the answer across a renewal of the same session', async () => {
    const renamed = { ...A, displayName: 'Ayşe K.' };
    const answer = slowProfileFor('tokA', renamed);
    const read = useAuth.getState().refreshMe();
    await settle();

    // the weekly renewal swaps the token while the read is out
    useAuth.setState({ token: 'tokA-yeni' });
    answer();

    expect(await read).toEqual(renamed);
    expect(useAuth.getState().me).toEqual(renamed);
    expect(await getJson(StorageKeys.me)).toEqual(renamed);
  });
});

describe("a stored profile of another account than the stored token's", () => {
  const A = { id: 'user-A', username: 'ayse', displayName: 'Ayşe' } as Me;
  const B = { id: 'user-B', username: 'veli', displayName: 'Veli' } as Me;
  const DAY = 24 * 60 * 60 * 1000;
  const settle = async () => {
    for (let i = 0; i < 30; i += 1) await new Promise((resolve) => setImmediate(resolve));
  };
  /** `challengeId Authorization` of every entry POST */
  const entryPosts: string[] = [];

  beforeEach(async () => {
    entryPosts.length = 0;
    for (const item of await readQueue()) await removeFromQueue(item.id);
    // the server answers /me for the token it is sent, and renews Veli's
    global.fetch = jest.fn(async (url: string, init: RequestInit) => {
      const auth = (init.headers as Record<string, string>).Authorization;
      if (url.endsWith('/me') && init.method === 'GET') {
        return new Response(JSON.stringify(auth?.startsWith('Bearer tokB') ? B : A), { status: 200 });
      }
      if (url.endsWith('/auth/refresh')) return new Response(JSON.stringify({ token: 'tokB-yeni' }), { status: 200 });
      const entry = /\/challenges\/([^/]+)\/entries$/.exec(url);
      if (entry) {
        entryPosts.push(`${entry[1]} ${auth}`);
        return new Response(JSON.stringify({ entry: { id: 'e-1' }, standings: [] }), { status: 201 });
      }
      return new Response('{"ok":true}', { status: 200 });
    }) as unknown as typeof fetch;
  });

  it("gives way to the token's own /me, so the renewal runs and each account's parked entries wait for it", async () => {
    // web build, tab 2: Ayşe signed out and Veli signed in, a week and a day ago
    useAuth.setState({ token: 'tokA', me: A });
    await useAuth.getState().logout();
    await useAuth.getState().setSession('tokB', B);
    await setJson(StorageKeys.tokenRenewedAt, new Date(Date.now() - 8 * DAY).toISOString());
    // tab 1 still holds Ayşe's session in memory: its own /me wrote her
    // profile into the storage both tabs share
    await setJson(StorageKeys.me, A);
    await enqueueEntry('c-1', { dayKey: '2026-11-29', value: 3, source: 'manual', clientTime: 'x' }, 'kB', undefined, 'Su', B.id);
    await enqueueEntry('c-2', { dayKey: '2026-11-29', value: 9, source: 'manual', clientTime: 'x' }, 'kA', undefined, 'Kitap', A.id);

    // tab 2 is reloaded: Veli's token, Ayşe's profile
    useAuth.setState({ hydrated: false, token: null, me: null });
    await useAuth.getState().hydrate();
    await settle();

    expect(useAuth.getState().me?.id).toBe(B.id);
    expect((await getJson<Me>(StorageKeys.me))?.id).toBe(B.id);
    expect(await useAuth.getState().refreshMe()).toEqual(B);
    // the weekly renewal waits for an answered /me, and the web has no background task to run it instead
    expect(useAuth.getState().token).toBe('tokB-yeni');
    expect(await getJson(StorageKeys.token)).toBe('tokB-yeni');
    // the queue's owner is the stored profile: Veli's entry goes up, Ayşe's waits for her
    const flushed = await flushQueue(useAuth.getState().client());
    expect(flushed.sent).toBe(1);
    expect(entryPosts).toEqual(['c-1 Bearer tokB-yeni']);
    expect((await readQueue()).map((item) => [item.ownerId, item.challengeId])).toEqual([[A.id, 'c-2']]);
  });
});

describe("the server clock's difference", () => {
  const SENT = Date.parse('2026-11-15T09:00:00.000Z');
  // the old server's clock, three hours ahead of the phone
  const measure = () => noteServerTime('2026-11-15T12:00:00.500Z', SENT, SENT + 1_000);

  beforeEach(() => {
    global.fetch = jest.fn(async () => new Response('{}', { status: 200 })) as unknown as typeof fetch;
  });

  it('goes with a sign-out: the next account may be on another server', async () => {
    useAuth.setState({ token: 'tok', me: ME });
    measure();
    expect(clockSkewMs()).toBe(3 * 3_600_000);

    await useAuth.getState().logout();

    expect(clockSkewMs()).toBeNull();
  });

  it('goes with a new address, and stays for the same one', async () => {
    await useAuth.getState().setServerUrl('https://eski.trycloudflare.com');
    measure();
    await useAuth.getState().setServerUrl('https://eski.trycloudflare.com/');
    expect(clockSkewMs()).toBe(3 * 3_600_000);

    await useAuth.getState().setServerUrl('https://yeni.trycloudflare.com');
    expect(clockSkewMs()).toBeNull();
  });
});
