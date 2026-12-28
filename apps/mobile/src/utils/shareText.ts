import type { VulgarityLevel } from '@koydum/shared';

import { byLevel } from '@/utils/levelCopy';
import { isLocalNetworkUrl, isLoopbackUrl } from '@/utils/url';

/** By rank, not by place: a tie hands out two 🥇, on the podium and in the shared text alike. */
export const MEDALS = ['🥇', '🥈', '🥉'];

export interface ResultShareInput {
  level: VulgarityLevel;
  title: string;
  typeEmoji: string;
  /** "7 Eylül – 10 Eylül", or '' when the dates would not parse */
  range: string;
  /** the players who raced, in finishing order, each score already written with its unit */
  ranked: { rank: number; name: string; score: string }[];
  /** first place shared, whether or not by me */
  isTie: boolean;
  winnerName: string | null;
  iWon: boolean;
  /** my place in `ranked` (only a player can share) */
  myRank: number;
  /** my invite link (hooks/useInviteLink), null before /me has the code */
  link: string | null;
}

/**
 * The message "Gruba at" hands to the share sheet: the podium as text plus my
 * invite link, so the friends in the WhatsApp group who are not on KOYDUM yet
 * get a way in. A screenshot carries the gloat but not the link.
 *
 * Only what the results screen already shows goes out (display names and
 * scores of the players who raced), and the verdict speaks at the sender's
 * level, since it is the sender's own message.
 */
export function resultShareText(input: ResultShareInput): string {
  const { level } = input;
  const lines = [
    input.range
      ? `${input.typeEmoji} ${input.title} bitti (${input.range})`
      : `${input.typeEmoji} ${input.title} bitti`,
    ...input.ranked.map((player) => `${placeOf(player.rank)} ${player.name} · ${player.score}`),
  ];

  const verdict = verdictLine(input);
  if (verdict) lines.push('', verdict);

  // a home-network or localhost link opens nowhere the group is, so it stays out
  // (Kankalar says why next to the invite code)
  const link = input.link;
  if (link && !isLoopbackUrl(link) && !isLocalNetworkUrl(link)) {
    lines.push(
      byLevel(
        level,
        `Sen de katılmak istersen: ${link}`,
        `Sıradakine sen de gel: ${link}`,
        `Sıradakine sen de gel, uzaktan gülmek yok 🍆 ${link}`
      )
    );
  }
  return lines.join('\n');
}

/**
 * The message Kankalar → Paylaş sends: my invite link, with the code and my
 * username for when the link does not open. Like the results text it is my own
 * message, so it speaks at my level (the davet page it opens goes on in the
 * same register); whoever gets it has no account yet, so no level to respect.
 */
export function inviteShareText(level: VulgarityLevel, link: string | null, code: string, username: string): string {
  if (!link) {
    const opener = byLevel(
      level,
      "KOYDUM'da yarışalım mı? 🤝 Beni ekle.",
      "KOYDUM'da beni ekle. Çok konuşuyodun, gel görelim.",
      "KOYDUM'da beni ekle lan. Çok konuşuyodun, gel görelim 🍆"
    );
    return `${opener} Davet kodum: ${code} (@${username}). Uygulama sende yoksa benden iste, APK'yı yollarım.`;
  }
  const opener = byLevel(
    level,
    "KOYDUM'da yarışalım mı? 🤝",
    "KOYDUM'a gel. Çok konuşuyodun, görelim 🍆",
    "KOYDUM'a gel lan. Çok konuşuyodun, görelim 🍆"
  );
  return `${opener} Linke dokun, gerisini uygulama anlatır: ${link}\nAçılmazsa davet kodum: ${code} (@${username})`;
}

function placeOf(rank: number): string {
  const medal = rank >= 1 ? MEDALS[rank - 1] : undefined;
  return medal ?? `${rank}.`;
}

/** "Ali", "Ali ve Veli", "Ali, Veli ve Can" */
function joinNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} ve ${names[names.length - 1]}`;
}

function verdictLine({ level, ranked, isTie, iWon, winnerName, myRank }: ResultShareInput): string | null {
  if (isTie && myRank > 1) {
    // the co-leaders drew with each other; behind them it is a loss like any other
    const leaders = joinNames(ranked.filter((player) => player.rank === 1).map((player) => player.name));
    return byLevel(
      level,
      `${leaders} berabere kaldı, ben ${myRank}. oldum.`,
      `${leaders} berabere kaldı, ben ${myRank}. oldum, yedik.`,
      `${leaders} berabere kaldı, ben ${myRank}. oldum, 🍆 bana kaldı.`
    );
  }
  if (isTie) {
    return byLevel(
      level,
      'Berabere bitti.',
      'Berabere bitti, kimse koyamadı.',
      'Berabere bitti, ortada sahipsiz bir 🍆 kaldı.'
    );
  }
  if (iWon) return byLevel(level, 'Bu sefer kazanan benim.', 'Koydum, geçmiş olsun.', 'Sapladım, geçmiş olsun 🍆');
  if (!winnerName) return null;
  // only a player can share, so whoever is not the winner here lost with the rest
  return byLevel(
    level,
    `Kazanan ${winnerName}, tebrikler.`,
    `Bu sefer ${winnerName} koydu, yedik.`,
    `Bu sefer ${winnerName} sapladı, yedik 🍆`
  );
}
