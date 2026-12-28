import type { ChallengeSummary, VulgarityLevel } from '@koydum/shared';
import { TAGLINE, getChallengeType, t } from '@koydum/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { Platform, Pressable, StyleSheet, View } from 'react-native';

import { BatteryBanner } from '@/components/BatteryBanner';
import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { ChallengeCard } from '@/components/ChallengeCard';
import { needsProof, scheduleLine } from '@/components/ChallengeRules';
import { Chip } from '@/components/Chip';
import { ClockSkewCard } from '@/components/ClockSkewCard';
import { EmptyState } from '@/components/EmptyState';
import { Skeleton } from '@/components/Loading';
import { OtaReadyCard } from '@/components/OtaReadyCard';
import { PermissionBanner } from '@/components/PermissionBanner';
import { Screen } from '@/components/Screen';
import { Text } from '@/components/Text';
import { useToast } from '@/components/Toast';
import { UpdateBanner } from '@/components/UpdateBanner';
import { useChallengeAction, useChallenges, useFlushQueue, useFriends } from '@/hooks/queries';
import { useApi } from '@/hooks/useApi';
import { PULL_FLUSH_WAIT_MS, usePullRefresh, waitAtMost } from '@/hooks/usePullRefresh';
import { useTimezone } from '@/hooks/useTimezone';
import { ApiError } from '@/lib/api';
import { qk } from '@/lib/query';
import { openAppSettings } from '@/services/deviceHealth';
import { syncDeviceNow } from '@/services/deviceSyncNow';
import { savedChallengeDetails } from '@/services/savedDetails';
import {
  getStepAvailability,
  getTodaySteps,
  openHealthConnectSettingsIfPossible,
  requestStepPermission,
  type StepAvailability,
} from '@/services/steps';
import { syncStepsNow } from '@/services/stepSync';
import { useAuth, useLevel } from '@/store/auth';
import { Colors, Radius, Shadow, Spacing } from '@/theme';
import { confirmTr } from '@/utils/confirm';
import { formatNumber } from '@/utils/format';
import { pastChallenges } from '@/utils/history';
import { runningUnseen, stillJoinable } from '@/utils/joinWindow';
import { TAUNT_CTA, TAUNT_CTA_ICON, byLevel, declineQuestion, endsWithoutMe } from '@/utils/levelCopy';

const LEVEL_LABEL: Record<VulgarityLevel, string> = {
  1: 'NAZİK',
  2: 'DELİKANLI',
  3: 'AĞIR ABİ',
};

const LEVEL_COLOR: Record<VulgarityLevel, string> = {
  1: Colors.info,
  2: Colors.yellow,
  3: Colors.accent,
};

export default function HomeScreen() {
  const level = useLevel();
  const me = useAuth((s) => s.me);
  const refreshMe = useAuth((s) => s.refreshMe);
  const challenges = useChallenges();
  const friends = useFriends();
  const steps = useStepsHeader();

  // a brand-new user cannot finish the create wizard without a kanka, so the
  // first screen sends them to the invite flow instead of into a dead end
  const noFriends = friends.data ? friends.data.friends.length === 0 : false;

  const list = challenges.data ?? [];
  // Only invites a yes can still go through on: from the server's closing
  // instant on, "Kabul" only ever earned an error. The list refetches every
  // minute, so its last fetch is a fresh enough clock, and a pure one.
  const invited = list
    .filter((s) => s.me?.status === 'invited' && stillJoinable(s.challenge, challenges.dataUpdatedAt))
    .sort(byNewest);
  const active = list
    .filter((s) => s.challenge.status === 'active' && s.me?.status !== 'invited')
    .sort((a, b) => time(a.challenge.endsAt) - time(b.challenge.endsAt));
  const pending = list
    .filter((s) => s.challenge.status === 'pending' && s.me?.status !== 'invited')
    .sort((a, b) => time(a.challenge.startsAt) - time(b.challenge.startsAt));
  // the rest of them live on the history screen, behind "Hepsini gör"
  const past = pastChallenges(list);
  const finished = past.slice(0, 5);

  const nothingAtAll =
    !challenges.isPending && !challenges.isError && list.length === 0;

  // A cold start with the PC asleep: no list, but the phone still has the
  // check-in çelınclar it kept for that morning (services/savedDetails), and
  // their "Geldim" must not wait for the server. Home's own query, never put
  // in the list's cache: history and the rest read that one, and would take
  // these few for the whole list. Only while there is no list at all.
  const listMissing = challenges.isError && !challenges.data;
  const offlineCopies = useQuery({
    queryKey: qk.savedDetails(me?.id ?? ''),
    queryFn: () => savedChallengeDetails(),
    enabled: listMissing,
  });
  const kept = listMissing ? (offlineCopies.data ?? []) : [];

  const openChallenge = (id: string) => {
    router.push({ pathname: '/challenge/[id]', params: { id } });
  };

  const flush = useFlushQueue();
  // a parked entry goes first, so the cards it moves are read after it landed;
  // a photo still going up after a few seconds lands on its own (useFlushQueue)
  const pull = usePullRefresh(async () => {
    await waitAtMost(flush.mutateAsync(), PULL_FLUSH_WAIT_MS);
    await Promise.all([challenges.refetch(), steps.reload(), refreshMe()]);
  });

  return (
    <View style={styles.root}>
      <Screen
        glow
        onRefresh={pull.onRefresh}
        refreshing={pull.refreshing}
        bottomInset={Spacing.xxxl + Spacing.xxl}>
        <View style={styles.headerRow}>
          <View style={styles.brand}>
            <Text variant="big" color={Colors.accent} style={styles.wordmark}>
              KOYDUM
            </Text>
            <Text variant="tiny" faint numberOfLines={2}>
              {level === 1 ? TAGLINE.level1 : level === 3 ? TAGLINE.level3 : TAGLINE.level2}
            </Text>
          </View>
          <Chip
            label={LEVEL_LABEL[level]}
            color={LEVEL_COLOR[level]}
            size="sm"
            onPress={() => router.push('/settings')}
          />
        </View>

        <UpdateBanner />
        <OtaReadyCard />
        <PermissionBanner />
        <BatteryBanner />
        <ClockSkewCard style={styles.banner} />

        <StepsHeader state={steps} />

        {challenges.isPending ? (
          <View style={styles.section}>
            <SectionHeader title="Yükleniyor" />
            <Skeleton height={140} style={styles.skeleton} />
            <Skeleton height={140} style={styles.skeleton} />
          </View>
        ) : null}

        {challenges.isError ? (
          <Card style={styles.errorCard} edgeColor={Colors.danger}>
            <Text variant="lead">Liste gelmedi</Text>
            <Text variant="small" muted style={styles.errorBody}>
              {challenges.error instanceof ApiError
                ? challenges.error.message
                : 'Çelınclar yüklenemedi.'}
            </Text>
            <Button
              title="Tekrar dene"
              variant="secondary"
              size="sm"
              style={styles.errorAction}
              onPress={() => void challenges.refetch()}
            />
          </Card>
        ) : null}

        {kept.length > 0 ? (
          <View style={styles.section}>
            <SectionHeader title="Son bilinen hali" count={kept.length} emoji="📴" />
            <Text variant="small" muted>
              Sadece telefonda saklı check-in çelıncların, son gördüğün haliyle; gerisi sunucuya ulaşınca gelir.
              Açıp Geldim’e basarsan sıraya alınır, bağlantı gelince gider.
            </Text>
            {kept.map((detail) => (
              <ChallengeCard
                key={detail.challenge.id}
                summary={detail}
                level={level}
                meId={me?.id}
                onPress={() => openChallenge(detail.challenge.id)}
              />
            ))}
          </View>
        ) : null}

        {invited.length > 0 ? (
          <View style={styles.section}>
            <SectionHeader title="Davetler" count={invited.length} emoji="✉️" />
            {invited.map((summary) => (
              <InviteCard
                key={summary.challenge.id}
                summary={summary}
                level={level}
                onOpen={() => openChallenge(summary.challenge.id)}
              />
            ))}
          </View>
        ) : null}

        {active.length > 0 ? (
          <View style={styles.section}>
            <SectionHeader title="Devam eden" count={active.length} emoji="🔥" />
            {active.map((summary) => (
              <ChallengeCard
                key={summary.challenge.id}
                summary={summary}
                level={level}
                meId={me?.id}
                onPress={() => openChallenge(summary.challenge.id)}
              />
            ))}
          </View>
        ) : null}

        {pending.length > 0 ? (
          <View style={styles.section}>
            <SectionHeader title="Başlamadı" count={pending.length} emoji="🚦" />
            {pending.map((summary) => (
              <ChallengeCard
                key={summary.challenge.id}
                summary={summary}
                level={level}
                meId={me?.id}
                onPress={() => openChallenge(summary.challenge.id)}
              />
            ))}
          </View>
        ) : null}

        {finished.length > 0 ? (
          <View style={styles.section}>
            <SectionHeader title="Bitenler" count={past.length} emoji="🏁" />
            {finished.map((summary) => {
              const won =
                !summary.challenge.isTie &&
                !!summary.me &&
                summary.challenge.winnerId === summary.me.user.id;
              return (
                <View key={summary.challenge.id} style={styles.finishedItem}>
                  <ChallengeCard
                    summary={summary}
                    level={level}
                    meId={me?.id}
                    onPress={() => openChallenge(summary.challenge.id)}
                  />
                  {won ? (
                    <Button
                      title={TAUNT_CTA[level]}
                      icon={TAUNT_CTA_ICON[level]}
                      size="md"
                      fullWidth
                      onPress={() =>
                        router.push({
                          pathname: '/challenge/[id]/results',
                          params: { id: summary.challenge.id },
                        })
                      }
                    />
                  ) : null}
                </View>
              );
            })}
            {past.length > finished.length ? (
              <Button
                title={`Hepsini gör (${past.length})`}
                variant="ghost"
                size="sm"
                icon="🗂️"
                style={styles.seeAll}
                onPress={() => router.push('/history')}
              />
            ) : null}
          </View>
        ) : null}

        {nothingAtAll ? (
          <View style={styles.emptyWrap}>
            <EmptyState
              emoji={noFriends ? '🫂' : '🫥'}
              title={t('home_empty', level)}
              subtitle={
                noFriends
                  ? byLevel(
                      level,
                      'Çelınc açmak için en az bir arkadaş lazım. Önce birini davet et.',
                      'Önce bir kanka ekle. Tek başına zaten birincisin.',
                      'Kurban lazım 🍆 Önce bir kanka bul.'
                    )
                  : 'Bir çelınc aç, kankalarını davet et. Skoru uygulama tutuyor.'
              }
              actionLabel={
                noFriends ? t('invite_friends_cta', level) : t('create_challenge_cta', level)
              }
              onAction={() =>
                router.push(noFriends ? '/(app)/(tabs)/friends' : '/challenge/new')
              }
            />
            {noFriends ? (
              <Button
                title={t('create_challenge_cta', level)}
                variant="ghost"
                size="md"
                onPress={() => router.push('/challenge/new')}
              />
            ) : null}
          </View>
        ) : null}
      </Screen>

      <Button
        title={noFriends ? t('invite_friends_cta', level) : t('create_challenge_cta', level)}
        icon={noFriends ? '🫂' : level === 1 ? undefined : '🍆'}
        size="lg"
        style={styles.fab}
        onPress={() => router.push(noFriends ? '/(app)/(tabs)/friends' : '/challenge/new')}
      />
    </View>
  );
}

/* --------------------------------------------------------------- header */

interface StepsState {
  loading: boolean;
  availability: StepAvailability | null;
  today: number | null;
  syncing: boolean;
  reload: () => Promise<void>;
  sync: () => Promise<void>;
  grant: () => Promise<void>;
}

/** Today's steps + the "Senkronla" action, with a reason when the device cannot count. */
function useStepsHeader(): StepsState {
  const api = useApi();
  const toast = useToast();
  const qc = useQueryClient();
  const refreshMe = useAuth((s) => s.refreshMe);

  const [loading, setLoading] = useState(true);
  const [availability, setAvailability] = useState<StepAvailability | null>(null);
  const [today, setToday] = useState<number | null>(null);
  const [syncing, setSyncing] = useState(false);

  const reload = async () => {
    setLoading(true);
    try {
      const next = await getStepAvailability();
      setAvailability(next);
      setToday(next.available ? await getTodaySteps() : null);
    } catch {
      setAvailability({ available: false, reason: 'error' });
      setToday(null);
    } finally {
      setLoading(false);
    }
  };

  // Read on mount. The work is inlined rather than delegated to `reload()` so
  // no state is set synchronously inside the effect, and so a screen that
  // unmounts mid-read does not set state afterwards.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const next = await getStepAvailability();
        if (cancelled) return;
        setAvailability(next);
        const steps = next.available ? await getTodaySteps() : null;
        if (cancelled) return;
        setToday(steps);
      } catch {
        if (cancelled) return;
        setAvailability({ available: false, reason: 'error' });
        setToday(null);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const sync = async () => {
    setSyncing(true);
    try {
      const result = await syncStepsNow({ client: api, queryClient: qc, refreshMe });
      if (result.days === 0) {
        toast({
          title: 'Adım yok',
          body: 'Telefonda bugüne ait adım görünmüyor. Biraz yürü, tekrar dene.',
          kind: 'info',
        });
        return;
      }
      await reload();
      toast({
        title: 'Adımlar gitti',
        body: `${formatNumber(result.updated)} gün güncellendi.`,
        kind: 'success',
      });
    } catch (error) {
      toast({
        title: 'Senkron olmadı',
        body: error instanceof ApiError ? error.message : 'Adımlar gönderilemedi.',
        kind: 'danger',
      });
    } finally {
      setSyncing(false);
    }
  };

  const grant = async () => {
    const current = availability;
    if (current && !current.available && current.reason === 'health-connect-missing') {
      const opened = await openHealthConnectSettingsIfPossible();
      if (!opened) {
        toast({
          title: 'Health Connect açılmadı',
          body: 'Health Connect uygulamasını kurup adım iznini elle ver.',
          kind: 'info',
        });
      }
      await reload();
      return;
    }
    const granted = await requestStepPermission();
    if (!granted) {
      // after the second no Android does not show the dialog again, so this
      // button alone would do nothing; the toast is the way to the switch
      toast({
        title: 'Adım izni verilmedi',
        body: 'Dokun, ayarları açayım: Fiziksel aktivite iznini aç.',
        kind: 'danger',
        durationMs: 8000,
        onPress: () => void openAppSettings(),
      });
    }
    await reload();
  };

  return { loading, availability, today, syncing, reload, sync, grant };
}

function StepsHeader({ state }: { state: StepsState }) {
  const { availability, today, loading, syncing } = state;
  const available = availability?.available === true;
  const approximate = availability?.available === true && availability.approximate;

  return (
    <Card style={styles.stepsCard} edgeColor={available ? Colors.success : Colors.border}>
      <View style={styles.stepsRow}>
        <View style={styles.stepsBody}>
          <Text variant="label">Bugün</Text>
          {loading ? (
            <Skeleton height={34} width={140} style={styles.stepsSkeleton} />
          ) : available ? (
            <View style={styles.stepsValueRow}>
              <Text variant="huge" numberOfLines={1} adjustsFontSizeToFit>
                {formatNumber(today ?? 0)}
              </Text>
              <Text variant="small" muted style={styles.stepsUnit}>
                adım
              </Text>
            </View>
          ) : (
            <Text variant="small" muted style={styles.stepsReason}>
              {reasonText(availability)}
            </Text>
          )}
        </View>
        {available ? (
          <Button
            title="Senkronla"
            icon="🔄"
            variant="secondary"
            size="sm"
            loading={syncing}
            onPress={() => void state.sync()}
          />
        ) : canFix(availability) ? (
          <Button
            title={
              availability && !availability.available && availability.reason === 'health-connect-missing'
                ? 'Health Connect'
                : 'İZİN VER'
            }
            variant="secondary"
            size="sm"
            onPress={() => void state.grant()}
          />
        ) : null}
      </View>
      {approximate ? (
        <Text variant="tiny" faint style={styles.stepsNote}>
          Yaklaşık (uygulama açıkken sayılıyor)
        </Text>
      ) : null}
    </Card>
  );
}

function canFix(availability: StepAvailability | null): boolean {
  if (!availability || availability.available) return false;
  if (Platform.OS === 'web') return false;
  return availability.reason === 'denied' || availability.reason === 'health-connect-missing';
}

function reasonText(availability: StepAvailability | null): string {
  if (!availability || availability.available) return '';
  switch (availability.reason) {
    case 'web':
      return 'Adımlar telefondan sayılıyor. Tarayıcıda sayaç yok.';
    case 'no-sensor':
      return 'Bu telefonda adım sensörü yok. Adımı elle girebilirsin.';
    case 'denied':
      return 'Adım izni verilmedi. İzni açarsan sayaç çalışır.';
    case 'health-connect-missing':
      return 'Health Connect kurulu değil. Kurup izin verirsen adımlar otomatik gelir.';
    default:
      return availability.detail ?? 'Adımlar okunamadı.';
  }
}

/* -------------------------------------------------------------- pieces */

function SectionHeader({ title, count, emoji }: { title: string; count?: number; emoji?: string }) {
  return (
    <View style={styles.sectionHeader}>
      <Text variant="label">
        {emoji ? `${emoji} ` : ''}
        {title}
      </Text>
      {typeof count === 'number' ? (
        <Text variant="micro" faint>
          {count}
        </Text>
      ) : null}
    </View>
  );
}

function InviteCard({
  summary,
  level,
  onOpen,
}: {
  summary: ChallengeSummary;
  level: VulgarityLevel;
  onOpen: () => void;
}) {
  const action = useChallengeAction(summary.challenge.id);
  const toast = useToast();
  const api = useApi();
  const queryClient = useQueryClient();
  const refreshMe = useAuth((s) => s.refreshMe);
  const tz = useTimezone();
  const type = getChallengeType(summary.challenge.typeKey);
  // any player may call a kanka in; an older server names nobody, and then it was the creator
  const inviterId = summary.me?.invitedBy ?? summary.challenge.creatorId;
  const inviter = summary.participants.find((p) => p.user.id === inviterId)?.user;
  const accepted = summary.participants.filter((p) => p.status === 'accepted').length;
  // Read on mount, and again when the start passes on screen, instead of in
  // render: `Date.now()` in render is impure for the React Compiler.
  const [checkedAt, setCheckedAt] = useState(() => Date.now());
  // Past its start with two yeses it is started whatever I answer: the server
  // flips it on its next pass, and a list read before that (the PC asleep, no
  // signal, the minute until the poll) still says pending.
  const started = summary.challenge.status !== 'pending' || runningUnseen(summary.challenge, accepted, checkedAt);
  const startsAtMs = Date.parse(summary.challenge.startsAt);
  const startsOnScreen = summary.challenge.status === 'pending' && accepted >= 2 && startsAtMs > checkedAt;
  useEffect(() => {
    if (!startsOnScreen) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const wait = () => {
      const left = startsAtMs - Date.now();
      // a day at a time: setTimeout overflows past 24.8 days
      if (left > 0) timer = setTimeout(wait, Math.min(left, 86_400_000));
      else setCheckedAt(Date.now());
    };
    wait();
    return () => clearTimeout(timer);
  }, [startsOnScreen, startsAtMs]);
  // How long, whether a typed number wants a photo, and what is at stake: what
  // friends used to say yes to blind and then bail over. The full rules are one
  // tap away, on the çelınc screen above "Varım".
  const schedule = [scheduleLine(summary.challenge, tz, summary.myDays), needsProof(summary.challenge) ? '📸 Kanıt lazım' : '']
    .filter(Boolean)
    .join(' · ');
  const stakes = [
    summary.challenge.rewardText ? `🎁 ${summary.challenge.rewardText}` : '',
    summary.challenge.penaltyText ? `💀 ${summary.challenge.penaltyText}` : '',
  ]
    .filter(Boolean)
    .join(' · ');

  const run = async (kind: 'accept' | 'decline') => {
    if (kind === 'decline') {
      const question = declineQuestion(level, endsWithoutMe(summary.participants, summary.me?.user.id ?? null));
      if (!(await confirmTr(question.title, question.body, 'Reddet'))) return;
    }
    action.mutate(kind, {
      onSuccess: () => {
        // the days the phone never sent yet, so the çelınc does not open at 0
        if (kind === 'accept') void syncDeviceNow(type?.deviceMetric, { client: api, queryClient, refreshMe });
        toast({
          title: kind === 'accept' ? 'Kabul ettin' : 'Reddettin',
          body:
            kind === 'accept'
              ? byLevel(
                  level,
                  'Çelınc listene eklendi. Kolay gelsin.',
                  'Çelınc listende. Artık kaçış yok.',
                  'Çelınc listende. Kaçarsan görürüz lan 🍆'
                )
              : 'Bu sefer pas geçtin.',
          kind: kind === 'accept' ? 'success' : 'info',
        });
      },
      onError: (error) => {
        toast({
          title: 'Olmadı',
          body: error instanceof ApiError ? error.message : 'Bir şeyler ters gitti.',
          kind: 'danger',
        });
      },
    });
  };

  return (
    <Card edgeColor={Colors.yellow}>
      {/* The text opens the çelınc and the buttons under it answer the invite:
          a pressable card around them all was one element to VoiceOver, which
          read "Kabul" and "Reddet" out but could never press either. */}
      <Pressable
        accessibilityRole="button"
        accessibilityHint="Çelıncı açar"
        onPress={onOpen}
        style={({ pressed }) => (pressed ? styles.invitePressed : undefined)}>
        <View style={styles.inviteHeader}>
          <Text style={styles.inviteEmoji}>{type?.emoji ?? '🎯'}</Text>
          <View style={styles.inviteBody}>
            {/* the card a "Kabul" or a "Reddet" is decided on: one line cut a 30-letter title */}
            <Text variant="lead" numberOfLines={2}>
              {summary.challenge.title || type?.nameTr || 'Çelınc'}
            </Text>
            <Text variant="tiny" muted numberOfLines={1}>
              {inviter ? `${inviter.displayName} davet etti` : 'Bir kanka davet etti'}
            </Text>
            {schedule ? (
              <Text variant="tiny" muted numberOfLines={2}>
                {schedule}
              </Text>
            ) : null}
            {stakes ? (
              <Text variant="tiny" muted numberOfLines={2}>
                {stakes}
              </Text>
            ) : null}
          </View>
        </View>

        <Text variant="small" muted style={styles.inviteHint}>
          {/* "Kabul edersen başlar" is only true before the start: a friend
              called into a çelınc that has run for days must know they join a
              race under way, not open one */}
          {!started
            ? t('challenge_pending_you', level)
            : byLevel(
                level,
                'Bu çelınc başladı bile. Kabul edersen hemen sıralamaya girersin.',
                'Çelınc başladı bile, atla da sıralamaya gir.',
                'Çelınc başladı bile lan. Gir, arkadan yetiş 🍆'
              )}
        </Text>
      </Pressable>

      <View style={styles.inviteActions}>
        <Button
          title="Kabul"
          icon="✅"
          size="sm"
          variant="success"
          style={styles.inviteButton}
          loading={action.isPending && action.variables === 'accept'}
          disabled={action.isPending}
          onPress={() => void run('accept')}
        />
        <Button
          title="Reddet"
          icon="🚫"
          size="sm"
          variant="ghost"
          style={styles.inviteButton}
          loading={action.isPending && action.variables === 'decline'}
          disabled={action.isPending}
          onPress={() => void run('decline')}
        />
      </View>
    </Card>
  );
}

function time(iso: string | null): number {
  if (!iso) return 0;
  const ms = new Date(iso).getTime();
  return Number.isFinite(ms) ? ms : 0;
}

function byNewest(a: ChallengeSummary, b: ChallengeSummary): number {
  return time(b.challenge.createdAt) - time(a.challenge.createdAt);
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: Colors.bg },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: Spacing.md,
    paddingTop: Spacing.md,
    marginBottom: Spacing.lg,
  },
  brand: { flex: 1, gap: 2 },
  wordmark: { letterSpacing: -1.5 },
  banner: { marginBottom: Spacing.md },
  stepsCard: { marginBottom: Spacing.xl },
  stepsRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.md },
  stepsBody: { flex: 1, gap: 2 },
  stepsValueRow: { flexDirection: 'row', alignItems: 'baseline', gap: Spacing.sm },
  stepsUnit: {},
  stepsReason: { paddingRight: Spacing.sm },
  stepsSkeleton: { marginTop: Spacing.xs },
  stepsNote: { marginTop: Spacing.sm },
  section: { gap: Spacing.md, marginBottom: Spacing.xl },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.sm,
  },
  finishedItem: { gap: Spacing.sm },
  seeAll: { alignSelf: 'center' },
  emptyWrap: { alignItems: 'center', gap: Spacing.md },
  skeleton: { borderRadius: Radius.lg },
  errorCard: { marginBottom: Spacing.xl },
  errorBody: { marginTop: Spacing.xs },
  errorAction: { marginTop: Spacing.md, alignSelf: 'flex-start' },
  invitePressed: { opacity: 0.85 },
  inviteHeader: { flexDirection: 'row', alignItems: 'center', gap: Spacing.md },
  inviteEmoji: { fontSize: 28 },
  inviteBody: { flex: 1, gap: 2 },
  inviteHint: { marginTop: Spacing.md },
  inviteActions: { flexDirection: 'row', gap: Spacing.sm, marginTop: Spacing.lg },
  inviteButton: { flex: 1 },
  fab: {
    position: 'absolute',
    right: Spacing.lg,
    bottom: Spacing.xl,
    paddingHorizontal: Spacing.xl,
    ...Shadow.glowAccent,
  },
});
