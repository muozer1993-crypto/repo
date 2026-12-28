import type { ChallengeType, ParticipantView, RematchView, Taunt, VulgarityLevel } from '@koydum/shared';
import { getChallengeType, scoreLabel, t } from '@koydum/shared';
import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { Animated, Easing, Platform, Pressable, Share, StyleSheet, View } from 'react-native';

import { Avatar } from '@/components/Avatar';
import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { Chip } from '@/components/Chip';
import { EmptyState } from '@/components/EmptyState';
import { Skeleton } from '@/components/Loading';
import { Screen } from '@/components/Screen';
import { Standings } from '@/components/Standings';
import { TauntBubble } from '@/components/TauntBubble';
import { Text } from '@/components/Text';
import { useToast } from '@/components/Toast';
import { useChallenge, useRematch, useResults } from '@/hooks/queries';
import { ApiError } from '@/lib/api';
import { useInviteLink } from '@/hooks/useInviteLink';
import { usePullRefresh } from '@/hooks/usePullRefresh';
import { useChallengeTimezone } from '@/hooks/useTimezone';
import { useAuth, useLevel } from '@/store/auth';
import { Colors, Radius, Spacing } from '@/theme';
import { USE_NATIVE_DRIVER, useAnimatedValue, useReducedMotion } from '@/utils/animation';
import { errorText } from '@/utils/errors';
import { dateRange, relativeTime } from '@/utils/format';
import {
  BEHIND_THE_TIE,
  BEHIND_THE_TIE_REMATCH_OPEN,
  REMATCH_WINNER,
  TAUNT_ALL,
  TAUNT_ALL_DONE,
  TAUNT_ALL_ICON,
  TAUNT_CTA,
  TAUNT_DONE_CHIP,
  byLevel,
} from '@/utils/levelCopy';
import { MEDALS, resultShareText } from '@/utils/shareText';

/* ------------------------------------------------------------------- copy */

/** Instruction under the "laf hakkı senin" header — the headline already carries the gloat. */
const TAUNT_PROMPT: Record<VulgarityLevel, string> = {
  1: 'Kime mesaj göndereceğini seç.',
  2: 'Kimden başlayalım? Seç, lafı biz yazarız.',
  3: 'Kimden başlayalım? Lafı biz yazdık, suç senin 🍆',
};

/**
 * In place of TAUNT_PROMPT when every loser is behind a block (either way):
 * `canTaunt` lists none of them, no row has a button, and the server would
 * answer a laf with 403 `blocked` anyway, which already says as much.
 */
const BLOCKED_TAUNT: Record<VulgarityLevel, string> = {
  1: 'Aranızda engel olduğu için mesaj gönderilemiyor.',
  2: 'Aranızda engel var, laf gitmez.',
  3: 'Aranızda engel var, bu sefer laf yok 🍆',
};

/** The winner's line under the title when no laf can go out (BLOCKED_TAUNT). */
const WIN_SUB_NO_TAUNT: Record<VulgarityLevel, string> = {
  1: 'Tebrikler, bu çelınc senin.',
  2: 'Bu çelınc senin. Bi hafta anlatma hakkın var.',
  3: 'Bu çelınc senin. Bıktırana kadar anlat 🍆',
};

const WIN_TITLE: Record<VulgarityLevel, string> = {
  1: 'KAZANDIN',
  2: 'KOYDUN LAN',
  3: 'SAPLADIN 🍆',
};

const TIE_TITLE: Record<VulgarityLevel, string> = {
  1: 'BERABERE',
  2: 'BERABERE LAN',
  3: 'KİMSE KOYAMADI',
};

const TIE_SUB: Record<VulgarityLevel, string> = {
  1: 'Kimse öne geçemedi. Rövanş açabilirsin.',
  2: 'Kimse öne geçemedi. Rövanş aç, böyle yarım kalmasın.',
  3: 'Ortada sahipsiz bir 🍆 kaldı. Rövanş aç.',
};

/** Once a rematch exists the button below leads to it; "aç" would ask for a second one. */
const TIE_SUB_REMATCH_OPEN: Record<VulgarityLevel, string> = {
  1: 'Kimse öne geçemedi. Rövanşı aşağıda.',
  2: 'Kimse öne geçemedi. Rövanşı aşağıda, oraya bak.',
  3: 'Ortada sahipsiz bir 🍆 kaldı. Rövanşı aşağıda, oraya bak.',
};

const WATCHER_SUB: Record<VulgarityLevel, string> = {
  1: 'Bu çelıncta yarışmadın, sonuç aşağıda.',
  2: 'Sen bu çelınca girmedin, sadece izledin.',
  3: 'Sen çekirdek çitleyip izledin, iş bitti 🍆',
};

/**
 * In place of the watcher's line for somebody who walked out: they may have
 * played for days (their entries still show on the detail), so "only watched"
 * would be a lie. An invitee's "Ayrıl" is `left` too, with nothing played, so
 * nothing here claims they did either.
 */
const LEFT_SUB: Record<VulgarityLevel, string> = {
  1: 'Bu çelınctan ayrılmıştın, sonuç aşağıda.',
  2: 'Sen ayrılmıştın zaten, sonuç bu.',
  3: 'Sen kaçmıştın 🐔 Merak edip gelmişsin, sonuç bu.',
};

const NO_REWARD: Record<VulgarityLevel, string> = {
  1: 'Ödül yazılmamış ama laf hakkı senin.',
  2: 'Ödül yok lan ama laf hakkı senin, kullan.',
  3: 'Ödül yazmamışlar. Olsun, elinde 🍆 var.',
};

/**
 * The loser's card when neither stake is written. A plain loser reads
 * `challenge_finished_lost` right under it ("Bu sefer olmadı.", "Yedin."), so
 * this does not say the same first.
 */
const NO_PENALTY: Record<VulgarityLevel, string> = {
  1: 'Ceza yazılmamış. Sadece gurur meselesi.',
  2: 'Ceza yazılmamış, ucuz kurtuldun.',
  3: 'Ceza yazmamışlar. Yediğin yeter zaten 🍆',
};

/**
 * The shame header's line while no taunt has arrived: "the winner's laf is
 * below" would point at an empty card. Conditional, so it stays true after the
 * card below gives up on the winner too.
 */
const SHAME_WAITING_SUB: Record<VulgarityLevel, string> = {
  1: 'Kazanan bir not bırakırsa aşağıda görürsün.',
  2: 'Laf gelirse aşağıda görürsün, şimdilik ses yok.',
  3: 'Laf gelirse aşağıda görürsün. Ses yok, bi şey hazırlıyo 🍆',
};

/**
 * Under the rematch button: the server only invites friends, so a group rival
 * met through somebody else stays out. The final table is where they are added.
 */
const LEFT_OUT_NOTE = (level: VulgarityLevel, names: string[]): string => {
  const who = names.join(', ');
  if (names.length > 1) {
    return byLevel(
      level,
      `${who} arkadaş listende değil, rövanşa davet edilmezler. Eklemek için tablodan adlarına dokun.`,
      `${who} kankan değil, rövanşa çağrılmazlar. Tablodan adlarına dokun, ekle.`,
      `${who} kankan değil, rövanşa çağrılmazlar. Tablodan adlarına dokun, ekle de onlar da yesin 🍆`
    );
  }
  return byLevel(
    level,
    `${who} arkadaş listende değil, rövanşa davet edilmez. Eklemek için tablodan adına dokun.`,
    `${who} kankan değil, rövanşa çağrılmaz. Tablodan adına dokun, ekle.`,
    `${who} kankan değil, rövanşa çağrılmaz. Tablodan adına dokun, ekle de o da yesin 🍆`
  );
};

/**
 * Under the rematch button: a friend the clock difference would leave a
 * check-in short in a rematch opened now. The server does not invite them;
 * with them as its creator the bar is their own days.
 */
const ZONE_SHORT_NOTE = (level: VulgarityLevel, names: string[]): string => {
  const who = names.join(', ');
  if (names.length > 1) {
    return byLevel(
      level,
      `Saat farkı yüzünden ${who} şimdi açacağın rövanşta eksik check-in günüyle kalır, davet edilmezler. Rövanşı onlardan biri açabilir.`,
      `Saat farkından ${who} bu rövanşta eksik günle kalır, çağrılmazlar. Rövanşı onlardan biri açsın.`,
      `Saat farkından ${who} bu rövanşta eksik günle kalır, çağrılmazlar. Rövanşı onlardan biri açsın, orada yesinler 🍆`
    );
  }
  return byLevel(
    level,
    `Saat farkı yüzünden ${who} şimdi açacağın rövanşta eksik check-in günüyle kalır, davet edilmez. Rövanşı o açabilir.`,
    `Saat farkından ${who} bu rövanşta eksik günle kalır, çağrılmaz. Rövanşı o açsın.`,
    `Saat farkından ${who} bu rövanşta eksik günle kalır, çağrılmaz. Rövanşı o açsın, orada yesin 🍆`
  );
};

/** In place of the rematch button once a rematch exists: where it takes me. */
const rematchLinkTitle = (rematch: RematchView): string => {
  if (rematch.status === 'finished') return 'Rövanşın sonucu';
  return rematch.myStatus === 'invited' ? 'Rövanş daveti sende' : 'Rövanşa git';
};

/** Under it: whose rematch it is and where I stand in it. */
const rematchLinkNote = (rematch: RematchView, meId: string | null): string => {
  if (rematch.status === 'finished') return 'Rövanş da oynandı, sonucu orada.';
  if (rematch.myStatus === 'invited') return `${rematch.creatorName} rövanş açtı, davet sende.`;
  if (rematch.creatorId === meId) return 'Rövanşı sen açtın, davetler gitti.';
  return `${rematch.creatorName} rövanş açtı, sen de içindesin.`;
};

/** Under the winner's laf: the loser's one answer (the server allows exactly one). */
const REPLY_CTA: Record<VulgarityLevel, string> = {
  1: 'Cevap yaz',
  2: 'Cevap ver',
  3: 'Lafı geri sok 🍆',
};

/** In a tie the co-leaders may have a go at each other, once each. */
const TIE_CTA: Record<VulgarityLevel, string> = {
  1: 'Mesaj bırak',
  2: 'Laf at',
  3: 'Laf at 🍆',
};

const TIE_DONE: Record<VulgarityLevel, string> = {
  1: 'Mesajını bıraktın.',
  2: 'Lafını attın, sıra onda.',
  3: 'Lafını soktun, sıra onda 🍆',
};

/** Both sides had their one go: nobody's turn any more. */
const TIE_EVEN: Record<VulgarityLevel, string> = {
  1: 'Mesajını bıraktın, ödeştiniz.',
  2: 'Lafını attın, ödeştiniz.',
  3: 'Lafını soktun, ödeştiniz 🍆',
};

/**
 * After this long without a word, "bekle" stops being honest: the winner has
 * had their reminder (the server sends it from two hours on) and ignored it.
 */
const WAIT_GIVES_UP_MS = 24 * 60 * 60_000;

const WAIT_SUB = (level: VulgarityLevel, winner: string, gaveUp: boolean, rematchOpen: boolean): string => {
  if (gaveUp && rematchOpen) {
    if (level === 1) return `${winner} bir şey yazmadı, unuttu galiba. Rövanşı aşağıda.`;
    if (level === 3) return `${winner} unuttu galiba, lafını bile atamadı 🍆 Rövanşı aşağıda, oraya bak.`;
    return `${winner} unuttu galiba. Rövanşı aşağıda, oraya bak.`;
  }
  if (gaveUp) {
    if (level === 1) return `${winner} bir şey yazmadı, unuttu galiba. İstersen rövanş aç, bu sefer sen kazan.`;
    if (level === 3) return `${winner} unuttu galiba, lafını bile atamadı 🍆 Rövanş aç, bu sefer sen konuş.`;
    return `${winner} unuttu galiba. Rövanş aç, bu sefer sen konuş.`;
  }
  if (level === 1) return `${winner} henüz bir şey yazmadı. Belki nazik davranıyor.`;
  if (level === 3) return `${winner} daha yazmadı. Ya unuttu ya süslüyo 🍆`;
  return `${winner} daha ağzını açmadı. Hayra yorma.`;
};

/* ------------------------------------------------------------------ utils */

/** Springs a block up into place once, `delay` ms after mount; under reduce motion it is simply there. */
function useRise(delay: number): Animated.Value {
  const reduced = useReducedMotion();
  const value = useAnimatedValue(reduced ? 1 : 0);
  useEffect(() => {
    if (reduced) {
      value.setValue(1);
      return;
    }
    const animation = Animated.spring(value, {
      toValue: 1,
      delay,
      friction: 7,
      tension: 55,
      useNativeDriver: USE_NATIVE_DRIVER,
    });
    animation.start();
    return () => animation.stop();
  }, [delay, reduced, value]);
  return value;
}

function riseStyle(value: Animated.Value, distance = 28) {
  return {
    opacity: value,
    transform: [
      { translateY: value.interpolate({ inputRange: [0, 1], outputRange: [distance, 0] }) },
      { scale: value.interpolate({ inputRange: [0, 1], outputRange: [0.94, 1] }) },
    ],
  };
}

/* ----------------------------------------------------------------- screen */

export default function ResultsScreen() {
  const params = useLocalSearchParams<{ id: string }>();
  const id = typeof params.id === 'string' ? params.id : '';
  const level = useLevel();
  const me = useAuth((s) => s.me);
  const meId = me?.id ?? null;
  const toast = useToast();
  const { freshLink } = useInviteLink();

  const query = useResults(id);
  // the detail query is the authority on "one taunt per loser"; it is usually
  // already cached because we arrive from the challenge screen
  const detail = useChallenge(id);
  // the dates as the çelınc screen shows them: in the zone it was played in
  const tz = useChallengeTimezone(detail.data);
  const rematch = useRematch(id);
  const pull = usePullRefresh(() => Promise.all([query.refetch(), detail.refetch()]));

  const back = () => (router.canGoBack() ? router.back() : router.replace('/(app)/(tabs)'));
  // "Çelınca dön": back down to the çelınc these results were opened from, or
  // in their place when a push opened them alone. A navigate reuses only the
  // screen in front, so it stacked a second çelınc over the results.
  const backToChallenge = () => router.dismissTo({ pathname: '/challenge/[id]', params: { id } });

  /** Without `to` the picker asks who it is for. */
  const openTaunt = (to?: string) => {
    router.push({ pathname: '/challenge/[id]/taunt', params: to ? { id, to } : { id } });
  };

  const openProfile = (userId: string) => {
    router.push({ pathname: '/user/[id]', params: { id: userId } });
  };

  /** A rematch that exists: its çelınc while it is on, its result once it is over. */
  const openRematch = (target: RematchView) => {
    if (target.status === 'finished') {
      router.push({ pathname: '/challenge/[id]/results', params: { id: target.id } });
    } else {
      router.push({ pathname: '/challenge/[id]', params: { id: target.id } });
    }
  };

  const startRematch = async () => {
    try {
      const { challenge: created, invited } = await rematch.mutateAsync();
      if (Platform.OS !== 'web') void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy);
      toast({
        title: 'Rövanş açıldı',
        // only the people the server really invited: non-friends stay out
        body:
          invited && invited.length > 0
            ? `Davet gitti: ${invited.map((user) => user.displayName).join(', ')}.`
            : 'Yeni çelınc kuruldu, davetler gitti.',
        kind: 'success',
      });
      router.replace({ pathname: '/challenge/[id]', params: { id: created.id } });
    } catch (error) {
      // The other side opened one while this screen still offered the button
      // (or I did, from another phone): the server names it, the fresh results
      // say where it is, and the tap lands there instead of on a dead end.
      if (error instanceof ApiError && (error.code === 'rematch_exists' || error.code === 'already_rematched')) {
        const fresh = await query.refetch();
        const existing = fresh.data?.rematch;
        if (existing) {
          toast({ title: 'Rövanş zaten var', body: error.message, kind: 'info' });
          openRematch(existing);
          return;
        }
      }
      toast({ title: 'Olmadı', body: errorText(error, 'Rövanş açılamadı.'), kind: 'danger' });
    }
  };

  // a link without an id leaves the query disabled: guard before the skeleton
  if (!id) {
    return (
      <Screen scroll contentStyle={styles.content}>
        <Header onBack={back} title="Sonuç" />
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
        <Header onBack={back} title="Sonuç" />
        <Skeleton height={64} style={styles.block} />
        <Skeleton height={210} style={styles.block} />
        <Skeleton height={160} style={styles.block} />
      </Screen>
    );
  }

  if (query.isError || !query.data) {
    const err = query.error;
    const missing = err instanceof ApiError && err.status === 404;
    const early = err instanceof ApiError && (err.status === 409 || err.code === 'not_finished');
    return (
      <Screen scroll contentStyle={styles.content}>
        <Header onBack={back} title="Sonuç" />
        <EmptyState
          emoji={missing ? '🫥' : early ? '⏳' : '📡'}
          title={missing ? 'Böyle bir çelınc yok' : early ? 'Çelınc daha bitmedi' : 'Sonuç gelmedi'}
          subtitle={
            missing
              ? 'Ya silindi ya da bu çelıncın içinde değilsin.'
              : early
                ? 'Çelınc bitince sonuç burada olur.'
                : errorText(err, 'Sunucuya ulaşamadım.')
          }
          actionLabel={missing ? 'Listeye dön' : early ? 'Çelınca dön' : 'Tekrar dene'}
          onAction={() => {
            if (missing) back();
            else if (early) backToChallenge();
            else void query.refetch();
          }}
        />
      </Screen>
    );
  }

  const { challenge, standings, taunts, rematchLeftOut, rematchZoneShort, rematchInvitable } = query.data;
  const type: ChallengeType | undefined = getChallengeType(challenge.typeKey);
  const scoreText = (value: number) => scoreLabel({ unitTr: challenge.unit }, value);

  if (challenge.status !== 'finished') {
    return (
      <Screen scroll contentStyle={styles.content}>
        <Header onBack={back} title="Sonuç" />
        <EmptyState
          emoji={challenge.status === 'cancelled' ? '🚫' : '⏳'}
          title={challenge.status === 'cancelled' ? 'Bu çelınc iptal edildi' : 'Çelınc daha bitmedi'}
          subtitle={
            challenge.status === 'cancelled'
              ? 'Sonuç yazılmadı. İstersen yeni bir tane aç.'
              : 'Bitiş saatini bekle, sonuç o zaman yazılır.'
          }
          actionLabel="Çelınca dön"
          onAction={() => backToChallenge()}
        />
      </Screen>
    );
  }

  const players = standings.filter((p) => p.status === 'accepted');
  const ranked = [...players].sort((a, b) => a.rank - b.rank || b.days - a.days);
  const mine = standings.find((p) => p.user.id === meId) ?? null;
  const isPlayer = mine?.status === 'accepted';
  const iWon = !!meId && challenge.winnerId === meId;
  const tieAtTop = challenge.isTie || (!challenge.winnerId && !!ranked.length);
  // The co-leaders drew with each other, not with whoever finished behind them:
  // for that player it is a loss (the Karne says so too), penalty included.
  const behindTie = tieAtTop && isPlayer && (mine?.rank ?? 1) > 1;
  const isTie = tieAtTop && !behindTie;
  const winner = ranked.find((p) => p.isWinner) ?? (challenge.winnerId ? ranked.find((p) => p.user.id === challenge.winnerId) : undefined);

  // losers = everybody who played, is not me and is not the winner
  const losers = ranked.filter((p) => p.user.id !== meId && !p.isWinner);
  const taunted = new Set<string>();
  for (const row of detail.data?.canTaunt ?? []) if (row.done) taunted.add(row.toUserId);
  for (const sent of taunts) if (sent.fromUserId === meId) taunted.add(sent.toUserId);
  // The finished detail's `canTaunt` is who the winner can still reach: a loser
  // with a block between us is not in it, and a laf at them only earns 403
  // `blocked`. Until that detail is here, everybody is offered as before. In a
  // tie it lists the other co-leaders the same way, but only a server that says
  // so (`canTauntCoversTie`): an older one lists nobody for a tie.
  const finished = detail.data?.challenge.status === 'finished' ? detail.data : undefined;
  const tauntable = finished && (!tieAtTop || finished.canTauntCoversTie) ? finished.canTaunt : undefined;
  const reachable = (userId: string) => !tauntable || tauntable.some((row) => row.toUserId === userId);
  const pendingLosers = losers.filter((l) => !taunted.has(l.user.id) && reachable(l.user.id));
  // every loser behind a block: "Kime koyacağını seç" over rows without a button
  const noneReachable =
    iWon && losers.length > 0 && !losers.some((l) => reachable(l.user.id) || taunted.has(l.user.id));

  // the winner's laf to me; replies and a tie's lafs travel the other ways
  const received: Taunt | undefined =
    meId && challenge.winnerId
      ? taunts.find((x) => x.toUserId === meId && x.fromUserId === challenge.winnerId)
      : undefined;
  // my one answer to it, once given
  const myReply: Taunt | undefined =
    meId && challenge.winnerId
      ? taunts.find((x) => x.fromUserId === meId && x.toUserId === challenge.winnerId)
      : undefined;
  // the winner's view: each loser's answer, by who gave it
  const replies = new Map<string, Taunt>();
  if (iWon) for (const x of taunts) if (x.toUserId === meId) replies.set(x.fromUserId, x);
  // A tie gives nobody "KOYDUM MU?", but whoever shares first place may have a
  // go at the others who do; somebody behind them has nothing to talk about.
  const sharingFirst =
    tieAtTop && isPlayer && mine?.rank === 1 ? ranked.filter((p) => p.user.id !== meId && p.rank === 1) : [];
  // and not across a block, either way: "Laf at" would only earn 403 `blocked`
  const coLeaders = sharingFirst.filter((p) => reachable(p.user.id));
  const tiePending = coLeaders.filter((p) => !taunted.has(p.user.id));
  const tieReceived = sharingFirst.length > 0 ? taunts.filter((x) => x.toUserId === meId) : [];
  // every co-leader already had their one go at me: it is nobody's turn
  const tieAnswered =
    coLeaders.length > 0 &&
    coLeaders.every((p) => taunts.some((x) => x.fromUserId === p.user.id && x.toUserId === meId));
  // the server's list (an older one sends none, and then nothing is claimed)
  const leftOut = ranked.filter((p) => p.user.id !== meId && (rematchLeftOut ?? []).includes(p.user.id));
  const zoneShort = ranked.filter((p) => p.user.id !== meId && (rematchZoneShort ?? []).includes(p.user.id));
  // One rematch per group: once one I am in or invited to exists, the button
  // leads there instead of opening a second that invites the same friends twice.
  // The server never sends a cancelled one (nobody can join it).
  const nextRound = query.data.rematch && query.data.rematch.status !== 'cancelled' ? query.data.rematch : null;
  // nobody left to invite would only earn a 400; an older server sends no count
  const nobodyToInvite = !nextRound && rematchInvitable === 0;
  const tieSub = nextRound ? TIE_SUB_REMATCH_OPEN[level] : TIE_SUB[level];
  const senderOf = (taunt: Taunt): ParticipantView | undefined =>
    standings.find((p) => p.user.id === taunt.fromUserId);

  // the last fetch is the clock: a pure read, unlike `Date.now()` in render, and
  // plenty fresh for a line that flips after a day
  const finalizedMs = challenge.finalizedAt ? Date.parse(challenge.finalizedAt) : Number.NaN;
  const waitGaveUp = Number.isFinite(finalizedMs) && query.dataUpdatedAt - finalizedMs >= WAIT_GIVES_UP_MS;

  // how far behind the winner (or a tie's shared top score) I finished / how far
  // ahead of the runner-up I did
  const runnerUp = losers[0];
  const leader = winner ?? (behindTie ? ranked[0] : undefined);
  const loserGap = leader && mine ? Math.abs(leader.score - mine.score) : 0;
  const winnerGap = mine && runnerUp ? Math.abs(mine.score - runnerUp.score) : 0;

  // The wizard sends one stake, and its catalog suggestion is a reward the loser
  // pays ("Kaybeden herkese döner ısmarlar"): with no penalty written, the loser's
  // card names that reward rather than "Ceza yazılmamış" right above it.
  const rewardLabel = behindTie ? 'Öndekilerin ödülü' : 'Kazananın ödülü';
  const stakeIsReward = !challenge.penaltyText && !!challenge.rewardText;

  // The group lives in WhatsApp: a screenshot carries the gloat but not the way
  // in, so the text goes with my invite link for whoever is not on KOYDUM yet.
  const shareResult = async () => {
    // the address as the server tells it now: the tunnel may have moved since it was read
    const link = await freshLink();
    const message = resultShareText({
      level,
      title: challenge.title || type?.nameTr || 'Çelınc',
      typeEmoji: type?.emoji ?? '🎯',
      range: dateRange(challenge.startsAt, challenge.endsAt, tz),
      ranked: ranked.map((p) => ({ rank: p.rank, name: p.user.displayName, score: scoreText(p.score) })),
      isTie: tieAtTop,
      winnerName: winner?.user.displayName ?? null,
      iWon,
      myRank: mine?.rank ?? 0,
      link,
    });
    if (Platform.OS === 'web') {
      // react-native-web's Share is not reliable in every browser; copying always works
      try {
        await Clipboard.setStringAsync(message);
        toast({ title: 'Kopyalandı', body: 'WhatsApp grubuna yapıştır gitsin.', kind: 'success' });
      } catch {
        toast({ title: 'Kopyalanamadı', body: 'Ekran görüntüsü alıp at, o da olur.', kind: 'danger' });
      }
      return;
    }
    try {
      await Share.share({ message });
    } catch {
      toast({ title: 'Paylaşılamadı', body: 'Ekran görüntüsü alıp at, o da olur.', kind: 'danger' });
    }
  };

  return (
    <Screen
      scroll
      glow
      onRefresh={pull.onRefresh}
      refreshing={pull.refreshing}
      contentStyle={styles.content}
      bottomInset={Spacing.xxl}>
      <Header onBack={back} title={challenge.title || type?.nameTr || 'Sonuç'} />

      {iWon ? (
        <WinnerHeader level={level} noTaunt={noneReachable} />
      ) : isTie && isPlayer ? (
        <NeutralHeader title={TIE_TITLE[level]} subtitle={tieSub} emoji="🤝" />
      ) : behindTie ? (
        <ShameHeader
          level={level}
          waiting={false}
          subtitle={nextRound ? BEHIND_THE_TIE_REMATCH_OPEN[level] : BEHIND_THE_TIE[level]}
        />
      ) : isPlayer ? (
        <ShameHeader level={level} waiting={!received} />
      ) : (
        // a tie is still news to somebody who left or watched, but the rematch
        // TIE_SUB offers is for the players only
        <NeutralHeader
          title={tieAtTop ? TIE_TITLE[level] : 'ÇELINC BİTTİ'}
          subtitle={mine?.status === 'left' ? LEFT_SUB[level] : WATCHER_SUB[level]}
          emoji={tieAtTop ? '🤝' : '🏁'}
        />
      )}

      {/* --------------------------------------------------------- podium */}
      {ranked.length > 0 ? (
        <Card padded={false} style={styles.podiumCard}>
          {iWon ? <Confetti polite={level === 1} /> : null}
          <Podium ranked={ranked} meId={meId} scoreText={scoreText} celebrate={iWon} />
        </Card>
      ) : null}

      {/* -------------------------------------------------- taunt received */}
      {/* nobody may send one to whoever finished behind a tie */}
      {!iWon && !tieAtTop && isPlayer ? (
        received ? (
          <>
            <TauntBubble
              loud
              title={received.title}
              body={received.body}
              fromName={senderOf(received)?.user.displayName ?? winner?.user.displayName}
              fromEmoji={senderOf(received)?.user.avatarEmoji ?? winner?.user.avatarEmoji}
              timeLabel={relativeTime(received.createdAt, undefined, tz)}
            />
            {myReply ? (
              <TauntBubble
                title={myReply.title}
                body={myReply.body}
                fromName={mine?.user.displayName ?? me?.displayName}
                fromEmoji={mine?.user.avatarEmoji ?? me?.avatarEmoji}
                timeLabel={relativeTime(myReply.createdAt, undefined, tz)}
                style={styles.replyBubble}
              />
            ) : (
              <Button
                title={REPLY_CTA[level]}
                icon="💬"
                variant="secondary"
                size="lg"
                fullWidth
                onPress={() => openTaunt(received.fromUserId)}
              />
            )}
          </>
        ) : (
          <Card edgeColor={Colors.accentDim}>
            <Text variant="title">Daha sesi çıkmadı</Text>
            <Text variant="small" muted style={styles.gap}>
              {WAIT_SUB(level, winner?.user.displayName ?? 'Kazanan', waitGaveUp, nextRound !== null)}
            </Text>
          </Card>
        )
      ) : null}

      {/* ------------------------------------------- a tie's lafs to me */}
      {tieReceived.map((taunt) => (
        <TauntBubble
          key={taunt.id}
          title={taunt.title}
          body={taunt.body}
          fromName={senderOf(taunt)?.user.displayName}
          fromEmoji={senderOf(taunt)?.user.avatarEmoji}
          timeLabel={relativeTime(taunt.createdAt, undefined, tz)}
        />
      ))}

      {/* ------------------------------------------------------ standings */}
      <Card>
        <Text variant="label" style={styles.sectionLabel}>
          Final tablosu
        </Text>
        <Standings participants={standings} type={type} meId={meId} finished onPressUser={openProfile} />
        {isPlayer && !iWon && !isTie && leader ? (
          <Text variant="small" bold color={Colors.accent} style={styles.gapLine}>
            {winner ? `${winner.user.displayName} ile` : 'Öndekilerle'} aranda {scoreText(loserGap)} fark var.
          </Text>
        ) : null}
        {isPlayer && iWon && runnerUp ? (
          <Text variant="small" bold color={Colors.success} style={styles.gapLine}>
            En yakın takipçin {runnerUp.user.displayName}, arada {scoreText(winnerGap)} var.
          </Text>
        ) : null}
      </Card>

      {/* -------------------------------------------------- winner actions */}
      {iWon ? (
        <Card edgeColor={Colors.accent} glow>
          <Text variant="label" style={styles.sectionLabel}>
            Laf hakkı senin
          </Text>
          <Text variant="small" muted>
            {noneReachable ? BLOCKED_TAUNT[level] : TAUNT_PROMPT[level]}
          </Text>

          <View style={styles.prize}>
            <Text variant="small">
              🎁 <Text variant="small" bold>{challenge.rewardText || NO_REWARD[level]}</Text>
            </Text>
          </View>

          {losers.length === 0 ? (
            <Text variant="small" faint style={styles.gap}>
              Kaybeden yok, mesaj gidecek kimse kalmamış.
            </Text>
          ) : (
            <View style={styles.loserList}>
              {losers.map((loser) => {
                const done = taunted.has(loser.user.id);
                const reply = replies.get(loser.user.id);
                return (
                  <View key={loser.user.id} style={styles.loserRow}>
                    <Avatar
                      emoji={loser.user.avatarEmoji}
                      name={loser.user.displayName}
                      size={38}
                      ring={done ? Colors.success : Colors.accentDim}
                    />
                    <View style={styles.grow}>
                      <Text variant="small" bold numberOfLines={1}>
                        {loser.user.displayName}
                      </Text>
                      <Text variant="tiny" muted numberOfLines={1}>
                        {loser.rank}. · {scoreText(loser.score)}
                      </Text>
                      {reply ? (
                        <Text variant="tiny" color={Colors.info} numberOfLines={3} style={styles.replyLine}>
                          💬 {reply.body}
                        </Text>
                      ) : null}
                    </View>
                    {done ? (
                      <Chip
                        label={TAUNT_DONE_CHIP[level]}
                        icon="✅"
                        color={Colors.success}
                        size="sm"
                      />
                    ) : reachable(loser.user.id) ? (
                      <Button
                        title={TAUNT_CTA[level]}
                        size="sm"
                        onPress={() => openTaunt(loser.user.id)}
                      />
                    ) : null}
                  </View>
                );
              })}
            </View>
          )}

          {pendingLosers.length > 1 ? (
            <Button
              title={TAUNT_ALL[level]}
              variant="yellow"
              size="lg"
              fullWidth
              icon={TAUNT_ALL_ICON[level]}
              style={styles.gap}
              onPress={() => openTaunt('all')}
            />
          ) : null}
          {losers.some((loser) => reachable(loser.user.id)) && pendingLosers.length === 0 ? (
            <Text variant="small" color={Colors.success} bold style={styles.gap}>
              {TAUNT_ALL_DONE[level]}
            </Text>
          ) : null}
        </Card>
      ) : null}

      {/* --------------------------------------------------- loser actions */}
      {!iWon && isPlayer ? (
        <Card edgeColor={isTie ? Colors.info : Colors.danger}>
          <Text variant="label" style={styles.sectionLabel}>
            {isTie ? 'Ortada kalan hesap' : stakeIsReward ? rewardLabel : 'Ceza'}
          </Text>
          {isTie ? (
            <>
              <Text variant="small" muted>
                {tieSub}
              </Text>
              {tiePending.length > 0 ? (
                <Button
                  title={TIE_CTA[level]}
                  icon="💬"
                  size="lg"
                  fullWidth
                  style={styles.gap}
                  // one co-leader is the usual tie; more and the picker asks who
                  onPress={() => openTaunt(tiePending.length === 1 ? tiePending[0].user.id : undefined)}
                />
              ) : coLeaders.length > 0 ? (
                <Text variant="small" color={Colors.success} bold style={styles.gap}>
                  {tieAnswered ? TIE_EVEN[level] : TIE_DONE[level]}
                </Text>
              ) : null}
            </>
          ) : (
            <>
              {challenge.penaltyText ? (
                <>
                  <Text variant="small" color={Colors.danger}>
                    💀 <Text variant="small" bold color={Colors.danger}>{challenge.penaltyText}</Text>
                  </Text>
                  {challenge.rewardText ? (
                    <Text variant="tiny" muted style={styles.gap}>
                      {rewardLabel}: {challenge.rewardText}
                    </Text>
                  ) : null}
                </>
              ) : challenge.rewardText ? (
                // under the label that names whose reward it is
                <Text variant="small">
                  🎁 <Text variant="small" bold>{challenge.rewardText}</Text>
                </Text>
              ) : (
                <Text variant="small" color={Colors.danger}>
                  💀 <Text variant="small" bold color={Colors.danger}>{NO_PENALTY[level]}</Text>
                </Text>
              )}
              {/* its lines promise a winner's laf, and behind a tie none is coming */}
              {behindTie ? null : (
                <Text variant="small" muted style={styles.gap}>
                  {t('challenge_finished_lost', level)}
                </Text>
              )}
            </>
          )}
        </Card>
      ) : null}

      {/* -------------------------------------------------------- summary */}
      <Card>
        <Text variant="label" style={styles.sectionLabel}>
          Çelınc özeti
        </Text>
        <View style={styles.summaryRow}>
          <Text style={styles.summaryEmoji}>{type?.emoji ?? '🎯'}</Text>
          <View style={styles.grow}>
            <Text variant="lead" numberOfLines={2}>
              {challenge.title || type?.nameTr || 'Çelınc'}
            </Text>
            <Text variant="tiny" muted numberOfLines={1}>
              {type?.nameTr ?? challenge.metricType} · {challenge.unit}
            </Text>
            <Text variant="tiny" muted numberOfLines={1}>
              {dateRange(challenge.startsAt, challenge.endsAt, tz)} · {players.length} kişi
            </Text>
            {challenge.finalizedAt ? (
              <Text variant="tiny" faint numberOfLines={1}>
                Kapanış: {relativeTime(challenge.finalizedAt, undefined, tz)}
              </Text>
            ) : null}
          </View>
        </View>
        {isPlayer && nextRound ? (
          <>
            <Button
              title={rematchLinkTitle(nextRound)}
              icon="🔁"
              size="xl"
              fullWidth
              style={styles.gap}
              onPress={() => openRematch(nextRound)}
            />
            <Text variant="tiny" muted style={styles.gapSm}>
              {rematchLinkNote(nextRound, meId)}
            </Text>
          </>
        ) : isPlayer ? (
          <Button
            title={iWon || isTie ? REMATCH_WINNER[level] : t('rematch_button', level)}
            icon="🔁"
            size="xl"
            fullWidth
            style={styles.gap}
            disabled={nobodyToInvite}
            loading={rematch.isPending}
            onPress={() => void startRematch()}
          />
        ) : null}
        {/* about a rematch I would open; once there is one it no longer applies */}
        {isPlayer && !nextRound && leftOut.length > 0 ? (
          <Text variant="tiny" color={Colors.yellow} style={styles.gapSm}>
            {LEFT_OUT_NOTE(level, leftOut.map((p) => p.user.displayName))}
          </Text>
        ) : null}
        {isPlayer && !nextRound && zoneShort.length > 0 ? (
          <Text variant="tiny" color={Colors.yellow} style={styles.gapSm}>
            {ZONE_SHORT_NOTE(level, zoneShort.map((p) => p.user.displayName))}
          </Text>
        ) : null}
        {/* everybody gone without a name to show: deleted, or a block either way */}
        {isPlayer && nobodyToInvite && leftOut.length === 0 && zoneShort.length === 0 ? (
          <Text variant="tiny" muted style={styles.gapSm}>
            Rövanşa çağrılacak kimse kalmadı.
          </Text>
        ) : null}
        {isPlayer ? (
          <Button
            title={byLevel(level, 'Sonucu paylaş', 'Gruba at', 'Gruba at, herkes görsün')}
            icon="📨"
            variant="secondary"
            size="lg"
            fullWidth
            style={styles.gap}
            onPress={() => void shareResult()}
          />
        ) : null}
        <Button
          title="Çelınca dön"
          variant="ghost"
          size="md"
          fullWidth
          style={styles.gap}
          onPress={() => backToChallenge()}
        />
      </Card>
    </Screen>
  );
}

/* ----------------------------------------------------------------- pieces */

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

function WinnerHeader({ level, noTaunt }: { level: VulgarityLevel; noTaunt: boolean }) {
  const rise = useRise(0);

  useEffect(() => {
    if (Platform.OS === 'web') return;
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
  }, []);

  return (
    <Animated.View style={[styles.headline, riseStyle(rise, 20)]}>
      <Text variant="giant" color={Colors.yellow} center adjustsFontSizeToFit numberOfLines={1}>
        {WIN_TITLE[level]}
      </Text>
      <Text variant="lead" muted center>
        {/* its lines tell the winner to send a laf */}
        {noTaunt ? WIN_SUB_NO_TAUNT[level] : t('challenge_finished_won', level)}
      </Text>
    </Animated.View>
  );
}

function ShameHeader({
  level,
  waiting,
  subtitle,
}: {
  level: VulgarityLevel;
  waiting: boolean;
  /** in place of the line about the winner's laf, when there is no winner to send one */
  subtitle?: string;
}) {
  const rise = useRise(0);
  return (
    <Animated.View style={[styles.headline, riseStyle(rise, 20)]}>
      <Text variant="giant" color={Colors.accent} center adjustsFontSizeToFit numberOfLines={2}>
        {t('shame_screen_title', level)}
      </Text>
      <Text variant="lead" muted center>
        {subtitle ?? (waiting ? SHAME_WAITING_SUB[level] : t('shame_screen_subtitle', level))}
      </Text>
    </Animated.View>
  );
}

function NeutralHeader({ title, subtitle, emoji }: { title: string; subtitle: string; emoji: string }) {
  const rise = useRise(0);
  return (
    <Animated.View style={[styles.headline, riseStyle(rise, 20)]}>
      <Text style={styles.neutralEmoji}>{emoji}</Text>
      <Text variant="big" center>
        {title}
      </Text>
      <Text variant="small" muted center>
        {subtitle}
      </Text>
    </Animated.View>
  );
}

/* podium ------------------------------------------------------------------ */

const PLACE_COLOR = [Colors.yellow, Colors.textMuted, Colors.bronze];
const PLACE_HEIGHT = [104, 78, 60];
const PLACE_AVATAR = [72, 52, 48];

function Podium({
  ranked,
  meId,
  scoreText,
  celebrate,
}: {
  ranked: ParticipantView[];
  meId: string | null;
  scoreText: (value: number) => string;
  celebrate: boolean;
}) {
  const first = ranked[0];
  const second = ranked[1];
  const third = ranked[2];
  const rest = ranked.length - 3;

  return (
    <View style={styles.podium}>
      <View style={styles.podiumRow}>
        {second ? (
          <PodiumColumn participant={second} place={2} meId={meId} scoreText={scoreText} delay={80} />
        ) : (
          <View style={styles.grow} />
        )}
        {first ? (
          <PodiumColumn
            participant={first}
            place={1}
            meId={meId}
            scoreText={scoreText}
            delay={260}
            celebrate={celebrate}
          />
        ) : null}
        {third ? (
          <PodiumColumn participant={third} place={3} meId={meId} scoreText={scoreText} delay={170} />
        ) : (
          <View style={styles.grow} />
        )}
      </View>
      {rest > 0 ? (
        <Text variant="tiny" faint center style={styles.podiumRest}>
          ve arkadan gelen {rest} kişi daha
        </Text>
      ) : null}
    </View>
  );
}

function PodiumColumn({
  participant,
  place,
  meId,
  scoreText,
  delay,
  celebrate,
}: {
  participant: ParticipantView;
  place: 1 | 2 | 3;
  meId: string | null;
  scoreText: (value: number) => string;
  delay: number;
  celebrate?: boolean;
}) {
  const rise = useRise(delay);
  const index = place - 1;
  const color = PLACE_COLOR[index] ?? Colors.textMuted;
  const isMe = participant.user.id === meId;
  // the pedestal is a visual position, the medal and the number are the real rank
  // (a tie hands out two rank 1s)
  const medal = participant.rank <= 3 ? MEDALS[participant.rank - 1] : '🎖️';

  return (
    <Animated.View style={[styles.column, riseStyle(rise, 40)]}>
      {participant.isWinner ? <Crown animate={!!celebrate} /> : <Text style={styles.medal}>{medal}</Text>}
      <Avatar
        emoji={participant.user.avatarEmoji}
        name={participant.user.displayName}
        size={PLACE_AVATAR[index] ?? 48}
        ring={color}
      />
      <Text variant="tiny" bold numberOfLines={1} center style={styles.columnName}>
        {participant.user.displayName}
        {isMe ? ' (sen)' : ''}
      </Text>
      <Text variant="micro" color={color} numberOfLines={1} center>
        {scoreText(participant.score)}
      </Text>
      <View
        style={[
          styles.pedestal,
          { height: PLACE_HEIGHT[index] ?? 60, borderColor: color },
          place === 1 && styles.pedestalFirst,
        ]}>
        <Text variant={place === 1 ? 'huge' : 'big'} color={color}>
          {participant.rank}
        </Text>
      </View>
    </Animated.View>
  );
}

function Crown({ animate }: { animate: boolean }) {
  const value = useAnimatedValue(0);
  const reduced = useReducedMotion();

  useEffect(() => {
    if (!animate || reduced) return;
    // Two bobs, 3.6 s, then still: it bobbed for as long as the screen was
    // open, and motion that starts by itself has to stop within 5 s.
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(value, {
          toValue: 1,
          duration: 900,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: USE_NATIVE_DRIVER,
        }),
        Animated.timing(value, {
          toValue: 0,
          duration: 900,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: USE_NATIVE_DRIVER,
        }),
      ]),
      { iterations: 2 }
    );
    loop.start();
    return () => {
      loop.stop();
      // stopped mid-bob (reduce motion switched on), it would hang 6 px up
      value.setValue(0);
    };
  }, [animate, reduced, value]);

  return (
    <Animated.Text
      style={[
        styles.crown,
        { transform: [{ translateY: value.interpolate({ inputRange: [0, 1], outputRange: [0, -6] }) }] },
      ]}>
      👑
    </Animated.Text>
  );
}

const CONFETTI_EMOJI = ['🎉', '🔥', '🍆', '💥', '🏆', '✨', '🎊', '👑'];
/** The same burst for a "Nazik" winner, without the 🍆. */
const POLITE_CONFETTI_EMOJI = ['🎉', '🔥', '⭐', '💥', '🏆', '✨', '🎊', '👑'];

/** Cheap one-shot burst above the podium — Animated only, no extra dependency. None under reduce motion. */
function Confetti({ polite }: { polite: boolean }) {
  const reduced = useReducedMotion();
  // `useState` rather than a ref: the compiler forbids reading a ref during
  // render, and these values only ever need to be created once.
  const [pieces] = useState(() =>
    (polite ? POLITE_CONFETTI_EMOJI : CONFETTI_EMOJI).map((emoji, index) => ({
      emoji,
      key: `${emoji}-${index}`,
      delay: index * 90,
      value: new Animated.Value(0),
    }))
  );

  useEffect(() => {
    if (reduced) return;
    const group = Animated.parallel(
      pieces.map((piece) =>
        Animated.timing(piece.value, {
          toValue: 1,
          duration: 1500,
          delay: piece.delay,
          easing: Easing.out(Easing.quad),
          useNativeDriver: USE_NATIVE_DRIVER,
        })
      )
    );
    group.start();
    return () => group.stop();
  }, [pieces, reduced]);

  if (reduced) return null;
  return (
    <View pointerEvents="none" style={styles.confetti}>
      {pieces.map((piece) => (
        <Animated.Text
          key={piece.key}
          style={[
            styles.confettiPiece,
            {
              opacity: piece.value.interpolate({
                inputRange: [0, 0.15, 0.75, 1],
                outputRange: [0, 1, 1, 0],
              }),
              transform: [
                {
                  translateY: piece.value.interpolate({
                    inputRange: [0, 1],
                    outputRange: [16, -46],
                  }),
                },
                {
                  scale: piece.value.interpolate({
                    inputRange: [0, 0.3, 1],
                    outputRange: [0.4, 1.15, 0.9],
                  }),
                },
              ],
            },
          ]}>
          {piece.emoji}
        </Animated.Text>
      ))}
    </View>
  );
}

/* ----------------------------------------------------------------- styles */

const styles = StyleSheet.create({
  content: { gap: Spacing.lg, paddingVertical: Spacing.md },
  block: { borderRadius: Radius.lg },
  grow: { flex: 1 },
  gap: { marginTop: Spacing.md },
  gapSm: { marginTop: Spacing.sm },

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

  headline: { alignItems: 'center', gap: Spacing.xs, paddingTop: Spacing.sm },
  neutralEmoji: { fontSize: 40 },

  podiumCard: { paddingHorizontal: Spacing.md, paddingTop: Spacing.md, paddingBottom: Spacing.lg },
  podium: { gap: Spacing.sm },
  podiumRow: { flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'center', gap: Spacing.sm },
  podiumRest: { marginTop: Spacing.xs },
  column: { flex: 1, alignItems: 'center', gap: 4 },
  columnName: { maxWidth: '100%' },
  medal: { fontSize: 20 },
  crown: { fontSize: 26 },
  pedestal: {
    alignSelf: 'stretch',
    marginTop: Spacing.sm,
    borderRadius: Radius.md,
    borderWidth: 1,
    backgroundColor: Colors.surfaceHigh,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pedestalFirst: { backgroundColor: Colors.yellowDim },

  confetti: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-end',
    height: 30,
    paddingHorizontal: Spacing.sm,
  },
  confettiPiece: { fontSize: 18 },

  sectionLabel: { marginBottom: Spacing.md },
  gapLine: { marginTop: Spacing.md },
  prize: { marginTop: Spacing.md },

  loserList: { marginTop: Spacing.lg, gap: Spacing.md },
  loserRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.md },
  replyLine: { marginTop: 2 },
  // my answer sits under the winner's laf, a step in, like a reply in a chat
  replyBubble: { marginLeft: Spacing.xl },

  summaryRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.md },
  summaryEmoji: { fontSize: 34 },
});
