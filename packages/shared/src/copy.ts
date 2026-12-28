/**
 * UI copy and badges.
 *
 * Every string comes in three vulgarity levels; `t()` picks the one matching
 * the reader's setting, so the same screen reads differently for the friend
 * who wants "nazik" and the one who wants "ağır abi".
 */
import {
  BADGE_FAMILIES,
  type BadgeDef,
  type BadgeStatKey,
  type BadgeStats,
  type MicrocopyEntry,
  type MicrocopyKey,
  type VulgarityLevel,
} from './types';

export const MICROCOPY: Record<MicrocopyKey, MicrocopyEntry> = {
  "home_empty": { level1: "Henüz çelınc yok", level2: "Kimse kimseye bulaşmamış", level3: "Ne bu sessizlik lan?" },
  "create_challenge_cta": { level1: "Çelınc Başlat", level2: "Çelınc Aç", level3: "Birine Bulaş" },
  "invite_friends_cta": { level1: "Arkadaş Davet Et", level2: "Kankaları Çağır", level3: "Kurban Getir" },
  "challenge_pending_you": { level1: "Bu çelınc seni bekliyor. Kabul edersen başlar.", level2: "Sana çelınc geldi. Kabul et ya da güzel bi bahane bul.", level3: "Biri sana kafa tutuyo lan. Kabul et, dersini ver." },
  "challenge_active_leading": { level1: "Öndesin. Çaktırma, tadını çıkar.", level2: "Aferin lan koçum benim, öndesin. Çok sevinme, arkandan geliyolar.", level3: "Aferin lan koçum benim, öndesin. Yatarsan gece geçerler 🍆" },
  "challenge_active_tie": { level1: "Başa başsınız. Küçük bir fark yeter.", level2: "Başa başsınız. Kim önce üşenirse o kaybeder.", level3: "Kafa kafayasınız lan. Gözünü kırpan yer." },
  "challenge_active_losing": { level1: "Biraz gerideysin. Kapanmayacak bir şey değil.", level2: "Geridesin kanka. Şimdi kalk, kimse anlamaz.", level3: "Geridesin lan. Bunu okuyacağına kalk bi şey yap 🍆" },
  "challenge_finished_won": { level1: "Kazandın, tebrikler. Arkadaşına iki satır yaz, içinde kalmasın.", level2: "Kazandın lan. Şimdi işin güzel yeri, lafını seç.", level3: "Çatır çutur kazandın lan 🍆 Lafı seç, gitsin." },
  "challenge_finished_lost": { level1: "Bu sefer olmadı. Rövanş hakkın duruyor.", level2: "Kaybettin kanka. Telefon öterse bil ki o.", level3: "Kaybettin lan. Telefon öterse açma. Açacan, biliyoz." },
  "shame_screen_title": { level1: "Bu tur senin değil", level2: "YEDİN", level3: "OTURDU MU? 🍆" },
  "shame_screen_subtitle": { level1: "Kazanan sana bir not bıraktı.", level2: "Kazanan iki çift laf etmiş, aşağıda.", level3: "Kazanan içini dökmüş, aşağıda. Oku oku." },
  "taunt_picker_title": { level1: "Bir mesaj seç", level2: "Ne diyelim şuna?", level3: "Hangisi daha çok acıtır?" },
  "taunt_sent_confirmation": { level1: "Mesajın gönderildi.", level2: "Laf gitti. Geri alması yok.", level3: "Gitti. Şu an okuyo, yüzü düştü 🍆" },
  "poke_button": { level1: "Dürt", level2: "Dürt Şunu", level3: "Dürt Lan Şunu" },
  "rematch_button": { level1: "Rövanş İste", level2: "Rövanş İstiyorum", level3: "Rövanş Lan Rövanş" },
  "add_friend_empty": { level1: "Henüz arkadaşın yok. Kullanıcı adıyla ekleyebilirsin.", level2: "Liste boş. Aynayla yarışılmıyo, birini ekle.", level3: "Liste bomboş lan. Kurban lazım, birini ekle." },
  "focus_start": { level1: "Odak seansı başlıyor. Uygulamadan çıkarsan seans biter.", level2: "Odak başlıyor. Çıkarsan seans yanar, Instagram kaçmıyor.", level3: "Telefonu bırak lan. “Bi bakıp çıkıcam” dersen seans yanar." },
  "focus_abandoned": { level1: "Seans yarıda kaldı. Yeniden deneyebilirsin.", level2: "Dayanamadın, çıktın. Seans yandı.", level3: "Bi bildirime sattın lan bizi. Seans yandı." },
  "focus_done": { level1: "Seans tamamlandı. Telefon da dinlendi, sen de.", level2: "Seans bitti, helal. Telefon seni özlemiş.", level3: "Bitirdin lan, helal. Telefon köşede ağlıyo." },
  "checkin_late": { level1: "Bugünün check-in saati geçti. Yarın deneriz.", level2: "Geç kaldın, bugün sayılmadı. Yarın erken gel.", level3: "Geç kaldın lan, gün gitti. Saati biz uydurmadık." },
  "checkin_ok": { level1: "Check-in alındı, gün yazıldı.", level2: "Check-in tamam, gün yazıldı. Saatinde geldin, şaşırdık.", level3: "Vay, saatinde geldin lan. Gün yazıldı 🍆" },
  "proof_needed": { level1: "Bu giriş için fotoğraf gerekiyor.", level2: "Fotoğraf lazım. Sana inanıyoruz da fotoğrafa daha çok inanıyoruz.", level3: "Fotoğraf at lan. “Valla yaptım” yüklenmiyo." },
  "dispute_button": { level1: "İtiraz Et", level2: "Yalan Bu", level3: "Palavra Bu" },
  "profile_record": { level1: "Kişisel rekor", level2: "En iyi günün", level3: "Rekorun 🍆" },
  "onboarding_1": { level1: "Arkadaşlarınla çelınc aç: adım, odak, erken kalkma, su. Hangisi hoşunuza giderse.", level2: "Yürü, telefonu bırak, erken kalk. En çok neyle hava atıyosan oradan başla.", level3: "Çok yürüyen, erken kalkan, telefonsuz duran var ya hani. Hangisi sensin görelim lan 🍆" },
  "onboarding_2": { level1: "Telefon sayabildiğini kendi sayar, gerisini sen yazarsın. Arkadaşların itiraz edebilir.", level2: "Telefon sayabildiğini sayar, gerisini sen yazarsın. Atarsan kankalar itiraz eder.", level3: "Telefon sayabildiğini sayar, gerisini sen yazarsın. “Yüz şınav çektim” dersen gülerler, itiraz da ederler." },
  "onboarding_3": { level1: "Kazanan ödülü alır, kaybedene bir mesaj yazar.", level2: "Kazanan 'KOYDUM MU?' der, kaybedenin telefonu öter. Toplantıda da öter.", level3: "Kazanan 'KOYDUM MU?' der, kaybedenin telefonuna düşer. Toplantıda da düşer, nikâhta da 🍆" },
  "onboarding_4": { level1: "Bildirim izni verirsen sana yazılınca haberin olur. Adım izni verirsen adımlarını telefon sayar, elle yazmazsın.", level2: "Bildirim izni ver, laf yiyince duy. Adım izni ver, telefon saysın, sen yazmakla uğraşma.", level3: "Bildirim izni ver, laf yiyince duy. Adım izni ver, telefon saysın. Sen sayınca şişiyo 🍆" },
  "notification_daily_reminder": { level1: "Bugün henüz bir şey girmedin. Çelınc seni bekliyor.", level2: "Bugün hâlâ sıfırdasın. Ne yatıyosun, kalksana.", level3: "Bugün sıfırsın lan, sıfır. Kankalar bakıp bakıp gülüyo." },
  "login_title": { level1: "Tekrar hoş geldin", level2: "Gel bakalım", level3: "Kim geldi lan?" },
  "register_title": { level1: "Aramıza katıl", level2: "Kayıt ol, başlayalım", level3: "Kayıt ol, kurbanını seç" },
  "settings_vulgarity_label": { level1: "Adamlık seviyesi: Nazik", level2: "Adamlık seviyesi: Delikanlı", level3: "Adamlık seviyesi: Ağır Abi" },
  "logout_confirm": { level1: "Çıkış yapmak istediğine emin misin?", level2: "Çıkış yapıyorsun. Emin misin?", level3: "Çıkarsan 'yedi kaçtı' derler. Emin misin?" },
};

/** Reads a copy string at the given level. */
export function t(key: MicrocopyKey, level: VulgarityLevel): string {
  const entry = MICROCOPY[key];
  if (!entry) return '';
  if (level === 1) return entry.level1;
  if (level === 3) return entry.level3;
  return entry.level2;
}

/**
 * The badge ladders.
 *
 * Names are the point: nobody screenshots "Achievement Unlocked: 5 Wins", but
 * people do send each other "Saplama Mühendisi". Each family climbs, and the
 * profile only ever shows the rungs you have plus the next one — see
 * `badgeLadder`.
 */
export const BADGES: readonly BadgeDef[] = [
  // koyuş — the whole point of the app, named in level-3 words; a "Nazik" reader
  // gets the polite name (and no 🍆) through `badgeTitle`
  { key: "koyus_1", family: "koyus", tier: 1, nameTr: "Çırak Saplamacı", emoji: "🍆", namePoliteTr: "İlk Zafer", emojiPolite: "🏆", descriptionTr: "İlk çelıncını kazandın.", rule: "wins>=1" },
  { key: "koyus_2", family: "koyus", tier: 2, nameTr: "Saplamacı", emoji: "🔥", namePoliteTr: "Kazanmaya Alıştın", descriptionTr: "5 çelınc kazandın.", rule: "wins>=5" },
  { key: "koyus_3", family: "koyus", tier: 3, nameTr: "Usta Saplamacı", emoji: "👑", namePoliteTr: "Grubun Ustası", descriptionTr: "20 çelınc kazandın. Çayın artık ayağına geliyor.", rule: "wins>=20" },
  { key: "koyus_4", family: "koyus", tier: 4, nameTr: "Saplama Mühendisi", emoji: "🎓", namePoliteTr: "Çelınc Profesörü", descriptionTr: "50 çelınc kazandın. CV’ne yaz bunu.", rule: "wins>=50" },

  // yiyiş — losing is content too
  { key: "yiyis_1", family: "yiyis", tier: 1, nameTr: "Ağzının Tadını Aldın", emoji: "🍽️", descriptionTr: "İlk çelıncını kaybettin. Hayırlı olsun.", rule: "losses>=1" },
  { key: "yiyis_2", family: "yiyis", tier: 2, nameTr: "Açık Büfe", emoji: "🥄", descriptionTr: "10 çelınc kaybettin. Tabağın hiç boş kalmıyor.", rule: "losses>=10" },
  { key: "yiyis_3", family: "yiyis", tier: 3, nameTr: "Abone Oldun", emoji: "🧾", descriptionTr: "30 çelınc kaybettin. Artık aidat gibi ödüyorsun.", rule: "losses>=30" },

  // adım
  { key: "adim_1", family: "adim", tier: 1, nameTr: "Yola Çıktın", emoji: "🥾", descriptionTr: "Tek günde 7.500 adım attın. Ayakkabılar şaşkın.", rule: "stepsSingleDayMax>=7500" },
  { key: "adim_2", family: "adim", tier: 2, nameTr: "Yürüyen Adam", emoji: "🚶", descriptionTr: "Tek günde 15.000 adım attın.", rule: "stepsSingleDayMax>=15000" },
  { key: "adim_3", family: "adim", tier: 3, nameTr: "Ayakkabı Katili", emoji: "👟", descriptionTr: "Tek günde 25.000 adım. Ayakkabı dayanmıyor.", rule: "stepsSingleDayMax>=25000" },
  { key: "adim_4", family: "adim", tier: 4, nameTr: "Evi Yok Bunun", emoji: "🏅", descriptionTr: "Tek günde 40.000 adım. Nereye gidiyorsun sen?", rule: "stepsSingleDayMax>=40000" },

  // odak
  { key: "odak_1", family: "odak", tier: 1, nameTr: "Telefonu Bıraktın", emoji: "🧘", descriptionTr: "Toplam 300 dakika odaklandın.", rule: "focusTotalMinutes>=300" },
  { key: "odak_2", family: "odak", tier: 2, nameTr: "Dağ Keşişi", emoji: "🏔️", descriptionTr: "Toplam 1.000 dakika odaklandın. Bildirimler seni bekliyor.", rule: "focusTotalMinutes>=1000" },
  { key: "odak_3", family: "odak", tier: 3, nameTr: "Aradı, Açmadın", emoji: "📵", descriptionTr: "Toplam 3.000 dakika odaklandın. Telefon sana küstü.", rule: "focusTotalMinutes>=3000" },

  // erken kalkma
  { key: "erken_1", family: "erken", tier: 1, nameTr: "Horoz", emoji: "🐓", descriptionTr: "7 gün üst üste zamanında kalktın.", rule: "checkinsStreakMax>=7" },
  { key: "erken_2", family: "erken", tier: 2, nameTr: "Horozdan Erken", emoji: "🌅", descriptionTr: "30 gün üst üste erken kalktın. Horoz sana bakıp kalkıyor.", rule: "checkinsStreakMax>=30" },
  { key: "erken_3", family: "erken", tier: 3, nameTr: "Güneşi Sen Kaldırıyorsun", emoji: "☀️", descriptionTr: "100 gün üst üste erken kalktın. Fırıncı seni tanıyor.", rule: "checkinsStreakMax>=100" },

  // itiraz
  { key: "itiraz_1", family: "itiraz", tier: 1, nameTr: "Yalan Dedektörü", emoji: "🕵️", descriptionTr: "3 itiraz kazandın. Yanında rahat atılmıyor.", rule: "disputesWon>=3" },
  { key: "itiraz_2", family: "itiraz", tier: 2, nameTr: "Savcı", emoji: "⚖️", descriptionTr: "10 itiraz kazandın. Yanında kimse sayı şişiremiyor.", rule: "disputesWon>=10" },

  // rövanş
  { key: "rovans_1", family: "rovans", tier: 1, nameTr: "Faiziyle Aldı", emoji: "🔁", descriptionTr: "3 rövanş kazandın. Yediğini geri veriyorsun.", rule: "revengeWins>=3" },
  { key: "rovans_2", family: "rovans", tier: 2, nameTr: "Unutmayan Adam", emoji: "🐘", descriptionTr: "10 rövanş kazandın. Kin tutmuyorsun, not alıyorsun.", rule: "revengeWins>=10" },
] as const;

const RULE = /^([a-zA-Z_]+)\s*(>=|<=|==|>|<)\s*(-?\d+(?:\.\d+)?)$/;

/** Evaluates one clause of a badge rule, e.g. "wins>=5". */
function evaluateClause(clause: string, stats: BadgeStats): boolean {
  const match = RULE.exec(clause.trim());
  if (!match) return false;
  const [, key, op, rawValue] = match;
  const actual = stats[key as BadgeStatKey];
  if (typeof actual !== 'number') return false;
  const expected = Number(rawValue);
  switch (op) {
    case '>=':
      return actual >= expected;
    case '>':
      return actual > expected;
    case '<=':
      return actual <= expected;
    case '<':
      return actual < expected;
    case '==':
      return actual === expected;
    default:
      return false;
  }
}

/** Rules are clauses joined by "&&". An unparseable rule never awards a badge. */
export function badgeEarned(badge: BadgeDef, stats: BadgeStats): boolean {
  const clauses = badge.rule.split('&&').filter((clause) => clause.trim().length > 0);
  if (clauses.length === 0) return false;
  return clauses.every((clause) => evaluateClause(clause, stats));
}

export function evaluateBadges(stats: BadgeStats): string[] {
  return BADGES.filter((badge) => badgeEarned(badge, stats)).map((badge) => badge.key);
}

/** The single stat a rung is measured on, e.g. "wins>=5" → "wins". */
export function badgeStatKey(badge: BadgeDef): BadgeStatKey | null {
  const match = RULE.exec(badge.rule.split('&&')[0].trim());
  return match ? (match[1] as BadgeStatKey) : null;
}

/** The number a rung asks for, e.g. "wins>=5" → 5. */
export function badgeTarget(badge: BadgeDef): number {
  const match = RULE.exec(badge.rule.split('&&')[0].trim());
  return match ? Number(match[3]) : 0;
}

export interface BadgeRung {
  badge: BadgeDef;
  earned: boolean;
  /** the lowest rung of this family still unclimbed — the one worth chasing */
  next: boolean;
  /** 0..1 towards `target` */
  progress: number;
  current: number;
  target: number;
}

/**
 * What the profile shows: every rung already earned, plus exactly one locked
 * rung per family — the next one.
 *
 * Showing all 22 at once tells a new user "here are twenty things you have not
 * done". Showing the next one tells them what to do tonight, and the rung
 * after that only exists once they have earned the right to see it.
 */
export function badgeLadder(stats: BadgeStats, earnedKeys?: readonly string[]): BadgeRung[] {
  const earned = earnedKeys
    ? new Set(earnedKeys)
    : new Set(BADGES.filter((badge) => badgeEarned(badge, stats)).map((badge) => badge.key));

  const rungs: BadgeRung[] = [];
  for (const family of BADGE_FAMILIES) {
    const ladderOfFamily = BADGES.filter((badge) => badge.family === family).sort(
      (a, b) => a.tier - b.tier
    );
    let nextTaken = false;
    for (const badge of ladderOfFamily) {
      const has = earned.has(badge.key);
      if (!has && nextTaken) break; // everything above the next rung stays hidden
      const key = badgeStatKey(badge);
      const target = badgeTarget(badge);
      const current = key && typeof stats[key] === 'number' ? stats[key] : 0;
      rungs.push({
        badge,
        earned: has,
        next: !has,
        progress: target > 0 ? Math.max(0, Math.min(1, current / target)) : has ? 1 : 0,
        current,
        target,
      });
      if (!has) nextTaken = true;
    }
  }
  return rungs;
}

/** How high someone has climbed on one ladder (0 = not started). */
export function badgeLevel(family: BadgeDef['family'], earnedKeys: readonly string[]): number {
  const earned = new Set(earnedKeys);
  return BADGES.filter((badge) => badge.family === family && earned.has(badge.key)).reduce(
    (top, badge) => Math.max(top, badge.tier),
    0
  );
}

export function getBadge(key: string): BadgeDef | undefined {
  return BADGES.find((badge) => badge.key === key);
}

/**
 * The name and emoji a reader at `level` sees. The reader decides, like
 * everywhere else: somebody who picked "Nazik" because their family sees the
 * phone gets "🏆 İlk Zafer" on the lock screen, not "🍆 Çırak Saplamacı". Only
 * the words change; the key (what `badges` stores) is the same at every level.
 */
export function badgeTitle(badge: BadgeDef, level: VulgarityLevel): { name: string; emoji: string } {
  if (level === 1) return { name: badge.namePoliteTr ?? badge.nameTr, emoji: badge.emojiPolite ?? badge.emoji };
  return { name: badge.nameTr, emoji: badge.emoji };
}
