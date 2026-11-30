import type { ChallengeType, ParticipantView, VulgarityLevel } from '@koydum/shared';
import { scoreLabel } from '@koydum/shared';
import { Pressable, StyleSheet, View, type ViewStyle } from 'react-native';

import { Avatar } from '@/components/Avatar';
import { ProgressBar } from '@/components/ProgressBar';
import { Text } from '@/components/Text';
import { Colors, Radius, Spacing } from '@/theme';
import { zoneCityTr } from '@/utils/datetime';
import { forHoursTr, formatNumber, hoursSince } from '@/utils/format';
import { byLevel } from '@/utils/levelCopy';

export interface StandingsProps {
  participants: ParticipantView[];
  type: ChallengeType | undefined;
  meId?: string | null;
  /** show only this many rows (plus me if I fall outside) */
  limit?: number;
  /** the challenge is over: rank 1 gets the crown treatment */
  finished?: boolean;
  /**
   * Nobody can answer an invite any more without a result to crown (a
   * cancelled çelınc). `finished` implies it.
   */
  closed?: boolean;
  /**
   * Makes every row but mine a way to that person's profile — the only place a
   * group-çelınc rival who is not a friend yet can be added from.
   */
  onPressUser?: (userId: string) => void;
  /**
   * Set while the çelınc runs (`active`, before `endsAt`): a rival whose phone
   * has not reported (`lastSyncAt`) for `SILENT_PHONE_HOURS` by `now` (the
   * last fetch) gets a faint line under the bar, at the reader's `level`.
   * Their number is only as new as that sync, and a bar alone reads like a
   * live count: Ali poked Mustafa all evening over a 4.201 his Xiaomi stopped
   * sending at 15:00, and lost to the 11.000 it sent in the morning.
   */
  freshness?: { now: number; level: VulgarityLevel };
  /**
   * The reader's zone (`myTimezone`): a player whose days are counted in
   * another one (`ParticipantView.timezone`) gets "🕐 Tokyo saati" under the name.
   * A check-in deadline is that zone's, and a rival nobody knew was on Tokyo
   * time beat a 07:00 every night at 00:30 Istanbul.
   */
  zone?: string;
  style?: ViewStyle;
}

const MEDALS = ['🥇', '🥈', '🥉'];

/**
 * The app syncs in the background every quarter of an hour or so, when the
 * phone lets it; three hours of silence is an OS that killed it, a phone that
 * is off, or an app nobody opened, not a sync that is merely due.
 */
const SILENT_PHONE_HOURS = 3;

function silentPhoneLine(level: VulgarityLevel, hours: number): string {
  const since = forHoursTr(hours);
  return byLevel(
    level,
    `Telefonundan ${since} veri gelmedi`,
    `Telefonu ${since} ses vermiyor, sayı eski olabilir`,
    `Telefonu ${since} ölü, bu sayı bayat`
  );
}

/** Ranked bar chart of everyone's score — the heart of every challenge screen. */
export function Standings({
  participants,
  type,
  meId,
  limit,
  finished,
  closed,
  onPressUser,
  freshness,
  zone,
  style,
}: StandingsProps) {
  // "bekliyor" is a lie once it is over, finished or called off: an invite
  // nobody answered is not on the final table
  const over = finished || closed;
  const playing = participants.filter((p) => p.status === 'accepted' || (!over && p.status === 'invited'));
  // rank 0 means "not ranked" (still invited), not "above first place"
  const ranked = [...playing].sort((a, b) => {
    const ra = a.rank > 0 ? a.rank : Number.MAX_SAFE_INTEGER;
    const rb = b.rank > 0 ? b.rank : Number.MAX_SAFE_INTEGER;
    return ra - rb;
  });
  const shown = limit ? takeWithMe(ranked, limit, meId) : ranked;

  // In a lower-is-better çelınc rank 1 holds the SMALLEST number, so a raw
  // score/max ratio would hand the last-placed player the fullest bar.
  const lower = type?.direction === 'lower';
  const scores = ranked.filter((p) => p.status !== 'invited').map((p) => p.score);
  const worst = scores.length ? Math.max(...scores) : 0;
  const bestLow = scores.length ? Math.min(...scores) : 0;
  const fillFor = (score: number): number => {
    if (!lower) return worst > 0 ? score / worst : 0;
    // everybody at zero, or a dead heat: nobody is behind, so nobody gets a stub
    if (worst <= 0 || worst === bestLow) return 1;
    // keep a sliver of colour on the last row so the bar never reads as "missing"
    return Math.max(0.05, (worst - score) / worst);
  };

  return (
    <View style={[styles.wrap, style]}>
      {shown.map((participant) => {
        const isMe = participant.user.id === meId;
        const pending = participant.status === 'invited';
        const leading = participant.rank === 1 && !pending;
        const fill = fillFor(participant.score);
        const barColor = leading ? Colors.yellow : isMe ? Colors.accent : Colors.surfaceHigh;
        // only a rival's phone: mine syncs whenever the app comes to the
        // front, and a null is somebody who types
        const silentHours =
          freshness && !isMe && participant.status === 'accepted' && participant.lastSyncAt
            ? hoursSince(participant.lastSyncAt, freshness.now)
            : null;
        const silent = silentHours !== null && silentHours >= SILENT_PHONE_HOURS;
        const away = zone && participant.timezone && participant.timezone !== zone ? participant.timezone : null;
        const unranked = pending || participant.rank <= 0;
        const scoreText = pending
          ? 'bekliyor'
          : type
            ? scoreLabel(type, participant.score)
            : formatNumber(participant.score);
        const zoneText = away ? `${zoneCityTr(away)} saati` : null;
        const silentText = silent && freshness ? silentPhoneLine(freshness.level, silentHours) : null;
        // A rival's row is one button to a screen reader, and a label of its
        // own replaces every text inside it: "Veli profili" alone never said
        // who leads, by how much, who is still "bekliyor" or whose phone went
        // quiet. So it says what the row shows; the medal reads as its rank.
        const spoken = [
          unranked ? null : `${participant.rank}.`,
          participant.user.displayName,
          scoreText,
          zoneText,
          silentText,
        ]
          .filter(Boolean)
          .join(', ');

        const row = (
          <>
            <Text variant="tiny" style={styles.rank} muted={!leading}>
              {unranked
                ? '—'
                : finished && participant.rank <= 3
                  ? MEDALS[participant.rank - 1]
                  : `${participant.rank}.`}
            </Text>
            <Avatar
              emoji={participant.user.avatarEmoji}
              name={participant.user.displayName}
              size={30}
              ring={leading ? Colors.yellow : isMe ? Colors.accent : null}
            />
            <View style={styles.body}>
              <View style={styles.line}>
                <Text variant="small" bold numberOfLines={1} style={styles.name}>
                  {participant.user.displayName}
                  {isMe ? ' (sen)' : ''}
                </Text>
                <Text
                  variant="small"
                  bold
                  color={leading ? Colors.yellow : Colors.text}
                  numberOfLines={1}>
                  {scoreText}
                </Text>
              </View>
              <ProgressBar value={pending ? 0 : fill} color={barColor} height={6} />
              {/* its own line: by the name, one line on a 360 dp phone cut it to "(Los Angel…" or hid it */}
              {zoneText ? (
                <Text variant="tiny" muted numberOfLines={1}>
                  {`🕐 ${zoneText}`}
                </Text>
              ) : null}
              {silentText ? (
                <Text variant="tiny" faint numberOfLines={1}>
                  {silentText}
                </Text>
              ) : null}
            </View>
          </>
        );

        if (onPressUser && !isMe) {
          return (
            <Pressable
              key={participant.user.id}
              accessibilityRole="button"
              accessibilityLabel={spoken}
              accessibilityHint="Profilini açar"
              onPress={() => onPressUser(participant.user.id)}
              style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}>
              {row}
            </Pressable>
          );
        }
        return (
          <View key={participant.user.id} style={[styles.row, isMe && styles.rowMe]}>
            {row}
          </View>
        );
      })}
      {shown.length === 0 ? (
        <Text variant="small" faint>
          Henüz kimse giriş yapmadı.
        </Text>
      ) : null}
    </View>
  );
}

/** Keeps the top rows but always includes the reader, even in last place. */
function takeWithMe(ranked: ParticipantView[], limit: number, meId?: string | null): ParticipantView[] {
  const head = ranked.slice(0, limit);
  if (!meId || head.some((p) => p.user.id === meId)) return head;
  const mine = ranked.find((p) => p.user.id === meId);
  return mine ? [...head.slice(0, Math.max(1, limit - 1)), mine] : head;
}

const styles = StyleSheet.create({
  wrap: { gap: Spacing.md },
  row: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm },
  rowMe: {
    backgroundColor: 'rgba(255,61,113,0.07)',
    borderRadius: Radius.sm,
    marginHorizontal: -Spacing.xs,
    paddingHorizontal: Spacing.xs,
    paddingVertical: 2,
  },
  rowPressed: { opacity: 0.6 },
  rank: { width: 20, textAlign: 'center' },
  body: { flex: 1, gap: 4 },
  line: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: Spacing.sm },
  name: { flexShrink: 1 },
});
