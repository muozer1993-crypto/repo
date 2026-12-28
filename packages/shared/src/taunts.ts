/**
 * Taunt templates — the "KOYDUM MU?" payloads.
 *
 * Levels: 1 nazik, 2 delikanlı, 3 ağır abi ("adamlık seviyesi" in the UI). The
 * RECIPIENT's maximum level always
 * wins, so a level 3 sender writing to a level 1 friend gets a level 1
 * template (see `clampLevel` and the server's taunt route).
 *
 * `reply` lines go the other way: the loser's one answer, sent to the winner.
 * {winner} is still the winner (now the reader) and {loser} the one talking back.
 *
 * `tie` lines are one co-leader of a tie talking to another: {winner} is the
 * sender, {loser} the reader. The title names the sender, because on a lock
 * screen (or an old app's inbox) the title is all that says who wrote it.
 *
 * Voice: what a friend would type in the group chat. The joke comes from the
 * situation (barely moved, lost by a hair, never got up), not from reading the
 * score out with "koydu / yedin" around it. Short and flat, one breath, one
 * joke, never explained: best is a thing in the house doing something absurd
 * ("L koltuk senden fazla adım atmış"), a name called out ("lan Ahmet"), a
 * sound ("sapır sapır", "çatır çutur") or something unhinged said with a
 * straight face ("Nabzını aradık, meşgul çaldı 💀"). 💀 closes a line the way
 * a laugh would, at levels 2 and 3 only, once, and not on every line. No
 * borrowed slang ("rizz", "aura"): it dates and it reads as an app trying. Levels 2 and 3 are written the way
 * they are said ("bi", "geliyo", "nerdeydin lan"); level 1 keeps the spelling.
 * No case suffix or "de/da" on a placeholder: names and units are free text.
 */
import { clampLevel } from './levels';
import { formatNumberTr } from './scoring';
import type { MetricType, TauntContext, TauntTemplate, TauntVars, VulgarityLevel } from './types';

/**
 * Metrics whose score is a pile that grows during the day, so "hâlâ 4.201 ile
 * duruyorsun" can be true. A day count moves once a day at most, and screen
 * time is a daily average where less is better: "donup kalmışsın" there is
 * nonsense, or advice to lose.
 */
const ADDITIVE: readonly MetricType[] = ['auto_steps', 'focus_minutes', 'manual_count'];
/** Yes/no days and check-ins: the score is days kept, the only thing to say is how many. */
const DAY_COUNT: readonly MetricType[] = ['daily_boolean', 'checkin_deadline'];

export const TAUNTS: readonly TauntTemplate[] = [
  { id: "l1_win_01", level: 1, context: "win", title: "Sonuç belli", body: "{winner} kazandı, {winnerScore} - {loserScore}. Rövanş düğmesi aşağıda, küsmek yok." },
  { id: "l1_win_02", level: 1, context: "win", title: "Bu tur gitti", body: "{challenge} bitti, {winner} kazandı. Çaylar senden." },
  { id: "l1_win_03", level: 1, context: "win", title: "İyi denemeydi", body: "{winner} {diff} {unit} farkla aldı. Sen de fena değildin, evde öyle anlatırsın." },
  { id: "l1_win_04", level: 1, context: "win", title: "Kötü haber bende", body: "{winner} kazandı, sen kazanmadın. Alıştıra alıştıra söyleyecektim, olmadı." },
  { id: "l1_win_05", level: 1, context: "win", title: "Birinin keyfi yerinde", body: "{winner} {winnerScore} - {loserScore} aldı. Birkaç gün bundan bahsedecek, idare et." },
  { id: "l1_win_06", level: 1, context: "win", title: "Bu sefer {winner}", body: "Fark {diff} {unit}, {loser}. Bunu söylemek bana zevk veriyor. Zor geliyor, zor demek istedim." },
  { id: "l1_win_07", level: 1, context: "win", title: "Bitti, dağılabiliriz", body: "{winner} kazandı. Sen de katıldın {loser}. Katılmak da bir şeydir, sanırım." },
  { id: "l1_win_08", level: 1, context: "win", title: "Alkışlar {winner} için", body: "{winner} kazandı {loser}. Sen de alkışla, içinden gelmese de." },
  { id: "l1_winbig_01", level: 1, context: "win_big", title: "Fark biraz açılmış", body: "{winner} {diff} {unit} önde bitirdi. O farkla bir çelınc daha açılır." },
  { id: "l1_winbig_02", level: 1, context: "win_big", title: "Sen de vardın, değil mi?", body: "{winner} {winnerScore} {unit} yapmış, sen {loserScore}. Emin olmak için soruyorum." },
  { id: "l1_winbig_03", level: 1, context: "win_big", title: "Ayrı liglerdesiniz", body: "{winner} {winnerScore}, sen {loserScore}. Nasıl yaptığını sorma, uzun uzun anlatır." },
  { id: "l1_winbig_04", level: 1, context: "win_big", title: "Nazikçe söyleyeyim", body: "Arada {diff} {unit} var {loser}. Daha nazik bir yolunu bulamadım. Kazanan {winner}." },
  { id: "l1_winclose_01", level: 1, context: "win_close", title: "Kıl payı", body: "{winner} sadece {diff} {unit} ile geçti. Buna ben bile üzüldüm, ki ben bir uygulamayım." },
  { id: "l1_winclose_02", level: 1, context: "win_close", title: "Fotofinişe baktık", body: "{winnerScore} - {loserScore}. İki kere baktık, ikisinde de {winner} önde." },
  { id: "l1_winclose_03", level: 1, context: "win_close", title: "Az kalmıştı {loser}", body: "{winner} {diff} {unit} ile kazandı. O da rahat uyumadı, bununla avun." },
  { id: "l1_winclose_04", level: 1, context: "win_close", title: "Ucu ucuna", body: "{winner} kazandı, sonra oturup terini sildi. {winnerScore} - {loserScore}." },
  { id: "l1_tie_01", level: 1, context: "tie", title: "{winner} bir mesaj bıraktı", body: "Berabere kaldık {loser}. Aramızda kalsın, rövanşta çözeriz." },
  { id: "l1_tie_02", level: 1, context: "tie", title: "{winner} elini uzattı", body: "İyi oyundu {loser}, {winnerScore} - {loserScore}. Ama içime sinmedi. Rövanş?" },
  { id: "l1_poke_01", level: 1, context: "poke", title: "Küçük bir dürtme", body: "{winner} seni dürttü. {challenge} devam ediyor {loser}, sen de etsen." },
  { id: "l1_poke_02", level: 1, context: "poke", title: "Öndeki manzara güzelmiş", body: "{winner} {diff} {unit} önde. Merak edersen gel de gör diyor." },
  { id: "l1_poke_03", level: 1, context: "poke", title: "{winner} seni bekliyor", body: "{challenge} hâlâ açık. Geç gelene de yer var, yeter ki gel." },
  { id: "l1_poke_04", level: 1, context: "poke", title: "Top sende", body: "{winner} {diff} {unit} önde. Top uzun zamandır sende {loser}, biraz da oynasan." },
  { id: "l1_poke_05", level: 1, context: "poke", title: "Arayı kapat", body: "{winner} ile aranda {diff} {unit} var. Bir süre bekledik, kendi kendine kapanmadı." },
  { id: "l1_poke_06", level: 1, context: "poke", title: "Skora bir bak", body: "{winner} {diff} {unit} önde. Telefonu ters çevirince de aynı, denedik." },
  { id: "l1_poke_07", level: 1, context: "poke", title: "Bir öneri", body: "{winner} {diff} {unit} önde. Kalk bir su iç, mutfağa giderken de sayıyor.", metrics: ["auto_steps"] },
  { id: "l1_poke_st_01", level: 1, context: "poke", title: "Telefona kısa bir mola", body: "{winner} günde {winnerScore} {unit}, sen {loserScore}. Bunu da telefondan okuyorsun, farkındayım.", metrics: ["manual_lower_is_better"] },
  { id: "l1_streak_01", level: 1, context: "streak", title: "Seri devam ediyor", body: "{winner} üst üste kazanıyor. Tesadüf demeyi bırakalım artık {loser}." },
  { id: "l1_streak_02", level: 1, context: "streak", title: "Yine {winner}", body: "{winner} artık kutlamıyor bile, alıştı. {winnerScore} - {loserScore}." },
  { id: "l1_revenge_01", level: 1, context: "revenge", title: "Rövanş alındı", body: "{winner} geçen seferi unutmamış: {winnerScore} - {loserScore}. Sıra yine sende {loser}." },
  { id: "l1_revenge_02", level: 1, context: "revenge", title: "Ödeştiniz", body: "{winner} rövanşı {diff} {unit} farkla aldı. Barıştınız sayılır, yenisine kadar." },
  { id: "l1_reply_01", level: 1, context: "reply", title: "{loser} cevap verdi", body: "Tebrikler {winner}. Bunu söylerken yüzümü görmen lazımdı." },
  { id: "l1_reply_02", level: 1, context: "reply", title: "{loser} tebrik etti", body: "Helal olsun {winner}. Tadını çıkar, uzun sürmeyecek." },
  { id: "l2_win_01", level: 2, context: "win", title: "Otur kanka", body: "{winner} kazandı, {winnerScore} - {loserScore}. Kötü haber bu. İyi haber yok." },
  { id: "l2_win_02", level: 2, context: "win", title: "Hani iddialıydın?", body: "“Rahat alırım” diyodun {loser}. {winner} rahat aldı 💀" },
  { id: "l2_win_03", level: 2, context: "win", title: "Bahaneni hazırla", body: "{winner} aldı, {winnerScore} - {loserScore}. “Şarjım bitti” deme, onu yemiyoz." },
  { id: "l2_win_04", level: 2, context: "win", title: "Skoru sesli oku", body: "{winner} {winnerScore}, sen {loserScore}. Bi daha oku. Değişmedi di mi?" },
  { id: "l2_win_05", level: 2, context: "win", title: "Bu gece gruba yazma", body: "{winner} kazandı {loser}. İki gün sus, unuturlar. Unutmazlar da sen yine sus." },
  { id: "l2_win_06", level: 2, context: "win", title: "Nerdeydin lan?", body: "{winner} {winnerScore} {unit} yapmış, sen {loserScore}. Kayıp ilanı verdik, arayan olmadı 💀", metrics: ADDITIVE },
  { id: "l2_win_07", level: 2, context: "win", title: "Asıl ceza şimdi başlıyo", body: "{winner} {challenge} çelıncını aldı. Bi hafta bunu dinleyecen." },
  { id: "l2_win_08", level: 2, context: "win", title: "{loserScore} {unit} ne lan?", body: "{winner} bitirdi, çayını içti, oturdu seni bekledi {loser}." },
  { id: "l2_win_09", level: 2, context: "win", title: "{winner} sana sesleniyo", body: "Üzülme kanka. Yok, biraz üzül." },
  { id: "l2_win_st_01", level: 2, context: "win", title: "Telefon seni bırakmıyo", body: "{winner} kazandı. Sen o telefona kira ver artık {loser}, günde {loserScore} {unit} ne lan?", metrics: ["manual_lower_is_better"] },
  { id: "l2_winbig_01", level: 2, context: "win_big", title: "Figüran olmuşsun", body: "{winner} başrol, sen arkadan geçen simitçisin {loser}. Arada {diff} {unit} var 💀" },
  { id: "l2_winbig_02", level: 2, context: "win_big", title: "Telefonu evde mi unuttun?", body: "{winner} {winnerScore} {unit}, sen {loserScore}. Unuttuysan söyle, kimseye demeyiz.", metrics: ["auto_steps"] },
  { id: "l2_winbig_03", level: 2, context: "win_big", title: "Nezaketen mi katıldın?", body: "{winner} {winnerScore}, sen {loserScore}. Gelmesen de olurdu {loser}, yine de sağ ol 💀", metrics: ADDITIVE },
  { id: "l2_winbig_04", level: 2, context: "win_big", title: "Uygulama bozuldu sandık", body: "{winner} {winnerScore}, sen {loserScore}. Baktık, uygulama sağlam." },
  { id: "l2_winclose_01", level: 2, context: "win_close", title: "Bi tuvalet farkı", body: "{winner} {diff} {unit} ile geçti. Tuvalete bi kere fazla gitsen kazanıyodun.", metrics: ["auto_steps"] },
  { id: "l2_winclose_02", level: 2, context: "win_close", title: "Ucundan kaçtı", body: "{winner} kazandı ama dizleri zangır zangır titredi. {winnerScore} - {loserScore}." },
  { id: "l2_winclose_03", level: 2, context: "win_close", title: "Teşekkür konuşman kaldı", body: "{winner} {diff} {unit} ile aldı. O konuşmayı aynaya yaparsın artık {loser} 💀" },
  { id: "l2_winclose_04", level: 2, context: "win_close", title: "Burun farkı", body: "{winner} burun farkıyla aldı {loser}. Seninki kısa kalmış." },
  { id: "l2_winclose_05", level: 2, context: "win_close", title: "Bu gece tavana bakacan", body: "{winner} {diff} {unit} ile geçti. Gece üçte yine aklına gelecek {loser} 💀" },
  { id: "l2_tie_01", level: 2, context: "tie", title: "{winner} laf attı", body: "Berabere kaldık {loser}. Sana yenilmedim ya, gerisi rövanşta." },
  { id: "l2_tie_02", level: 2, context: "tie", title: "{winner} bırakmıyo", body: "Kâğıt üstünde berabere {loser}. Ben kalbimde kazandım 💀" },
  { id: "l2_poke_01", level: 2, context: "poke", title: "{winner}: ne yatıyon?", body: "{loserScore} {unit} ne {loser}? Buzdolabına gidip gelsen o kadar eder.", metrics: ["auto_steps"] },
  { id: "l2_poke_02", level: 2, context: "poke", title: "Dürtüldün", body: "{winner} seni dürttü {loser}, ses gelmedi. Şimdi çubukla deneyecek 💀" },
  { id: "l2_poke_03", level: 2, context: "poke", title: "Hayatta mısın {loser}?", body: "{loserScore} {unit} ne? {winner} helvayı kavuruyo.", metrics: ADDITIVE },
  { id: "l2_poke_04", level: 2, context: "poke", title: "{winner} arkasına baktı", body: "Seni göremedi {loser}. Arada {diff} {unit} var, el salla bari." },
  { id: "l2_poke_05", level: 2, context: "poke", title: "Kanepe konuşmak istiyo", body: "“Biz neyiz?” diye soruyo {loser}. {winner} sizi yalnız bıraktı, yürüyüşe çıktı 💀", metrics: ["auto_steps"] },
  { id: "l2_poke_06", level: 2, context: "poke", title: "Ayakkabılar seni sordu", body: "“{loser} nerde?” dediler. {winner} onları da aldı, gezmeye çıktı.", metrics: ["auto_steps"] },
  { id: "l2_poke_07", level: 2, context: "poke", title: "Zoka yolda", body: "Kanka bu gidişle zokayı yiyeceksin. {winner} {diff} {unit} önde, demedi deme." },
  { id: "l2_poke_08", level: 2, context: "poke", title: "Bi otur konuşalım", body: "Hepimiz seni seviyoz {loser} ama {diff} {unit} ne? {winner} gülmemek için odadan çıktı 💀" },
  { id: "l2_poke_focus_01", level: 2, context: "poke", title: "Instagram’a sorduk", body: "Seni tanımıyomuş {loser}. Bırak artık. {winner} {winnerScore} {unit} odaklandı 💀", metrics: ["focus_minutes"] },
  { id: "l2_poke_st_01", level: 2, context: "poke", title: "Telefonu yavaşça bırak", body: "Masaya koy {loser}. Şimdi geri çekil, eller havada. {winner} izliyo.", metrics: ["manual_lower_is_better"] },
  { id: "l2_poke_day_01", level: 2, context: "poke", title: "Günler nerde lan?", body: "{winner} {winnerScore} {unit} tutturdu, sen {loserScore}. Kalanları nereye sakladın {loser}?", metrics: DAY_COUNT },
  { id: "l2_streak_01", level: 2, context: "streak", title: "Yine mi {loser}?", body: "{winner} bi daha aldı. Bu yarış değil artık, abonelik. İptal tuşu da yok 💀" },
  { id: "l2_streak_02", level: 2, context: "streak", title: "Ezberledin artık", body: "Biz yazmayalım, kimin kazandığını sen söyle {loser}. Evet, {winner}." },
  { id: "l2_revenge_01", level: 2, context: "revenge", title: "Senaryo değişti", body: "{winner} geçen seferki sonu beğenmemiş {loser}, baştan yazdı. {winnerScore} - {loserScore} 💀" },
  { id: "l2_revenge_02", level: 2, context: "revenge", title: "Lafları geri topla", body: "Geçen sefer ne demiştin {loser}? {winner} rövanşı aldı, hepsi kayıtlı." },
  { id: "l2_reply_01", level: 2, context: "reply", title: "{loser} boş durmadı", body: "Tamam {winner}, heykelini dikelim. Rövanşta yıkarız." },
  { id: "l2_reply_02", level: 2, context: "reply", title: "{loser} ölmemiş", body: "Yaşıyom {winner}. Moral sıfır, kin tam. Rövanşta görüşürüz 💀" },
  { id: "l3_win_01", level: 3, context: "win", title: "KOYDUM MU?", body: "{winner} çatır çutur sapladı {loser}. {winnerScore} - {loserScore} 🍆" },
  { id: "l3_win_02", level: 3, context: "win", title: "{winner} sana bakıyo", body: "Lan {loser}, lan {loser}... Oğlum lan {loser}, bu hal ne lan?" },
  { id: "l3_win_03", level: 3, context: "win", title: "Sapır sapır 🍆", body: "{winner} sapır sapır geçti seni {loser}. {diff} {unit} ne lan?" },
  { id: "l3_win_04", level: 3, context: "win", title: "Helvan güzel olmuş 💀", body: "{winner} kazandı. Seni andık {loser}, iki tabak yedik lan." },
  { id: "l3_win_05", level: 3, context: "win", title: "Kalkma {loser}", body: "{winner} aldı zaten, yat sen. Üstünü örteriz." },
  { id: "l3_win_06", level: 3, context: "win", title: "Adımsayar istifa etti 💀", body: "“Ben bununla çalışamam” demiş lan {loser}. {winner} kazandı.", metrics: ["auto_steps"] },
  { id: "l3_win_07", level: 3, context: "win", title: "Evrim geri sarıyo 💀", body: "{diff} {unit} fark ne lan {loser}? {winner} soruyo: solungaç çıktı mı?" },
  { id: "l3_win_08", level: 3, context: "win", title: "Aile grubundan atıldın 💀", body: "Yerini {winner} aldı. Akşama mantı varmış lan {loser}." },
  { id: "l3_win_09", level: 3, context: "win", title: "{winner} gülüyo", body: "Teselli yazacaktım {loser}, gülmekten yazamadım lan." },
  { id: "l3_win_st_01", level: 3, context: "win", title: "Telefon yardım istiyo 💀", body: "Günde {loserScore} {unit} ne lan {loser}? Camdan “kurtarın” diye bağırıyomuş. {winner} kazandı.", metrics: ["manual_lower_is_better"] },
  { id: "l3_winbig_01", level: 3, context: "win_big", title: "{diff} {unit} fark ne lan?", body: "Ulan {loser}, {winner} Mersin’e vardı, tantunisini yedi, sana da ıslak mendil ayırdı lan." },
  { id: "l3_winbig_02", level: 3, context: "win_big", title: "Tren geçti üstünden", body: "{winner} çuf çuf geçti {loser}. Düdüğü de çaldı, duymadın mı?" },
  { id: "l3_winbig_03", level: 3, context: "win_big", title: "{winner}: ne bu lan?", body: "Ulan {loser}, evindeki buzdolabı titreye titreye geçti seni.", metrics: ["auto_steps"] },
  { id: "l3_winbig_04", level: 3, context: "win_big", title: "NASA aradı lan 💀", body: "Farkı uzaydan görmüşler. “Şu leke ne?” dediler, “o {loser}” dedik. {winner} el salladı." },
  { id: "l3_winclose_01", level: 3, context: "win_close", title: "Ekmeği sen alaydın", body: "{winner} {diff} {unit} ile geçti. Ekmeği sen alsan kazanıyodun lan {loser}.", metrics: ["auto_steps"] },
  { id: "l3_winclose_02", level: 3, context: "win_close", title: "Kapıda yakalandın", body: "Tam kaçıyodun {loser}, {winner} donundan tuttu lan." },
  { id: "l3_winclose_03", level: 3, context: "win_close", title: "Ucundan 🍆", body: "{winner} tık diye koydu geçti {loser}. {diff} {unit}, ufacık lan." },
  { id: "l3_winclose_04", level: 3, context: "win_close", title: "Kazandın sandın di mi lan?", body: "Konvoya çıkmıştın {loser}. {winner} {diff} {unit} ile geçti, kornaya basma artık 💀" },
  { id: "l3_tie_01", level: 3, context: "tie", title: "{winner} laf soktu 🍆", body: "Berabere kaldık {loser}. 🍆 ortada kaldı, kimse bakmıyo. Rövanşı aç." },
  { id: "l3_tie_02", level: 3, context: "tie", title: "{winner} kafa tuttu", body: "Karnım ağrıyodu {loser}, yoksa sapır sapır geçerdim seni. Rövanşı aç." },
  { id: "l3_poke_01", level: 3, context: "poke", title: "{winner}: kalk yürü lan!", body: "Ulan {loser}, evindeki L koltuk senden fazla adım atmış bugün.", metrics: ["auto_steps"] },
  { id: "l3_poke_02", level: 3, context: "poke", title: "Dürtüldün {loser}", body: "{winner} dürte dürte parmağını kırdı lan. Bi kıpırda." },
  { id: "l3_poke_03", level: 3, context: "poke", title: "{winner}: öldün mü lan?", body: "Lan {loser}, lan {loser}... {loserScore} {unit} ne? Nabzını aradık, meşgul çaldı 💀", metrics: ADDITIVE },
  { id: "l3_poke_04", level: 3, context: "poke", title: "Terlikler bakkala gitti", body: "Sen yatıyon, sıkılmışlar lan {loser}. {winner} yolda görmüş.", metrics: ["auto_steps"] },
  { id: "l3_poke_05", level: 3, context: "poke", title: "{winner} seni izliyo 👁️", body: "Arkana bakma lan {loser}. Zaten {diff} {unit} önünde 💀" },
  { id: "l3_poke_06", level: 3, context: "poke", title: "Kıpırda lan", body: "Saksıdaki kaktüs boy attı {loser}, sen hâlâ {loserScore} {unit}. {winner} önde.", metrics: ADDITIVE },
  { id: "l3_poke_07", level: 3, context: "poke", title: "{winner} iddiaya girdi", body: "Sen {winnerScore} {unit} at, eşek gibi anırmazsam adam değilim {loser}.", metrics: ["auto_steps"] },
  { id: "l3_poke_08", level: 3, context: "poke", title: "{loser} kim lan?", body: "{winner} sordu, kimse çıkaramadı. {diff} {unit} geriden sesin gelmiyo 💀" },
  { id: "l3_poke_st_01", level: 3, context: "poke", title: "{winner}: bırak şu telefonu", body: "Günde {loserScore} {unit} ne lan {loser}? Bırak da biraz uyusun.", metrics: ["manual_lower_is_better"] },
  { id: "l3_poke_st_02", level: 3, context: "poke", title: "Başparmağın kas yapmış 💀", body: "Şırak şırak kaydırıyon lan {loser}. Öbür parmaklar kıskanıyo, {winner} gülüyo.", metrics: ["manual_lower_is_better"] },
  { id: "l3_poke_day_01", level: 3, context: "poke", title: "Bahane kalmadı lan", body: "{winner} {winnerScore} {unit} tutturdu, sen {loserScore}. Merkür bile “beni karıştırma” dedi {loser} 💀", metrics: DAY_COUNT },
  { id: "l3_poke_day_02", level: 3, context: "poke", title: "{winner}: bu hal ne lan?", body: "Oğlum lan {loser}, takvim bile utandı senden.", metrics: DAY_COUNT },
  { id: "l3_streak_01", level: 3, context: "streak", title: "Yine mi lan 🍆", body: "Yine {winner}, yine {winner}. Kart çıkaralım {loser}, onuncusu bedava." },
  { id: "l3_streak_02", level: 3, context: "streak", title: "Kupa eve taşındı", body: "{winner} yine aldı {loser}. Kupayı geri getirmeye üşeniyo lan." },
  { id: "l3_revenge_01", level: 3, context: "revenge", title: "Faiziyle 🍆", body: "{winner} geçen seferi unutmamış {loser}. Çatır çutur geri verdi." },
  { id: "l3_revenge_02", level: 3, context: "revenge", title: "Çok gülmüştün hani", body: "Gül bakalım {loser}. {winner} rövanşı aldı, {winnerScore} - {loserScore}." },
  { id: "l3_reply_01", level: 3, context: "reply", title: "{loser} lafı geri soktu 🍆", body: "Tamam lan {winner}, tarihe geçtin. Kurşun kalemle yazdık ama 💀" },
  { id: "l3_reply_02", level: 3, context: "reply", title: "{loser} kabul etmiyo", body: "Sus lan {winner}, ben kazanmış gibi yapıyom. Bozma 💀" },
] as const;

export const TAGLINE = {
  level1: "Yarış, kazan, kibarca hava at.",
  level2: "Konuşmak bedava. Skorunu görelim.",
  level3: "Lafa gelince aslansın. Skora gel 🍆",
} as const;

/** Every placeholder a taunt's text may carry, the key captured. */
export const TAUNT_PLACEHOLDER = /\{(winner|loser|metric|winnerScore|loserScore|diff|unit|challenge)\}/g;

/** Fills {winner}, {loserScore}, ... leaving unknown placeholders untouched. */
export function renderTaunt(
  template: Pick<TauntTemplate, 'title' | 'body'>,
  vars: TauntVars
): { title: string; body: string } {
  const fill = (text: string): string =>
    text.replace(TAUNT_PLACEHOLDER, (_match, key: keyof TauntVars) => vars[key] ?? _match);
  return { title: fill(template.title), body: fill(template.body) };
}

/** True when the template may be used on a çelınc of this metric (or on any, when unknown). */
export function tauntFitsMetric(template: TauntTemplate, metric?: MetricType): boolean {
  if (!template.metrics || metric === undefined) return true;
  return template.metrics.includes(metric);
}

/** Every template at or below `maxLevel` for the given context (and metric, when given). */
export function tauntsFor(context: TauntContext, maxLevel: VulgarityLevel, metric?: MetricType): TauntTemplate[] {
  return TAUNTS.filter((t) => t.context === context && t.level <= maxLevel && tauntFitsMetric(t, metric));
}

/** Templates exactly at one level, falling back to lower levels when empty. */
export function tauntsAtLevel(context: TauntContext, level: VulgarityLevel, metric?: MetricType): TauntTemplate[] {
  const exact = TAUNTS.filter((t) => t.context === context && t.level === level && tauntFitsMetric(t, metric));
  return exact.length > 0 ? exact : tauntsFor(context, level, metric);
}

export function getTaunt(id: string): TauntTemplate | undefined {
  return TAUNTS.find((t) => t.id === id);
}

/**
 * Picks a template. With a `seed` the choice is deterministic, which keeps the
 * server's automatic picks reproducible in tests.
 */
export function pickTaunt(
  context: TauntContext,
  level: VulgarityLevel,
  seed?: number,
  metric?: MetricType
): TauntTemplate {
  const pool = tauntsAtLevel(context, level, metric);
  if (pool.length === 0) {
    // every context has at least one level 1 template, but never crash on the
    // hot path: fall back to the first template of any context
    return TAUNTS[0];
  }
  if (seed === undefined) return pool[Math.floor(Math.random() * pool.length)];
  const index = Math.abs(Math.trunc(seed)) % pool.length;
  return pool[index];
}

/**
 * Resolves the template a sender's choice becomes for a specific recipient:
 * the level is clamped down, and a template above the recipient's ceiling is
 * swapped for one of the same context at the level they allow.
 */
export function resolveTauntForRecipient(
  requestedId: string | undefined,
  context: TauntContext,
  recipientMax: VulgarityLevel,
  seed?: number,
  metric?: MetricType
): TauntTemplate {
  const requested = requestedId ? getTaunt(requestedId) : undefined;
  // a line written for another kind of çelınc is swapped like an over-level one
  if (requested && requested.level <= recipientMax && tauntFitsMetric(requested, metric)) return requested;
  const level = requested ? clampLevel(requested.level, recipientMax) : recipientMax;
  return pickTaunt(requested?.context ?? context, level, seed, metric);
}

/**
 * Formats a score for taunt, poke and nudge copy: 12.430, 66,67. The same
 * digits as `scoreLabel`, the results screen and the app's previews. It used
 * to round to one decimal through `toLocaleString`, so a screen-time average
 * the preview showed as "66,67 dk" landed as "66,7 dk".
 */
export function formatScore(value: number): string {
  return formatNumberTr(value);
}
