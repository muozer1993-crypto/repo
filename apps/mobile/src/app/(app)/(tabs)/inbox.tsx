import {
  addDays,
  getChallengeType,
  type ChallengeSummary,
  type Notification,
  type NotificationType,
} from '@koydum/shared';
import { router, type Href } from 'expo-router';
import { useEffect } from 'react';
import { Pressable, SectionList, type SectionListData, StyleSheet, View } from 'react-native';

import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { Chip } from '@/components/Chip';
import { EmptyState } from '@/components/EmptyState';
import { Skeleton } from '@/components/Loading';
import { RecapCard } from '@/components/RecapCard';
import { Screen } from '@/components/Screen';
import { TauntBubble } from '@/components/TauntBubble';
import { Text } from '@/components/Text';
import { useToast } from '@/components/Toast';
import { inboxRows, useChallenges, useInbox, useMarkInboxRead, useUnread } from '@/hooks/queries';
import { usePullRefresh } from '@/hooks/usePullRefresh';
import { useTimezone } from '@/hooks/useTimezone';
import { ApiError } from '@/lib/api';
import { useLevel } from '@/store/auth';
import { Colors, FontSize, Radius, Spacing } from '@/theme';
import { safeDayKey, safeTodayKey } from '@/utils/datetime';
import { formatDayKeyFriendly, relativeTime } from '@/utils/format';
import { parseRecapData } from '@/utils/recap';

const TYPE_EMOJI: Record<NotificationType, string> = {
  friend_request: '👋',
  friend_accepted: '🫂',
  challenge_invite: '🎯',
  challenge_started: '🚀',
  challenge_cancelled: '🚫',
  challenge_finished: '🏁',
  taunt: '🍆',
  poke: '👉',
  dispute: '⚖️',
  entry_rejected: '❌',
  reminder: '⏰',
  badge: '🏅',
  rematch: '🔁',
  nudge: '👀',
  recap: '📊',
  challenge_declined: '🙅',
  challenge_left: '🏃',
  challenge_accepted: '🤝',
};

const TYPE_COLOR: Partial<Record<NotificationType, string>> = {
  friend_request: Colors.info,
  friend_accepted: Colors.success,
  challenge_invite: Colors.yellow,
  challenge_started: Colors.success,
  challenge_cancelled: Colors.textFaint,
  challenge_finished: Colors.accent,
  taunt: Colors.accent,
  poke: Colors.yellow,
  dispute: Colors.danger,
  entry_rejected: Colors.danger,
  reminder: Colors.info,
  badge: Colors.yellow,
  rematch: Colors.accent,
  nudge: Colors.yellow,
  recap: Colors.yellow,
  challenge_accepted: Colors.success,
};

const EMPTY_TITLE: Record<1 | 2 | 3, string> = {
  1: 'Henüz bildirim yok',
  2: 'Kimse seni takmamış',
  3: 'KİMSE TAKMAMIŞ LAN 🍆',
};

const EMPTY_BODY: Record<1 | 2 | 3, string> = {
  1: 'Bir çelınc açtığında ya da bir kanka seni davet ettiğinde burada görürsün.',
  2: 'Bir çelınc aç, iki güne susturamazsın bunları.',
  3: 'Ya senden korkuyolar ya numaran sessizde. Çelınc aç, öğrenelim.',
};

/** Under the last row once older pages were loaded and none is left. */
const END_OF_INBOX: Record<1 | 2 | 3, string> = {
  1: 'Daha eski bildirim yok.',
  2: 'Dibe vurdun, daha eskisi yok.',
  3: 'Dibe vurdun lan. Buradan aşağısı bodrum 🍆',
};

/**
 * What a taunt bubble needs in its header. The notification names its sender
 * (`fromUserId`: the winner, a loser answering back or a co-leader of a tie);
 * a row from an older server carries only `{ challengeId, tauntId }`, and then
 * it can only be the winner's.
 */
interface TauntContextInfo {
  title: string;
  fromName: string;
  fromId: string | null;
  fromEmoji: string | null;
}

/** The çelınc's players and what to fall back on, to put a face on a taunt row. */
interface TauntSource {
  title: string;
  typeEmoji: string | null;
  winnerId: string | null;
  players: ChallengeSummary['participants'];
}

interface DaySection {
  dayKey: string;
  title: string;
  data: Notification[];
}

/** Reads a string field out of a notification's free-form `data` bag. */
function dataString(data: Record<string, unknown> | undefined, key: string): string | null {
  const value = data?.[key];
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/** Where a row goes when tapped — `null` means "stay here". */
function targetFor(item: Notification): Href | null {
  const challengeId = dataString(item.data, 'challengeId');
  switch (item.type) {
    case 'friend_accepted': {
      // a new kanka my running çelınc could still take: open it with them ticked
      if (!challengeId) return '/(app)/(tabs)/friends';
      const userId = dataString(item.data, 'userId');
      return userId ? `/challenge/${challengeId}?invite=${encodeURIComponent(userId)}` : `/challenge/${challengeId}`;
    }
    case 'friend_request':
      return '/(app)/(tabs)/friends';
    case 'badge':
    case 'recap': // the leaderboard lives on the profile
      return '/(app)/(tabs)/profile';
    case 'taunt':
    case 'challenge_finished':
      return challengeId ? `/challenge/${challengeId}/results` : null;
    case 'reminder':
      // the winner's "Ali hâlâ bekliyor": the laf is sent from the results screen
      if (dataString(item.data, 'kind') === 'taunt_followup') {
        return challengeId ? `/challenge/${challengeId}/results` : null;
      }
      return challengeId ? `/challenge/${challengeId}` : null;
    default:
      return challengeId ? `/challenge/${challengeId}` : null;
  }
}

/** Newest first, split into day buckets (the API already sorts, we stay defensive). */
function groupByDay(items: Notification[], tz: string, today: string, yesterday: string): DaySection[] {
  const sections: DaySection[] = [];
  const byKey = new Map<string, DaySection>();
  const sorted = [...items].sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
  );

  for (const item of sorted) {
    const dayKey = safeDayKey(item.createdAt, tz) ?? today;
    let section = byKey.get(dayKey);
    if (!section) {
      section = { dayKey, title: formatDayKeyFriendly(dayKey, today, yesterday), data: [] };
      byKey.set(dayKey, section);
      sections.push(section);
    }
    section.data.push(item);
  }
  return sections;
}

export default function InboxScreen() {
  const level = useLevel();
  const toast = useToast();
  const inbox = useInbox();
  const pull = usePullRefresh(() => inbox.refetch());
  const unread = useUnread();
  const markRead = useMarkInboxRead();

  // The unread poll behind the tab badge (every 30 s) hears of a new row before
  // this list does, and nothing else refetches a tab that stays mounted: the
  // badge said 1 while the list had nothing new until a pull-to-refresh.
  // `latestId` is the newest row, read or not, i.e. what should be on top here.
  const items = inboxRows(inbox.data?.pages);
  const latestId = unread.data?.latestId ?? null;
  const firstId = items[0]?.id ?? null;
  const inboxLoaded = inbox.data !== undefined;
  // a refetch started now would only join the older page's request and bring
  // back nothing new on top, so it waits for that page to land
  const fetchingOlder = inbox.isFetchingNextPage;
  const refetchInbox = inbox.refetch;
  useEffect(() => {
    if (!inboxLoaded || fetchingOlder || !latestId || latestId === firstId) return;
    // keyed on the ids, not on the fetch state: a failed refetch waits for the next poll
    void refetchInbox({ cancelRefetch: false });
  }, [inboxLoaded, fetchingOlder, latestId, firstId, refetchInbox]);

  const tz = useTimezone();
  const today = safeTodayKey(tz);
  const yesterday = addDays(today, -1);

  const challenges = useChallenges();
  const tauntSources = new Map<string, TauntSource>();
  for (const summary of challenges.data ?? []) {
    const type = getChallengeType(summary.challenge.typeKey);
    tauntSources.set(summary.challenge.id, {
      title: summary.challenge.title || type?.nameTr || 'Çelınc',
      typeEmoji: type?.emoji ?? null,
      winnerId: summary.challenge.winnerId,
      players: summary.participants,
    });
  }
  const tauntContext = (item: Notification): TauntContextInfo | undefined => {
    const source = tauntSources.get(dataString(item.data, 'challengeId') ?? '');
    if (!source) return undefined;
    const fromId = dataString(item.data, 'fromUserId') ?? source.winnerId;
    const sender = fromId ? source.players.find((p) => p.user.id === fromId)?.user : undefined;
    return {
      title: source.title,
      fromName: sender?.displayName ?? source.title,
      fromId: sender?.id ?? null,
      // a laf with nobody to name is drawn as its çelınc, not as a person
      fromEmoji: sender ? null : source.typeEmoji,
    };
  };

  // Only the loaded pages can be counted here, the server counts every row; the
  // larger wins, so the header never says "Okunmamış bildirim yok" under a badge.
  const unreadCount = Math.max(items.filter((item) => !item.readAt).length, unread.data?.count ?? 0);
  const sections = groupByDay(items, tz, today, yesterday);

  // One page at a time and never over a refetch, which fetchNextPage would
  // cancel. After a failed page only the footer button tries again: reaching
  // the end would otherwise fire it on every bounce.
  const loadOlder = (retry: boolean) => {
    if (!inbox.hasNextPage || inbox.isFetching) return;
    if (inbox.isFetchNextPageError && !retry) return;
    void inbox.fetchNextPage();
  };

  const open = (item: Notification) => {
    if (!item.readAt) markRead.mutate({ ids: [item.id] });
    const target = targetFor(item);
    // a double tap on a row opened its çelınc twice, one over the other; Gelen
    // is a tab, so a tab target here only switches tabs
    if (target) router.navigate(target);
  };

  const markAll = () => {
    if (unreadCount === 0) return;
    markRead.mutate(
      { all: true },
      {
        onSuccess: () =>
          toast({
            title: level === 1 ? 'Hepsi okundu' : 'Hepsini okudun say',
            kind: 'success',
          }),
        onError: (err) =>
          toast({
            title: 'Olmadı',
            body: err instanceof ApiError ? err.message : undefined,
            kind: 'danger',
          }),
      }
    );
  };

  const header = (
    <View style={styles.header}>
      <View style={styles.headerTop}>
        <Text variant="big">Gelen Kutusu</Text>
        {unreadCount > 0 ? (
          <Chip label={`${unreadCount} yeni`} color={Colors.accent} filled size="sm" />
        ) : null}
      </View>
      {unreadCount > 0 ? (
        <Button
          title="Hepsini okundu yap"
          variant="ghost"
          size="sm"
          icon="✅"
          onPress={markAll}
          loading={markRead.isPending && markRead.variables?.all === true}
          style={styles.markAll}
        />
      ) : (
        <Text variant="tiny" faint>
          {level === 3 ? 'Temiz. Şimdilik 🍆' : 'Okunmamış bildirim yok.'}
        </Text>
      )}
    </View>
  );

  if (inbox.isLoading) {
    return (
      <Screen padded={false}>
        <View style={styles.padded}>{header}</View>
        <View style={[styles.padded, styles.skeletons]}>
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} height={i === 0 ? 116 : 74} style={styles.skeleton} />
          ))}
        </View>
      </Screen>
    );
  }

  // an older page that failed keeps everything above it; its footer says so
  if (inbox.isError && !inbox.isFetchNextPageError) {
    const err = inbox.error;
    const isNetwork = err instanceof ApiError && err.isNetwork;
    return (
      <Screen padded={false}>
        <View style={styles.padded}>{header}</View>
        <EmptyState
          emoji={isNetwork ? '📡' : '💥'}
          title={isNetwork ? 'Sunucuya ulaşamadım' : 'Bildirimler gelmedi'}
          subtitle={err instanceof ApiError ? err.message : 'Bilinmeyen bir hata oldu.'}
          actionLabel="Tekrar dene"
          onAction={() => void inbox.refetch()}
        />
      </Screen>
    );
  }

  return (
    <Screen padded={false}>
      <SectionList<Notification, DaySection>
        sections={sections}
        keyExtractor={(item) => item.id}
        style={styles.list}
        stickySectionHeadersEnabled
        showsVerticalScrollIndicator={false}
        contentContainerStyle={[styles.listContent, sections.length === 0 && styles.listEmpty]}
        ListHeaderComponent={header}
        refreshing={pull.refreshing}
        onRefresh={pull.onRefresh}
        onEndReached={() => loadOlder(false)}
        onEndReachedThreshold={0.5}
        ListFooterComponent={
          inbox.hasNextPage ? (
            <View style={styles.footer}>
              {inbox.isFetchNextPageError ? (
                <Text variant="tiny" faint center>
                  Eskiler gelmedi. Bir daha dene.
                </Text>
              ) : null}
              <Button
                title="Daha eskileri göster"
                variant="ghost"
                size="sm"
                icon="⏬"
                loading={inbox.isFetchingNextPage}
                onPress={() => loadOlder(true)}
              />
            </View>
          ) : (inbox.data?.pages.length ?? 0) > 1 ? (
            <Text variant="tiny" faint center style={styles.footer}>
              {END_OF_INBOX[level]}
            </Text>
          ) : null
        }
        ListEmptyComponent={
          <EmptyState
            emoji="📭"
            title={EMPTY_TITLE[level]}
            subtitle={EMPTY_BODY[level]}
            actionLabel="Çelınc aç"
            onAction={() => router.push('/challenge/new')}
          />
        }
        renderSectionHeader={({ section }: { section: SectionListData<Notification, DaySection> }) => (
          <View style={styles.dayHeader}>
            <Text variant="label">{section.title}</Text>
            <View style={styles.dayLine} />
          </View>
        )}
        renderItem={({ item }) => (
          <InboxRow
            item={item}
            tz={tz}
            onPress={open}
            context={item.type === 'taunt' ? tauntContext(item) : undefined}
          />
        )}
      />
    </Screen>
  );
}

function InboxRow({
  item,
  tz,
  onPress,
  context,
}: {
  item: Notification;
  /** the zone of the day headers, so a row under "Dün" never reads "2 gün önce" */
  tz: string;
  onPress: (item: Notification) => void;
  context?: TauntContextInfo;
}) {
  const unread = !item.readAt;
  const time = relativeTime(item.createdAt, undefined, tz);

  if (item.type === 'taunt') {
    return (
      <Pressable
        accessibilityRole="button"
        onPress={() => onPress(item)}
        style={({ pressed }) => [styles.rowWrap, pressed && styles.pressed]}>
        <TauntBubble
          title={item.title}
          body={item.body}
          fromName={context?.fromName}
          fromId={context?.fromId}
          fromEmoji={context?.fromEmoji}
          timeLabel={time}
          loud={unread}
        />
        {unread ? (
          <View style={styles.tauntFlag}>
            <Text variant="micro" color={Colors.white}>
              YENİ
            </Text>
          </View>
        ) : null}
      </Pressable>
    );
  }

  const recap = item.type === 'recap' ? parseRecapData(item.data) : null;
  if (recap) {
    return (
      <RecapCard title={item.title} recap={recap} timeLabel={time} unread={unread} onPress={() => onPress(item)} />
    );
  }

  const accent = TYPE_COLOR[item.type] ?? Colors.textMuted;
  return (
    <Card
      onPress={() => onPress(item)}
      // unread is a colour, a bold title and a dot here, none of which a screen reader says
      accessibilityLabel={[unread ? 'Okunmamış' : null, item.title, time, item.body].filter(Boolean).join(', ')}
      padded={false}
      edgeColor={unread ? accent : undefined}
      style={unread ? styles.cardUnread : styles.cardRead}>
      <View style={styles.row}>
        <View style={[styles.emojiWrap, unread && { borderColor: accent }]}>
          <Text style={styles.emoji}>{TYPE_EMOJI[item.type] ?? '🔔'}</Text>
        </View>
        <View style={styles.rowBody}>
          <View style={styles.rowTop}>
            <Text variant="small" bold={unread} muted={!unread} numberOfLines={1} style={styles.rowTitle}>
              {item.title}
            </Text>
            <Text variant="micro" faint>
              {time}
            </Text>
          </View>
          <Text variant="tiny" muted={unread} faint={!unread} numberOfLines={2}>
            {item.body}
          </Text>
        </View>
        {unread ? <View style={[styles.dot, { backgroundColor: accent }]} /> : null}
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  padded: { paddingHorizontal: Spacing.lg },
  header: { paddingTop: Spacing.md, paddingBottom: Spacing.md, gap: Spacing.sm },
  headerTop: { flexDirection: 'row', alignItems: 'center', gap: Spacing.md },
  markAll: { alignSelf: 'flex-start' },
  list: { flex: 1 },
  listContent: { paddingHorizontal: Spacing.lg, paddingBottom: Spacing.xxl },
  listEmpty: { flexGrow: 1 },
  footer: { alignItems: 'center', gap: Spacing.xs, paddingVertical: Spacing.md },
  skeletons: { gap: Spacing.md, paddingTop: Spacing.sm },
  skeleton: { borderRadius: Radius.lg },
  dayHeader: {
    backgroundColor: Colors.bg,
    paddingTop: Spacing.md,
    paddingBottom: Spacing.sm,
    gap: Spacing.xs,
  },
  dayLine: { height: 1, backgroundColor: Colors.border },
  rowWrap: { marginBottom: Spacing.md },
  pressed: { opacity: 0.85 },
  cardUnread: { marginBottom: Spacing.md, backgroundColor: Colors.surfaceHigh },
  // never dimmed with opacity: at 0.82 the faint body and time fell to 3.75:1
  cardRead: { marginBottom: Spacing.md },
  row: { flexDirection: 'row', alignItems: 'center', gap: Spacing.md, padding: Spacing.md },
  emojiWrap: {
    width: 40,
    height: 40,
    borderRadius: Radius.pill,
    borderWidth: 1,
    borderColor: Colors.border,
    backgroundColor: Colors.bg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emoji: { fontSize: FontSize.lead },
  rowBody: { flex: 1, gap: 2 },
  rowTop: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm },
  rowTitle: { flex: 1 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  tauntFlag: {
    position: 'absolute',
    top: -6,
    right: Spacing.md,
    backgroundColor: Colors.danger,
    borderRadius: Radius.pill,
    paddingHorizontal: Spacing.sm,
    paddingVertical: 2,
  },
});
