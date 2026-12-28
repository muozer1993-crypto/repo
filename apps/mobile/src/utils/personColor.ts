import { upperTr } from '@/utils/turkish';

/**
 * The colours a person's circle can take.
 *
 * All twelve have the same luminance, picked for both of the things a circle
 * has to do on this app's dark pages: its white initial reads on every one of
 * them (5.2:1, so a 12 dp initial in a small circle still passes), and the
 * circle itself stands off the page (#0B0B0F, 3.8:1) and off a card (#16161D,
 * 3.5:1). The brand pink is left out on purpose: pink is what the app itself
 * says things in (the "+", the winner's laf), not a person.
 */
export const PERSON_COLORS = [
  '#8150D6', // violet
  '#4E61DB', // indigo
  '#166DC5', // blue
  '#0C7691', // cyan
  '#0A7B6C', // teal
  '#1D7C45', // green
  '#5D7515', // olive
  '#966208', // amber
  '#B64C0F', // orange
  '#C93626', // brick
  '#A83DB8', // plum
  '#5D6D91', // slate
] as const;

/** A circle with nobody behind it yet (a name still loading). */
const NOBODY = '#5D6D91';

/**
 * The colour of one person's circle: the same on every screen, on every phone
 * and after every restart, because it is read off their id and nothing else.
 * A name would do for a seed too, but then a friend who fixed a typo in their
 * name would turn up in a new colour.
 *
 * Twelve colours for any number of people, so two friends can share one; the
 * initial in the circle and the name beside it still tell them apart.
 */
export function personColor(seed: string | null | undefined): string {
  if (!seed) return NOBODY;
  // FNV-1a over the UTF-16 units: small, and spreads ids that differ in one character
  let hash = 0x811c9dc5;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return PERSON_COLORS[(hash >>> 0) % PERSON_COLORS.length] ?? NOBODY;
}

/**
 * The letter in a person's circle: the first one of their name as a Turkish
 * capital ("irem" is İ, "ışık" is I), "?" for a name that is empty. Read by
 * code point, so a name that starts with an emoji shows the emoji whole
 * instead of half a surrogate pair.
 */
export function initialOf(name: string | null | undefined): string {
  const first = Array.from((name ?? '').trim())[0];
  return first ? upperTr(first) : '?';
}
