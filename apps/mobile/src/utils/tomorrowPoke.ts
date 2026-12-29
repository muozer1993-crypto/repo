import { addDays } from '@koydum/shared';

import { zonedInstant } from '@/utils/datetime';

/**
 * The clock of "Yarın 06.45’te dürt beni": when the poke a reader asked for
 * rings. Pure, and in a file of its own, because two places must agree to the
 * minute: the card that promises the hour (hooks/tomorrowPoke) and the service
 * that sets the alarm (services/reminders).
 */

/** How long before the deadline it rings. The reminder every check-in gets by itself comes at 30. */
export const ASKED_POKE_MINUTES = 15;

function minutesOf(hhmm: string): number | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(hhmm);
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

/** "07:00" → "06:45", the hour the card names; null when `deadline` is no clock time. */
export function askedPokeTime(deadline: string): string | null {
  const minutes = minutesOf(deadline);
  if (minutes === null) return null;
  const at = (minutes - ASKED_POKE_MINUTES + 1440) % 1440;
  return `${String(Math.floor(at / 60)).padStart(2, '0')}:${String(at % 60).padStart(2, '0')}`;
}

/**
 * The instant a poke asked for `day` rings: `ASKED_POKE_MINUTES` before that
 * day's `deadline` on the clock of `tz`, the zone the çelınc counts the
 * reader's days in. A deadline in the first quarter of an hour after midnight
 * is poked the evening before, as the half-hour reminder is. Null when the day
 * or the hour cannot be read.
 */
export function askedPokeInstant(day: string, deadline: string, tz: string): Date | null {
  const minutes = minutesOf(deadline);
  if (minutes === null) return null;
  const at = minutes - ASKED_POKE_MINUTES;
  const wall = (at + 1440) % 1440;
  return zonedInstant(at < 0 ? addDays(day, -1) : day, Math.floor(wall / 60), wall % 60, tz);
}
