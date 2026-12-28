import { diffDayKeys, formatNumberTr, type ParticipantView } from '@koydum/shared';

import { safeDayKey } from '@/utils/datetime';

/**
 * Where the reader stands in a çelınc, in one line a row can carry:
 * "Kaan 40.890, sen 20.580. İkincisin."
 *
 * The numbers come first and name one rival, the one that matters: whoever is
 * ahead of the reader, or, when the reader leads, whoever is closest behind.
 * Names are written as they are and nothing is suffixed to them, so no name
 * can come out in a wrong case ("Emre'la").
 */

/** "İkincisin.", up to the tenth place; past that the number says it. */
const PLACE = [
  'İkincisin',
  'Üçüncüsün',
  'Dördüncüsün',
  'Beşincisin',
  'Altıncısın',
  'Yedincisin',
  'Sekizincisin',
  'Dokuzuncusun',
  'Onuncusun',
] as const;

function placeWord(rank: number, players: number, alone: boolean): string {
  // strictly last among three or more: the number is beside the point
  if (alone && players >= 3 && rank === players) return 'Sonuncusun';
  return PLACE[rank - 2] ?? `${rank}. sıradasın`;
}

export interface Standing {
  /** "Kaan 40.890, sen 20.580." Empty when there is no number worth saying. */
  numbers: string;
  /** "İkincisin." / "Öndesin." / "Başa baş." / "Rakip daha gelmedi." */
  place: string;
  /** both, as one line */
  text: string;
  /** the reader is in front, alone */
  leading: boolean;
  /** the reader shares the first place */
  tied: boolean;
}

function line(numbers: string, place: string, leading = false, tied = false): Standing {
  return { numbers, place, text: numbers ? `${numbers} ${place}` : place, leading, tied };
}

/**
 * The reader's standing among the players who said yes. Null when the reader
 * is not one of them (an invitation is answered elsewhere, a çelınc left has
 * no standing to speak of).
 */
export function standingOf(participants: readonly ParticipantView[], meId: string | null | undefined): Standing | null {
  const players = participants.filter((p) => p.status === 'accepted');
  const me = players.find((p) => p.user.id === meId);
  if (!me) return null;
  const others = players.filter((p) => p !== me);
  if (others.length === 0) return line('', 'Rakip daha gelmedi.');

  const mine = formatNumberTr(me.score);
  const ahead = others.filter((p) => p.rank < me.rank).sort((a, b) => a.rank - b.rank);
  const level = others.filter((p) => p.rank === me.rank);
  const behind = others.filter((p) => p.rank > me.rank).sort((a, b) => a.rank - b.rank);

  const leader = ahead[0];
  if (leader) {
    return line(
      `${leader.user.displayName} ${formatNumberTr(leader.score)}, sen ${mine}.`,
      `${placeWord(me.rank, players.length, level.length === 0)}.`
    );
  }
  const twin = level[0];
  if (twin) {
    // nobody has put anything in yet: equal zeros are not a race worth calling
    if (me.score === 0 && players.every((p) => p.score === 0)) return line('', 'Daha kimse başlamadı.', false, true);
    return line(`Sen ${mine}, ${twin.user.displayName} ${formatNumberTr(twin.score)}.`, 'Başa baş.', false, true);
  }
  const chaser = behind[0];
  if (chaser) {
    return line(`Sen ${mine}, ${chaser.user.displayName} ${formatNumberTr(chaser.score)}.`, 'Öndesin.', true);
  }
  return line('', 'Rakip daha gelmedi.');
}

/**
 * How much of the leader's number the reader has, 0..1: the thin bar under a
 * step çelınc's row. Full when the reader leads or shares the lead. Null when
 * there is nothing to compare (nobody else, or nobody has a number yet).
 */
export function shareOfLeader(participants: readonly ParticipantView[], meId: string | null | undefined): number | null {
  const players = participants.filter((p) => p.status === 'accepted');
  const me = players.find((p) => p.user.id === meId);
  if (!me || players.length < 2) return null;
  const best = Math.max(...players.map((p) => p.score));
  if (!(best > 0)) return null;
  return Math.min(1, Math.max(0, me.score / best));
}

/**
 * How long a çelınc still runs, in the reader's days: "Son gün", "Yarın
 * bitiyor", "5 gün kaldı". Empty once its last day has passed (the result is
 * being worked out, which the row says in its own words) or the end cannot
 * be read.
 */
export function daysLeftLabel(endsAt: string, today: string, tz: string): string {
  const last = safeDayKey(endsAt, tz);
  if (last === null) return '';
  const left = diffDayKeys(today, last);
  if (left < 0) return '';
  if (left === 0) return 'Son gün';
  if (left === 1) return 'Yarın bitiyor';
  return `${left} gün kaldı`;
}
