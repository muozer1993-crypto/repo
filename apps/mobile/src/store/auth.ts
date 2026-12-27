import * as Localization from 'expo-localization';
import type { Me } from '@koydum/shared';
import { create } from 'zustand';

import { ApiClient } from '@/lib/api';
import { guessServerUrl, serverUrlIsEditable, stripTrailingSlash } from '@/lib/config';
import { queryClient } from '@/lib/query';
import { StorageKeys, getItem, getJson, setItem, setJson } from '@/lib/storage';
import { clearReminders } from '@/services/reminders';
import { flushPendingPushClear, forgetPendingPushClear, sendPushClear } from '@/services/pushClear';
import { forgetStoredSession, markTokenRenewed, renewTokenIfDue } from '@/services/session';
import { forgetServerTime } from '@/utils/serverClock';

interface AuthState {
  hydrated: boolean;
  token: string | null;
  me: Me | null;
  serverUrl: string;
  /**
   * /health's `serverId` of the server this session was signed in on, once the
   * phone has heard it. It is what lets a new tunnel address be recognised as
   * the same server instead of costing everybody a logout (services/serverMove).
   */
  serverId: string | null;
  /** true while the initial /me refresh is in flight */
  refreshing: boolean;
  /**
   * The server turned the token down and the app logged out on its own. The
   * login screen says so once, then clears it, so nobody wonders why they are
   * looking at it.
   */
  sessionEnded: boolean;
  /**
   * What the server said when it turned the token down ("Şifren değişti, …"
   * after a password change elsewhere), shown in place of the generic line.
   * Null when it said nothing we can show.
   */
  sessionEndReason: string | null;
  /**
   * The welcome slides are on screen, right after sign-up. NotificationBridge
   * holds back everything that raises a system dialog until they are gone, so
   * the notification and activity prompts come from the slide that explains
   * them, not on top of the first one. Never stored: an app restarted halfway
   * through simply asks the way it always did.
   */
  onboarding: boolean;

  hydrate: () => Promise<void>;
  setSession: (token: string, me: Me) => Promise<void>;
  /**
   * Stores the profile a /me or PATCH /me answered. `sentWith` is the token
   * that request went out with: it tells this session's own answer from a
   * late one for a session that has ended.
   */
  setMe: (me: Me, sentWith: string | null) => Promise<void>;
  setServerUrl: (url: string) => Promise<void>;
  /** Stores `id` as this session's server, if `forUrl` is still the address in use. */
  rememberServerId: (id: string | null | undefined, forUrl: string) => Promise<void>;
  /**
   * Ends this session. `ended` is the server's 401 for that token: the stored
   * session then goes only while it is still that token's (another tab).
   */
  logout: (ended?: { token: string | null }) => Promise<void>;
  clearSessionEnded: () => void;
  setOnboarding: (on: boolean) => void;
  client: () => ApiClient;
  refreshMe: () => Promise<Me | null>;
}

/** Device timezone, e.g. "Europe/Istanbul". */
export function deviceTimezone(): string {
  try {
    const calendars = Localization.getCalendars();
    const tz = calendars[0]?.timeZone;
    if (tz) return tz;
  } catch {
    // fall through
  }
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (tz) return tz;
  } catch {
    // fall through
  }
  return 'Europe/Istanbul';
}

export const useAuth = create<AuthState>((set, get) => ({
  hydrated: false,
  token: null,
  me: null,
  serverUrl: guessServerUrl(),
  serverId: null,
  refreshing: false,
  sessionEnded: false,
  sessionEndReason: null,
  onboarding: false,

  hydrate: async () => {
    const [token, me, storedUrl, serverId] = await Promise.all([
      getJson<string>(StorageKeys.token).then((value) =>
        typeof value === 'string' ? value : null
      ),
      getJson<Me>(StorageKeys.me),
      getJson<string>(StorageKeys.serverUrl),
      getJson<string>(StorageKeys.serverId),
    ]);
    set({
      token,
      me: me ?? null,
      serverId: typeof serverId === 'string' && serverId ? serverId : null,
      // a URL typed into an earlier (editable) build must not shadow the one a
      // production build has baked in — there would be no screen to change it
      serverUrl:
        serverUrlIsEditable() && typeof storedUrl === 'string' && storedUrl ? storedUrl : guessServerUrl(),
      hydrated: true,
    });
    // a logout's "stop pushing here" that the server did not hear
    void flushPendingPushClear();
    if (token) {
      void get()
        .refreshMe()
        .then((fresh) => {
          // Only a token the server has just accepted is worth renewing; a dead
          // one already got its 401 and the logout that comes with it.
          if (!fresh) return;
          void renewTokenIfDue(get().client(), (next) => {
            // a logout or another login while the request was out wins
            if (get().token === token) set({ token: next });
          });
        });
    }
  },

  setSession: async (token, me) => {
    // a different account on the same phone must never read the previous one's
    // cached challenges, inbox or unread badge
    const previous = get().me;
    if (previous && previous.id !== me.id) queryClient.clear();
    set({ token, me, sessionEnded: false, sessionEndReason: null });
    // this sign-in sends its own token; an earlier logout's DELETE must not follow it
    void forgetPendingPushClear().catch(() => {});
    // The address was right a moment ago, so this is the time to learn which
    // server it is: when the tunnel hands out a new address later, the id is
    // what tells "same server" from "another one". Best effort, never awaited.
    const url = get().serverUrl;
    void new ApiClient({ baseUrl: url, timeoutMs: 8000 })
      .health()
      .then((health) => get().rememberServerId(health.serverId, url))
      .catch(() => {});
    // every token handed to setSession was just signed, so the weekly renewal
    // has nothing to do for a while
    await Promise.all([setJson(StorageKeys.token, token), setJson(StorageKeys.me, me), markTokenRenewed()]);
  },

  setMe: async (me, sentWith) => {
    const { token, me: current } = get();
    // A /me or PATCH /me answer that lands after a logout, or after another
    // account signed in, is not this session's profile: written back, it put
    // the old account in the store and in storage, and the offline queue,
    // which takes its owner from the stored copy, then sent that account's
    // parked entries and photos with the next one's token. Such an answer
    // went out with a token the phone no longer holds. One sent with the
    // token it holds is this session's own, even over another account's
    // stored profile (a second web tab, still signed in as that account,
    // writes into the same storage): dropped, that account stayed on screen
    // and as the queue's owner for good, and the renewal, which waits for an
    // answered /me, never ran. The same id always lands: the weekly renewal
    // and a password change swap the token, not the person.
    if (!token || (current && current.id !== me.id && sentWith !== token)) return;
    set({ me });
    await setJson(StorageKeys.me, me);
  },

  setServerUrl: async (url) => {
    if (stripTrailingSlash(url) !== stripTrailingSlash(get().serverUrl)) forgetServerTime();
    set({ serverUrl: url });
    await setItem(StorageKeys.serverUrl, JSON.stringify(url));
  },

  rememberServerId: async (id, forUrl) => {
    const { token, serverUrl, serverId } = get();
    // The id vouches for the server that issued the token, so it is kept only
    // while signed in, and only for the address still in use: an answer that
    // comes back after a move must not be filed under the new address.
    if (!id || !token || id === serverId) return;
    if (stripTrailingSlash(forUrl) !== stripTrailingSlash(serverUrl)) return;
    set({ serverId: id });
    await setJson(StorageKeys.serverId, id);
  },

  /**
   * Everything this account left on the device goes with it: the server stops
   * pushing to this phone, the react-query cache is dropped so the next login
   * cannot paint the previous user's rows, and the inbox cursor is reset so the
   * next account does not get local notifications for someone else's history.
   */
  logout: async (ended) => {
    const { token, serverUrl } = get();
    // The push token this phone registered, read before forgetStoredSession
    // below removes it. Started here so the session still ends at once.
    const registered = token ? getItem(StorageKeys.pushToken) : Promise.resolve(null);
    set({ token: null, me: null, serverId: null });
    // the next sign-in may be on another server, with another clock
    forgetServerTime();
    // the next account must not be served this one's challenges, inbox or badge
    queryClient.clear();
    // nor ring for this account's check-ins: the alarms are the phone's own and
    // would go on for up to two weeks. Queued behind a refresh still in flight
    // (it would schedule them again). Not awaited, a failure only means one
    // stray alarm.
    void clearReminders().catch(() => {});
    if (token) {
      // Best effort, and deliberately not awaited: the server has to stop
      // pushing this account's taunts to the phone, but an unreachable server
      // must never trap the user in a session. A bare client is used so a 401
      // answer cannot re-enter `logout` through `onUnauthorized`. Only this
      // phone's token goes (null: it never registered one): a friend who moved
      // to a new phone and signs out of the old one used to switch off the new
      // one's push along with it.
      const pushToken = await registered;
      if (pushToken) {
        // one that does not get through (the PC asleep) is sent again later
        // (services/pushClear): the slot must not stay with a signed-out phone
        void sendPushClear({ serverUrl, sessionToken: token, pushToken });
      } else {
        void new ApiClient({ baseUrl: serverUrl, token })
          .clearPushToken(null)
          .catch(() => {});
      }
    }
    // A 401 ends this tab's session, not always the one stored. On the web
    // every tab of the browser shares it: one that changed the password (or
    // signed in) has put its new token there, and forgetting that signed it
    // out on its next load because an older tab's request was turned away.
    // "Çıkış yap" and deleting the account clear it whatever it holds.
    if (ended) {
      const stored = await getJson<string>(StorageKeys.token);
      if (stored !== null && stored !== ended.token) return;
    }
    await forgetStoredSession();
  },

  clearSessionEnded: () => set({ sessionEnded: false, sessionEndReason: null }),

  setOnboarding: (on) => set({ onboarding: on }),

  client: () => {
    const { serverUrl, token } = get();
    return new ApiClient({
      baseUrl: serverUrl,
      token,
      onUnauthorized: (error) => {
        // A 401 for a token this phone no longer holds says nothing about the
        // session it has now. A request still out while the password was being
        // changed here comes back 401 (the change retired its token), and must
        // not sign out the phone that just changed it.
        if (get().token !== token) return;
        // A wrong password on the login screen is a 401 too, and there is no
        // session to lose there.
        if (token) {
          set({
            sessionEnded: true,
            // only our own envelope: a proxy's bare 401 has no reason to show
            sessionEndReason: error.code === 'unauthorized' && error.message ? error.message : null,
          });
        }
        void get().logout({ token });
      },
    });
  },

  refreshMe: async () => {
    if (!get().token) return null;
    set({ refreshing: true });
    try {
      const client = get().client();
      const me = await client.me();
      await get().setMe(me, client.token);
      // dropped by setMe: nobody may act on the profile of a session that ended
      if (!stillSignedInAs(me.id)) return null;
      return me;
    } catch {
      // stale cache is better than an empty screen; a 401 already logged us out
      return null;
    } finally {
      set({ refreshing: false });
    }
  },
}));

/** The vulgarity level used for UI copy (defaults to "delikanlı" before login). */
export function useLevel(): 1 | 2 | 3 {
  return useAuth((state) => state.me?.vulgarityMax ?? 2);
}

/**
 * Whether `userId` is still the account signed in on this phone. Work started
 * for an account can answer after its logout, or after another account signed
 * in, and must not act for the session that ended. The id, not the token: the
 * weekly renewal swaps the token, not the person.
 */
export function stillSignedInAs(userId: string | null | undefined): boolean {
  const { token, me } = useAuth.getState();
  return Boolean(userId && token && me?.id === userId);
}
