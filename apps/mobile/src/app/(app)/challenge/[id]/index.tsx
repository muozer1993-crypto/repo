import type {
  Challenge,
  ChallengeDetail,
  ChallengeType,
  DeviceMetric,
  Dispute,
  DisputeStatus,
  Entry,
  EntrySource,
  FeedItem,
  ParticipantView,
  TauntVars,
  VulgarityLevel,
} from '@koydum/shared';
import {
  LIMITS,
  addDays,
  diffDayKeys,
  formatScore,
  getChallengeType,
  renderTaunt,
  scoreLabel,
  t,
  tauntsAtLevel,
} from '@koydum/shared';
import { Image } from 'expo-image';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useState, type ReactNode } from 'react';
import { AppState, Platform, Pressable, StyleSheet, View } from 'react-native';

import { Avatar } from '@/components/Avatar';
import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { ChallengeRules } from '@/components/ChallengeRules';
import { Chip } from '@/components/Chip';
import { Countdown, formatRemaining } from '@/components/Countdown';
import { EmptyState } from '@/components/EmptyState';
import { FriendRow } from '@/components/FriendRow';
import { Input } from '@/components/Input';
import { Loading, Skeleton } from '@/components/Loading';
import { Screen } from '@/components/Screen';
import { Sheet } from '@/components/Sheet';
import { Standings } from '@/components/Standings';
import { Text } from '@/components/Text';
import { useToast } from '@/components/Toast';
import {
  feedRows,
  useAddEntry,
  useAddEntryProof,
  useChallenge,
  useChallengeAction,
  useChallengeFeed,
  useDeleteEntry,
  useDispute,
  useFlushQueue,
  useFriends,
  useInviteToChallenge,
  usePoke,
  useWithdrawDispute,
} from '@/hooks/queries';
import { useApi } from '@/hooks/useApi';
import { useProofPhoto } from '@/hooks/useProofPhoto';
import { PULL_FLUSH_WAIT_MS, usePullRefresh, waitAtMost } from '@/hooks/usePullRefresh';
import { useQueryClient } from '@tanstack/react-query';
import { ApiError } from '@/lib/api';
import { useChallengeTimezone } from '@/hooks/useTimezone';
import { openAppSettings } from '@/services/deviceHealth';
import { syncDeviceNow } from '@/services/deviceSyncNow';
import { pendingForChallenge } from '@/services/offlineQueue';
import { recordingSince } from '@/services/recordingSteps';
import { skipTodayCheckinReminder } from '@/services/reminders';
import {
  USAGE_ACCESS_RESTRICTED_HINT,
  getScreenTimeAvailability,
  getTodayScreenMinutes,
  requestScreenTimePermission,
  usageAccessMayBeRestricted,
  type ScreenTimeAvailability,
} from '@/services/screenTime';
import { syncScreenTimeNow } from '@/services/screenTimeSync';
import { getStepAvailability, getTodaySteps, type StepAvailability } from '@/services/steps';
import { syncStepsNow } from '@/services/stepSync';
import { useAuth, useLevel } from '@/store/auth';
import { Colors, Radius, Spacing } from '@/theme';
import { announce } from '@/utils/a11y';
import { byLevel, declineQuestion, endsWithoutMe } from '@/utils/levelCopy';
import { confirmTr } from '@/utils/confirm';
import { clampToMyDays, cutShortOn, safeDayKeysBetween, safeTodayKey, zoneCityTr } from '@/utils/datetime';
import { errorText } from '@/utils/errors';
import {
  dropFloatNoise,
  formatDayKeyAttributive,
  formatDayKeyFriendly,
  formatMinutes,
  formatNumber,
  formatTime,
  relativeTime,
} from '@/utils/format';
import { uuidV4 } from '@/utils/ids';
import { runningUnseen, stillJoinable } from '@/utils/joinWindow';
import { goToTab } from '@/utils/navigation';
import { dativeTr, upperTr } from '@/utils/turkish';
import { resolveServerUrl } from '@/utils/url';

/* ------------------------------------------------------------------ utils */

const SOURCE_ICON: Record<EntrySource, string> = {
  pedometer: '👟',
  health_connect: '❤️',
  manual: '✍️',
  focus: '🎯',
  checkin: '⏰',
  usage_stats: '📱',
};

const SOURCE_LABEL: Record<EntrySource, string> = {
  pedometer: 'sayaç',
  health_connect: 'Health Connect',
  manual: 'beyan',
  focus: 'odak seansı',
  checkin: 'check-in',
  usage_stats: 'telefon okudu',
};

/** Rows the phone writes itself (the server's `fanOutDeviceDays`). */
const PHONE_SOURCES: ReadonlySet<EntrySource> = new Set(['pedometer', 'health_connect', 'usage_stats']);

/**
 * The time a feed row shows. A phone writes one row a day, at its first sync
 * after midnight, and rewrites it as the day goes on, so its `createdAt` put
 * Veli's live 12.430 at "14 saat önce"; `updatedAt` is when that number came.
 * A typed row keeps the moment it was typed: an itiraz's turns move its
 * `updatedAt` too. Older servers send no `updatedAt`.
 */
function feedTime(item: FeedItem): string {
  return PHONE_SOURCES.has(item.source) ? (item.updatedAt ?? item.createdAt) : item.createdAt;
}

const STATUS_META: Record<string, { label: string; color: string }> = {
  pending: { label: 'BEKLİYOR', color: Colors.info },
  active: { label: 'AKTİF', color: Colors.success },
  finished: { label: 'BİTTİ', color: Colors.textMuted },
  cancelled: { label: 'İPTAL', color: Colors.danger },
};

/** +1 / +5 / +10, scaled down for small caps and up for very generous ones. */
function quickAdds(maxPerEntry: number): number[] {
  const cap = Math.max(1, Math.floor(maxPerEntry));
  const presets = cap >= 400 ? [10, 25, 50] : cap >= 100 ? [5, 10, 25] : [1, 5, 10];
  return presets.filter((value) => value <= cap);
}

function nowIso(): string {
  return new Date().toISOString();
}

/**
 * What the server is still waiting for once the time is up (`settling`). An
 * itiraz inside its answer window holds the result longer than any phone.
 * A phone-counted çelınc finishes early only when every phone has reported and
 * no number moved after the end, so the hour is what to promise, and the half
 * hour a phone that moves a number late in it adds (`LATE_PHONE_MOVE_ITIRAZ_MS`):
 * "en geç bir saat" read at 00:05 was broken by a raise at 00:59. A typed one
 * is held only by a number typed in its last hour (`itirazHour`: the server
 * keeps itirazlar open past the end); without one it is a pass away.
 */
function settlingNote(type: ChallengeType | undefined, awaitingProof: boolean, itirazHour: boolean): string {
  if (awaitingProof) {
    return 'Bir girişe itiraz var, sahibinin fotoğraf eklemesi bekleniyor. Kanıt gelince ya da süresi dolunca kazanan belli olur.';
  }
  switch (type?.deviceMetric) {
    case 'steps':
      return 'Telefonların saydığı son adımlar toplanıyor, gelen sayılara itiraz da edilebilir. Kazanan bir saat içinde belli olur, son anda bir sayı değişirse yarım saat daha sürer.';
    case 'screen_time':
      return 'Telefonların ölçtüğü son ekran süreleri toplanıyor, gelen sayılara itiraz da edilebilir. Kazanan bir saat içinde belli olur, son anda bir sayı değişirse yarım saat daha sürer.';
    default:
      return itirazHour
        ? 'Son saatte yapılan girişler var, kankalar bakıp itiraz edebilsin diye sonuç bekliyor. En geç bir saat içinde kazanan belli olur.'
        : 'Son hesap yapılıyor, bir dakikaya kalmaz.';
  }
}

/**
 * What a `pending` çelınc past its start does while it waits for a second yes.
 * The clock does not stop: the end never moves (`activateDueChallenges` only
 * flips the status), and the phones' steps go in from the start and all count.
 * Typed numbers wait, and so does screen time, whose average only counts from
 * the day before the second yes (`lateJoinFloor`).
 */
function waitingNote(type: ChallengeType | undefined): string {
  return type?.deviceMetric === 'steps'
    ? 'Telefonların saydığı adımlar şimdiden yazılıyor.'
    : 'Başlayana kadar giriş yapılamaz.';
}

/* ----------------------------------------------------------------- screen */

export default function ChallengeDetailScreen() {
  // `invite`: a new kanka to call in (the "Kanka oldunuz" toast and notification)
  const params = useLocalSearchParams<{ id: string; invite?: string }>();
  const id = typeof params.id === 'string' ? params.id : '';
  const invite = typeof params.invite === 'string' && params.invite ? params.invite : undefined;
  const level = useLevel();
  const me = useAuth((s) => s.me);
  const meId = me?.id ?? null;
  const serverUrl = useAuth((s) => s.serverUrl);

  const query = useChallenge(id);
  const flush = useFlushQueue();
  // a parked entry goes first, so the pull shows it counted rather than "sırada";
  // not for long: a photo still going up redraws this screen when it lands
  const pull = usePullRefresh(async () => {
    await waitAtMost(flush.mutateAsync(), PULL_FLUSH_WAIT_MS);
    await query.refetch();
  });
  const detail = query.data;
  // today, the window and the check-in poke in the zone the server judges this çelınc by
  const tz = useChallengeTimezone(detail);
  const type = detail ? getChallengeType(detail.challenge.typeKey) : undefined;

  const api = useApi();
  const queryClient = useQueryClient();
  const refreshMe = useAuth((s) => s.refreshMe);

  const [proofUrl, setProofUrl] = useState<string | null>(null);
  // Read on mount (and again when the end countdown runs out) instead of during
  // render: `Date.now()` in render is impure for the React Compiler. The query
  // refetches every 45 s, so a start time that passes while the screen is open
  // is still picked up.
  const [renderedAt, setRenderedAt] = useState(() => Date.now());

  /**
   * Past its end, a çelınc the phones count stays `active` for up to an hour on
   * the server while it waits for the last evening's sync (any çelınc does
   * when a number was typed in its last hour, so friends can question it), and
   * typed entries are refused from the end on. The screen says "sonuç birazdan"
   * instead of a countdown stuck at zero and offers no entry buttons.
   */
  const endsAtMs = detail ? Date.parse(detail.challenge.endsAt) : Number.NaN;
  const settling = detail?.challenge.status === 'active' && Number.isFinite(endsAtMs) && endsAtMs <= renderedAt;
  const settlingMetric = settling && detail?.me?.status === 'accepted' ? type?.deviceMetric : undefined;

  // The background sync may be 15+ minutes away; somebody looking at the result
  // is the moment to send this phone's last count, so it is not the one missing.
  useEffect(() => {
    if (!settlingMetric) return;
    const sync = settlingMetric === 'steps' ? syncStepsNow : syncScreenTimeNow;
    sync({ client: api, queryClient, refreshMe }).catch(() => {
      // best effort: the app sends it again on the next foreground or background run
    });
  }, [settlingMetric, api, queryClient, refreshMe]);

  const back = () => (router.canGoBack() ? router.back() : router.replace('/(app)/(tabs)'));

  // a link without an id leaves the query disabled, which would otherwise
  // render the skeleton below forever
  if (!id) {
    return (
      <Screen scroll contentStyle={styles.content}>
        <Header onBack={back} title="Çelınc" />
        <EmptyState
          emoji="🫥"
          title="Çelınc bulunamadı"
          subtitle="Bu bağlantıda çelınc numarası yok. Listeden birine dokun."
          actionLabel="Listeye dön"
          onAction={back}
        />
      </Screen>
    );
  }

  if (query.isPending) {
    return (
      <Screen scroll contentStyle={styles.content}>
        <Header onBack={back} title="Çelınc" />
        <Skeleton height={150} style={styles.block} />
        <Skeleton height={190} style={styles.block} />
        <Skeleton height={120} style={styles.block} />
      </Screen>
    );
  }

  // A failed background refetch keeps the last detail (TanStack sets `isError`
  // but leaves `data`): the 45 s poll failing in a tunnel used to swap the whole
  // screen for "Çelınc gelmedi". Only a çelınc never loaded, or one the server
  // now says is gone, gets this screen.
  const err = query.error;
  const missing = err instanceof ApiError && err.status === 404;
  if (!detail || missing) {
    return (
      <Screen scroll contentStyle={styles.content}>
        <Header onBack={back} title="Çelınc" />
        <EmptyState
          emoji={missing ? '🫥' : '📡'}
          title={missing ? 'Bu çelınc sende yok' : 'Çelınc gelmedi'}
          subtitle={
            missing
              ? 'Ya silindi ya da bu çelıncın içinde değilsin.'
              : errorText(err, 'Sunucuya ulaşamadım.')
          }
          actionLabel={missing ? 'Listeye dön' : 'Tekrar dene'}
          onAction={() => (missing ? back() : void query.refetch())}
        />
      </Screen>
    );
  }

  const { challenge, participants } = detail;
  const mine = detail.me;
  const status = STATUS_META[challenge.status] ?? STATUS_META.pending;
  const accepted = participants.filter((p) => p.status === 'accepted');
  // the days the server scores me on: not a sliver another zone's end cut short
  const dayKeys = clampToMyDays(safeDayKeysBetween(challenge.startsAt, challenge.endsAt, tz), detail.myDays);
  const today = safeTodayKey(tz);
  const yesterday = addDays(today, -1);
  const isPlayer = mine?.status === 'accepted';
  // rank 1 is shared on equal scores (0-0 included), so "öndesin" needs the
  // second check — the same rule the list card applies
  const topShared =
    !!mine &&
    accepted.some((p) => p.user.id !== mine.user.id && p.score === mine.score && p.rank === mine.rank);
  const tied = (mine?.rank ?? 0) === 1 && topShared;
  const leading = (mine?.rank ?? 0) === 1 && !topShared;
  /**
   * Who the reader may talk to right now. The server decides — it is the only
   * side that knows the standings AND the cooldowns — and an older server that
   * does not send the field yet simply offers nobody.
   */
  const pokeTargets = detail.pokeTargets ?? [];
  const coolingIds = new Set(pokeTargets.filter((row) => row.done).map((row) => row.toUserId));
  const targets = accepted.filter((p) => pokeTargets.some((row) => row.toUserId === p.user.id));
  /**
   * A pending çelınc whose start time has passed is not starting: the server
   * only activates it once at least two people have accepted, and otherwise
   * cancels it at the end date. Saying "Başlıyor" for days would be a lie.
   */
  // `renderedAt` is captured once per mount rather than read during render:
  // the React Compiler treats `Date.now()` in render as impure, and a start
  // time that passes while the screen is open moves it when the countdown
  // runs out.
  const startsAtMs = Date.parse(challenge.startsAt);
  const startPassed = Number.isFinite(startsAtMs) ? startsAtMs <= renderedAt : false;
  const waitingForAccepts = challenge.status === 'pending' && startPassed && accepted.length < 2;
  /**
   * With two yeses it is started: the server flips it on its next pass, or on
   * the first entry that reaches it (`activateDueChallenges`). Still `pending`
   * here is a detail from before that, the last one the phone has while the
   * owner's PC sleeps or there is no signal. The morning check-in is pressed
   * right then, so it takes entries like a running one and parks them.
   */
  const startedUnseen = challenge.status === 'pending' && startPassed && accepted.length >= 2;
  /**
   * Whether what is drawn is the server's latest word: not when its last fetch
   * failed, or while it is still the copy kept on the phone (`updatedAt: 0`,
   * hooks/queries). Only then is it the server or the signal that keeps a
   * started çelınc "pending" here; a fresh answer was only a few seconds early.
   */
  const unreachable = query.isRefetchError || query.dataUpdatedAt === 0;
  const overdueStart = runningUnseen(challenge, accepted.length, renderedAt);
  const isCreator = challenge.creatorId === meId;
  // The last fetch is a fresh enough clock for an answer window counted in
  // hours, and unlike `Date.now()` it is a pure read.
  const clock = Math.max(renderedAt, query.dataUpdatedAt);
  const awaitingProof = detail.feed.some(
    (item) => item.status === 'disputed' && !!item.answerBy && Date.parse(item.answerBy) > clock
  );
  // itirazlar still open past the end; an older server sends no instant
  const sentDisputesClose = detail.disputesCloseAt ? Date.parse(detail.disputesCloseAt) : Number.NaN;
  const itirazHour = Number.isFinite(sentDisputesClose) && sentDisputesClose > endsAtMs;
  const canEnter = (challenge.status === 'active' || overdueStart) && !settling && isPlayer && !!type;
  /**
   * A "Hemen" çelınc is live from the moment it is made, with only its creator
   * in it. Until a rival says yes there is no race: no "öndesin" for leading a
   * field of one, and nobody to poke. The clock runs anyway, and with nobody
   * else in by the end the server cancels it.
   */
  const waitingForRival = challenge.status === 'active' && !settling && accepted.length < 2;
  /**
   * Past the end with nobody else in it there is no race to settle: nobody can
   * say yes any more (`acceptClosesAt` is never past the end), and the server
   * cancels a çelınc with fewer than two accepted once its hour is up, which
   * waits for the phones without looking at the head count. No winner, no
   * itiraz: only the cancel is to come.
   */
  const endedAlone = settling && accepted.length < 2;
  /**
   * Whether a yes can still go through: the server's own closing instant
   * (`acceptClosesAt`, sent with the çelınc) against the last fetch. Past it
   * "Varım" and "Katıl" could only fail, so an invitee, or somebody who said no,
   * reads "katılım kapandı" instead; before it they get the rules right above
   * the buttons, to say yes knowing what they are in for.
   */
  const joinable = stillJoinable(challenge, clock);
  const answering = mine?.status === 'invited' || mine?.status === 'declined';
  const deciding = answering && joinable;
  const joinClosed = answering && (challenge.status === 'pending' || challenge.status === 'active') && !joinable;
  /**
   * Any player may call more of their own kankas in while somebody new could
   * still accept: the newcomer is often a friend of somebody other than the
   * creator. The server closes invites together with accepts, so a button past
   * that would only earn an error.
   */
  const canInvite = isPlayer && !settling && joinable;
  const proofSource = proofUrl ? resolveServerUrl(proofUrl, serverUrl) : null;

  return (
    <Screen
      scroll
      glow
      onRefresh={pull.onRefresh}
      refreshing={pull.refreshing}
      contentStyle={styles.content}
      bottomInset={Spacing.xxl}>
      <Header onBack={back} title={type?.nameTr ?? 'Çelınc'} />
      {query.isRefetchError ? (
        <Text variant="tiny" faint style={styles.stale}>
          Sunucuya ulaşamıyorum, gördüğün son bilinen hali.
          {canEnter ? ' Girişin sıraya alınır, bağlantı gelince gider.' : ''}
        </Text>
      ) : null}

      {/* --------------------------------------------------------- hero */}
      <Card glow={challenge.status === 'active'} edgeColor={status.color}>
        <View style={styles.heroTop}>
          <Text style={styles.heroEmoji}>{type?.emoji ?? '🎯'}</Text>
          {/* the chip sits under the title, not beside it: beside the emoji and the chip a 360 dp
              phone left the title 169 px, and two lines of that cut any title past ~28 characters;
              four lines hold the longest one allowed (LIMITS.CHALLENGE_TITLE_MAX) at a larger font */}
          <View style={styles.heroBody}>
            <Text variant="title" numberOfLines={4}>
              {challenge.title || type?.nameTr || 'Çelınc'}
            </Text>
            <Text variant="tiny" muted numberOfLines={1}>
              {accepted.length} kişi · {type?.unitTr ?? ''}
            </Text>
            <View style={styles.heroChip}>
              <Chip label={status.label} color={status.color} size="sm" filled={challenge.status === 'active'} />
            </View>
          </View>
        </View>

        <View style={styles.heroClock}>
          {waitingForAccepts ? (
            <>
              <Text variant="label">Kabul bekleniyor</Text>
              <Text variant="big">{accepted.length}/2 kişi</Text>
              <Text variant="tiny" faint>
                İkinci kişi kabul edince başlar, ama bitiş tarihi kaymaz. {waitingNote(type)} Kimse
                kabul etmezse bitişte kendiliğinden iptal olur.
                {/* "İptal et" is only there for a creator still in it */}
                {isCreator && isPlayer ? ' İstersen aşağıdan şimdi iptal edebilirsin.' : ''}
              </Text>
            </>
          ) : startedUnseen ? (
            <>
              <Text variant="label">Bitmesine</Text>
              <Countdown
                target={challenge.endsAt}
                variant="big"
                finishedLabel="Süre doldu"
                onFinish={() => {
                  setRenderedAt(Date.now());
                  void query.refetch();
                }}
              />
              <Text variant="tiny" faint>
                {unreachable
                  ? byLevel(
                      level,
                      'Başlama saati geçti, çelınc başlamış olmalı. Sunucuya ulaşınca burada da başlamış görünür.',
                      'Başlamış olmalı, sunucuya ulaşınca burada da görünür.',
                      'Başladı bile lan, sunucu ya uyuyor ya sende çekmiyor. Bağlanınca burada da görünür.'
                    )
                  : byLevel(
                      level,
                      'Başlama saati geçti, çelınc başlamış olmalı. Birazdan burada da başlamış görünür.',
                      'Başlamış olmalı, birazdan burada da görünür.',
                      'Başladı bile lan, birazdan burada da görünür.'
                    )}
              </Text>
            </>
          ) : challenge.status === 'pending' ? (
            <>
              <Text variant="label">Başlamasına</Text>
              <Countdown
                target={challenge.startsAt}
                variant="big"
                finishedLabel="Başlıyor"
                onFinish={() => {
                  // with no answer from the server the start still passes here,
                  // and with it the "Geldim" of a morning check-in
                  setRenderedAt(Date.now());
                  void query.refetch();
                }}
              />
            </>
          ) : endedAlone ? (
            <>
              <Text variant="label">Süre bitti</Text>
              <Text variant="big">İptal olacak</Text>
              <Text variant="tiny" faint>
                Tek başına yarış olmaz: kazanan çıkmaz, çelınc birazdan kendiliğinden iptal olur.
              </Text>
            </>
          ) : settling ? (
            <>
              <Text variant="label">Süre bitti</Text>
              <Text variant="big">{awaitingProof ? 'Kanıt bekleniyor' : 'Sonuç birazdan'}</Text>
              <Text variant="tiny" faint>
                {settlingNote(type, awaitingProof, itirazHour)}
              </Text>
            </>
          ) : waitingForRival ? (
            <>
              <Text variant="label">Rakip bekleniyor</Text>
              <Text variant="big">{accepted.length}/2 kişi</Text>
              {/* an invitee opening it has no entries to count yet */}
              <Text variant="tiny" faint>
                {isPlayer ? 'Süre işliyor, girişlerin de sayılıyor. ' : 'Süre işliyor. '}
                Ama tek başına yarış olmaz: kimse katılmazsa çelınc bitişte iptal olur.
                {canInvite ? ' Aşağıdan kanka da ekleyebilirsin.' : ''}
              </Text>
              <Countdown
                target={challenge.endsAt}
                prefix="⏳ Bitmesine"
                variant="tiny"
                muted
                finishedLabel="Süre doldu"
                onFinish={() => {
                  setRenderedAt(Date.now());
                  void query.refetch();
                }}
              />
            </>
          ) : challenge.status === 'active' ? (
            <>
              <Text variant="label">Bitmesine</Text>
              <Countdown
                target={challenge.endsAt}
                variant="big"
                finishedLabel="Süre doldu"
                onFinish={() => {
                  setRenderedAt(Date.now());
                  void query.refetch();
                }}
              />
            </>
          ) : (
            <>
              <Text variant="label">Kapandı</Text>
              <Text variant="big">
                {relativeTime(challenge.finalizedAt ?? challenge.endsAt, new Date(clock), tz) || 'Bitti'}
              </Text>
            </>
          )}
          {challenge.deadlineTime ? (
            <Text variant="tiny" faint>
              Günlük saat sınırı: {challenge.deadlineTime}
            </Text>
          ) : null}
        </View>
      </Card>
      {joinClosed ? (
        <Text variant="small" muted style={styles.closed}>
          Bu çelınca katılım kapandı.
        </Text>
      ) : null}

      {/* ---------------------------------------------------- standings */}
      <Card>
        <Text variant="label" style={styles.sectionLabel}>
          Sıralama
        </Text>
        <Standings
          participants={participants}
          type={type}
          meId={meId}
          finished={challenge.status === 'finished'}
          // an invite nobody can answer any more, on a çelınc only waiting to be cancelled
          closed={challenge.status === 'cancelled' || endedAlone}
          onPressUser={(userId) => router.push({ pathname: '/user/[id]', params: { id: userId } })}
          freshness={challenge.status === 'active' && !settling ? { now: clock, level } : undefined}
          zone={tz}
        />
        {/* "küçük bir gayret yeter" is a lie once nothing more counts, and
            "öndesin" is one with nobody else in the race */}
        {challenge.status === 'active' && !settling && isPlayer && !waitingForRival ? (
          <Text
            variant="small"
            bold
            color={leading ? Colors.success : tied ? Colors.info : Colors.accent}
            style={styles.verdict}>
            {t(
              leading ? 'challenge_active_leading' : tied ? 'challenge_active_tie' : 'challenge_active_losing',
              level
            )}
          </Text>
        ) : null}
        {/* "Kabul edersen başlar" is a lie under "Başlamış olmalı", and a
            running çelınc has no line here either */}
        {challenge.status === 'pending' && !startedUnseen && mine?.status === 'invited' && joinable ? (
          <Text variant="small" muted style={styles.verdict}>
            {t('challenge_pending_you', level)}
          </Text>
        ) : null}
        {canInvite ? (
          // Keyed on the kanka: a "Kanka oldunuz" tap about this çelınc while it
          // is open hands the screen the new param in place (navigate keeps the
          // screen), and only a fresh picker reads it to open with them ticked.
          <InviteMore
            key={invite ?? ''}
            id={id}
            participants={participants}
            creatorId={challenge.creatorId}
            level={level}
            invite={invite}
          />
        ) : null}
      </Card>

      {/* -------------------------------------------------- invite reply */}
      {deciding ? (
        <ChallengeRules challenge={challenge} type={type} level={level} tz={tz} myDays={detail.myDays} initiallyOpen />
      ) : null}
      {mine?.status === 'invited' && joinable ? (
        <InviteActions
          id={id}
          level={level}
          endsIt={endsWithoutMe(participants, meId)}
          metric={type?.deviceMetric}
          pending={challenge.status === 'pending' && !startedUnseen}
        />
      ) : null}
      {/* a "Reddet" is not final while the çelınc still takes players */}
      {mine?.status === 'declined' && joinable ? (
        <RejoinCard id={id} level={level} metric={type?.deviceMetric} />
      ) : null}

      {/* ------------------------------------------------------- actions */}
      {canEnter && type ? (
        <ActionArea
          id={id}
          detail={detail}
          type={type}
          level={level}
          today={today}
          yesterday={yesterday}
          dayKeys={dayKeys}
          tz={tz}
        />
      ) : null}

      {/* --------------------------------------------------------- rules */}
      {/* below "Senin sıran", which a player opens the screen for every day */}
      {!deciding ? <ChallengeRules challenge={challenge} type={type} level={level} tz={tz} myDays={detail.myDays} /> : null}

      {/* ---------------------------------------------------------- feed */}
      <Feed
        detail={detail}
        type={type}
        meId={meId}
        today={today}
        yesterday={yesterday}
        tz={tz}
        level={level}
        baseUrl={serverUrl}
        challengeId={id}
        now={clock}
        onProof={setProofUrl}
      />

      {/* --------------------------------------------------------- pokes */}
      {challenge.status === 'active' && !settling && isPlayer && !waitingForRival && targets.length > 0 ? (
        <PokeSection
          id={id}
          challenge={challenge}
          rivals={targets}
          cooling={coolingIds}
          me={mine}
          leading={leading}
          level={level}
        />
      ) : null}

      {/* -------------------------------------------------------- footer */}
      <FooterActions
        id={id}
        detail={detail}
        meId={meId}
        settling={settling}
        startedUnseen={startedUnseen}
        onLeft={back}
      />

      <Sheet visible={!!proofUrl} onClose={() => setProofUrl(null)} title="Kanıt" scroll={false}>
        {proofSource ? (
          <Image
            source={{ uri: proofSource }}
            style={styles.proofFull}
            contentFit="contain"
            transition={120}
          />
        ) : null}
        <Button title="Kapat" variant="secondary" fullWidth onPress={() => setProofUrl(null)} />
      </Sheet>
    </Screen>
  );
}

/* ----------------------------------------------------------------- header */

function Header({ onBack, title }: { onBack: () => void; title: string }) {
  return (
    <View style={styles.header}>
      <Pressable accessibilityRole="button" accessibilityLabel="Geri" onPress={onBack} style={styles.backBtn} hitSlop={8}>
        <Text variant="title">‹</Text>
      </Pressable>
      <Text variant="label" numberOfLines={1} style={styles.headerTitle}>
        {title}
      </Text>
    </View>
  );
}

/* --------------------------------------------------------- invite actions */

/**
 * After a "Varım" the phone sends its reading at once (`syncDeviceNow`): the
 * server already filled in the days it reported, this brings the ones it never
 * sent, so the newcomer is not at 0 until the next background run. A yes to a
 * çelınc that has not started counts nothing yet, and the toast says so.
 */
function InviteActions({
  id,
  level,
  endsIt,
  metric,
  pending,
}: {
  id: string;
  level: VulgarityLevel;
  endsIt: boolean;
  metric: DeviceMetric | undefined;
  pending: boolean;
}) {
  const action = useChallengeAction(id);
  const toast = useToast();
  const api = useApi();
  const queryClient = useQueryClient();
  const refreshMe = useAuth((s) => s.refreshMe);

  const run = async (kind: 'accept' | 'decline') => {
    if (kind === 'decline') {
      const question = declineQuestion(level, endsIt);
      if (!(await confirmTr(question.title, question.body, 'Reddet'))) return;
    }
    try {
      await action.mutateAsync(kind);
      if (kind === 'accept') void syncDeviceNow(metric, { client: api, queryClient, refreshMe });
      toast({
        title: kind === 'accept' ? 'Girdin' : 'Kaçtın',
        body:
          kind === 'accept'
            ? pending
              ? 'Çelınc başlayınca skorun sayılmaya başlar.'
              : 'Skorun sayılmaya başladı.'
            : endsIt
              ? 'Rakip kalmadı, çelınc iptal oldu.'
              : pending
                ? 'Çelınc sensiz başlayacak.'
                : 'Bu çelınc sensiz devam ediyor.',
        kind: kind === 'accept' ? 'success' : 'info',
      });
    } catch (error) {
      toast({ title: 'Olmadı', body: errorText(error, 'İşlem yapılamadı.'), kind: 'danger' });
    }
  };

  return (
    <Card edgeColor={Colors.yellow}>
      <Text variant="lead">Davet sende</Text>
      <View style={styles.buttonRow}>
        <Button
          title="Varım"
          size="md"
          style={styles.grow}
          loading={action.isPending}
          onPress={() => void run('accept')}
        />
        <Button
          title="Yokum"
          variant="ghost"
          size="md"
          style={styles.grow}
          disabled={action.isPending}
          onPress={() => void run('decline')}
        />
      </View>
    </Card>
  );
}

/**
 * The way back from a "Reddet": the server lets a declined invite accept while
 * the çelınc still takes players. Too late (its last hour) comes back as the
 * server's own words in the toast. A yes sends the phone's reading like
 * `InviteActions` does.
 */
function RejoinCard({ id, level, metric }: { id: string; level: VulgarityLevel; metric: DeviceMetric | undefined }) {
  const action = useChallengeAction(id);
  const toast = useToast();
  const api = useApi();
  const queryClient = useQueryClient();
  const refreshMe = useAuth((s) => s.refreshMe);

  const join = () => {
    action.mutate('accept', {
      onSuccess: () => {
        void syncDeviceNow(metric, { client: api, queryClient, refreshMe });
        toast({
          title: 'Girdin',
          body: byLevel(
            level,
            'Çelınc yine listende. Kolay gelsin.',
            'Çelınc yine listende. Bastır bakalım.',
            'Çelınc yine listende. Göster kendini 🍆'
          ),
          kind: 'success',
        });
      },
      onError: (error) => {
        toast({ title: 'Olmadı', body: errorText(error, 'Katılamadın.'), kind: 'danger' });
      },
    });
  };

  return (
    <Card edgeColor={Colors.yellow}>
      <View style={styles.actionBody}>
        <Text variant="small">
          {byLevel(
            level,
            'Bu daveti reddetmiştin. Fikrin değiştiyse hâlâ katılabilirsin.',
            'Reddetmiştin. Fikrin değiştiyse hâlâ girebilirsin.',
            'Tırsmıştın 🐔 Adamlığın yetiyorsa hâlâ girebilirsin.'
          )}
        </Text>
        <Button title="Katıl" size="md" fullWidth loading={action.isPending} onPress={join} />
      </View>
    </Card>
  );
}

/* ------------------------------------------------------------- kanka ekle */

/**
 * "Kanka ekle" for every player. Phones get KOYDUM over days, and the friend
 * who installs on day two should join this çelınc rather than a second one
 * that splits the group; they are often the kanka of whoever handed out the
 * link, not of the creator. The friends list is only fetched once the sheet
 * opens. With `invite` (a kanka who just came in) it opens at once with them
 * ticked.
 */
function InviteMore({
  id,
  participants,
  creatorId,
  level,
  invite,
}: {
  id: string;
  participants: ParticipantView[];
  creatorId: string;
  level: VulgarityLevel;
  invite?: string;
}) {
  const [open, setOpen] = useState(!!invite);
  return (
    <>
      <Button
        title={t('invite_friends_cta', level)}
        icon="➕"
        variant="secondary"
        size="sm"
        style={styles.inviteMore}
        onPress={() => setOpen(true)}
      />
      <Sheet
        visible={open}
        onClose={() => setOpen(false)}
        title={byLevel(level, 'Kimi çağıralım?', 'Kimi çağırıyorsun?', 'Kimi getiriyorsun? 🍆')}>
        {open ? (
          <InvitePicker
            id={id}
            participants={participants}
            creatorId={creatorId}
            level={level}
            initial={invite}
            onDone={() => setOpen(false)}
          />
        ) : null}
      </Sheet>
    </>
  );
}

function InvitePicker({
  id,
  participants,
  creatorId,
  level,
  initial,
  onDone,
}: {
  id: string;
  participants: ParticipantView[];
  creatorId: string;
  level: VulgarityLevel;
  /** ticked from the start; dropped below like anybody no longer on offer */
  initial?: string;
  onDone: () => void;
}) {
  const friendsQuery = useFriends();
  const invite = useInviteToChallenge(id);
  const toast = useToast();
  const [picked, setPicked] = useState<string[]>(initial ? [initial] : []);

  // Whoever is in, still deciding, or walked out is not offered; a "Reddet" is,
  // since asking again is the point. An invitee's "Ayrıl", which older apps
  // offer, comes back as a "Reddet" too.
  const listed = new Set(participants.filter((p) => p.status !== 'declined').map((p) => p.user.id));
  const friends = (friendsQuery.data?.friends ?? []).filter((friend) => !listed.has(friend.id));
  const chosen = friends.filter((friend) => picked.includes(friend.id));
  // the wizard's cap: everybody in or still invited, the creator aside (who
  // may have left by now, when somebody else is the one calling)
  const seats =
    LIMITS.PARTICIPANTS_MAX -
    participants.filter((p) => (p.status === 'accepted' || p.status === 'invited') && p.user.id !== creatorId).length;

  const toggle = (userId: string) =>
    setPicked((prev) => (prev.includes(userId) ? prev.filter((x) => x !== userId) : [...prev, userId]));

  const send = async () => {
    try {
      await invite.mutateAsync(chosen.map((friend) => friend.id));
      toast({
        title: byLevel(level, 'Tamamdır', 'Çağırdın', 'Kurban yolda 🍆'),
        body: `Davet gitti: ${chosen.map((friend) => friend.displayName).join(', ')}. Kabul eden sıralamaya girer.`,
        kind: 'success',
      });
      onDone();
    } catch (error) {
      toast({ title: 'Olmadı', body: errorText(error, 'Davet gitmedi.'), kind: 'danger' });
    }
  };

  if (friendsQuery.isLoading) return <Loading label="Kankalar geliyor..." />;

  if (friendsQuery.isError) {
    return (
      <View style={styles.actionBody}>
        <Text variant="small" color={Colors.danger}>
          {errorText(friendsQuery.error, 'Kankalar gelmedi.')}
        </Text>
        <Button title="Tekrar dene" variant="secondary" size="sm" onPress={() => void friendsQuery.refetch()} />
      </View>
    );
  }

  if (friends.length === 0) {
    return (
      <View style={styles.actionBody}>
        <Text variant="small" muted>
          {byLevel(
            level,
            'Davet edebileceğin başka arkadaşın yok. Yeni biri katılacaksa önce arkadaş olun.',
            'Çağıracak kimse kalmadı. Yeni biri varsa önce kankan olsun.',
            'Getirecek kurban kalmadı 🍆 Yeni geleni önce kankan yap.'
          )}
        </Text>
        <Button
          title="Kankalara git"
          variant="secondary"
          size="md"
          fullWidth
          onPress={() => {
            onDone();
            goToTab('/(app)/(tabs)/friends');
          }}
        />
      </View>
    );
  }

  return (
    <>
      <Text variant="tiny" muted>
        {byLevel(
          level,
          'Kabul eden sıralamaya girer.',
          'Kabul eden sıralamaya girer, bakalım kim gelecek.',
          'Kabul eden sıralamaya girer. Adamlığı yeten gelsin 🍆'
        )}
      </Text>
      {friends.map((friend) => (
        <FriendRow key={friend.id} user={friend} selected={picked.includes(friend.id)} onToggle={toggle} />
      ))}
      {chosen.length > seats ? (
        <Text variant="tiny" color={Colors.danger}>
          {seats > 0
            ? `Çelınc dolmak üzere: en fazla ${seats} kişi daha çağırabilirsin.`
            : 'Çelınc dolu, daha fazla kişi çağıramazsın.'}
        </Text>
      ) : null}
      <Button
        title={`${byLevel(level, 'Davet et', 'Çağır', 'Getir')}${chosen.length > 0 ? ` (${chosen.length})` : ''}`}
        size="lg"
        fullWidth
        loading={invite.isPending}
        disabled={chosen.length === 0 || chosen.length > seats}
        onPress={() => void send()}
      />
    </>
  );
}

/* ------------------------------------------------------------ action area */

interface ActionProps {
  id: string;
  detail: ChallengeDetail;
  type: ChallengeType;
  level: VulgarityLevel;
  today: string;
  yesterday: string;
  dayKeys: string[];
  /** the account's IANA zone — the one the server counts days and deadlines in */
  tz: string;
}

function ActionArea(props: ActionProps) {
  const { type } = props;
  return (
    <Card edgeColor={Colors.accent}>
      <Text variant="label" style={styles.sectionLabel}>
        Senin sıran
      </Text>
      {type.metricType === 'auto_steps' ? <StepsAction {...props} /> : null}
      {type.metricType === 'focus_minutes' ? <FocusAction {...props} /> : null}
      {/* a new day is a new button: "sırada" from last night's tap is not about today */}
      {type.metricType === 'checkin_deadline' ? <CheckinAction key={props.today} {...props} /> : null}
      {type.metricType === 'daily_boolean' ? <BooleanAction {...props} /> : null}
      {type.metricType === 'manual_count' ? <CountAction {...props} /> : null}
      {type.metricType === 'manual_lower_is_better' ? <LowerAction {...props} /> : null}
    </Card>
  );
}

function openEntryModal(id: string, dayKey: string, proof?: boolean) {
  router.push({
    pathname: '/challenge/[id]/entry',
    params: { id, day: dayKey, proof: proof ? '1' : '0' },
  });
}

/* auto_steps ------------------------------------------------------------- */

function StepsAction({ id, detail, type, today, yesterday, dayKeys }: ActionProps) {
  const api = useApi();
  const toast = useToast();
  const queryClient = useQueryClient();
  const refreshMe = useAuth((s) => s.refreshMe);
  const [availability, setAvailability] = useState<StepAvailability | null>(null);
  const [deviceSteps, setDeviceSteps] = useState<number | null>(null);
  const [since, setSince] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const next = await getStepAvailability();
        if (alive) setAvailability(next);
      } catch {
        if (alive) setAvailability({ available: false, reason: 'error' });
      }
    })();
    void recordingSince()
      .then((day) => {
        if (alive) setSince(day);
      })
      .catch(() => {
        // without it the screen simply does not explain the empty days
      });
    return () => {
      alive = false;
    };
  }, []);

  const recorded = detail.myEntries.find((entry) => entry.dayKey === today);
  const readable = availability?.available === true;
  const serverSteps = recorded?.value;
  // The phone is read again whenever the server's number for today moves (this
  // card's sync, the one every foreground runs, a background run the poll picks
  // up) and when the day turns: a reading kept from the mount put "Telefon 4.000
  // diyor, sunucuda 4.300 yazıyor" under a sync that had just sent the 4.300.
  useEffect(() => {
    if (!readable) return;
    let alive = true;
    getTodaySteps()
      .then((value) => {
        if (alive) setDeviceSteps(value);
      })
      .catch(() => {
        // the last reading stays
      });
    return () => {
      alive = false;
    };
  }, [readable, serverSteps, today]);
  /**
   * Today's row friends threw out (an upheld itiraz) counts for nothing, and
   * Sıralama has me at 0 for it. A phone's row stays out for good; a typed one
   * gives way to the phone's count at the next sync (services/deviceSync), so
   * that count is today's then, as on a day with no row yet.
   */
  const thrownOut = recorded?.status === 'rejected';
  const phoneRowOut = thrownOut && PHONE_SOURCES.has(recorded.source);
  const shownSteps = thrownOut ? (phoneRowOut ? null : deviceSteps) : (recorded?.value ?? deviceSteps ?? 0);
  const approximate = availability?.available === true && availability.approximate;
  const unavailable = availability !== null && !availability.available;
  const bothSyncAndTyped = !unavailable && approximate;
  /**
   * Past days of the race with nothing on them that the server still takes a
   * typed number for: the days before an invite was accepted, or before this
   * phone started recording, stay 0 otherwise. Today is still being walked,
   * and a day friends threw out is the phone's to bring back, not a typed one.
   */
  const missingDays = dayKeys.filter(
    (day) =>
      day < today &&
      diffDayKeys(day, today) <= LIMITS.STEPS_BACKFILL_DAYS &&
      !detail.myEntries.some((entry) => entry.dayKey === day && (entry.value > 0 || entry.status === 'rejected'))
  );
  // the phone has no data before its first recording day (services/recordingSteps)
  const startedOn = since && missingDays.some((day) => day < since) ? sinceWord(since, today, yesterday) : null;

  const sync = async () => {
    setSyncing(true);
    try {
      // one sync fans out to every auto_steps çelınc, so it refreshes the list
      // and me.stats too — not just this screen
      const result = await syncStepsNow({ client: api, queryClient, refreshMe });
      if (result.days === 0) {
        toast({
          title: 'Sayacak adım yok',
          body: 'Telefon henüz adım vermedi. Biraz yürü, sonra tekrar dene.',
          kind: 'info',
        });
        return;
      }
      toast({
        title: 'Adımlar gitti',
        body: `${formatNumber(result.updated)} gün güncellendi.`,
        kind: 'success',
      });
    } catch (error) {
      toast({ title: 'Senkron olmadı', body: errorText(error, 'Adımlar gönderilemedi.'), kind: 'danger' });
    } finally {
      setSyncing(false);
    }
  };

  return (
    <View style={styles.actionBody}>
      <View style={styles.bigValueRow}>
        <Text variant="huge" numberOfLines={1} adjustsFontSizeToFit>
          {shownSteps === null ? '—' : formatNumber(shownSteps)}
        </Text>
        <Text variant="small" muted style={styles.bigValueUnit}>
          {type.unitTr} · bugün
        </Text>
      </View>

      {thrownOut ? (
        <Text variant="tiny" faint>
          {phoneRowOut
            ? 'Telefonun bugün saydığını kankalar itirazla yaktı. Bugüne artık bir şey yazılmaz.'
            : deviceSteps !== null && syncWouldMove(recorded, deviceSteps)
              ? 'Bugün yazdığını kankalar itirazla yaktı. Senkronlayınca yerine telefonun saydığı yazılır.'
              : 'Bugün yazdığını kankalar itirazla yaktı. Bugüne artık sadece telefonun saydığı adım yazılır.'}
        </Text>
      ) : recorded && deviceSteps !== null && syncWouldMove(recorded, deviceSteps) ? (
        <Text variant="tiny" faint>
          Telefon {formatNumber(deviceSteps)} diyor, sunucuda {formatNumber(recorded.value)} yazıyor. Senkronla.
        </Text>
      ) : null}

      {/* Both, one under the other: half a 360 dp card leaves "SENKRONLA" beside
          its icon too little room, and it broke inside the word. */}
      <View style={bothSyncAndTyped ? styles.buttonStack : styles.buttonRow}>
        {!unavailable ? (
          <Button
            title="Senkronla"
            icon="🔄"
            size="md"
            style={bothSyncAndTyped ? undefined : styles.grow}
            fullWidth={bothSyncAndTyped}
            loading={syncing}
            disabled={availability === null}
            onPress={() => void sync()}
          />
        ) : null}
        {approximate || unavailable ? (
          <Button
            title="Beyan et"
            icon="✍️"
            variant={availability?.available ? 'secondary' : 'primary'}
            size="md"
            style={bothSyncAndTyped ? undefined : styles.grow}
            fullWidth={bothSyncAndTyped}
            onPress={() => openEntryModal(id, today)}
          />
        ) : null}
      </View>

      {missingDays.length > 0 ? (
        <Button
          title="Eksik günü yaz"
          icon="📅"
          variant="secondary"
          size="md"
          fullWidth
          onPress={() => openEntryModal(id, missingDays[0])}
        />
      ) : null}

      {approximate ? (
        <Text variant="tiny" faint>
          Yaklaşık (uygulama açıkken sayılıyor). Sayaç eksik kalırsa değeri elle gir.
        </Text>
      ) : null}
      {startedOn ? (
        <Text variant="tiny" faint>
          {`Telefon adım saymaya ${startedOn} başladı, öncesini bilmiyor. O günleri elle yaz; telefon sonradan daha çok sayarsa onunki geçer.`}
        </Text>
      ) : null}
      {unavailable ? (
        <Text variant="tiny" faint>
          {stepsReason(availability)} Skorun sıfır kalmasın diye günlük adımını elle girebilirsin.
        </Text>
      ) : null}
    </View>
  );
}

/**
 * Whether a sync would change today's step row, so the card may ask for one:
 * the server raises a step day with the phone's count and never lowers it,
 * leaves a typed number friends are disputing to the itiraz, and puts the
 * phone's count in place of a typed one they threw out (services/deviceSync).
 */
function syncWouldMove(recorded: Entry, phoneSteps: number): boolean {
  const typed = !PHONE_SOURCES.has(recorded.source);
  if (recorded.status === 'rejected') return typed && phoneSteps > 0;
  if (recorded.status === 'disputed' && typed) return false;
  return phoneSteps > recorded.value;
}

/** "bugün" / "dün" / "1 Ekim günü": the day the phone started counting, mid-sentence. */
function sinceWord(since: string, today: string, yesterday: string): string {
  if (since === today) return 'bugün';
  if (since === yesterday) return 'dün';
  return `${formatDayKeyFriendly(since, today, yesterday)} günü`;
}

function stepsReason(availability: StepAvailability | null): string {
  if (!availability || availability.available) return '';
  switch (availability.reason) {
    case 'web':
      return 'Adımlar telefondan sayılıyor, tarayıcıda sayaç yok.';
    case 'no-sensor':
      return 'Bu cihazda adım sensörü yok.';
    case 'denied':
      return 'Adım izni verilmedi.';
    case 'health-connect-missing':
      return 'Health Connect kurulu değil.';
    default:
      return availability.detail ?? 'Adımlar okunamadı.';
  }
}

/* focus_minutes ---------------------------------------------------------- */

function FocusAction({ id, detail, level, today }: ActionProps) {
  const todayMinutes = detail.myEntries
    .filter((entry) => entry.dayKey === today && entry.status !== 'rejected')
    .reduce((sum, entry) => sum + entry.value, 0);

  return (
    <View style={styles.actionBody}>
      <View style={styles.bigValueRow}>
        <Text variant="huge" numberOfLines={1} adjustsFontSizeToFit>
          {formatMinutes(todayMinutes)}
        </Text>
        <Text variant="small" muted style={styles.bigValueUnit}>
          bugün odak
        </Text>
      </View>
      <Text variant="tiny" faint>
        {t('focus_start', level)}
      </Text>
      <Button
        title="Odak seansı başlat"
        icon="🎯"
        size="lg"
        fullWidth
        onPress={() => router.push({ pathname: '/focus/[id]', params: { id } })}
      />
    </View>
  );
}

/* checkin_deadline ------------------------------------------------------- */

/**
 * A parked check-in has not counted yet. The server judges it when it arrives,
 * at the tap only when it was asleep then (SPEC 2.3), so "Saatinde geldin" here
 * was a promise nobody could keep. An app left open sends it by itself once the
 * server answers (NotificationBridge), so "uygulamayı aç" told someone looking
 * at it to do what they were doing; a second tap is still the sure way, and
 * keeps the first tap's time.
 */
const CHECKIN_QUEUED =
  'Sunucuya ulaşamadım. Sunucu uyuyorsa bastığın saat sayılır, telefonun çekmiyorsa gittiği saat. Bağlantı gelince kendiliğinden gider; saat dolmadan emin olmak için Geldim’e tekrar bas.';
/**
 * The toast's own, short: the card's copy is too long to take in from a toast
 * (its two lines once cut it before "kendiliğinden gider"), and on a 360x640
 * phone the card is below the button, out of view.
 */
const CHECKIN_QUEUED_TOAST = 'Bağlantı gelince kendiliğinden gider. Emin olmak için Geldim’e tekrar bas.';

function CheckinAction({ id, detail, level, today, tz, dayKeys }: ActionProps) {
  const addEntry = useAddEntry(id);
  const toast = useToast();
  const [result, setResult] = useState<'ok' | 'late' | 'queued' | null>(null);

  const entry = detail.myEntries.find((e) => e.dayKey === today);
  const done = !!entry;
  // Friends upheld an itiraz on it: the morning counts for nothing, and a
  // second "Geldim" is refused all the same (409 already_checked_in).
  const rejected = entry?.status === 'rejected';
  const deadline = detail.challenge.deadlineTime;
  // The end can come before today's deadline: in London an Istanbul
  // erken_yat's last evening ends at 20:59, and a 22:30 tap is refused.
  const cutAt = deadline ? cutShortOn(detail.challenge.endsAt, today, tz, deadline) : null;
  // Another zone than the creator's can hold one deadline more than the
  // creator has; the server leaves it out of my days (`myDays`) and refuses
  // a "Geldim" on it.
  const todayInside = done || dayKeys.length === 0 || dayKeys.includes(today);
  const myFirstDay = dayKeys[0];

  if (!todayInside) {
    return (
      <View style={styles.actionBody}>
        <Text variant="small" muted>
          {myFirstDay !== undefined && today < myFirstDay
            ? 'Herkes aynı sayıda check-in yapsın diye bugün sende sayılmıyor, ilk check-in günün yarın.'
            : 'Herkes aynı sayıda check-in yapsın diye bugün sende sayılmıyor, son check-in günün dündü.'}
        </Text>
      </View>
    );
  }

  const checkIn = async () => {
    try {
      // Another tap while the first one waits replaces it in the queue but keeps
      // its time: that is when "Geldim" was pressed, and what a server that
      // slept through it goes by.
      const parked = (await pendingForChallenge(id, useAuth.getState().token)).find(
        (item) => item.body.source === 'checkin' && item.body.dayKey === today
      );
      const response = await addEntry.mutateAsync({
        dayKey: today,
        value: 1,
        source: 'checkin',
        clientTime: parked?.body.clientTime ?? nowIso(),
      });
      if (response.queued || !response.entry) {
        // Not in yet, so today's 30-minutes-left poke stays: tapping it brings
        // the app to the front, which sends the queue before the deadline.
        setResult('queued');
        toast({ title: 'Check-in gitmedi, sırada', body: CHECKIN_QUEUED_TOAST, kind: 'danger' });
        return;
      }
      // the server has it: the poke must not ring
      void skipTodayCheckinReminder(id, tz);
      const late = response.entry.late === true || response.entry.value <= 0;
      setResult(late ? 'late' : 'ok');
      toast({
        title: late ? 'Geç kaldın' : 'Geldin!',
        body: t(late ? 'checkin_late' : 'checkin_ok', level),
        kind: late ? 'danger' : 'success',
      });
    } catch (error) {
      toast({ title: 'Check-in olmadı', body: errorText(error, 'Kaydedilemedi.'), kind: 'danger' });
    }
  };

  const settled = done ? (entry && entry.value > 0 ? 'ok' : 'late') : null;
  // once the parked one lands, the server's verdict replaces "sırada"; an
  // itiraz upheld later in the day replaces even this mount's own "Geldin!"
  const shown = rejected ? 'rejected' : result === 'queued' && settled ? settled : (result ?? settled);

  return (
    <View style={styles.actionBody}>
      {cutAt ? (
        <Text variant="small" muted>
          Bugünün sınırı: <Text variant="small" bold>{formatTime(detail.challenge.endsAt, tz)}</Text>. Çelınc saat {deadline}{' '}
          olmadan bitiyor, ondan önce bas.
        </Text>
      ) : deadline ? (
        <Text variant="small" muted>
          Bugünün sınırı: <Text variant="small" bold>{deadline}</Text>
        </Text>
      ) : null}
      <Button
        title={rejected ? 'İtirazla düştü' : done ? 'Bugün geldin ✅' : 'Geldim'}
        size="xl"
        fullWidth
        variant={done ? 'secondary' : 'primary'}
        loading={addEntry.isPending}
        disabled={done}
        onPress={() => void checkIn()}
      />
      {shown === 'rejected' ? (
        <Text variant="small" color={Colors.danger}>
          Kankalar bugünkü check-in’ine itiraz etti, gün sayılmıyor. Artık değiştirilemez.
        </Text>
      ) : shown === 'queued' ? (
        <Text variant="small" color={Colors.danger}>
          {CHECKIN_QUEUED}
        </Text>
      ) : shown ? (
        <Text variant="small" color={shown === 'late' ? Colors.danger : Colors.success}>
          {t(shown === 'late' ? 'checkin_late' : 'checkin_ok', level)}
        </Text>
      ) : (
        <Text variant="tiny" faint>
          Check-in sadece bugün için sayılır. Yarın yeniden basacaksın.
        </Text>
      )}
      {entry ? (
        <Text variant="tiny" faint>
          Kayıt saati: {formatTime(entry.createdAt, tz)}
        </Text>
      ) : null}
    </View>
  );
}

/* daily_boolean ---------------------------------------------------------- */

function BooleanAction({ id, detail, type, level, today, yesterday, dayKeys }: ActionProps) {
  const addEntry = useAddEntry(id);
  const toast = useToast();
  const [busyDay, setBusyDay] = useState<string | null>(null);

  const entryFor = (dayKey: string) => detail.myEntries.find((e) => e.dayKey === dayKey);
  const todayEntry = entryFor(today);
  const yesterdayEntry = entryFor(yesterday);
  const yesterdayInside = dayKeys.includes(yesterday);
  // A friend in another zone than the creator's can be on a sliver of a day
  // the server does not score (`myDays`): a tap on it would only be refused.
  const todayInside = dayKeys.length === 0 || dayKeys.includes(today);
  const myFirstDay = dayKeys[0];
  // A shared "Yaptım / Yapmadım" read backwards in the don't-do-it types: no
  // cigarette, "Yapmadım", a clean day lost. Each type names its own answers.
  const yes = type.yesTr ?? 'Yaptım';
  const no = type.noTr ?? 'Yapmadım';

  const send = async (dayKey: string, value: 0 | 1) => {
    setBusyDay(dayKey);
    try {
      const response = await addEntry.mutateAsync({
        dayKey,
        value,
        source: 'manual',
        clientTime: nowIso(),
      });
      if (response.queued) {
        // parked offline: the standings do not move until the queue drains
        toast({
          title: 'Sıraya alındı',
          body: 'Şu an sunucuya ulaşamadım. Bağlantı gelince gönderilecek.',
          kind: 'info',
        });
        return;
      }
      // "yaptın" / "yapmadın" would be backwards again in most types, so the
      // toast speaks of the day; after a 0 it says the other button still works
      toast(
        value === 1
          ? {
              title: byLevel(level, 'Kaydedildi', 'Tamamdır', 'Gün cebinde 🍆'),
              body: byLevel(level, 'Gün hanene yazıldı.', 'Gün senin lehine yazıldı.', 'Bir gün daha hanene yazıldı.'),
              kind: 'success',
            }
          : {
              title: byLevel(level, 'Kaydedildi', 'Gün yandı', 'Gün gitti lan'),
              body: byLevel(
                level,
                'Gün sayılmayacak. Yanlış bastıysan diğer düğmeyle değiştirebilirsin.',
                'Yanlış bastıysan diğerine dokun, değiştirebilirsin.',
                'Yanlış bastıysan diğerine dokun, düzelir.'
              ),
              kind: 'info',
            }
      );
    } catch (error) {
      toast({ title: 'Kaydedilemedi', body: errorText(error, 'Giriş gitmedi.'), kind: 'danger' });
    } finally {
      setBusyDay(null);
    }
  };

  return (
    <View style={styles.actionBody}>
      {type.askTr ? (
        <Text variant="small" muted>
          {type.askTr}
        </Text>
      ) : null}
      {todayInside ? (
        <BooleanRow
          label="Bugün"
          yes={yes}
          no={no}
          value={todayEntry?.value}
          rejected={todayEntry?.status === 'rejected'}
          busy={busyDay === today}
          onYes={() => void send(today, 1)}
          onNo={() => void send(today, 0)}
        />
      ) : (
        <Text variant="small" muted>
          {myFirstDay !== undefined && today < myFirstDay
            ? 'Herkes aynı sayıda gün oynasın diye bugün sende sayılmıyor, ilk günün yarın.'
            : 'Herkes aynı sayıda gün oynasın diye bugün sende sayılmıyor, son günün dündü.'}
        </Text>
      )}
      {/* still there once answered: the server keeps one row per day and takes
          yesterday's again, so a wrong tap last night can be put right */}
      {yesterdayInside ? (
        <BooleanRow
          label={yesterdayEntry ? 'Dün' : 'Dün (boş kalmış)'}
          yes={yes}
          no={no}
          value={yesterdayEntry?.value}
          rejected={yesterdayEntry?.status === 'rejected'}
          busy={busyDay === yesterday}
          onYes={() => void send(yesterday, 1)}
          onNo={() => void send(yesterday, 0)}
        />
      ) : null}
    </View>
  );
}

function BooleanRow({
  label,
  yes,
  no,
  value,
  rejected,
  busy,
  onYes,
  onNo,
}: {
  label: string;
  /** the type's two answers, without their ✅ / ❌ */
  yes: string;
  no: string;
  value: number | undefined;
  /** friends upheld an itiraz on this day: it counts for nothing and the server keeps it that way */
  rejected?: boolean;
  busy: boolean;
  onYes: () => void;
  onNo: () => void;
}) {
  const done = value !== undefined;
  return (
    <View style={styles.boolBlock}>
      <View style={styles.boolHeader}>
        <Text variant="label">{label}</Text>
        {/* outlined, like the card's "İPTAL": filled, the chip writes white on
            textFaint's grey, too light a ground for white to read */}
        {rejected ? (
          <Chip label="İTİRAZLA DÜŞTÜ" color={Colors.textFaint} size="sm" />
        ) : done ? (
          <Chip
            label={upperTr(value === 1 ? yes : no)}
            color={value === 1 ? Colors.success : Colors.danger}
            size="sm"
            filled
          />
        ) : null}
      </View>
      {rejected ? (
        <Text variant="tiny" faint>
          Kankalar bu güne itiraz etti, gün sayılmıyor. Artık değiştirilemez.
        </Text>
      ) : (
        <View style={styles.buttonRow}>
          <Button
            title={`${yes} ✅`}
            size="md"
            style={styles.grow}
            variant={value === 1 ? 'success' : 'primary'}
            loading={busy}
            onPress={onYes}
          />
          <Button
            title={`${no} ❌`}
            size="md"
            style={styles.grow}
            variant={value === 0 ? 'danger' : 'secondary'}
            disabled={busy}
            onPress={onNo}
          />
        </View>
      )}
    </View>
  );
}

/* manual_count ----------------------------------------------------------- */

function CountAction({ id, detail, type, today }: ActionProps) {
  const addEntry = useAddEntry(id, { append: true });
  const toast = useToast();
  const [busy, setBusy] = useState<number | null>(null);

  const todayTotal = detail.myEntries
    .filter((entry) => entry.dayKey === today && entry.status !== 'rejected')
    .reduce((sum, entry) => sum + entry.value, 0);
  // without JavaScript's float noise, like the entry form: 14,4 + 59,7 + 15,9
  // km left a hair under 10 and greyed out a "+10" the server takes
  const remaining = Math.max(0, dropFloatNoise(type.maxPerDay - todayTotal));
  const chips = quickAdds(type.maxPerEntry);

  const add = async (value: number) => {
    setBusy(value);
    try {
      const response = await addEntry.mutateAsync({
        dayKey: today,
        value,
        source: 'manual',
        clientTime: nowIso(),
        // replay-safe: the queue may resend this exact tap after a timeout
        sessionId: uuidV4(),
      });
      toast(
        response.queued
          ? {
              title: 'Sıraya alındı',
              body: `+${formatNumber(value)} ${type.unitTr} · bağlantı gelince gönderilecek.`,
              kind: 'info',
            }
          : { title: `+${formatNumber(value)} ${type.unitTr}`, body: 'Yazıldı.', kind: 'success' }
      );
    } catch (error) {
      toast({ title: 'Giriş gitmedi', body: errorText(error, 'Kaydedilemedi.'), kind: 'danger' });
    } finally {
      setBusy(null);
    }
  };

  return (
    <View style={styles.actionBody}>
      <View style={styles.bigValueRow}>
        <Text variant="huge" numberOfLines={1} adjustsFontSizeToFit>
          {formatNumber(todayTotal)}
        </Text>
        <Text variant="small" muted style={styles.bigValueUnit}>
          {type.unitTr} · bugün
        </Text>
      </View>

      {detail.challenge.proofRequired ? (
        <Text variant="tiny" faint>
          Bu çelıncta kanıt fotoğrafı isteniyor. Hızlı ekleme yerine “+ Giriş” kullan.
        </Text>
      ) : (
        <View style={styles.chipRow}>
          {chips.map((value) => {
            const blocked = value > remaining + 1e-9;
            return (
              <Chip
                key={value}
                label={`+${formatNumber(value)}`}
                color={blocked ? Colors.textFaint : Colors.yellow}
                onPress={blocked || busy !== null ? undefined : () => void add(value)}
              />
            );
          })}
          {/* under a cent left prints as a full day ("100 km · bugün"), and the entry form says "tavan doldu" */}
          {remaining < 0.01 ? (
            <Text variant="tiny" faint>
              Günlük tavan doldu ({formatNumber(type.maxPerDay)} {type.unitTr}).
            </Text>
          ) : null}
        </View>
      )}

      <Button
        title="+ Giriş"
        size="lg"
        fullWidth
        disabled={busy !== null}
        onPress={() => openEntryModal(id, today)}
      />
      <Text variant="tiny" faint>
        Tek girişte en fazla {formatNumber(type.maxPerEntry)} {type.unitTr}, günde {formatNumber(type.maxPerDay)}{' '}
        {type.unitTr}.
      </Text>
    </View>
  );
}

/* manual_lower_is_better ------------------------------------------------- */

/** In place of "Bugünkü değeri gir / düzelt" once friends threw today's number out. */
const THROWN_OUT_TODAY = 'Bugüne artık elle değer girilmez.';

/**
 * Screen time is the one number the phone may or may not be able to give us.
 * Android with usage access: the phone reads it, the manual button disappears
 * (the server refuses to let a typed value replace a device reading anyway).
 * iPhone / Expo Go / no permission: the honest fallback, a typed value with a
 * screenshot, plus the one-tap permission request where that is the blocker.
 */
function LowerAction({ id, detail, type, level, today, dayKeys, tz }: ActionProps) {
  const api = useApi();
  const toast = useToast();
  const queryClient = useQueryClient();
  const refreshMe = useAuth((s) => s.refreshMe);
  const [availability, setAvailability] = useState<ScreenTimeAvailability | null>(null);
  const [deviceMinutes, setDeviceMinutes] = useState<number | null>(null);
  const [syncing, setSyncing] = useState(false);
  const deviceFed = type.deviceMetric === 'screen_time';

  // Read on mount and every time the app comes back — the user may just have
  // flipped the usage-access switch in system settings.
  useEffect(() => {
    if (!deviceFed) return;
    let alive = true;
    const read = async () => {
      try {
        const next = await getScreenTimeAvailability();
        if (!alive) return;
        setAvailability(next);
        const value = next.available ? await getTodayScreenMinutes() : null;
        if (alive) setDeviceMinutes(value);
      } catch {
        if (alive) setAvailability({ available: false, reason: 'error' });
      }
    };
    void read();
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') void read();
    });
    return () => {
      alive = false;
      sub.remove();
    };
  }, [deviceFed]);

  const entry = detail.myEntries.find((e) => e.dayKey === today);
  const deviceOn = deviceFed && availability?.available === true;
  const needsPermission = deviceFed && availability?.available === false && availability.reason === 'permission';
  const locked = entry?.source === 'usage_stats';
  // Friends upheld an itiraz on today's number: it counts for nothing, the day
  // takes the penalty, and the server keeps the row out whatever is typed over
  // it. So the number is not shown as today's, and no "düzelt" is offered.
  const thrownOut = entry?.status === 'rejected';
  const kept = thrownOut ? null : (entry?.value ?? null);
  const shown = deviceOn ? (deviceMinutes ?? kept) : kept;
  const penalty = formatNumber(type.missingDayPenalty ?? type.maxPerDay);
  // The server averages the days that are over and leaves today for tomorrow;
  // on day one there is no such day, so today counts with what it has, or at
  // the penalty while nothing came in (services/challenges rankAccepted).
  const firstDay = !dayKeys.some((key) => key < today);
  // a sliver of a day the server does not score here (`myDays`, another zone than the creator's)
  const todayScored = dayKeys.length === 0 || dayKeys.includes(today);
  // a last day the end cuts: nothing goes in after the end, "gün bitince" included
  const cutAt = cutShortOn(detail.challenge.endsAt, today, tz);

  const sync = async () => {
    setSyncing(true);
    try {
      const result = await syncScreenTimeNow({ client: api, queryClient, refreshMe });
      if (result.days === 0) {
        toast({ title: 'Telefon değer vermedi', body: 'Kullanım erişimi açık mı diye bir bak.', kind: 'info' });
        return;
      }
      // the number on this screen and the one just sent should agree from here on
      setDeviceMinutes(await getTodayScreenMinutes());
      toast({ title: 'Ekran süresi gitti', body: `${formatNumber(result.updated)} gün güncellendi.`, kind: 'success' });
    } catch (error) {
      toast({ title: 'Senkron olmadı', body: errorText(error, 'Ekran süresi gönderilemedi.'), kind: 'danger' });
    } finally {
      setSyncing(false);
    }
  };

  const askPermission = async () => {
    const opened = await requestScreenTimePermission();
    if (!opened) {
      toast({
        title: 'Ayarlar açılamadı',
        body: 'Ayarlar → Uygulamalar → Özel uygulama erişimi → Kullanım erişimi yolunu kendin dene.',
        kind: 'danger',
      });
    }
  };

  // A switch Android greys out as "Kısıtlanmış ayar" is unlocked from KOYDUM's
  // App info page; the effect above looks again when the user comes back.
  const openRestrictedSettings = async () => {
    if (!(await openAppSettings())) {
      toast({
        title: 'Ayarlar açılamadı',
        body: 'Ayarlar → Uygulamalar → KOYDUM yolundan gir, sağ üstteki ⋮ menüsüne bak.',
        kind: 'danger',
      });
    }
  };

  return (
    <View style={styles.actionBody}>
      <View style={styles.bigValueRow}>
        <Text variant="huge" numberOfLines={1} adjustsFontSizeToFit>
          {shown === null ? '—' : formatNumber(shown)}
        </Text>
        <Text variant="small" muted style={styles.bigValueUnit}>
          {type.unitTr} · bugün
        </Text>
      </View>
      <Text variant="tiny" faint>
        Az olan kazanır. Girmediğin gün {penalty} {type.unitTr} sayılır;{' '}
        {!todayScored
          ? 'herkes aynı sayıda gün oynasın diye bugün sende sayılmıyor.'
          : thrownOut
            ? 'bugünkü değerini kankalar itirazla yaktı, bugün de öyle sayılır.'
            : firstDay
              ? `bugün ilk gün, değerin gelene kadar ${penalty} ${type.unitTr} görünürsün.`
              : cutAt
                ? `çelınc bugün bitiyor: bugünü saat ${formatTime(detail.challenge.endsAt, tz)} olmadan gir, sonra giremezsin.`
                : 'bugün ise gün bitince ortalamana katılır.'}
      </Text>

      {deviceOn ? (
        <>
          {entry && deviceMinutes !== null && deviceMinutes !== entry.value ? (
            <Text variant="tiny" faint>
              Telefon {formatNumber(deviceMinutes)} diyor, sunucuda {formatNumber(entry.value)} yazıyor. Senkronla.
            </Text>
          ) : null}
          <Button
            title="Senkronla"
            icon="🔄"
            size="lg"
            fullWidth
            loading={syncing}
            onPress={() => void sync()}
          />
          <Text variant="tiny" faint>
            📱 Ekran süren telefondan okunuyor, elle giriş yok. Uygulama her açılışta kendisi gönderir.
          </Text>
        </>
      ) : needsPermission ? (
        <>
          <Button
            title="Kullanım erişimi ver"
            icon="🔓"
            size="lg"
            fullWidth
            onPress={() => void askPermission()}
          />
          <Text variant="tiny" faint>
            Bir kere izin verirsen ekran süren telefondan okunur, ekran görüntüsüyle uğraşmazsın.
          </Text>
          {/* shown to everyone without access on that Android, not only after a
              return: whoever already went round in circles needs it most */}
          {usageAccessMayBeRestricted() ? (
            <>
              <Text variant="tiny" faint>
                {USAGE_ACCESS_RESTRICTED_HINT}
              </Text>
              <Button
                title="Uygulama bilgilerini aç"
                variant="secondary"
                size="sm"
                onPress={() => void openRestrictedSettings()}
              />
            </>
          ) : null}
          {thrownOut ? (
            <Text variant="tiny" faint>
              {THROWN_OUT_TODAY}
            </Text>
          ) : (
            <Button
              title={entry ? 'Bugünkü değeri düzelt' : 'Şimdilik elle gir'}
              variant="ghost"
              size="sm"
              onPress={() => openEntryModal(id, today, true)}
            />
          )}
        </>
      ) : (
        <>
          {detail.challenge.proofRequired ? (
            <Text variant="tiny" color={Colors.yellow}>
              📸 {t('proof_needed', level)}
            </Text>
          ) : null}
          {thrownOut ? (
            <Text variant="tiny" faint>
              {THROWN_OUT_TODAY}
            </Text>
          ) : locked ? (
            <Text variant="tiny" faint>
              Bugünün değerini telefon okudu, elle değiştirilemez.
            </Text>
          ) : (
            <Button
              title={entry ? 'Bugünkü değeri düzelt' : 'Bugünkü değeri gir'}
              size="lg"
              fullWidth
              onPress={() => openEntryModal(id, today, true)}
            />
          )}
          {deviceFed && availability?.available === false ? (
            <Text variant="tiny" faint>
              {screenTimeReason(availability)}
            </Text>
          ) : null}
        </>
      )}
    </View>
  );
}

function screenTimeReason(availability: ScreenTimeAvailability): string {
  if (availability.available) return '';
  switch (availability.reason) {
    case 'ios':
      return 'iPhone ekran süresini hiçbir uygulamaya vermiyor, Apple kuralı. Ekran Süresi ekranındaki toplamı ekran görüntüsüyle giriyorsun.';
    case 'web':
      return 'Tarayıcıda ekran süresi okunamıyor.';
    case 'needs-native-module':
      return 'Bu sürüm ekran süresini okuyamıyor (Expo Go). Gerçek APK\'da telefondan otomatik gelir.';
    case 'error':
      return `Ekran süresi okunurken hata çıktı${availability.detail ? ` (${availability.detail})` : ''}.`;
    default:
      return '';
  }
}

/* ------------------------------------------------------------------- feed */

/** "12": the hours an entry's owner gets to answer a majority itiraz. */
const ANSWER_HOURS = Math.round(LIMITS.DISPUTE_ANSWER_MS / 3_600_000);

/** What a disputed row says under its source line. */
function disputeStatusText(item: FeedItem, isMine: boolean, active: boolean, now: number): string {
  if (!active) return 'İtiraz çoğunluğu bulamadı, giriş sayıldı.';
  const answerBy = item.answerBy ? Date.parse(item.answerBy) : Number.NaN;
  // below the majority there is no clock yet, only the count (an older server sends neither)
  if (!Number.isFinite(answerBy)) {
    const votes = item.disputeVotes;
    if (votes && votes.needed > votes.open) {
      return `İtiraz ${votes.open}/${votes.needed}. ${votes.needed - votes.open} kişi daha itiraz ederse ${ANSWER_HOURS} saatlik kanıt süresi başlar.`;
    }
    return 'İtiraz var ama henüz çoğunluk değil.';
  }
  const left = answerBy - now;
  if (left <= 0) return 'Kanıt gelmedi, birazdan yanar.';
  return isMine
    ? `İtiraz var. ${formatRemaining(left)} içinde kanıt eklemezsen yanar.`
    : `İtiraz var. ${formatRemaining(left)} içinde kanıt gelmezse yanar.`;
}

function Feed({
  detail,
  type,
  meId,
  today,
  yesterday,
  tz,
  level,
  baseUrl,
  challengeId,
  now,
  onProof,
}: {
  detail: ChallengeDetail;
  type: ChallengeType | undefined;
  meId: string | null;
  today: string;
  yesterday: string;
  /** the zone `today` is in, so a row's "dün" is the day its date says */
  tz: string;
  level: VulgarityLevel;
  baseUrl: string;
  challengeId: string;
  /** one clock reading for every row's "x içinde" */
  now: number;
  onProof: (url: string) => void;
}) {
  const dispute = useDispute(challengeId);
  const withdraw = useWithdrawDispute(challengeId);
  const addProof = useAddEntryProof(challengeId);
  const photo = useProofPhoto();
  const removeEntry = useDeleteEntry(challengeId);
  const toast = useToast();
  const [target, setTarget] = useState<FeedItem | null>(null);
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [withdrawingId, setWithdrawingId] = useState<string | null>(null);
  const [answering, setAnswering] = useState<FeedItem | null>(null);
  const [pickedUrl, setPickedUrl] = useState<string | null>(null);

  // The detail carries the newest 40 (and every disputed row), and an itiraz
  // is open for the whole çelınc: in a busy one the first days' rows are only
  // reachable through "Daha eski girişler".
  const [olderOpen, setOlderOpen] = useState(false);
  const older = useChallengeFeed(challengeId, olderOpen);
  const rows = olderOpen ? feedRows(detail.feed, older.data?.pages, detail.feedCursor) : detail.feed;
  // before the first page the server's word, after it whether a page is left
  const moreOlder = olderOpen ? !older.data || older.hasNextPage : !!detail.feedCursor;
  // the cache outlives the screen: a page that failed (or was still loading)
  // on the last visit is no news until the button is pressed on this one
  const olderFailed = olderOpen && (older.isFetchNextPageError || (older.isError && !older.data));
  const olderLoading = olderOpen && (older.isLoading || older.isFetchingNextPage);
  const loadOlder = () => {
    if (!olderOpen) {
      setOlderOpen(true);
      return;
    }
    // one page at a time, and never over a refetch, which fetchNextPage would cancel
    if (older.isFetching) return;
    void (older.data ? older.fetchNextPage() : older.refetch());
  };

  // Only a friend's itiraz could undo a mistyped value before this: the server
  // lets you delete your own manual rows while the çelınc is running.
  const active = detail.challenge.status === 'active';
  // A new itiraz is refused from the end on, except in the hour a phone-counted
  // çelınc waits for the last evening's numbers, or any çelınc holds for a
  // number typed in its last hour: an "itiraz et" chip after that would only
  // earn a 400. That hour starts again when the owner's PC wakes past the end,
  // so the server's instant wins; an older server sends none.
  const sentClose = detail.disputesCloseAt ? Date.parse(detail.disputesCloseAt) : Number.NaN;
  const disputesCloseAt = Number.isFinite(sentClose)
    ? sentClose
    : Date.parse(detail.challenge.endsAt) + (type?.deviceMetric ? LIMITS.DEVICE_SETTLE_MS : 0);
  // Filing an itiraz and deleting a row are a player's (the server answers
  // anybody else "Bu çelınca katılmadın."): an invitee looking before "Varım"
  // and a player who left read the feed, nothing more. Taking an itiraz back
  // and answering one with a photo stay open to them.
  const playing = detail.me?.status === 'accepted';
  // a malformed end date leaves the call to the server rather than hiding the chip
  const canDispute = playing && active && (!Number.isFinite(disputesCloseAt) || now < disputesCloseAt);
  const canDelete = (item: FeedItem) =>
    playing && active && item.userId === meId && item.source === 'manual' && item.status !== 'rejected';
  // the row of somebody who left counts for nothing, so there is nothing to question
  const inRace = new Set(detail.participants.filter((p) => p.status === 'accepted').map((p) => p.user.id));

  const remove = async (item: FeedItem) => {
    const label = type ? scoreLabel(type, item.value) : formatNumber(item.value);
    // An average of the days: a day left empty counts the penalty, so deleting
    // a typed screen-time day makes the score worse, not smaller. It can be
    // typed again only as far back as the server takes a typed number, and not
    // past the end.
    const penalty =
      type?.metricType === 'manual_lower_is_better' ? scoreLabel(type, type.missingDayPenalty ?? type.maxPerDay) : null;
    const retypable =
      diffDayKeys(item.dayKey, today) <= LIMITS.MANUAL_BACKFILL_DAYS && now < Date.parse(detail.challenge.endsAt);
    const ok = await confirmTr(
      'Girişi sil',
      `${formatDayKeyFriendly(item.dayKey, today, yesterday)} · ${label} silinecek. ${
        penalty === null
          ? 'Skorundan düşer.'
          : retypable
            ? `O gün boş kalır, yeniden girmezsen ${penalty} sayılır.`
            : `O güne artık giriş yapamazsın, ${penalty} sayılır.`
      }`,
      'Sil'
    );
    if (!ok) return;
    setRemovingId(item.id);
    try {
      await removeEntry.mutateAsync(item.id);
      toast({
        title: 'Silindi',
        body:
          penalty === null
            ? 'Giriş skorundan düştü.'
            : retypable
              ? `O günü yeniden girmezsen ${penalty} sayılır.`
              : `O gün ${penalty} sayılır.`,
        kind: 'info',
      });
    } catch (err) {
      toast({ title: 'Silinemedi', body: errorText(err, 'Giriş silinemedi.'), kind: 'danger' });
    } finally {
      setRemovingId(null);
    }
  };

  // Who said what, per entry: the reason is the whole point of an itiraz, and
  // the owner cannot answer an accusation they cannot read.
  const names = new Map(detail.participants.map((p) => [p.user.id, p.user.displayName]));
  // The zone each player's check-ins were judged in, where it is not mine: a
  // "Geldim" at 06:30 Tokyo time reads "3 saat önce" here, and only its clock
  // says it was 00:30 for me.
  const zones = new Map(
    detail.participants.flatMap((p) => (p.timezone && p.timezone !== tz ? [[p.user.id, p.timezone] as const] : []))
  );
  const disputesByEntry = new Map<string, Dispute[]>();
  for (const row of detail.disputes) {
    const list = disputesByEntry.get(row.entryId) ?? [];
    list.push(row);
    disputesByEntry.set(row.entryId, list);
  }
  const myDisputes = new Map(
    detail.disputes.filter((d) => d.byUserId === meId).map((d) => [d.entryId, d.status])
  );

  /** Under the reason, and read out: a screen reader's focus stays on "İtirazı gönder". */
  const fail = (message: string) => {
    setError(message);
    announce(message);
  };

  const submit = async () => {
    if (!target) return;
    const text = reason.trim();
    if (text.length < 3) {
      fail('Sebebini iki kelimeyle de olsa yaz.');
      return;
    }
    try {
      const { answerBy, othersCalled } = await dispute.mutateAsync({ entryId: target.id, reason: text });
      // At the majority the owner's clock runs (maybe since an earlier itiraz);
      // below it the first itiraz calls the other players to it, and the server
      // says how many it reached. A server from before that sends no count, and
      // it called nobody but the owner, so only a count says anybody was told.
      // The oldest send no `answerBy` either.
      const left = answerBy ? Date.parse(answerBy) - Date.now() : Number.NaN;
      const majority = `Çoğunluk itiraz ederse sahibinin ${ANSWER_HOURS} saati başlar.`;
      let body = 'Kankalar bakacak.';
      if (left > 0) body = `${formatRemaining(left)} içinde kanıt gelmezse giriş yanar.`;
      else if (answerBy === null && (othersCalled ?? 0) > 0) body = `${othersCalled} kankaya haber gitti. ${majority}`;
      else if (answerBy === null) body = majority;
      toast({ title: 'İtiraz gitti', body, kind: 'info' });
      setTarget(null);
      setReason('');
      setError(null);
    } catch (err) {
      fail(errorText(err, 'İtiraz gönderilemedi.'));
    }
  };

  const takeBack = async (item: FeedItem) => {
    const ok = await confirmTr(
      'İtirazı geri çek',
      `${item.displayName} · ${formatDayKeyAttributive(item.dayKey, today, yesterday)} girişine itirazın kalkar. Bu girişe bir daha itiraz edemezsin.`,
      'Geri çek'
    );
    if (!ok) return;
    setWithdrawingId(item.id);
    try {
      await withdraw.mutateAsync(item.id);
      toast({
        title: 'Geri çektin',
        body: byLevel(level, 'İtirazın kalktı.', 'İtirazın kalktı, helal.', 'İtirazın kalktı. Adamlık sende 🍆'),
        kind: 'info',
      });
    } catch (err) {
      toast({ title: 'Geri çekilemedi', body: errorText(err, 'İtiraz geri çekilemedi.'), kind: 'danger' });
    } finally {
      setWithdrawingId(null);
    }
  };

  const openAnswer = (item: FeedItem) => {
    setAnswering(item);
    setPickedUrl(null);
  };

  const pickProof = async (from: 'camera' | 'library') => {
    const picked = await photo.pick(from);
    if (picked?.url) setPickedUrl(picked.url);
  };

  const sendProof = async () => {
    if (!answering || !pickedUrl) return;
    try {
      await addProof.mutateAsync({ entryId: answering.id, proofUrl: pickedUrl });
      toast({
        title: byLevel(level, 'Kanıt eklendi', 'Kanıt gitti', 'Kanıtı koydun 🍆'),
        body: 'İtiraz kapandı, giriş sayılmaya devam ediyor.',
        kind: 'success',
      });
      setAnswering(null);
      setPickedUrl(null);
    } catch (err) {
      toast({ title: 'Kanıt gitmedi', body: errorText(err, 'Kanıt eklenemedi.'), kind: 'danger' });
    }
  };
  const pickedSource = pickedUrl ? resolveServerUrl(pickedUrl, baseUrl) : null;

  return (
    <Card>
      <Text variant="label" style={styles.sectionLabel}>
        Son girişler
      </Text>

      {detail.feed.length === 0 ? (
        <Text variant="small" faint>
          Henüz giriş yok. İlk yazan sen ol.
        </Text>
      ) : (
        <View style={styles.feedList}>
          {rows.map((item) => {
            const isMine = item.userId === meId;
            // an open itiraz explains a disputed row, an upheld one a rejected row
            const shown = item.status === 'disputed' ? 'open' : item.status === 'rejected' ? 'upheld' : null;
            const reasons = (disputesByEntry.get(item.id) ?? [])
              .filter((row) => row.status === shown)
              .map((row) => ({ id: row.id, name: names.get(row.byUserId) ?? 'Biri', reason: row.reason }));
            return (
              <FeedRow
                key={item.id}
                item={item}
                type={type}
                isMine={isMine}
                myDispute={myDisputes.get(item.id) ?? null}
                reasons={reasons}
                statusText={item.status === 'disputed' ? disputeStatusText(item, isMine, active, now) : null}
                active={active}
                now={now}
                canDispute={canDispute && inRace.has(item.userId)}
                today={today}
                yesterday={yesterday}
                tz={tz}
                zone={item.source === 'checkin' ? zones.get(item.userId) : undefined}
                level={level}
                baseUrl={baseUrl}
                onProof={onProof}
                canDelete={canDelete(item)}
                deleting={removingId === item.id}
                withdrawing={withdrawingId === item.id}
                onDelete={() => void remove(item)}
                onWithdraw={() => void takeBack(item)}
                onAnswer={() => openAnswer(item)}
                onDispute={() => {
                  setTarget(item);
                  setReason('');
                  setError(null);
                }}
              />
            );
          })}
        </View>
      )}

      {moreOlder ? (
        <View style={styles.olderFooter}>
          {olderFailed ? (
            <Text variant="tiny" faint center>
              Eski girişler gelmedi. Bir daha dene.
            </Text>
          ) : null}
          <Button
            title="Daha eski girişler"
            variant="ghost"
            size="sm"
            icon="⏬"
            loading={olderLoading}
            onPress={loadOlder}
          />
        </View>
      ) : null}

      <Sheet visible={!!target} onClose={() => setTarget(null)} title={t('dispute_button', level)}>
        <Text variant="small" muted>
          {target ? `${target.displayName} · ${formatDayKeyFriendly(target.dayKey, today, yesterday)} · ` : ''}
          {target && type ? scoreLabel(type, target.value) : ''}
        </Text>
        <Input
          label="Neden yalan?"
          placeholder="O saatte bizimleydi, yürümedi..."
          value={reason}
          onChangeText={(text) => {
            setReason(text);
            setError(null);
          }}
          multiline
          maxLength={LIMITS.DISPUTE_REASON_MAX}
          error={error}
          hint={`${reason.length}/${LIMITS.DISPUTE_REASON_MAX}`}
        />
        <Text variant="tiny" faint>
          Çoğunluk itiraz ederse sahibinin {ANSWER_HOURS} saati olur: fotoğraf eklemezse giriş yanar.
        </Text>
        <Button
          title="İtirazı gönder"
          fullWidth
          loading={dispute.isPending}
          onPress={() => void submit()}
        />
        <Button title="Vazgeç" variant="ghost" fullWidth onPress={() => setTarget(null)} />
      </Sheet>

      <Sheet visible={!!answering} onClose={() => setAnswering(null)} title="Kanıt ekle">
        <Text variant="small" muted>
          {answering ? `${formatDayKeyFriendly(answering.dayKey, today, yesterday)} · ` : ''}
          {answering && type ? scoreLabel(type, answering.value) : ''}
        </Text>
        <Text variant="small">
          {byLevel(
            level,
            'Bir fotoğraf ekle, itiraz kapansın. Giriş sayılmaya devam eder, itiraz edenlere de haber gider.',
            'Fotoğrafı koy, itiraz kapansın. Giriş sayılmaya devam eder, itiraz edenler de bir baksın.',
            'Fotoğrafı koy da ağızlar kapansın 🍆 Giriş sayılmaya devam eder, itiraz edenlere de haber gider.'
          )}
        </Text>
        {pickedUrl ? (
          <>
            {pickedSource ? (
              <Image
                source={{ uri: pickedSource }}
                style={styles.proofPreview}
                contentFit="cover"
                transition={120}
              />
            ) : null}
            <Button
              title="Kanıtı gönder"
              fullWidth
              loading={addProof.isPending}
              onPress={() => void sendProof()}
            />
            <Button
              title="Başka fotoğraf seç"
              variant="ghost"
              fullWidth
              disabled={addProof.isPending}
              onPress={() => setPickedUrl(null)}
            />
          </>
        ) : (
          <View style={styles.proofButtons}>
            {Platform.OS !== 'web' ? (
              <Button
                title="Kamera"
                icon="📷"
                variant="secondary"
                style={styles.grow}
                loading={photo.uploading}
                onPress={() => void pickProof('camera')}
              />
            ) : null}
            <Button
              title="Galeri"
              icon="🖼️"
              variant="secondary"
              style={styles.grow}
              loading={photo.uploading}
              onPress={() => void pickProof('library')}
            />
          </View>
        )}
        <Button title="Vazgeç" variant="ghost" fullWidth onPress={() => setAnswering(null)} />
      </Sheet>
    </Card>
  );
}

function FeedRow({
  item,
  type,
  isMine,
  myDispute,
  reasons,
  statusText,
  active,
  now,
  canDispute,
  today,
  yesterday,
  tz,
  zone,
  level,
  baseUrl,
  onProof,
  onDispute,
  onWithdraw,
  onAnswer,
  canDelete,
  deleting,
  withdrawing,
  onDelete,
}: {
  item: FeedItem;
  type: ChallengeType | undefined;
  isMine: boolean;
  /** where the reader's own itiraz on this entry stands, if they filed one */
  myDispute: DisputeStatus | null;
  reasons: { id: string; name: string; reason: string }[];
  statusText: string | null;
  active: boolean;
  /**
   * The screen's clock (the last fetch). The row's "x dakika önce" is read
   * against it: the compiler keeps a value computed from the item alone until
   * the item changes, and a quiet phone's row never does, so its "5 dakika
   * önce" stood for hours under a standings line saying the phone went quiet.
   */
  now: number;
  /** whether the reader may still file a new itiraz on this row (see Feed) */
  canDispute: boolean;
  today: string;
  yesterday: string;
  tz: string;
  /** on a check-in, the zone its owner's deadline is counted in when it is not `tz` */
  zone?: string;
  level: VulgarityLevel;
  baseUrl: string;
  onProof: (url: string) => void;
  onDispute: () => void;
  onWithdraw: () => void;
  onAnswer: () => void;
  canDelete: boolean;
  deleting: boolean;
  withdrawing: boolean;
  onDelete: () => void;
}) {
  const rejected = item.status === 'rejected';
  const disputed = item.status === 'disputed';
  // null for a photo on somebody else's host: the placeholder, and nothing loaded from there
  const thumb = item.proofUrl ? resolveServerUrl(item.proofUrl, baseUrl) : null;

  let chip: ReactNode = null;
  if (!isMine && !rejected) {
    if (active && myDispute === 'open') {
      chip = (
        <Chip
          label={withdrawing ? 'Çekiliyor…' : 'Geri çek'}
          color={Colors.textMuted}
          size="sm"
          onPress={withdrawing ? undefined : onWithdraw}
        />
      );
    } else if (myDispute && myDispute !== 'upheld') {
      chip = <Chip label="İtiraz ettin" color={Colors.textFaint} size="sm" />;
    } else if (canDispute) {
      // an itiraz I won on a row that counts again: the phone's reading took
      // the typed number's place, and that new number is mine to question too
      chip = <Chip label={t('dispute_button', level)} color={Colors.danger} size="sm" onPress={onDispute} />;
    }
  } else if (isMine && disputed && active) {
    chip = <Chip label="Kanıt ekle" icon="📸" color={Colors.yellow} size="sm" onPress={onAnswer} />;
  } else if (canDelete) {
    chip = (
      <Chip
        label={deleting ? 'Siliniyor…' : 'Sil'}
        icon="🗑️"
        color={Colors.textMuted}
        size="sm"
        onPress={deleting ? undefined : onDelete}
      />
    );
  }

  return (
    <View style={styles.feedRow}>
      {thumb ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Kanıtı büyüt"
          onPress={() => onProof(item.proofUrl as string)}>
          <Image
            source={{ uri: thumb }}
            style={styles.thumb}
            contentFit="cover"
            transition={120}
          />
        </Pressable>
      ) : (
        <View style={styles.thumbPlaceholder}>
          <Text style={styles.thumbEmoji}>{SOURCE_ICON[item.source] ?? '•'}</Text>
        </View>
      )}

      <View style={styles.feedBody}>
        <View style={styles.feedLine}>
          <Text variant="small" bold numberOfLines={1} style={styles.feedName}>
            {item.displayName}
            {isMine ? ' (sen)' : ''}
          </Text>
          <Text
            variant="small"
            bold
            color={rejected ? Colors.textFaint : Colors.text}
            style={rejected ? styles.struck : undefined}
            numberOfLines={1}>
            {type ? scoreLabel(type, item.value) : formatNumber(item.value)}
          </Text>
        </View>
        <Text variant="tiny" faint numberOfLines={1}>
          {formatDayKeyFriendly(item.dayKey, today, yesterday)} · {SOURCE_ICON[item.source] ?? '•'}{' '}
          {SOURCE_LABEL[item.source] ?? item.source} · {relativeTime(feedTime(item), new Date(now), tz)}
        </Text>
        {/* never cut: beside the thumb a 360 dp phone at a larger font needs more than one line (three
            while the itiraz chip stood beside it too), and a cut takes "(sende 00:30)", the part that
            matters; city and two clocks keep it short */}
        {zone ? (
          <Text variant="tiny" faint>
            {`${zoneCityTr(zone)} saatiyle ${formatTime(item.createdAt, zone)} (sende ${formatTime(item.createdAt, tz)})`}
          </Text>
        ) : null}
        {/* the owner's word on it is what a friend weighs before an itiraz; a
            note keeps its line breaks, so two lines bound it */}
        {item.note ? (
          <Text variant="tiny" muted numberOfLines={2}>
            {`“${item.note}”`}
          </Text>
        ) : null}
        {rejected ? (
          <Text variant="tiny" color={Colors.danger}>
            İptal edildi, skora sayılmıyor.
          </Text>
        ) : disputed && statusText ? (
          <Text variant="tiny" color={Colors.yellow}>
            {statusText}
          </Text>
        ) : null}
        {reasons.map((row) => (
          <Text key={row.id} variant="tiny" color={rejected ? Colors.textFaint : Colors.yellow} numberOfLines={2}>
            {`${row.name}: “${row.reason}”`}
          </Text>
        ))}
        {/* under the entry, not beside it: beside the body a chip like "Yalan Bu" squeezed the
            name to "G…" on a 360 dp phone at a larger font */}
        {chip ? <View style={styles.feedChip}>{chip}</View> : null}
      </View>
    </View>
  );
}

/* ------------------------------------------------------------------ pokes */

/**
 * Talking while the çelınc is still running.
 *
 * It is a privilege, not a button everybody has: the server only lists rivals
 * the reader is genuinely ahead of (`pokeTargets`), and pressing the button
 * opens the same choice the winner gets at the end — a handful of ready lines,
 * rendered with the real names and scores, pick one and it goes.
 *
 * Being ahead of somebody is not being in front: with three or more players
 * the one in the middle gets this card too, right under a verdict that says
 * "Geridesin", and a co-leader under "Başa baş". So only the sole leader is
 * told "Öndesin"; everyone else is told whom they are ahead of. The one in the
 * middle of three has a single name under the note, and "bunların" over one
 * name reads like a form, so the note counts the list.
 */
function PokeSection({
  id,
  challenge,
  rivals,
  cooling,
  me,
  leading,
  level,
}: {
  id: string;
  challenge: Challenge;
  rivals: ParticipantView[];
  cooling: Set<string>;
  me: ParticipantView | undefined;
  /** first on their own — the standings verdict's "öndesin" rule */
  leading: boolean;
  level: VulgarityLevel;
}) {
  const poke = usePoke(id);
  const toast = useToast();
  const [blocked, setBlocked] = useState<Record<string, number>>({});
  const [picking, setPicking] = useState<ParticipantView | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [tick, setTick] = useState(() => Date.now());

  // Keep the "x dk sonra" note honest while the screen stays open — but only
  // while a cooldown is actually running. Re-arming per tick means the chain
  // stops by itself once the last cooldown expires, instead of re-rendering
  // this card every 30 s for a value that is almost always absent.
  useEffect(() => {
    if (!Object.values(blocked).some((until) => until > Date.now())) return;
    const timer = setTimeout(() => setTick(Date.now()), 30_000);
    return () => clearTimeout(timer);
  }, [blocked, tick]);

  if (rivals.length === 0) return null;

  // One clock reading per render: `tick` is seeded from the clock and moved
  // forward by the timer above while a cooldown is running.
  const now = tick;
  const type = getChallengeType(challenge.typeKey);
  const scoreText = (value: number) => scoreLabel({ unitTr: challenge.unit }, value);

  /** The lines on offer, filled in with who is where (formatScore: the server's digits). */
  const linesFor = (rival: ParticipantView) => {
    const vars: TauntVars = {
      winner: me?.user.displayName ?? 'Sen',
      loser: rival.user.displayName,
      metric: type?.nameTr ?? challenge.title,
      winnerScore: formatScore(me?.score ?? 0),
      loserScore: formatScore(rival.score),
      diff: formatScore(Math.abs((me?.score ?? 0) - rival.score)),
      unit: challenge.unit,
      challenge: challenge.title,
    };
    return tauntsAtLevel('poke', level, challenge.metricType).map((template) => ({
      id: template.id,
      ...renderTaunt(template, vars),
    }));
  };

  const send = async (rival: ParticipantView, templateId: string) => {
    setPending(templateId);
    try {
      await poke.mutateAsync({ toUserId: rival.user.id, templateId });
      setBlocked((prev) => ({ ...prev, [rival.user.id]: Date.now() + LIMITS.POKE_COOLDOWN_MS }));
      setPicking(null);
      toast({
        title: byLevel(level, 'Gitti', 'Soktun', 'Soktun 🍆'),
        body: `${rival.user.displayName} şu an titredi.`,
        kind: 'taunt',
      });
    } catch (error) {
      if (error instanceof ApiError && error.code === 'poke_cooldown') {
        setBlocked((prev) => ({ ...prev, [rival.user.id]: Date.now() + LIMITS.POKE_COOLDOWN_MS }));
        setPicking(null);
        toast({ title: 'Çok sık oldu', body: error.message, kind: 'info' });
      } else {
        toast({ title: 'Gönderemedim', body: errorText(error, 'Gönderilemedi.'), kind: 'danger' });
      }
    } finally {
      setPending(null);
    }
  };

  return (
    <Card>
      <Text variant="label" style={styles.sectionLabel}>
        {byLevel(level, 'Mesaj gönder', 'Laf sok', 'Laf sok 🍆')}
      </Text>
      <Text variant="tiny" muted style={styles.pokeNote}>
        {leading
          ? byLevel(
              level,
              'Öndesin, bir mesaj gönderebilirsin.',
              'Öndesin, laf sokma hakkı sende.',
              'Öndesin. Laf sokma hakkı senin 🍆'
            )
          : rivals.length === 1
            ? byLevel(
                level,
                'Aşağıdakinin önündesin, ona bir mesaj gönderebilirsin.',
                'Bunun önündesin, laf sokma hakkı sende.',
                'Buna koyuyorsun. Laf sokma hakkı senin 🍆'
              )
            : byLevel(
                level,
                'Aşağıdakilerin önündesin, onlara bir mesaj gönderebilirsin.',
                'Bunların önündesin, laf sokma hakkı sende.',
                'Bunlara koyuyorsun. Laf sokma hakkı senin 🍆'
              )}
      </Text>
      <View style={styles.pokeList}>
        {rivals.map((rival) => {
          const until = blocked[rival.user.id] ?? 0;
          const coolingNow = until > now || cooling.has(rival.user.id);
          // level 1 reads "dürt" all over this card ("Dürt", "Gitti"), never the innuendo's "sok"
          const coolingText =
            until > now
              ? `${byLevel(level, 'Tekrar dürtmek', 'Tekrar sokmak', 'Tekrar sokmak')} için ${formatRemaining(until - now)}`
              : byLevel(level, 'Az önce dürttün, biraz bekle', 'Az önce soktun, biraz beklet', 'Az önce soktun, biraz beklet');
          return (
            <View key={rival.user.id} style={styles.pokeRow}>
              <Avatar emoji={rival.user.avatarEmoji} name={rival.user.displayName} size={34} />
              <View style={styles.pokeBody}>
                <Text variant="small" bold numberOfLines={1}>
                  {rival.user.displayName}
                </Text>
                <Text variant="tiny" faint numberOfLines={1}>
                  {coolingNow ? coolingText : `${scoreText(rival.score)} · ${rival.rank}. sırada`}
                </Text>
              </View>
              <Button
                title={t('poke_button', level)}
                size="sm"
                variant={coolingNow ? 'ghost' : 'secondary'}
                disabled={coolingNow}
                onPress={() => setPicking(rival)}
              />
            </View>
          );
        })}
      </View>

      <Sheet
        visible={!!picking}
        onClose={() => setPicking(null)}
        title={picking ? `${dativeTr(picking.user.displayName) ?? `${picking.user.displayName} için`} ne diyelim?` : ''}>
        {picking
          ? linesFor(picking).map((line) => (
              <Pressable
                key={line.id}
                accessibilityRole="button"
                disabled={pending !== null}
                onPress={() => void send(picking, line.id)}
                style={({ pressed }) => [styles.pokeOption, pressed && styles.pokeOptionOn]}>
                <Text variant="small" bold>
                  {line.title}
                </Text>
                <Text variant="tiny" muted>
                  {line.body}
                </Text>
              </Pressable>
            ))
          : null}
      </Sheet>
    </Card>
  );
}

/* ----------------------------------------------------------------- footer */

function FooterActions({
  id,
  detail,
  meId,
  settling,
  startedUnseen,
  onLeft,
}: {
  id: string;
  detail: ChallengeDetail;
  meId: string | null;
  /** past the end the server only waits, and leaving would void the result */
  settling: boolean;
  /**
   * `pending` here but past its start with two yeses ("Başlamış olmalı"): the
   * server starts it before it looks at a cancel (400 challenge_started), and
   * a leaver walks out of a running race
   */
  startedUnseen: boolean;
  onLeft: () => void;
}) {
  const action = useChallengeAction(id);
  const toast = useToast();
  const { challenge, me: mine } = detail;

  // A player's: an invitee says no with "Yokum", and "Ayrıl" warned them about
  // a score they never had
  const canLeave =
    (challenge.status === 'pending' || (challenge.status === 'active' && !settling)) &&
    mine?.status === 'accepted';
  // a creator who walked out was told it starts without them (403 not_participant)
  const canCancel =
    challenge.status === 'pending' && !startedUnseen && challenge.creatorId === meId && mine?.status === 'accepted';
  const finished = challenge.status === 'finished';

  // leaving a head-to-head leaves nobody to race: the server cancels it on the spot
  const leavingEndsIt = endsWithoutMe(detail.participants, meId);
  // Before the start there is no score and no ranking to drop out of: the
  // kankas are told "vazgeçti". What matters then is that the server never lets
  // a leaver back in, while a "Reddet" may be taken back.
  const notStarted = challenge.status === 'pending' && !startedUnseen;

  const run = async (kind: 'leave' | 'cancel') => {
    const ok = await confirmTr(
      kind === 'leave' ? 'Ayrılıyor musun?' : 'Çelıncı iptal et',
      kind === 'leave'
        ? leavingEndsIt
          ? 'Başka kimse kalmadığı için çelınc iptal olur, rakibine de haber gider.'
          : notStarted
            ? 'Çelınc daha başlamadı. Ayrılırsan kankalara haber gider ve bu çelınca geri dönemezsin.'
            : 'Skorun silinmez ama sıralamadan düşersin. Kankalar bunu görecek.'
        : 'Herkese iptal bildirimi gider. Emin misin?',
      kind === 'leave' ? 'Ayrıl' : 'İptal et'
    );
    if (!ok) return;
    try {
      await action.mutateAsync(kind);
      toast({
        title: kind === 'leave' ? 'Ayrıldın' : 'İptal edildi',
        body:
          kind === 'cancel'
            ? 'Çelınc kapandı.'
            : leavingEndsIt
              ? 'Rakip kalmadı, çelınc iptal oldu.'
              : notStarted
                ? 'Çelınc sensiz başlayacak.'
                : 'Bu çelınc sensiz devam ediyor.',
        kind: 'info',
      });
      onLeft();
    } catch (error) {
      toast({ title: 'Olmadı', body: errorText(error, 'İşlem yapılamadı.'), kind: 'danger' });
    }
  };

  if (!canLeave && !canCancel && !finished) return null;

  return (
    <View style={styles.footer}>
      {finished ? (
        <Button
          title="Sonuçları gör"
          icon="🏆"
          size="xl"
          fullWidth
          onPress={() => router.push({ pathname: '/challenge/[id]/results', params: { id } })}
        />
      ) : null}
      {canCancel ? (
        <Button
          title="İptal et"
          variant="danger"
          size="md"
          fullWidth
          loading={action.isPending}
          onPress={() => void run('cancel')}
        />
      ) : null}
      {canLeave ? (
        <Button
          title="Ayrıl"
          variant="ghost"
          size="md"
          fullWidth
          disabled={action.isPending}
          onPress={() => void run('leave')}
        />
      ) : null}
    </View>
  );
}

/* ----------------------------------------------------------------- styles */

const styles = StyleSheet.create({
  content: { gap: Spacing.lg, paddingVertical: Spacing.md },
  block: { borderRadius: Radius.lg },
  header: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm },
  backBtn: {
    width: 34,
    height: 34,
    borderRadius: Radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: Colors.surface,
    borderWidth: 1,
    borderColor: Colors.border,
  },
  headerTitle: { flex: 1 },
  stale: { marginTop: -Spacing.sm },

  heroTop: { flexDirection: 'row', alignItems: 'center', gap: Spacing.md },
  heroEmoji: { fontSize: 38 },
  heroBody: { flex: 1, gap: 2 },
  heroChip: { alignSelf: 'flex-start', marginTop: Spacing.xs },
  heroClock: { marginTop: Spacing.lg, gap: 2 },
  closed: { marginTop: -Spacing.sm },

  sectionLabel: { marginBottom: Spacing.md },
  verdict: { marginTop: Spacing.md },
  inviteMore: { marginTop: Spacing.md, alignSelf: 'flex-start' },

  // Two pills side by side, stretched to one height: centred, a label that
  // wraps ("İÇMEDİM / ✅") stood a line taller than its neighbour's.
  buttonRow: { flexDirection: 'row', gap: Spacing.sm },
  buttonStack: { gap: Spacing.sm },
  grow: { flex: 1 },

  actionBody: { gap: Spacing.md },
  bigValueRow: { flexDirection: 'row', alignItems: 'flex-end', gap: Spacing.sm },
  bigValueUnit: { marginBottom: 6 },
  chipRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: Spacing.sm },
  boolBlock: { gap: Spacing.sm },
  boolHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },

  feedList: { gap: Spacing.lg },
  olderFooter: { alignItems: 'center', gap: Spacing.xs, paddingTop: Spacing.md },
  proofButtons: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm },
  proofPreview: { width: '100%', height: 220, borderRadius: Radius.md, backgroundColor: Colors.surfaceHigh },
  feedRow: { flexDirection: 'row', alignItems: 'flex-start', gap: Spacing.md },
  feedBody: { flex: 1, gap: 2 },
  feedChip: { alignSelf: 'flex-start', marginTop: Spacing.xs },
  feedLine: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: Spacing.sm },
  feedName: { flexShrink: 1 },
  struck: { textDecorationLine: 'line-through' },
  thumb: { width: 44, height: 44, borderRadius: Radius.sm, backgroundColor: Colors.surfaceHigh },
  thumbPlaceholder: {
    width: 44,
    height: 44,
    borderRadius: Radius.sm,
    backgroundColor: Colors.surfaceHigh,
    alignItems: 'center',
    justifyContent: 'center',
  },
  thumbEmoji: { fontSize: 18 },
  proofFull: { width: '100%', height: 380, borderRadius: Radius.md, backgroundColor: Colors.surfaceHigh },

  pokeList: { gap: Spacing.md },
  pokeNote: { marginBottom: Spacing.sm },
  pokeOption: {
    gap: 2,
    padding: Spacing.md,
    borderRadius: Radius.md,
    borderWidth: 1,
    borderColor: Colors.border,
    backgroundColor: Colors.surface,
    marginBottom: Spacing.sm,
  },
  pokeOptionOn: { borderColor: Colors.accent, backgroundColor: Colors.surfaceHigh },
  pokeRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm },
  pokeBody: { flex: 1, gap: 2 },

  footer: { gap: Spacing.sm, marginTop: Spacing.sm },
});
