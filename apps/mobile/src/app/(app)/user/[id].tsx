import type { PublicUser } from '@koydum/shared';
import { LIMITS, badgeTitle, getBadge } from '@koydum/shared';
import { useQueryClient } from '@tanstack/react-query';
import * as Clipboard from 'expo-clipboard';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { Avatar } from '@/components/Avatar';
import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { Chip } from '@/components/Chip';
import { EmptyState } from '@/components/EmptyState';
import { Input } from '@/components/Input';
import { Loading } from '@/components/Loading';
import { Screen } from '@/components/Screen';
import { Sheet } from '@/components/Sheet';
import { Stat } from '@/components/Stat';
import { Text } from '@/components/Text';
import { useToast } from '@/components/Toast';
import { invalidateFriendships, useChallenges, useFriendAction, useFriends, useProfile } from '@/hooks/queries';
import { useApi } from '@/hooks/useApi';
import { useNewKankaToast } from '@/hooks/useNewKankaToast';
import { usePullRefresh } from '@/hooks/usePullRefresh';
import { ApiError } from '@/lib/api';
import { qk } from '@/lib/query';
import { useAuth, useLevel } from '@/store/auth';
import { Colors, Radius, Spacing } from '@/theme';
import { confirmTr } from '@/utils/confirm';
import { liveRivalry, playedTogether } from '@/utils/history';

interface HeadToHead {
  mine: number;
  theirs: number;
  ties: number;
  total: number;
}

export default function UserProfileScreen() {
  const params = useLocalSearchParams<{ id: string }>();
  const id = typeof params.id === 'string' ? params.id : '';
  const myId = useAuth((s) => s.me?.id ?? null);
  const myCode = useAuth((s) => s.me?.inviteCode ?? null);
  const refreshMe = useAuth((s) => s.refreshMe);
  // the reader's level names the badges, not the owner's: a "Nazik" reader
  // looking at a level-3 friend still gets "İlk Zafer", not "Çırak Saplamacı"
  const level = useLevel();
  const api = useApi();
  const toast = useToast();
  const queryClient = useQueryClient();

  const profile = useProfile(id);
  const pull = usePullRefresh(() => profile.refetch());
  const friends = useFriends();
  const finished = useChallenges('finished');
  // a çelınc still running between us is not "henüz karşı karşıya gelmediniz",
  // and one they are only asked to is not "Bir çelınc aç"
  const live = useChallenges('active,pending');
  const friendAction = useFriendAction();
  const newKanka = useNewKankaToast();

  const [reportOpen, setReportOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState<null | 'block' | 'report'>(null);

  const isMe = !!myId && myId === id;
  const isFriend = (friends.data?.friends ?? []).some((friend) => friend.id === id);
  // the create wizard only accepts friends, so a stranger's profile has to open
  // the friendship first instead of a çelınc it cannot finish
  const incomingRequestId =
    (friends.data?.incoming ?? []).find((request) => request.user.id === id)?.id ?? null;
  const outgoingPending = (friends.data?.outgoing ?? []).some((request) => request.user.id === id);

  // Head-to-head: in every finished challenge we both played, whoever ranked
  // higher took that round. Works for 1v1 and for crowded çelınclar alike.
  // Tapping the card opens the history on the çelınclar we both played: these
  // rounds, plus the cancelled ones. Its chips count who won each çelınc, not
  // who ranked higher of us two, so a crowded one can sit under a different chip.
  const head: HeadToHead = { mine: 0, theirs: 0, ties: 0, total: 0 };
  for (const summary of finished.data ?? []) {
    if (summary.challenge.status !== 'finished') continue;
    const mineSide = summary.participants.find((p) => p.user.id === myId);
    const theirSide = summary.participants.find((p) => p.user.id === id);
    if (!mineSide || !theirSide || !playedTogether(summary, myId, id)) continue;
    head.total += 1;
    if (mineSide.rank < theirSide.rank) head.mine += 1;
    else if (mineSide.rank > theirSide.rank) head.theirs += 1;
    else head.ties += 1;
  }

  const rivalry = liveRivalry(live.data ?? [], myId, id);
  const liveLine = (() => {
    if (!rivalry) return null;
    const current = rivalry.summary;
    const title = current.challenge.title;
    const running = current.challenge.status === 'active';
    // only asked so far: their rank 0 is no place, so no öndesin/geridesin yet
    if (!rivalry.joined) {
      const name = profile.data?.displayName ?? 'kankan';
      return `"${title}" ${running ? 'sürüyor' : 'başlamak üzere'}, ${name} daha kabul etmedi.`;
    }
    // both of us said yes; a pending one is only waiting for its start time
    if (!running) return `"${title}" başlamak üzere, ikiniz de varsınız.`;
    const mineSide = current.participants.find((p) => p.user.id === myId);
    const theirSide = current.participants.find((p) => p.user.id === id);
    if (!mineSide || !theirSide) return `"${title}" şu an sürüyor.`;
    if (mineSide.rank < theirSide.rank) return `"${title}" sürüyor, şu an öndesin.`;
    if (mineSide.rank > theirSide.rank) return `"${title}" sürüyor, şu an geridesin.`;
    return `"${title}" sürüyor, şu an başa başsınız.`;
  })();

  // a friend only asked so far is not in a first round with me yet, and with
  // the invite out "Bir çelınc aç" would ask for a second one; one we are both
  // in that waits for its start time is not running yet either
  const headLine =
    head.total === 0
      ? rivalry?.joined
        ? rivalry.summary.challenge.status === 'active'
          ? 'Daha bitmiş bir çelıncınız yok, ilki sürüyor.'
          : 'Daha bitmiş bir çelıncınız yok, ilki başlamak üzere.'
        : rivalry
          ? 'Henüz karşı karşıya gelmediniz.'
          : 'Henüz karşı karşıya gelmediniz. Bir çelınc aç da görelim.'
      : head.mine > head.theirs
        ? `${head.mine}-${head.theirs} öndesin.`
        : head.mine < head.theirs
          ? `${head.mine}-${head.theirs} geridesin. Bu böyle kalmasın.`
          : `${head.mine}-${head.theirs} başa baş. Bir tane daha aç.`;

  const openChallenge = () => {
    router.push({ pathname: '/(app)/challenge/new', params: { friend: id } });
  };

  const failFriendAction = (err: unknown) =>
    toast({
      title: 'Olmadı',
      body: err instanceof ApiError ? err.message : undefined,
      kind: 'danger',
    });

  const sendRequest = (username: string) => {
    friendAction.mutate(
      { kind: 'request', username },
      {
        onSuccess: () =>
          toast({
            title: 'İstek gönderildi',
            body: 'Kabul edince çelınc açabilirsiniz.',
            kind: 'success',
          }),
        onError: failFriendAction,
      }
    );
  };

  const withdrawRequest = async (name: string) => {
    const ok = await confirmTr('İsteği geri çek', `${name} isteğini artık görmeyecek.`, 'Geri çek');
    if (!ok) return;
    friendAction.mutate(
      { kind: 'withdraw', userId: id },
      {
        onSuccess: () => toast({ title: 'İstek geri çekildi', kind: 'info' }),
        onError: failFriendAction,
      }
    );
  };

  const acceptRequest = (friendshipId: string, user: PublicUser) => {
    friendAction.mutate(
      { kind: 'accept', friendshipId },
      {
        // a running çelınc of mine that could take them beats "çelınc aç"
        onSuccess: (result) =>
          newKanka(user, 'invitable' in result ? result.invitable : undefined, 'Artık çelınc açabilirsin.'),
        onError: failFriendAction,
      }
    );
  };

  const removeFriend = async () => {
    const ok = await confirmTr(
      'Arkadaşlıktan çıkar',
      `${profile.data?.displayName ?? 'Bu kanka'} listenden çıkacak. Ortak çelınclar kalır ama yenisini açamazsınız.`,
      'Çıkar'
    );
    if (!ok) return;
    friendAction.mutate(
      { kind: 'remove', userId: id },
      {
        onSuccess: () => {
          toast({ title: 'Listeden çıkarıldı', kind: 'info' });
          if (router.canGoBack()) router.back();
        },
        onError: (err) =>
          toast({
            title: 'Olmadı',
            body: err instanceof ApiError ? err.message : undefined,
            kind: 'danger',
          }),
      }
    );
  };

  const block = async () => {
    const ok = await confirmTr(
      'Engelle',
      'Bu kişi sana çelınc açamaz, laf sokamaz, arkadaşlık isteği gönderemez. Emin misin?',
      'Engelle'
    );
    if (!ok) return;
    setBusy('block');
    try {
      await api.blockUser(id);
      // A block gives me a new invite code (an older server keeps the old one):
      // Paylaş must not send the retired one, and the links already out are dead.
      const fresh = await refreshMe();
      const renewed = !!fresh && !!myCode && fresh.inviteCode !== myCode;
      toast({
        title: 'Engellendi',
        body: `${renewed ? 'Davet bağlantın da yenilendi, eskisiyle kimse gelemez. ' : ''}Fikrin değişirse Ayarlar → Engellediklerin'den kaldırırsın.`,
        kind: 'info',
      });
      // Ayarlar may still hold the list from before this block
      void queryClient.invalidateQueries({ queryKey: qk.blocked });
      // the block tore the friendship down: off the list and off Sıralama
      invalidateFriendships(queryClient);
      await friends.refetch();
      if (router.canGoBack()) router.back();
    } catch (err) {
      toast({
        title: 'Engellenemedi',
        body: err instanceof ApiError ? err.message : undefined,
        kind: 'danger',
      });
    } finally {
      setBusy(null);
    }
  };

  const report = async () => {
    const text = reason.trim();
    if (text.length < 1) {
      toast({ title: 'Sebep yaz', body: 'Ne oldu, iki kelimeyle anlat.', kind: 'danger' });
      return;
    }
    setBusy('report');
    try {
      await api.reportUser(id, text);
      setReportOpen(false);
      setReason('');
      toast({ title: 'Şikayet alındı', body: 'Sunucuyu açan kankaya gitti.', kind: 'success' });
    } catch (err) {
      toast({
        title: 'Şikayet gönderilemedi',
        body: err instanceof ApiError ? err.message : undefined,
        kind: 'danger',
      });
    } finally {
      setBusy(null);
    }
  };

  const back = () => (router.canGoBack() ? router.back() : router.replace('/(app)/(tabs)'));

  // a link without an id leaves the query disabled, so the spinner would never end
  if (!id) {
    return (
      <Screen contentStyle={styles.content}>
        <EmptyState
          emoji="🫥"
          title="Profil bulunamadı"
          subtitle="Bu bağlantıda kullanıcı numarası yok. Kankalar listesinden birine dokun."
          actionLabel="Geri dön"
          onAction={back}
        />
      </Screen>
    );
  }

  if (profile.isLoading) {
    return (
      <Screen>
        <Loading label="Profil geliyor…" />
      </Screen>
    );
  }

  if (profile.isError || !profile.data) {
    const err = profile.error;
    return (
      <Screen contentStyle={styles.content}>
        <Pressable accessibilityRole="button" onPress={back} hitSlop={12}>
          <Text variant="small" color={Colors.accent} bold>
            ‹ Geri
          </Text>
        </Pressable>
        <EmptyState
          emoji="🫥"
          title="Profil açılmadı"
          subtitle={
            err instanceof ApiError
              ? err.message
              : 'Bu kişiye şu an bakamıyorum. Bağlantını kontrol et.'
          }
          actionLabel="Tekrar dene"
          onAction={() => void profile.refetch()}
        />
      </Screen>
    );
  }

  const user = profile.data;
  const badges = user.badges
    .map((key) => getBadge(key))
    .filter((badge) => !!badge)
    .map((badge) => ({ key: badge.key, ...badgeTitle(badge, level) }));

  return (
    <Screen
      scroll
      safeBottom
      onRefresh={pull.onRefresh}
      refreshing={pull.refreshing}
      contentStyle={styles.content}>
      <Pressable accessibilityRole="button" onPress={back} hitSlop={12}>
        <Text variant="small" color={Colors.accent} bold>
          ‹ Geri
        </Text>
      </Pressable>

      <View style={styles.hero}>
        <Avatar emoji={user.avatarEmoji} name={user.displayName} size={92} ring={Colors.accent} />
        <Text variant="big" center>
          {user.displayName}
        </Text>
        <Text variant="small" muted>
          @{user.username}
        </Text>
        {isFriend ? <Chip label="Kanka" icon="🫂" color={Colors.success} size="sm" /> : null}
      </View>

      <View style={styles.statsRow}>
        <Stat
          label={level === 1 ? 'Galibiyet' : 'Koydu'}
          value={user.stats.wins}
          emoji={level === 1 ? '🏆' : '🍆'}
          color={Colors.success}
          compact
        />
        <Stat
          label={level === 1 ? 'Yenilgi' : 'Yedi'}
          value={user.stats.losses}
          emoji={level === 1 ? '😵' : '🍽️'}
          color={Colors.danger}
          compact
        />
        <Stat
          label="Çelınc"
          value={user.stats.challengesPlayed}
          emoji="⚔️"
          color={Colors.yellow}
          compact
        />
      </View>

      {!isMe ? (
        <Card
          edgeColor={head.mine >= head.theirs ? Colors.success : Colors.danger}
          onPress={
            head.total > 0 ? () => router.push({ pathname: '/history', params: { with: id } }) : undefined
          }>
          <Text variant="label">Aranızdaki hesap</Text>
          <View style={styles.headRow}>
            <View style={styles.headCell}>
              <Text variant="huge" color={Colors.success}>
                {head.mine}
              </Text>
              <Text variant="micro" muted>
                SEN
              </Text>
            </View>
            <Text variant="title" faint>
              –
            </Text>
            <View style={styles.headCell}>
              <Text variant="huge" color={Colors.danger}>
                {head.theirs}
              </Text>
              <Text variant="micro" muted numberOfLines={1}>
                {user.displayName.toLocaleUpperCase('tr-TR')}
              </Text>
            </View>
            {head.ties > 0 ? (
              <View style={styles.headCell}>
                <Text variant="huge" muted>
                  {head.ties}
                </Text>
                <Text variant="micro" muted>
                  BERABERE
                </Text>
              </View>
            ) : null}
          </View>
          <Text variant="small" muted>
            {finished.isLoading ? 'Biten çelınclara bakıyorum…' : headLine}
          </Text>
          {liveLine ? (
            <Text variant="small" color={Colors.yellow} style={styles.liveLine}>
              🔥 {liveLine}
            </Text>
          ) : null}
          {head.total > 0 ? (
            <Text variant="tiny" bold color={Colors.accent} style={styles.headMore}>
              Çelınclarınıza bak ›
            </Text>
          ) : null}
        </Card>
      ) : null}

      <Card>
        <Text variant="label">Rozetler</Text>
        {badges.length === 0 ? (
          <Text variant="small" muted style={styles.badgeEmpty}>
            Henüz rozet yok. Kazandıkça gelir.
          </Text>
        ) : (
          <View style={styles.badges}>
            {badges.map((badge) => (
              <Chip key={badge.key} label={badge.name} icon={badge.emoji} color={Colors.yellow} />
            ))}
          </View>
        )}
      </Card>

      {!isMe ? (
        <View style={styles.actions}>
          {isFriend ? (
            <Button title="Çelınc aç" size="lg" icon="🔥" fullWidth onPress={openChallenge} />
          ) : incomingRequestId ? (
            <>
              <Button
                title="Kanka isteğini kabul et"
                size="lg"
                icon="🫂"
                fullWidth
                loading={friendAction.isPending}
                onPress={() => acceptRequest(incomingRequestId, user)}
              />
              <Text variant="tiny" faint center>
                Kabul edince çelınc açabilirsin.
              </Text>
            </>
          ) : outgoingPending ? (
            <>
              <Button
                title="İsteği geri çek"
                size="lg"
                variant="secondary"
                icon="↩️"
                fullWidth
                loading={friendAction.isPending}
                onPress={() => void withdrawRequest(user.displayName)}
              />
              <Text variant="tiny" faint center>
                İstek gitti, cevap bekleniyor. Kabul edince birlikte çelınc açabilirsiniz.
              </Text>
            </>
          ) : (
            <>
              <Button
                title="Kanka isteği gönder"
                size="lg"
                icon="🫂"
                fullWidth
                loading={friendAction.isPending}
                onPress={() => sendRequest(user.username)}
              />
              <Text variant="tiny" faint center>
                Çelınc açmak için önce kanka olmanız lazım.
              </Text>
            </>
          )}
          {/* Arkadaşlıktan çıkar / Engelle used to sit right on this screen,
              one thumb-slip below "Çelınc aç". They live behind a menu now. */}
          <Button
            title="Diğer seçenekler"
            variant="ghost"
            size="sm"
            icon="⋯"
            fullWidth
            loading={busy === 'block' || friendAction.isPending}
            onPress={() => setMoreOpen(true)}
          />
        </View>
      ) : (
        <Text variant="small" muted center>
          {level === 1 ? 'Bu sensin. Kendinle yarışamazsın.' : 'Bu sensin. Kendinle yarışsan da kaybedersin.'}
        </Text>
      )}

      <Sheet visible={moreOpen} onClose={() => setMoreOpen(false)} title={user.displayName} scroll={false}>
        <View style={styles.menu}>
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              setMoreOpen(false);
              void Clipboard.setStringAsync(`@${user.username}`);
              toast({ title: 'Kopyalandı', body: `@${user.username}`, kind: 'info' });
            }}
            style={({ pressed }) => [styles.menuItem, pressed && styles.menuItemOn]}>
            <Text variant="body">📋 Kullanıcı adını kopyala</Text>
          </Pressable>
          {isFriend ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                setMoreOpen(false);
                void removeFriend();
              }}
              style={({ pressed }) => [styles.menuItem, pressed && styles.menuItemOn]}>
              <Text variant="body">👋 Arkadaşlıktan çıkar</Text>
              <Text variant="tiny" muted>
                Ortak çelınclar kalır, yenisini açamazsınız.
              </Text>
            </Pressable>
          ) : null}
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              setMoreOpen(false);
              setReportOpen(true);
            }}
            style={({ pressed }) => [styles.menuItem, pressed && styles.menuItemOn]}>
            <Text variant="body">🚩 Şikayet et</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              setMoreOpen(false);
              void block();
            }}
            style={({ pressed }) => [styles.menuItem, styles.menuItemDanger, pressed && styles.menuItemOn]}>
            <Text variant="body" color={Colors.danger}>
              ⛔ Engelle
            </Text>
            <Text variant="tiny" muted>
              Sana çelınc açamaz, laf sokamaz, istek gönderemez.
            </Text>
          </Pressable>
        </View>
      </Sheet>

      <Sheet visible={reportOpen} onClose={() => setReportOpen(false)} title="Şikayet et">
        <Text variant="small" muted>
          Şaka ile hakaret arasındaki farkı biliyoruz. Ne olduğunu yaz, bakalım.
        </Text>
        <Input
          label="Sebep"
          placeholder="Ne oldu?"
          value={reason}
          onChangeText={setReason}
          multiline
          numberOfLines={4}
          maxLength={LIMITS.REPORT_REASON_MAX}
          style={styles.reportInput}
          hint={`${reason.trim().length}/${LIMITS.REPORT_REASON_MAX}`}
        />
        <Button
          title="Gönder"
          fullWidth
          loading={busy === 'report'}
          onPress={() => void report()}
        />
      </Sheet>
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: { gap: Spacing.lg, paddingVertical: Spacing.lg },
  hero: { alignItems: 'center', gap: Spacing.sm },
  statsRow: { flexDirection: 'row', gap: Spacing.sm, flexWrap: 'wrap' },
  headRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.lg,
    paddingVertical: Spacing.md,
  },
  headCell: { alignItems: 'center', gap: 2, minWidth: 64 },
  badges: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.sm, marginTop: Spacing.sm },
  badgeEmpty: { marginTop: Spacing.sm },
  actions: { gap: Spacing.md },
  liveLine: { marginTop: Spacing.sm },
  headMore: { marginTop: Spacing.sm },
  menu: { gap: Spacing.sm },
  menuItem: {
    gap: 2,
    padding: Spacing.md,
    borderRadius: Radius.md,
    borderWidth: 1,
    borderColor: Colors.border,
    backgroundColor: Colors.surface,
  },
  menuItemDanger: { borderColor: Colors.dangerDim },
  menuItemOn: { backgroundColor: Colors.surfaceHigh },
  reportInput: { minHeight: 96, textAlignVertical: 'top', borderRadius: Radius.md },
});
