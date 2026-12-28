/**
 * Turkish capitals on every engine and every phone.
 *
 * `textTransform: 'uppercase'` is not locale-aware on iOS or the web, and on
 * Android it follows the DEVICE language, so "Yedin" came out as "YEDIN" (read:
 * yedın) and "Hepsini" as "HEPSINI". Hermes has no reliable locale-specific
 * casing either, so the two letters that differ are mapped by hand first.
 */
export function upperTr(text: string): string {
  return text.replace(/i/g, 'İ').replace(/ı/g, 'I').toUpperCase();
}

const BACK_VOWELS = 'aıouâû';
const FRONT_VOWELS = 'eiöüî';

function isVowel(ch: string): boolean {
  return ch.length === 1 && (BACK_VOWELS.includes(ch) || FRONT_VOWELS.includes(ch));
}

/**
 * Names whose last "l" is the soft one of an Arabic loan: they take the front
 * suffix whatever their last vowel, "Kemal'e", "Hilal'e" (as "hilale" does).
 * The spelling cannot tell, and these are the ones a friend is likely to have.
 */
const SOFT_L_NAMES = new Set([
  'kemal', 'cemal', 'celal', 'bilal', 'hilal', 'nihal', 'ikbal', 'iclal',
  // "sevval" is Şevval typed without Turkish letters
  'şevval', 'sevval', 'zülal', 'hayal', 'visal', 'resul',
]);

/**
 * Whether a name's last word is one of SOFT_L_NAMES. An "I" typed on a
 * keyboard without Turkish letters is read as "ı" ("IRMAK'a"), so "Ikbal" or
 * "HILAL" is looked up with its "ı" as "i" too; no name in the list has an "ı".
 */
function softL(lastWord: string): boolean {
  return SOFT_L_NAMES.has(lastWord) || SOFT_L_NAMES.has(lastWord.replace(/ı/g, 'i'));
}

/**
 * A name in the dative, "kime?": Can'a, Gül'e, Ali'ye, Mustafa'ya.
 *
 * The suffix follows the last vowel of the name's last word, and a name ending
 * in a vowel takes a buffer "y". A fixed `'a` gave "Mehmet'a" and "Emre'a".
 * Null when the name does not end in a letter or its last word has no Turkish
 * vowel ("🔥", "MSN", "Ahmet Y", "Can CK"): an initial or an acronym is read
 * letter by letter ("Y'ye", "CK'ya"), so the first name's vowel says nothing
 * about it and there is no right suffix to guess. The caller phrases around it
 * ("… için").
 */
export function dativeTr(name: string): string | null {
  const trimmed = name.trim();
  // İ and I first: a plain toLowerCase turns "İ" into "i̇" and "I" into "i"
  const lower = trimmed.replace(/İ/g, 'i').replace(/I/g, 'ı').toLowerCase();
  const last = lower.charAt(lower.length - 1);
  if (!/[a-zçğıöşüâîû]/.test(last)) return null;
  const lastWord = lower.slice(lower.lastIndexOf(' ') + 1).replace(/â/g, 'a');
  // the last word's own vowel: "Ahmet Y" must not borrow the "e" of Ahmet
  const vowel = [...lastWord].reverse().find(isVowel);
  if (!vowel) return null;
  const suffix = BACK_VOWELS.includes(vowel) && !softL(lastWord) ? 'a' : 'e';
  return `${trimmed}'${isVowel(last) ? 'y' : ''}${suffix}`;
}

/**
 * How a number's last word takes -de / -den: 'da' | 'de' | 'ta' | 'te', the
 * ablative is the same with an "n". Indexed by what the word is.
 */
type TimeSuffix = 'da' | 'de' | 'ta' | 'te';
const UNIT_SUFFIX: readonly TimeSuffix[] = ['da', 'de', 'de', 'te', 'te', 'te', 'da', 'de', 'de', 'da']; // sıfır bir iki üç dört beş altı yedi sekiz dokuz
const TENS_SUFFIX: readonly TimeSuffix[] = ['da', 'da', 'de', 'da', 'ta', 'de']; // (sıfır) on yirmi otuz kırk elli

/** The -de of the last word a clock time is read with: 07.00 is "yedi", 06.45 "altı kırk beş", 22.30 "yirmi iki otuz". */
function timeSuffix(hhmm: string): TimeSuffix | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(hhmm);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  // the minutes are said last when there are any; a whole hour ends on the hour's own word
  const spoken = minute > 0 ? minute : hour;
  const unit = spoken % 10;
  if (unit > 0 || spoken === 0) return UNIT_SUFFIX[unit] ?? null;
  return TENS_SUFFIX[Math.floor(spoken / 10)] ?? null;
}

/**
 * A clock time the way it is written in a Turkish sentence: "07:00" → "07.00".
 * The colon stays where a time stands alone as a value (a form field, a
 * setting); in running text the dot reads as text does.
 */
export function timeTr(hhmm: string): string {
  return hhmm.replace(':', '.');
}

/**
 * "Kaçta?": 06.45'te, 07.00'de, 22.30'da, 09.00'da. The suffix follows the
 * word the time ends on when read aloud, which the digits do not show: a fixed
 * "'da" gave "07.00'da" (yedi'da). An unreadable time comes back as it is.
 */
export function timeLocativeTr(hhmm: string): string {
  const suffix = timeSuffix(hhmm);
  return suffix ? `${timeTr(hhmm)}’${suffix}` : hhmm;
}

/** "Kaçtan önce?": 07.00'den, 23.00'ten, 09.00'dan. */
export function timeAblativeTr(hhmm: string): string {
  const suffix = timeSuffix(hhmm);
  return suffix ? `${timeTr(hhmm)}’${suffix}n` : hhmm;
}
