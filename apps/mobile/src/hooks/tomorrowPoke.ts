/**
 * "Yarın 06.45’te dürt beni": a poke the reader asks for, for the next morning
 * of one check-in çelınc, on top of the reminder every check-in gets by itself.
 */

export interface TomorrowPokeTarget {
  challengeId: string;
  /** the çelınc's own name, for the notification */
  title: string;
  /** the day key it would ring on (the reader's next check-in day); null when there is none */
  day: string | null;
  /** that day's deadline, "HH:mm", in `tz` */
  deadline: string;
  /** the zone the çelınc counts the reader's days in */
  tz: string;
}

export type TomorrowPoke =
  /** nothing to offer: no next day in this çelınc, or this device cannot ring (the web) */
  | { state: 'none' }
  /** it can be set: `at` is the "HH:mm" it would ring at on `day` */
  | { state: 'offer'; day: string; at: string; busy: boolean; set: () => Promise<void> }
  /** it is set and will ring at `at` on `day` */
  | { state: 'set'; day: string; at: string; busy: boolean; clear: () => Promise<void> }
  /**
   * It cannot ring until the reader changes something: notifications are off
   * for the app (`permission`), or this phone's "Saatli çelınc uyarıları"
   * switch is (`switch`). `fix` opens the place where that is changed.
   */
  | { state: 'blocked'; day: string; at: string; reason: 'permission' | 'switch'; fix: () => void };

/** The state of that poke for one çelınc, and the way to set or drop it. */
export function useTomorrowPoke(_target: TomorrowPokeTarget): TomorrowPoke {
  return { state: 'none' };
}
