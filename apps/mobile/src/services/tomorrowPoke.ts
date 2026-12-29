import { addDays } from '@koydum/shared';

import { StorageKeys, getJson, setJson } from '@/lib/storage';

/**
 * The pokes a reader asked for ("Yarın 06.45’te dürt beni"), kept on the phone.
 *
 * Every refresh of the phone's reminders cancels all of them and plans the
 * whole set again from the çelınc list (services/reminders). The list knows
 * nothing of a poke somebody asked for by hand, so one that was only scheduled
 * was gone the next time the app came to the front. What is kept here is the
 * wish; the refresh plans it with the rest, and drops it once it can no longer
 * ring.
 *
 * Each wish belongs to the account that made it. Two accounts on one phone can
 * play the same çelınc, and one's wish must not ring for the other, nor be
 * thrown away by the other's refresh because its çelınc is not on their list.
 * A logout takes the leaving account's wishes with its alarms
 * (`clearReminders`).
 */

export interface PokeWish {
  challengeId: string;
  /** the day it is for, as a day key in the zone the çelınc counts the reader's days in */
  day: string;
  /**
   * That day's deadline as the card showed it, "HH:mm". Kept with the wish so
   * the phone rings at the hour the reader was promised, whatever a later
   * list makes of the day.
   */
  deadline: string;
}

interface StoredWish extends PokeWish {
  /** the account that asked (the stored profile's id) */
  ownerId: string;
}

/** A reader asks for the next morning of a çelınc or two; this only keeps a broken caller from filling the storage. */
const MAX_WISHES = 40;

let chain: Promise<unknown> = Promise.resolve();

/**
 * One read-modify-write at a time: a wish stored while a refresh writes back
 * the ones it kept would otherwise be lost with it.
 */
function serially<T>(task: () => Promise<T>): Promise<T> {
  const run = chain.then(task, task);
  chain = run.catch(() => {});
  return run;
}

function sameWish(a: PokeWish, b: Pick<PokeWish, 'challengeId' | 'day'>): boolean {
  return a.challengeId === b.challengeId && a.day === b.day;
}

async function readAll(): Promise<StoredWish[]> {
  const stored = await getJson<unknown>(StorageKeys.askedPokes);
  if (!Array.isArray(stored)) return [];
  // cut short, or written by another build: the refresh must not throw on it
  return stored.filter(
    (item): item is StoredWish =>
      typeof item?.ownerId === 'string' &&
      typeof item.challengeId === 'string' &&
      typeof item.day === 'string' &&
      typeof item.deadline === 'string'
  );
}

/**
 * A wish nobody can still be waiting for, whoever made it. Its çelınc's zone
 * is not known here, so it goes by the calendar alone: every zone is past a
 * day two UTC dates later. The account's own refresh is more exact and has
 * dropped its wishes long before; this is for the ones no refresh looks at
 * (an account that never signed in here again, alerts switched off for weeks).
 */
function longGone(wish: PokeWish, now: Date): boolean {
  return wish.day < addDays(now.toISOString().slice(0, 10), -1);
}

async function writeIfChanged(before: StoredWish[], after: StoredWish[]): Promise<void> {
  if (JSON.stringify(after) === JSON.stringify(before)) return;
  await setJson(StorageKeys.askedPokes, after.slice(-MAX_WISHES));
}

/** The wishes `ownerId` has made on this phone. */
export function pokeWishes(ownerId: string): Promise<PokeWish[]> {
  return serially(async () =>
    (await readAll())
      .filter((item) => item.ownerId === ownerId)
      .map(({ challengeId, day, deadline }) => ({ challengeId, day, deadline }))
  );
}

/** Keeps `wish` for `ownerId`; one for the same çelınc and day is replaced. */
export function addPokeWish(ownerId: string, wish: PokeWish, now: Date = new Date()): Promise<void> {
  return serially(async () => {
    const all = await readAll();
    const others = all.filter((item) => !(item.ownerId === ownerId && sameWish(item, wish)) && !longGone(item, now));
    await writeIfChanged(all, [
      ...others,
      { ownerId, challengeId: wish.challengeId, day: wish.day, deadline: wish.deadline },
    ]);
  });
}

/** `ownerId` no longer wants the poke for that day of that çelınc. */
export function removePokeWish(ownerId: string, challengeId: string, day: string): Promise<void> {
  return prunePokeWishes(ownerId, (wish) => !sameWish(wish, { challengeId, day }));
}

/**
 * Keeps of `ownerId`'s wishes only the ones `keep` says yes to, and of
 * everybody's only the ones whose day is not long gone. Another account's
 * wish is otherwise left as it is: this account's list says nothing about it.
 * With no account, only the long gone go.
 */
export function prunePokeWishes(
  ownerId: string | null,
  keep: (wish: PokeWish) => boolean,
  now: Date = new Date()
): Promise<void> {
  return serially(async () => {
    const all = await readAll();
    await writeIfChanged(
      all,
      all.filter((item) => !longGone(item, now) && (item.ownerId !== ownerId || keep(item)))
    );
  });
}

/** Every wish of `ownerId` goes with its session (logout, account deletion, a 401 in the background). */
export function forgetPokeWishes(ownerId: string): Promise<void> {
  return prunePokeWishes(ownerId, () => false);
}
