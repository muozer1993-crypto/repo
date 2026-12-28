import type {
  Challenge,
  ChallengeDetail,
  ChallengeResults,
  ChallengeSummary,
  Entry,
  FeedCursor,
  FeedItem,
  FeedPage,
  FriendsView,
  LeaderboardEntry,
  Notification,
  ParticipantView,
  PublicProfile,
  PublicUser,
  UnreadCount,
} from '@koydum/shared';
import { LIMITS } from '@koydum/shared';
import { useInfiniteQuery, useMutation, useQueries, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';

import { ApiError, type ApiClient } from '@/lib/api';
import { qk } from '@/lib/query';
import {
  dropParked,
  enqueueEntry,
  flushQueue,
  holdParked,
  ownerOfToken,
  releaseParked,
  uploadLocalPhoto,
} from '@/services/offlineQueue';
import { refreshReminders } from '@/services/reminders';
import { dropSavedChallengeDetail, saveChallengeDetail, savedChallengeDetail } from '@/services/savedDetails';
import { useApi } from '@/hooks/useApi';
import { useTimezone } from '@/hooks/useTimezone';
import { stillSignedInAs, useAuth, useLevel } from '@/store/auth';
import { noteServerTime } from '@/utils/serverClock';

/* --------------------------------------------------------------- reads */

/**
 * What the server says about itself: its public address (for invite links) and
 * the Android build it offers (for "yeni sürüm var"). Cheap and rarely changes.
 *
 * It also says who it is (`serverId`), which the store keeps while signed in:
 * a phone that already knows the id before the tunnel's next new address can
 * tell that address is the same server (services/serverMove.ts). And what its
 * clock reads, which the connection probe also hands to utils/serverClock.
 */
export function useServerInfo() {
  const api = useApi();
  const serverUrl = useAuth((s) => s.serverUrl);
  const rememberServerId = useAuth((s) => s.rememberServerId);
  return useQuery({
    queryKey: qk.health,
    queryFn: async () => {
      const sentAt = Date.now();
      const health = await api.health();
      noteServerTime(health.time, sentAt, Date.now());
      void rememberServerId(health.serverId, serverUrl);
      return health;
    },
    staleTime: 5 * 60 * 1000,
    retry: false,
  });
}

export function useCatalog() {
  const api = useApi();
  const token = useAuth((s) => s.token);
  return useQuery({
    queryKey: qk.catalog,
    queryFn: () => api.catalog(),
    enabled: !!token,
    // the catalog only changes when the server is redeployed
    staleTime: 60 * 60_000,
  });
}

export function useChallenges(status?: string) {
  const api = useApi();
  const token = useAuth((s) => s.token);
  return useQuery<ChallengeSummary[]>({
    queryKey: qk.challenges(status),
    queryFn: () => api.challenges(status),
    enabled: !!token,
    refetchInterval: 60_000,
  });
}

/**
 * A check-in çelınc's detail is also kept on the phone (services/savedDetails).
 * An app opened cold, from the morning reminder after the phone killed it in
 * the night, has nothing in memory: the copy goes in before the server is
 * asked, so a fetch that fails (the PC asleep, no signal) leaves the screen on
 * it with its "son bilinen hali" line, and a "Geldim" to park, instead of
 * "Çelınc gelmedi".
 */
function challengeDetailQuery(api: ApiClient, qc: QueryClient, challengeId: string) {
  return {
    queryKey: qk.challenge(challengeId),
    queryFn: async (): Promise<ChallengeDetail> => {
      const key = qk.challenge(challengeId);
      if (qc.getQueryData(key) === undefined) {
        const saved = await savedChallengeDetail(challengeId).catch(() => null);
        // `updatedAt: 0` never passes for fresh, so every screen still asks the server
        if (saved && qc.getQueryData(key) === undefined) qc.setQueryData(key, saved, { updatedAt: 0 });
      }
      try {
        const detail = await api.challenge(challengeId);
        void saveChallengeDetail(detail).catch(() => {});
        return detail;
      } catch (error) {
        // gone, or never mine: its copy must not come back on the next cold start
        if (error instanceof ApiError && error.status === 404) {
          void dropSavedChallengeDetail(challengeId).catch(() => {});
        }
        throw error;
      }
    },
  };
}

export function useChallenge(id: string | undefined) {
  const api = useApi();
  const qc = useQueryClient();
  return useQuery<ChallengeDetail>({
    ...challengeDetailQuery(api, qc, id ?? ''),
    enabled: !!id,
    refetchInterval: 45_000,
  });
}

/**
 * The details of several çelınclar at once, in the order of `ids`: the home
 * screen's today card. What the reader has put in today is only in a detail
 * (`myEntries`); the list's summaries carry the standings and nothing of it.
 *
 * Same key, same fetch and same saved copy as the çelınc's own page: an entry
 * made on either moves both, a tap from home opens a page that is already
 * there, and a check-in çelınc kept on the phone fills its row before the
 * server answers, or when it does not. Asked for every minute, like the list,
 * and only for the çelınclar the card shows.
 */
export function useChallengeDetails(ids: readonly string[]) {
  const api = useApi();
  const qc = useQueryClient();
  return useQueries({
    queries: ids.map((id) => ({
      ...challengeDetailQuery(api, qc, id),
      refetchInterval: 60_000,
    })),
  });
}

/**
 * "Daha eski girişler": the entries past the detail's newest 40, which an
 * itiraz has to reach as long as the çelınc runs. Off until the reader asks.
 *
 * The pages start from the newest, the first one the detail's 40 and the 40
 * before them, not from the detail's `feedCursor`. The detail refetches on its
 * own every 45 s, and each new entry pushes its oldest row out of `feed`: pages
 * hung on an older cursor would never show that row again, while one unbroken
 * run from the top has no gap to lose it in. `feedRows` drops the repeats.
 */
export function useChallengeFeed(id: string, enabled: boolean) {
  const api = useApi();
  return useInfiniteQuery({
    queryKey: qk.challengeFeed(id),
    queryFn: ({ pageParam }) => api.challengeFeed(id, pageParam ?? { limit: 2 * LIMITS.FEED_PAGE }),
    initialPageParam: null as FeedCursor | null,
    getNextPageParam: (lastPage) => lastPage.next ?? undefined,
    enabled: enabled && !!id,
  });
}

/**
 * The detail's feed with the loaded older pages merged in, newest first like
 * the server orders it. The detail's copy of a row wins: it refetches every
 * 45 s, the pages only after a write or a notification about this çelınc. So
 * does its absence down to its `cursor`, where it holds every row: a page's
 * row up there that the detail lacks was deleted since (or is newer than the
 * detail, and comes with its next refetch).
 */
export function feedRows(
  feed: readonly FeedItem[],
  pages: readonly FeedPage[] | undefined,
  cursor: FeedCursor | null | undefined
): FeedItem[] {
  const seen = new Set(feed.map((item) => item.id));
  const rows = [...feed];
  for (const item of (pages ?? []).flatMap((page) => page.items)) {
    if (!cursor || !olderThan(item, cursor)) continue;
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    rows.push(item);
  }
  // (createdAt, id) descending, the server's order; both compare as plain strings there too
  return rows.sort((a, b) => {
    if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? 1 : -1;
    return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
  });
}

/** Past the cursor in the feed's (createdAt, id) order, the way the server pages. */
function olderThan(item: FeedItem, cursor: FeedCursor): boolean {
  return item.createdAt < cursor.before || (item.createdAt === cursor.before && item.id < cursor.beforeId);
}

export function useResults(id: string | undefined) {
  const api = useApi();
  return useQuery<ChallengeResults>({
    queryKey: qk.results(id ?? ''),
    queryFn: () => api.results(id as string),
    enabled: !!id,
  });
}

export function useFriends() {
  const api = useApi();
  const token = useAuth((s) => s.token);
  return useQuery<FriendsView>({
    queryKey: qk.friends,
    queryFn: () => api.friends(),
    enabled: !!token,
  });
}

/** Ayarlar → Engellediklerin: the only way back to someone a block hid. */
export function useBlocked() {
  const api = useApi();
  const token = useAuth((s) => s.token);
  return useQuery<PublicUser[]>({
    queryKey: qk.blocked,
    queryFn: () => api.blockedUsers(),
    enabled: !!token,
  });
}

/**
 * Gelen, newest page first; scrolling to the bottom asks for the next older
 * page. Invalidating `qk.inbox` refetches every page loaded so far, top down.
 */
export function useInbox() {
  const api = useApi();
  const token = useAuth((s) => s.token);
  return useInfiniteQuery({
    queryKey: qk.inbox,
    queryFn: ({ pageParam }) => api.inbox({ before: pageParam, limit: LIMITS.INBOX_PAGE_DEFAULT }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage, _pages, lastPageParam) => olderInboxCursor(lastPage, lastPageParam),
    enabled: !!token,
  });
}

/**
 * Where the next, older inbox page starts; undefined once a page comes back
 * short, i.e. there is nothing older.
 *
 * The server pages with `created_at < before`, and one scheduler pass can write
 * several rows for a user in the same millisecond (a finish, a badge, a taunt).
 * Cutting at the last row's own instant would skip whichever of them fell just
 * past the page, so the cursor sits one millisecond later: the next page opens
 * with that instant's rows again and the screen drops the ones it already has.
 */
function olderInboxCursor(page: Notification[], previous: string | undefined): string | undefined {
  const last = page[page.length - 1];
  if (!last || page.length < LIMITS.INBOX_PAGE_DEFAULT) return undefined;
  const ms = Date.parse(last.createdAt);
  if (!Number.isFinite(ms)) return undefined;
  const cursor = new Date(ms + 1).toISOString();
  // a whole page inside one millisecond would ask for itself forever
  return cursor === previous ? undefined : cursor;
}

/** Every loaded inbox page as one list, minus the rows a page boundary repeated. */
export function inboxRows(pages: readonly Notification[][] | undefined): Notification[] {
  const seen = new Set<string>();
  const rows: Notification[] = [];
  for (const item of (pages ?? []).flat()) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    rows.push(item);
  }
  return rows;
}

export function useUnread() {
  const api = useApi();
  const token = useAuth((s) => s.token);
  return useQuery<UnreadCount>({
    queryKey: qk.unread,
    queryFn: () => api.unreadCount(),
    enabled: !!token,
    refetchInterval: 30_000,
    staleTime: 10_000,
  });
}

export function useLeaderboard() {
  const api = useApi();
  const token = useAuth((s) => s.token);
  return useQuery<LeaderboardEntry[]>({
    queryKey: qk.leaderboard,
    queryFn: () => api.leaderboard(),
    enabled: !!token,
  });
}

export function useProfile(id: string | undefined) {
  const api = useApi();
  return useQuery<PublicProfile>({
    queryKey: qk.profile(id ?? ''),
    queryFn: () => api.userProfile(id as string),
    enabled: !!id,
  });
}

/**
 * What new notifications change on screen. The tabs stay mounted and nothing
 * refetches them on focus (lib/query), so without this a taunt lit the badge
 * while Gelen stayed a row short, and a friend request was toasted but missing
 * from "Gelen istekler" until a pull-to-refresh.
 *
 * `data` is either an inbox row's data or a push payload; both carry the
 * çelınc as `challengeId`.
 */
export function invalidateForNotifications(
  qc: QueryClient,
  items: readonly { type?: string; data?: unknown }[]
): void {
  void qc.invalidateQueries({ queryKey: qk.inbox });
  void qc.invalidateQueries({ queryKey: qk.unread });

  let friends = false;
  // A finish is what moves wins and losses, Sıralama and the Karne alike, and a
  // badge is a rozet my cached `me` still draws locked. A recap only reports
  // the week; the profile tab's focus refetch catches the rest.
  let statsMoved = false;
  // a new kanka is a new row on the board; a request is not one yet
  let newKanka = false;
  const challengeIds = new Set<string>();
  for (const item of items) {
    if (item.type === 'friend_request' || item.type === 'friend_accepted') friends = true;
    if (item.type === 'friend_accepted') newKanka = true;
    if (item.type === 'challenge_finished' || item.type === 'badge') statsMoved = true;
    const data = item.data && typeof item.data === 'object' ? (item.data as Record<string, unknown>) : {};
    // a `rematch` also names the çelınc it is a rematch of: that results screen
    // turns its "Rövanş" into a link to this one
    for (const challengeId of [data.challengeId, data.rematchOfId]) {
      if (typeof challengeId === 'string' && challengeId) challengeIds.add(challengeId);
    }
  }

  if (friends) void qc.invalidateQueries({ queryKey: qk.friends });
  if (statsMoved || newKanka) void qc.invalidateQueries({ queryKey: qk.leaderboard });
  // `me` lives in the auth store, not the query cache; without a token this is a no-op
  if (statsMoved) void useAuth.getState().refreshMe();
  // a taunt lands on an open results screen, which has no refetch interval:
  // without this the loser keeps reading "henüz konuşmadı, bekle"
  if (challengeIds.size > 0) void qc.invalidateQueries({ queryKey: ['challenges'] });
  for (const id of challengeIds) {
    void qc.invalidateQueries({ queryKey: qk.challenge(id) });
    void qc.invalidateQueries({ queryKey: qk.results(id) });
  }
}

/**
 * A kanka gained or lost on this phone (a request accepted, an invite link,
 * "Arkadaşlıktan çıkar", a block): Sıralama is me and my friends, so it moves
 * with the list. The profile tab stays mounted and only refetched it on a
 * focus 20 s after the last try, so the board went on showing the old kankalar.
 */
export function invalidateFriendships(qc: QueryClient): void {
  void qc.invalidateQueries({ queryKey: qk.friends });
  void qc.invalidateQueries({ queryKey: qk.leaderboard });
}

/* ----------------------------------------------------------- mutations */

/** Everything a write can invalidate; challenge lists and detail always move together. */
function useInvalidator() {
  const qc = useQueryClient();
  return {
    challenges: () => qc.invalidateQueries({ queryKey: ['challenges'] }),
    challenge: (id: string) => {
      void qc.invalidateQueries({ queryKey: qk.challenge(id) });
      void qc.invalidateQueries({ queryKey: qk.results(id) });
      void qc.invalidateQueries({ queryKey: ['challenges'] });
    },
    friends: () => invalidateFriendships(qc),
    inbox: () => {
      void qc.invalidateQueries({ queryKey: qk.inbox });
      void qc.invalidateQueries({ queryKey: qk.unread });
    },
    all: () => qc.invalidateQueries(),
  };
}

export function useCreateChallenge() {
  const api = useApi();
  const invalidate = useInvalidator();
  return useMutation<Challenge, Error, Parameters<typeof api.createChallenge>[0]>({
    mutationFn: (body) => api.createChallenge(body),
    onSuccess: () => {
      void invalidate.challenges();
    },
  });
}

/**
 * A yes, a no, a walk-out or a cancel also re-plans the phone's own reminders.
 * A yes to a morning check-in çelınc that opens at 04:00 is often the last
 * thing done on the phone that evening, and the refresh that ran when the app
 * came up saw an invite, which gets no reminder: the first morning's 06:30
 * alarm was left to the background task, and the server says no "başladı"
 * before 07:00 to a çelınc that had its yeses before the start.
 *
 * A yes also keeps the detail the server answers it with, for the copy a cold
 * morning opens on (services/savedDetails): said on the home card, nothing
 * else read it, and the screen the reminder opened with the PC asleep had
 * nothing to draw.
 *
 * The re-plan is skipped once the account that answered has signed out (or
 * another one signed in): `api` still holds its token, the server still takes
 * it, and the alarms logout had just cleared came back for two weeks.
 */
export function useChallengeAction(id: string) {
  const api = useApi();
  const invalidate = useInvalidator();
  const level = useLevel();
  const tz = useTimezone();
  return useMutation<unknown, Error, 'accept' | 'decline' | 'leave' | 'cancel', string | undefined>({
    // the account that answered, for the re-plan below
    onMutate: () => useAuth.getState().me?.id,
    mutationFn: (action) => {
      if (action === 'accept') return api.acceptChallenge(id);
      if (action === 'decline') return api.declineChallenge(id);
      if (action === 'leave') return api.leaveChallenge(id);
      return api.cancelChallenge(id);
    },
    onSuccess: (result, action, answeredAs) => {
      invalidate.challenge(id);
      // an answered invite is read on the server now: the Gelen badge drops it
      invalidate.inbox();
      // the copy first, so the refresh finds it and does not read it again
      const saved = action === 'accept' && isDetail(result) ? saveChallengeDetail(result) : Promise.resolve();
      saved
        .catch(() => {})
        .then(() => (stillSignedInAs(answeredAs) ? refreshReminders(api, level, tz) : undefined))
        .catch(() => {});
    },
  });
}

/** A yes, a no and a walk-out answer with the refreshed detail (SPEC 2.2); checked, not assumed. */
function isDetail(value: unknown): value is ChallengeDetail {
  const detail = value as Partial<ChallengeDetail> | null;
  return typeof detail?.challenge?.id === 'string' && Array.isArray(detail.participants);
}

/** "Kanka ekle": friends the creator calls into a çelınc that already exists. */
export function useInviteToChallenge(id: string) {
  const api = useApi();
  const invalidate = useInvalidator();
  return useMutation<ChallengeDetail, Error, string[]>({
    mutationFn: (userIds) => api.inviteToChallenge(id, userIds),
    onSuccess: () => invalidate.challenge(id),
  });
}

/**
 * An entry write. `proofLocalUri` is a proof photo the entry modal could not
 * upload for lack of a connection: it goes up first, and when it still cannot,
 * the entry is parked with it and the offline queue sends both later.
 */
export type AddEntryVariables = Parameters<ApiClient['addEntry']>[1] & { proofLocalUri?: string };

/**
 * Posting an entry is the one write that must not be lost: it is what the user
 * walked, drank or read. When the server cannot be reached the entry is parked
 * in `services/offlineQueue` and replayed later, and the mutation resolves as if
 * it had worked so the screen can close.
 */
/**
 * `append` says the metric adds entries up (manual_count) instead of keeping one
 * per day: an offline write then queues as its own item rather than replacing the
 * one already waiting for the same day.
 */
export function useAddEntry(id: string, options: { append?: boolean } = {}) {
  const api = useApi();
  const qc = useQueryClient();
  const invalidate = useInvalidator();
  const { append = false } = options;
  return useMutation<AddEntryResult, Error, AddEntryVariables>({
    mutationFn: async ({ proofLocalUri, ...body }) => {
      const key = `${id}:${body.dayKey}:${body.source}:${body.sessionId ?? ''}${append ? `:${body.clientTime}` : ''}`;
      // The account that tapped, once, as the queue reads it everywhere else:
      // the one this client's token is for, since the request goes with it.
      // A logout while it is out (the form closes, the write runs on) must not
      // park, drop or drain it under whoever is logged in when it answers.
      const owner = await ownerOfToken(api.token);
      // a page from a Wi-Fi portal or a proxy is not our server saying no (lib/api.ts).
      // A 507 is: the server's disk is full, or too full for the photo, the
      // connection is fine, and the form shows its message (remove the photo, or
      // tell the owner) rather than "Sıraya alındı · bağlantı gelince gönderilecek".
      const parkable = (error: unknown) =>
        error instanceof ApiError &&
        (error.isNetwork || (error.status >= 500 && error.status !== 507) || error.code === 'not_koydum');
      let send = body;
      if (proofLocalUri && !body.proofUrl) {
        try {
          const { url } = await uploadLocalPhoto(api, proofLocalUri);
          send = { ...body, proofUrl: url };
        } catch (error) {
          if (!parkable(error)) throw error;
          await enqueueEntry(id, body, key, proofLocalUri, cachedChallengeTitle(qc, id), owner);
          return { entry: null, standings: null, queued: true };
        }
      }
      // a drain already running (a foreground, a photo ahead in the queue) leaves
      // this day's older parked copy alone until the copy is dropped or this
      // value parked in its place: sent meanwhile, it landed last and stayed
      holdParked(key);
      try {
        const result = await api.addEntry(id, send);
        // its own parked copy goes first, or the drain below replays it
        await dropParked(key, owner).catch(() => {});
        // a successful write is a good moment to drain anything parked earlier,
        // while the same account is logged in: this client carries its token
        if ((await ownerOfToken(useAuth.getState().token)) === owner) void flushQueue(api).catch(() => {});
        return { ...result, queued: false };
      } catch (error) {
        if (parkable(error)) {
          await enqueueEntry(id, send, key, undefined, cachedChallengeTitle(qc, id), owner);
          return { entry: null, standings: null, queued: true };
        }
        throw error;
      } finally {
        releaseParked(key);
      }
    },
    onSuccess: () => invalidate.challenge(id),
  });
}

/**
 * A çelınc's title from whatever the cache holds: its detail, else any list it
 * is in. A parked entry carries it, so a refusal can say which çelınc lost it.
 */
export function cachedChallengeTitle(qc: QueryClient, id: string): string | undefined {
  const detail = qc.getQueryData<ChallengeDetail>(qk.challenge(id));
  if (detail?.challenge.title) return detail.challenge.title;
  for (const [, list] of qc.getQueriesData<ChallengeSummary[]>({ queryKey: ['challenges'] })) {
    const row = Array.isArray(list) ? list.find((summary) => summary.challenge.id === id) : undefined;
    if (row) return row.challenge.title;
  }
  return undefined;
}

/** A çelınc's `myTimezone` from the cache the same way, for a parked entry's day. */
export function cachedChallengeTimezone(qc: QueryClient, id: string): string | undefined {
  const detail = qc.getQueryData<ChallengeDetail>(qk.challenge(id));
  if (detail?.myTimezone) return detail.myTimezone;
  for (const [, list] of qc.getQueriesData<ChallengeSummary[]>({ queryKey: ['challenges'] })) {
    const row = Array.isArray(list) ? list.find((summary) => summary.challenge.id === id) : undefined;
    if (row?.myTimezone) return row.myTimezone;
  }
  return undefined;
}

export interface AddEntryResult {
  entry: Entry | null;
  standings: ParticipantView[] | null;
  /** true when the phone was offline and the entry was parked for later */
  queued: boolean;
}

/** Replays anything the offline queue is holding; safe to call often. */
export function useFlushQueue() {
  const api = useApi();
  const qc = useQueryClient();
  const invalidate = useInvalidator();
  const level = useLevel();
  const tz = useTimezone();
  return useMutation<Awaited<ReturnType<typeof flushQueue>>, Error, void, string | undefined>({
    // the account whose entries go up, for the re-plan below
    onMutate: () => useAuth.getState().me?.id,
    mutationFn: () => flushQueue(api),
    onSuccess: (result, _variables, flushedAs) => {
      if (result.sent > 0) {
        void invalidate.challenges();
        // the open çelınc screen too: a pull waits only a few seconds for the
        // flush, and a photo that lands after it has read the screen again
        void qc.invalidateQueries({ queryKey: ['challenge'] });
        // as the bridge's drain does: a parked check-in a pull sent takes today's
        // poke with it, or "30 dakikan kaldı" rang for a morning already counted.
        // Not once that account has signed out: a photo ahead in the queue can
        // hold the flush two minutes, and its token still lists the çelınclar,
        // so the alarms logout had just cleared were set again.
        if (stillSignedInAs(flushedAs)) void refreshReminders(api, level, tz).catch(() => {});
      }
    },
  });
}

export function useDeleteEntry(id: string) {
  const api = useApi();
  const invalidate = useInvalidator();
  return useMutation<unknown, Error, string>({
    mutationFn: (entryId) => api.deleteEntry(id, entryId),
    onSuccess: () => invalidate.challenge(id),
  });
}

export function useDispute(id: string) {
  const api = useApi();
  const invalidate = useInvalidator();
  return useMutation<Awaited<ReturnType<typeof api.disputeEntry>>, Error, { entryId: string; reason: string }>({
    mutationFn: ({ entryId, reason }) => api.disputeEntry(id, entryId, reason),
    onSuccess: () => invalidate.challenge(id),
  });
}

export function useWithdrawDispute(id: string) {
  const api = useApi();
  const invalidate = useInvalidator();
  return useMutation<unknown, Error, string>({
    mutationFn: (entryId) => api.withdrawDispute(id, entryId),
    onSuccess: () => invalidate.challenge(id),
  });
}

export function useAddEntryProof(id: string) {
  const api = useApi();
  const invalidate = useInvalidator();
  return useMutation<unknown, Error, { entryId: string; proofUrl: string }>({
    mutationFn: ({ entryId, proofUrl }) => api.addEntryProof(id, entryId, proofUrl),
    onSuccess: () => invalidate.challenge(id),
  });
}

export function usePoke(id: string) {
  const api = useApi();
  const invalidate = useInvalidator();
  return useMutation<unknown, Error, { toUserId: string; templateId?: string }>({
    mutationFn: (body) => api.poke(id, body),
    onSuccess: () => invalidate.challenge(id),
  });
}

export function useTaunt(id: string) {
  const api = useApi();
  const invalidate = useInvalidator();
  return useMutation<unknown, Error, { toUserId: string; templateId?: string; customBody?: string }>({
    mutationFn: (body) => api.taunt(id, body),
    onSuccess: () => invalidate.challenge(id),
  });
}

export interface RematchResult {
  challenge: Challenge;
  /** who the server actually invited; null when the new çelınc could not be read back */
  invited: PublicUser[] | null;
}

export function useRematch(id: string) {
  const api = useApi();
  const qc = useQueryClient();
  const invalidate = useInvalidator();
  return useMutation<RematchResult, Error, void>({
    mutationFn: async () => {
      const challenge = await api.rematch(id);
      // The answer is the bare Challenge, and the server leaves out anybody who
      // is not a friend, so the line-up is read back before the toast names it.
      // The screen opens that çelınc next, so this is the read it would make anyway.
      try {
        const detail = await qc.fetchQuery({
          queryKey: qk.challenge(challenge.id),
          queryFn: () => api.challenge(challenge.id),
        });
        return { challenge, invited: detail.participants.filter((p) => p.status === 'invited').map((p) => p.user) };
      } catch {
        // the rematch itself went through; only the names are missing
        return { challenge, invited: null };
      }
    },
    onSuccess: () => {
      void invalidate.challenges();
      // back on the original's results, "Rövanş" is now a link to this one
      void qc.invalidateQueries({ queryKey: qk.results(id) });
    },
  });
}

/** What the server answered a friend action; a request says whether it is a friendship already. */
type FriendActionResult = Awaited<
  ReturnType<ApiClient['requestFriend' | 'acceptFriend' | 'declineFriend' | 'removeFriend' | 'withdrawFriendRequest']>
>;

export function useFriendAction() {
  const api = useApi();
  const invalidate = useInvalidator();
  return useMutation<
    FriendActionResult,
    Error,
    | { kind: 'request'; username?: string; inviteCode?: string }
    | { kind: 'accept' | 'decline'; friendshipId: string }
    | { kind: 'remove'; userId: string }
    // my own unanswered request, and only that: one accepted meanwhile stays a friendship
    | { kind: 'withdraw'; userId: string }
  >({
    mutationFn: (action) => {
      if (action.kind === 'request')
        return api.requestFriend({ username: action.username, inviteCode: action.inviteCode });
      if (action.kind === 'remove') return api.removeFriend(action.userId);
      if (action.kind === 'withdraw') return api.withdrawFriendRequest(action.userId);
      if (action.kind === 'accept') return api.acceptFriend(action.friendshipId);
      return api.declineFriend(action.friendshipId);
    },
    onSuccess: () => {
      void invalidate.friends();
      void invalidate.inbox();
    },
    onError: (_error, action) => {
      // refused because it was accepted or declined meanwhile: the row on screen is stale
      if (action.kind === 'withdraw') void invalidate.friends();
    },
  });
}

/**
 * Lifts a block of mine. The person comes back in search (cached hits were
 * filtered without them) but not as a friend: the block tore that down.
 */
export function useUnblock() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation<unknown, Error, string>({
    mutationFn: (userId) => api.unblockUser(userId),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.blocked });
      void qc.invalidateQueries({ queryKey: qk.friends });
      void qc.invalidateQueries({ queryKey: ['search'] });
    },
  });
}

export function useMarkInboxRead() {
  const api = useApi();
  const invalidate = useInvalidator();
  return useMutation<unknown, Error, { ids?: string[]; all?: boolean }>({
    mutationFn: (body) => api.markInboxRead(body),
    onSuccess: () => invalidate.inbox(),
  });
}

export function useUpdateMe() {
  const api = useApi();
  const setMe = useAuth((s) => s.setMe);
  const invalidate = useInvalidator();
  return useMutation<
    Awaited<ReturnType<typeof api.updateMe>>,
    Error,
    Parameters<typeof api.updateMe>[0],
    string | null
  >({
    // the token the change goes out with: its answer is that session's profile (store/auth setMe)
    onMutate: () => api.token,
    mutationFn: (body) => api.updateMe(body),
    onSuccess: async (me, _body, sentWith) => {
      await setMe(me, sentWith);
      void invalidate.all();
    },
  });
}
