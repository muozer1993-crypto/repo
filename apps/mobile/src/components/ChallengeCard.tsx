import type { ChallengeSummary, ChallengeType, VulgarityLevel } from '@koydum/shared';
import { getChallengeType, t } from '@koydum/shared';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { Card } from '@/components/Card';
import { Chip } from '@/components/Chip';
import { Countdown } from '@/components/Countdown';
import { Standings } from '@/components/Standings';
import { Text } from '@/components/Text';
import { Colors, Spacing } from '@/theme';

export interface ChallengeCardProps {
  summary: ChallengeSummary;
  level: VulgarityLevel;
  meId?: string | null;
  onPress?: () => void;
}

/** One challenge as it appears in the home list. */
export function ChallengeCard({ summary, level, meId, onPress }: ChallengeCardProps) {
  const { challenge, participants, me } = summary;
  const type: ChallengeType | undefined = getChallengeType(challenge.typeKey);
  const status = statusOf(summary, level);
  // Read on mount (and again when the end countdown runs out) instead of during
  // render: `Date.now()` in render is impure for the React Compiler.
  const [checkedAt, setCheckedAt] = useState(() => Date.now());
  /**
   * Past its end a çelınc stays `active` while the server waits: up to an hour
   * for the phones' last count, up to 12 hours for the proof an itiraz asked
   * for. Nothing more can be done about the standing then, so the card drops
   * the "kalk yoksa yersin" nag and the red glow, as the çelınc screen drops
   * its verdict; the chip still says where I stand.
   */
  const endsMs = Date.parse(challenge.endsAt);
  const ended = challenge.status === 'active' && Number.isFinite(endsMs) && endsMs <= checkedAt;
  const accepted = participants.filter((p) => p.status === 'accepted').length;
  // Past the end with nobody else in it no result is coming: nobody can say
  // yes any more, and the server cancels it once its hour is up (the çelınc
  // screen's "İptal olacak"). An invite left unanswered is no "bekliyor" then.
  const endedAlone = ended && accepted < 2;

  return (
    <Card onPress={onPress} edgeColor={status.color} glow={status.key === 'losing' && !ended}>
      <View style={styles.header}>
        <Text style={styles.emoji}>{type?.emoji ?? '🎯'}</Text>
        <View style={styles.headerBody}>
          {/* Two lines, and the chip under them, not beside: beside the emoji
              and the chip one line cut "Sigarayı bırakıyoruz" on a 360 dp
              phone, and two still cut a 40-letter title. */}
          <Text variant="lead" numberOfLines={2}>
            {challenge.title || type?.nameTr || 'Çelınc'}
          </Text>
          <Text variant="tiny" muted numberOfLines={1}>
            {accepted} kişi
            {challenge.rewardText ? ` · 🎁 ${challenge.rewardText}` : ''}
          </Text>
          <View style={styles.chip}>
            <Chip label={status.label} color={status.color} size="sm" filled={status.key === 'won'} />
          </View>
        </View>
      </View>

      {challenge.status !== 'pending' ? (
        <Standings
          participants={participants}
          type={type}
          meId={meId}
          limit={3}
          finished={challenge.status === 'finished'}
          closed={challenge.status === 'cancelled' || endedAlone}
          style={styles.standings}
        />
      ) : null}

      <View style={styles.footer}>
        {challenge.status === 'active' ? (
          // Past the end a çelınc stays active while the last syncs or an
          // itiraz's proof come in; the countdown's own clock flips it, and the
          // card with it when the end passes on screen.
          <Countdown
            target={challenge.endsAt}
            prefix="⏳"
            finishedLabel={accepted < 2 ? '⏳ İptal olacak' : '⏳ Sonuç bekleniyor'}
            variant="tiny"
            bold
            onFinish={() => setCheckedAt(Date.now())}
          />
        ) : challenge.status === 'pending' ? (
          // Past its start a pending çelınc is waiting for a second yes, not
          // over. With two it is starting: the server flips it on its next pass,
          // and a list read before that (the PC asleep) still says pending.
          <Countdown
            target={challenge.startsAt}
            prefix="🚦 başlıyor:"
            finishedLabel={accepted >= 2 ? '🚦 başlıyor' : '🚦 kabul bekleniyor'}
            variant="tiny"
            muted
          />
        ) : (
          <Text variant="tiny" muted>
            {challenge.isTie && status.key !== 'lost'
              ? '🤝 Berabere'
              : challenge.status === 'finished'
                ? '🏁 Bitti'
                : '🚫 İptal'}
          </Text>
        )}
        {me && challenge.status === 'active' && !ended && status.key !== 'pending' ? (
          <Text variant="tiny" muted numberOfLines={1} style={styles.hint}>
            {/* the same reading as the chip: rank 1 is shared in a dead heat,
                so "sen koyuyorsun" on equal scores would be a lie */}
            {t(
              status.key === 'leading'
                ? 'challenge_active_leading'
                : status.key === 'tie'
                  ? 'challenge_active_tie'
                  : 'challenge_active_losing',
              level
            )}
          </Text>
        ) : null}
      </View>
    </Card>
  );
}

interface StatusView {
  key: 'invited' | 'pending' | 'leading' | 'losing' | 'won' | 'lost' | 'tie' | 'cancelled';
  label: string;
  color: string;
}

function statusOf(summary: ChallengeSummary, level: VulgarityLevel): StatusView {
  const { challenge, me } = summary;
  if (challenge.status === 'cancelled') return { key: 'cancelled', label: 'İPTAL', color: Colors.textFaint };
  // an invite nobody answered is no "DAVET" once it is over: it was missed,
  // neither won nor lost (history's outcomeOf says 'none' too)
  if (challenge.status === 'finished' && me?.status === 'invited') {
    return { key: 'cancelled', label: 'KAÇIRDIN', color: Colors.textFaint };
  }
  if (me?.status === 'invited') return { key: 'invited', label: 'DAVET', color: Colors.yellow };
  if (challenge.status === 'pending') return { key: 'pending', label: 'BAŞLAMADI', color: Colors.info };
  if (challenge.status === 'finished') {
    // a tie is the co-leaders' draw: whoever finished behind them lost to both
    if (challenge.isTie && !(me?.status === 'accepted' && me.rank > 1)) {
      return { key: 'tie', label: 'BERABERE', color: Colors.info };
    }
    // "Nazik" reads the result screen's own words, without the koy / ye
    if (me && challenge.winnerId === me.user.id) {
      return { key: 'won', label: level === 1 ? 'KAZANDIN' : 'KOYDUN', color: Colors.success };
    }
    return { key: 'lost', label: level === 1 ? 'KAYBETTİN' : 'YEDİN', color: Colors.danger };
  }
  // A "Hemen" çelınc runs from its creation with only its creator in it: first
  // in a field of one is not "ÖNDESİN", and nothing to cheer or nag about yet.
  if (summary.participants.filter((p) => p.status === 'accepted').length < 2) {
    return { key: 'pending', label: 'RAKİP YOK', color: Colors.info };
  }
  if (me && me.rank === 1) {
    // rank 1 is shared on equal scores, so "ÖNDESİN" would be a lie in a dead heat
    const leaderScore = me.score;
    const shared = summary.participants.some(
      (p) => p.status === 'accepted' && p.user.id !== me.user.id && p.score === leaderScore
    );
    if (shared) {
      return leaderScore === 0
        ? { key: 'tie', label: 'HENÜZ 0-0', color: Colors.info }
        : { key: 'tie', label: 'BAŞA BAŞ', color: Colors.info };
    }
    return { key: 'leading', label: 'ÖNDESİN', color: Colors.success };
  }
  return { key: 'losing', label: 'GERİDESİN', color: Colors.accent };
}

const styles = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', gap: Spacing.md },
  headerBody: { flex: 1, gap: 2 },
  chip: { alignSelf: 'flex-start', marginTop: Spacing.xs },
  emoji: { fontSize: 28 },
  standings: { marginTop: Spacing.lg },
  footer: {
    marginTop: Spacing.lg,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.sm,
  },
  hint: { flexShrink: 1, textAlign: 'right' },
});
