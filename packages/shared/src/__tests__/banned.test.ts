import { describe, expect, it } from 'vitest';
import {
  BANNED_PATTERNS,
  containsBanned,
  containsBannedName,
  containsBannedTitle,
  findBanned,
  maskSparedSurnames,
  normalizeForBanned,
} from '../banned';

const SOFT_HYPHEN = String.fromCharCode(0xad);
const ZWSP = String.fromCharCode(0x200b);
/** 🏴 and the tag characters that make it Scotland's flag. */
const SCOTLAND = '\u{1F3F4}\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F}';

describe('normalizeForBanned', () => {
  it('folds Turkish letters, case and leet-speak', () => {
    expect(normalizeForBanned('ŞĞÜÖÇIİ şğüöçıi')).toBe('sguocii sguocii');
    expect(normalizeForBanned('  Çok   boşluk\n var ')).toBe('cok bosluk var');
    expect(normalizeForBanned('an@n 4n4n')).toBe('anan anan');
    expect(normalizeForBanned('')).toBe('');
  });

  it('keeps the innocent sık- stem apart from the sik- verb when the dotless ı is there', () => {
    expect(normalizeForBanned('Sıkıntı SIKINTI sıkıldım sıkıştı sıkı sıkma sıkça sık')).toBe('sykinti sykinti sykildim sykisti syki sykma sykca syk');
    expect(normalizeForBanned('sıkeyim SIKEYIM sıktım SIKTIM sikeyim siktir sikinti')).toBe('sikeyim sikeyim siktim siktim sikeyim siktir sikinti');
  });

  it('marks piç (with ç) so bare ASCII pic stays an English word', () => {
    expect(normalizeForBanned('piç PİÇ PIÇ p1ç piçi pic picture')).toBe('pich pich pich pich pici pic picture');
  });

  it('turns digits and underscores into separators and drops soft hyphens', () => {
    expect(normalizeForBanned('an_an 2ibne anan9 k1r0')).toBe('an an ibne anan kiro');
    expect(normalizeForBanned(`an${SOFT_HYPHEN}an a${ZWSP}nan`)).toBe('anan anan');
  });

  it('folds styled, full-width and circled letters to ASCII and drops invisible characters beyond the BMP', () => {
    expect(normalizeForBanned('ｉｂｎｅ 𝐢𝐛𝐧𝐞 ⓘⓑⓝⓔ ＩＢＮＥ 𝐈𝐁𝐍𝐄')).toBe('ibne ibne ibne ibne ibne');
    // variation selector 17, a tag character, a musical and a shorthand format control
    expect(normalizeForBanned('a\u{E0100}n\u{E0041}a\u{1D173}n\u{1BCA0}ı')).toBe('anani');
    // and the unassigned rest of plane 14's invisible block, up to U+E0FFF
    expect(normalizeForBanned('a\u{E01F0}n\u{E0200}a\u{E0FFF}nı')).toBe('anani');
    // a fold that is not one letter or digit is left alone: "…" is still one symbol
    expect(normalizeForBanned('ana…nı ﬁnal ½')).toBe('anani ﬁnal ½');
  });

  it('folds negative circled and squared letters and Cyrillic ӧ / ӱ, and drops the BMP format characters', () => {
    expect(normalizeForBanned('🅐🅝🅐🅝🅘 🅸🅱🅽🅴 🅰️')).toBe('anani ibne a');
    expect(normalizeForBanned('seni ӧldürürüm ӦLDÜR gӱzel')).toBe('seni oldururum oldur guzel');
    // two of them between two letters are more than the one symbol squeezed out
    for (const pair of ['\u206A\u206B', '\u206E\u206F', '\u2065\u2065', '\u180B\u180C', '\u180D\u180F', '\u17B4\u17B5', '\uFFF0\uFFF8']) {
      expect(normalizeForBanned(`i${pair}bne`), JSON.stringify(pair)).toBe('ibne');
    }
  });
});

describe('containsBanned', () => {
  it('blocks family insults in any casing, including Turkish capital I / İ', () => {
    for (const text of ['ananı', 'ANANI', 'ANANİ', 'anANı', 'Anan', 'anneni', 'ananızı', 'bacını', 'Bacın', 'BACINI', 'avradını', 'sülaleni', 'orospu çocuğu', 'Orospu Cocugu', 'karını sikeyim', 'aileni sikeyim', 'piç']) {
      expect(containsBanned(text), text).toBe(true);
    }
  });

  it('blocks threats of violence and sexual violence', () => {
    for (const text of ['seni öldürürüm', 'ÖLDÜRCEM', 'gebertirim', 'geber', 'kafanı kırarım', 'kafanı kırayım', 'kafanı kıracağım', 'ırzına geçerim', 'tecavüz', 'bıçaklarım seni']) {
      expect(containsBanned(text), text).toBe(true);
    }
  });

  it('blocks slurs against protected groups', () => {
    for (const text of ['ibne', 'İBNE', 'götveren', 'göt veren', 'gerizekalı', 'geri zekalı', 'mongol', 'spastik', 'özürlü', 'gavur', 'kıro', 'kürt köpeği', 'ermeni dölü', 'pis suriyeli', 'çıfıt', 'kızılbaş']) {
      expect(containsBanned(text), text).toBe(true);
    }
  });

  it('allows generic swearing and everyday words', () => {
    for (const text of [
      'amk', 'lan', 'sikeyim', 'yedin mi lan', 'koydum mu amk', 'mal', 'yarrak gibi koştun', 'ananas', 'bacım nasıl', 'karın ağrısı', 'kurt', 'ailen nasıl', 'sülalesi', 'yezidi', 'engelli', 'seni öldü', 'Kalk lan yürü', '', '   ',
      // sık- (boredom / tightness / squeezing) after a family word is not the sik- verb
      'ailen sıkıntıda mı', 'oğlun sıkıldı mı', 'kızın sıkıştı', 'karın sıkı', 'soyun sıkıcı', 'AİLEN SIKINTIDA MI', 'sıkıntı yok', 'çok sıkıcı bir çelınc', 'boğazın sıkıştı', 'boğazına sıkıştı',
      // knives and pictures and traditions
      'bıçaklar keskin', 'bıçakla kesmek', 'pic', 'resim pic attım', 'anane', 'ananevi',
      // idioms in the past tense: wore you out / gave you a hard time
      'canını çıkardım koşarken', 'canını yaktım koşuda',
      // rented out your head: are you out of your mind
      'kafanı kiraya mı verdin', 'KAFANI KİRAYA MI VERDİN', 'kafasını kiraya vermiş',
    ]) {
      expect(containsBanned(text), text).toBe(false);
    }
  });

  it('survives leet-speak and separators inside words', () => {
    expect(containsBanned('an@nı')).toBe(true);
    expect(containsBanned('4nan')).toBe(true);
    expect(containsBanned('ibn3')).toBe(true);
    expect(containsBanned(`an${ZWSP}an`)).toBe(true); // zero-width space
    expect(containsBanned(`an${SOFT_HYPHEN}an`)).toBe(true); // soft hyphen
    for (const text of ['_ibne', '2ibne', '9ibne', 'anan2', 'anan9', 'ibne_', 'göt-veren', 'göt_veren', 'göt.veren', 'geri-zekalı', 'orospu-çocuğu', 'kız-kardeşin', 'engelli-mi', 'down_sendromlu', 'K1R0', 'p1ç']) {
      expect(containsBanned(text), text).toBe(true);
    }
    // Cyrillic lookalikes and a symbol between every letter
    for (const text of ['\u0430nanı sikerim', 'a.n.a.n.ı', 'a-n-a-n-ı', 'i.b.n.e', '\u0456bne', '\u0406BNE']) {
      expect(containsBanned(text), text).toBe(true);
    }
    for (const text of ['e-posta', 'pic.jpg', 'ana.ne', 'x.com', 'koydum-mu', 'kalk bi su iç']) {
      expect(containsBanned(text), text).toBe(false);
    }
    // "fancy text" letters, and invisible characters beyond the BMP inside a word
    for (const text of [
      '𝐢𝐛𝐧𝐞', 'ｉｂｎｅ', 'ＩＢＮＥ', 'ⓘⓑⓝⓔ', '𝓪𝓷𝓪𝓷𝓲 𝓼𝓲𝓴𝓮𝔂𝓲𝓶', '𝐬𝐞𝐧𝐢 𝐨\u0308𝐥𝐝𝐮\u0308𝐫𝐮\u0308𝐫𝐮\u0308𝐦', '𝐩𝐢𝐜 𝐤𝐮𝐫𝐮𝐬𝐮', 'tecａvüz', 'ｂａｃıｎı', 'ibn³',
      'ana\u{E0100}nı sikeyim', 'ana\u{E0041}nı sikeyim', 'ana\u{1D173}nı sikeyim', 'ana\u{1BCA0}nı sikeyim', 'ana…nı sikeyim', 'i…bne',
      'ana\u{E0200}nı sikeyim', 'ana\u{E01F0}nı sikeyim', 'ana\u{E0FFF}nı sikeyim', 'i\u{E0500}bne',
    ]) {
      expect(containsBanned(text), text).toBe(true);
    }
    for (const text of ['ａｎａｎａｓ', 'Ｃａｎ', '𝐂𝐚𝐧𝐚𝐧', 'ﬁnal haftası', '½ maraton', 'm² alan', 'Kalk lan… yürü', '🇹🇷 bayrak', `Şampiyon ${SCOTLAND}`]) {
      expect(containsBanned(text), text).toBe(false);
    }
  });

  it('still blocks the sik / piç / threat forms it must, in every spelling', () => {
    for (const text of [
      'ananı sikeyim', 'ANANI SIKEYIM', 'karını siktim', 'KARINI SIKTIM', 'ailen sikilsin', 'kızını sikerim', 'karını sıkeyim',
      'boğazını sıkarım', 'boğazını keserim', 'kurşun sıkarım', 'kurşun yersin',
      'canını alırım', 'canını çıkarırım', 'canını yakacağım', 'canını çıkartırım',
      'seni bıçaklarım', 'bıçaklayacağım seni', 'bıçaklarım seni', 'seni bıçakla',
      'piç', 'PİÇ', 'PIÇ', 'piçi', 'piçsin', 'piç kurusu', 'pic kurusu', 'picsin', 'kürt piçi', 'ananı', 'anana',
    ]) {
      expect(containsBanned(text), text).toBe(true);
    }
  });

  it('blocks a sex verb or "am" after any relative, also in the third person a laf uses for the loser', () => {
    for (const text of [
      'babanı sikeyim', 'BABANI SİKEYİM', 'b4b4nı s1keyim', 'ablanı sikeyim', 'kardeşini sikeyim', 'teyzeni sikeyim', 'halanı sikeyim',
      'yengeni sikeyim', 'anneanneni sikeyim', 'babaanneni sikeyim', 'ebeni sikeyim', 'babanı sokayım', 'ablanı becereyim',
      'anneciğini sikeyim', 'anneciğini', 'anneciğine', 'anasını sikeyim', "Veli'nin anasını sikeyim", "Veli'in anasını sikeyim",
      'karısını sikeyim', 'bacısını sikeyim', 'annesini sikeyim', 'babasını siktim', 'kardeşini sıkeyim', 'babanı beceririm',
      'karının amına koyayım', 'babanın amı', 'anasının amına koyayım', 'ablanın amını', 'kardeşinin amına',
    ]) {
      expect(containsBanned(text), text).toBe(true);
    }
  });

  it('lets the same relatives through in everyday talk, şikayet, şık and becerikli included', () => {
    for (const text of [
      'babana selam söyle', 'babanı selamla', 'baban nasıl', 'kardeşin nerede', 'halan geldi', 'teyzenin evi', 'anneciğim',
      'işin anasını ağlattık', 'anasını satayım', 'işin anasını belleyen', 'annesini aradı', 'kardeşinin düğünü', 'Ebeni sobeledim',
      'Babanın amcası bile koyardı', 'babanın amacı', 'ablanın amacı ne', 'babanın amiri', 'ailen amin desin',
      'yengeni sokağa çıkar', 'babanın sokağı', 'babanı sokakta gördüm', 'halanı sıkıştırma', 'babanı sıkıştırdım',
      'ablanın sıkıntısı var', 'babasının sıkıntısı', 'şikayet', 'şikâyetçi', 'babanı şikayet ettim', 'karını şikayet ettim',
      'aileni şikayet edeceğim', 'ablanı şikâyet ederim', 'şık', 'çok şık', 'kızın şık olmuş', 'ablan şık olmuş',
      'oğlun şık giyinmiş', 'kızını şık giydirmişsin', 'babanın şık arabası', 'kaşık', 'Aşık Veysel', 'Canan Işık',
      'Ablanı beceriksiz sanırdım', 'Kardeşini becerikli bulurum', 'babasını beceriksiz buldu', 'KIZINI BECERİKLİ YETİŞTİRMİŞSİN',
    ]) {
      expect(containsBanned(text), text).toBe(false);
    }
  });

  it('reads the curse in the dative, with a particle in between, censored, plural and on every close relative', () => {
    for (const text of [
      // "sokmak" takes the dative
      'Babana sokayım', 'ablana sokayım', 'Kızına sokayım', 'oğluna sokarım', 'kardeşine sokayım', 'teyzene sokayım', 'ailene sokayım',
      "Veli'nin kızına sokayım", 'babasına sokayım', 'amcana sokayım', 'babanıza sokayım', 'babanasokayim', 'amcanasokayim',
      // a short word between the relative and the verb
      'babanı da sikeyim', 'ananı bile sikerim', 'kızını bile sikerim', 'babanı bi sikerim', 'babana da sokayım', 'babanın da amına koyayım',
      // the verb censored
      'babanı s*keyim', 'babanı s.keyim', 'babanı s!keyim', 'babanı s1keyim', 'ablanı s**kerim', 'kardeşini sktim',
      // the plural "your" and the relatives the list missed
      'babanızı sikeyim', 'oğlunuzu sikeyim', 'babanızın amına koyayım', 'amcanı sikeyim', 'dayını sikeyim', 'kocanı sikeyim', 'abini sikeyim',
      'enişteni sikeyim', 'amcasını sikeyim', 'abinin amına koyayım', 'dayınısikeyim',
    ]) {
      expect(containsBanned(text), text).toBe(true);
    }
  });

  it('lets the same relatives through with şike, sıkkın, sıkboğaz, sokak or a particle in everyday talk', () => {
    for (const text of [
      'Babanı şike yaparken gördüm', 'babanı şikeye bulaştırma', 'Babanı sıkkın gördüm', 'Kardeşini sıkboğaz etme', 'babani sikinti basmis',
      'babana laf sokayım', 'Babana sokakta rastladım', 'kızına sokak köpeği aldım', 'oğluna sokulmuş', 'babanı da gördüm', 'kızını bile tanırım',
      'babanın da amacı belli', 'amcanı şikayet ettim', 'dayını sıkıştırma', 'kocanı da gördüm', 'abinin amacı ne', 'eniştene selam söyle',
      'babanızı selamlayın', 'babanıza selam söyleyin', 'abinizin amiri', 'Ablanı s keçlerde gördüm', 'babanı skeçte gördüm',
    ]) {
      expect(containsBanned(text), text).toBe(false);
    }
  });
});

describe('findBanned', () => {
  it('returns the normalized fragments that matched, de-duplicated', () => {
    expect(findBanned('ANANI sikeyim, ananı!')).toEqual(['anani']);
    expect(findBanned('seni öldürürüm ibne')).toEqual(['oldururum', 'ibne']);
    expect(findBanned('koydum mu amk')).toEqual([]);
  });

  it('is stateless between calls', () => {
    expect(containsBanned('ibne')).toBe(true);
    expect(containsBanned('ibne')).toBe(true);
    expect(findBanned('ibne ibne')).toEqual(['ibne']);
  });
});

describe('BANNED_PATTERNS', () => {
  it('are non-global regexes written for normalized ASCII text', () => {
    expect(BANNED_PATTERNS.length).toBeGreaterThan(30);
    for (const p of BANNED_PATTERNS) {
      expect(p.global, p.source).toBe(false);
      expect(p.source).toMatch(/^[\x20-\x7e]+$/);
    }
  });
});

describe('containsBannedName', () => {
  it('lets real surnames that share a stem with a slur through as names', () => {
    for (const name of ['Mehmet Topal', 'Topal', 'Ayşe Kıroğlu', 'Gavuroğlu', 'Kötüroğlu', 'Topaloğlu', 'Ali Topallı', 'Zencir', 'IRZIK', 'mehmet_topal', '𝐌𝐞𝐡𝐦𝐞𝐭 𝐓𝐨𝐩𝐚𝐥']) {
      expect(containsBannedName(name), name).toBe(false);
    }
  });

  it('still refuses everything else in a name, and the slur itself in other shapes', () => {
    for (const name of ['seni öldürürüm', 'Topal ibne', 'topallar', 'kiro herif', 'zenci', 'ırz düşmanı', 'ananı', '𝐩𝐢𝐜 𝐤𝐮𝐫𝐮𝐬𝐮', '𝐢𝐛𝐧𝐞']) {
      expect(containsBannedName(name), name).toBe(true);
    }
  });

  it('spares them with a number typed on, the way usernames are made', () => {
    for (const name of ['mehmet_topal35', 'mehmet_topal34', 'mehmet_topal10', 'mehmet_topal1', 'mehmet_topal54', 'ayse_kiroglu1']) {
      expect(containsBannedName(name), name).toBe(false);
    }
    // the number still reads as letters everywhere else
    expect(containsBannedName('ibn3')).toBe(true);
    expect(containsBannedName('topal35ibne')).toBe(true);
  });

  it('spares the common variants on the same stems', () => {
    for (const name of ['Fatma Zencirci', 'Ali Zencirkıran', 'Topaloğulları', 'Kıroğulları']) {
      expect(containsBannedName(name), name).toBe(false);
    }
  });

  it('leaves the taunt filter as strict as it was', () => {
    expect(containsBanned('Mehmet Topal')).toBe(true);
  });

  it('reads a family curse or a threat written as one word, the way a username has it', () => {
    for (const name of [
      'ananısikeyim', 'ananisikeyim', 'anansikeyim', 'annenisikeyim', 'bacinisikeyim', 'karinisikerim', 'avradinisikeyim',
      'sulalenisikeyim', 'ananısokayım', 'senioldururum', 'Seniöldürürüm', 'senigebertirim', 'onubicaklarim', 'onlarigebertirim',
      // every relative the spaced rule knows, in the second and the third person
      'babanisikeyim', 'Babanısikeyim', 'ablanisikeyim', 'kardesinisikeyim', 'anneciginisikeyim', 'teyzenisokayim', 'yengenibecereyim',
      'anasinisikeyim', 'annesinisikeyim', 'karisinisikeyim', 'babasinisiktim', 'ebesinisikeyim', 'olunusikeyim',
    ]) {
      expect(containsBannedName(name), name).toBe(true);
    }
  });

  it('glues no words across a break and looks for no slur inside a word', () => {
    for (const name of [
      'Canan Işık', 'canan_isik', 'cananisik', 'kurtcan', 'kurt_can', 'bozkurt', 'mehmettopal', 'aysekiroglu', 'fatmazencirci',
      'kadehidoldur', 'onudoldur', 'ananas', 'Melike', 'Hatice', 'Seniha', 'Onur', 'Karınca', 'soyunma', 'kızınca', 'Ali Rıza', 'aliriza',
      'sıkıntı', 'şikayetçi', 'Şık Şeyma',
      // a relative written together with anything but a sex verb
      'babanaselam', 'babanisikayetettim', 'anasinisatayim', 'anasinifi', 'ebenisobeledim', 'kardesinnerede', 'halanisokaktagordum',
      'kardesinibecerikli', 'ablanbeceriksiz',
    ]) {
      expect(containsBannedName(name), name).toBe(false);
    }
  });
});

describe('containsBannedTitle', () => {
  it('takes everyday workout and quitting talk that only sounds like a threat', () => {
    for (const title of [
      'Şekeri keseceğim',
      'Sigarayı kesicem',
      'Öldürücü 10K haftası',
      'Kafanı dağıt yürüyüşü',
      'Kaybeden canını yakacak bir antrenman yapar',
      'Geberene kadar koş',
    ]) {
      expect(containsBannedTitle(title), title).toBe(false);
      // a laf or a name is held to the whole list
      expect(containsBanned(title), title).toBe(true);
    }
  });

  it('still refuses those words aimed at someone, and every insult and slur', () => {
    for (const title of [
      'Seni keserim',
      'seni öldürürüm',
      'Kazanan kaybedeni öldürür',
      'Kazanan kaybedeni gebertir',
      'Kaybedeni keseceğim',
      'Senin kafanı dağıtırım',
      'ananı sikeyim',
      'Kaybeden bacını getirir',
      'kafanı kırarım',
      'topallar gibi yürüyüş',
      'ibne',
    ]) {
      expect(containsBannedTitle(title), title).toBe(true);
    }
  });

  it('spares a real surname as it does in a name', () => {
    for (const title of ['Topal vs Kıroğlu', "Mehmet Topal'ın çelıncı"]) {
      expect(containsBannedTitle(title), title).toBe(false);
    }
  });

  it('takes a relative named without a curse', () => {
    for (const title of [
      'Kaybeden anneannesini arar', 'Babaannenin evine kadar yürü', 'Kazanan babasına kahve ısmarlatır', 'Kaybeden babaannesini becerikli bulsun',
    ]) {
      expect(containsBannedTitle(title), title).toBe(false);
    }
  });
});

describe('maskSparedSurnames', () => {
  it('swaps only the spared surnames and keeps every other word', () => {
    expect(maskSparedSurnames('Veli Topal')).toBe('Veli Kanka');
    expect(maskSparedSurnames('mehmet_topal35')).toBe('mehmet_Kanka');
    expect(maskSparedSurnames('Karını')).toBe('Karını');
    expect(maskSparedSurnames('Topal Karını')).toBe('Kanka Karını');
  });

  it('keeps the word a laf glues letters onto', () => {
    expect(maskSparedSurnames('Veli Topal', { keepLast: true })).toBe('Veli Topal');
    expect(maskSparedSurnames('Veli Topal', { keepFirst: true })).toBe('Veli Kanka');
    expect(maskSparedSurnames('Topal', { keepFirst: true })).toBe('Topal');
  });
});

describe('everyday Turkish', () => {
  it('passes the laf, name and title checks: words, idioms and names close to a banned stem', () => {
    for (const text of [
      // words and idioms
      'şikayet', 'şikâyetçi', 'şık', 'çok şık', 'sıkıntı', 'sıkı çalış', 'kaşık', 'ışıklar', 'ananas', 'ananaslı pizza', 'doldur',
      'kadehi doldur', 'su doldurdum', 'karınca', 'soyunma odası', 'kızınca', 'becerikli', 'amacım belli', 'Annemle koştum',
      'Babamın arabası', 'Kardeşimle yarıştım', 'babana selam söyle', 'babanın amcası', 'işin anasını ağlattık', 'anasını satayım',
      'ailen amin desin', 'Ebeni sobeledim', 'kafanı kiraya mı verdin', 'seni özledim', 'onu bekliyoruz', 'sizi seviyoruz',
      // names, as a display name and as a username with its words glued
      'Canan Işık', 'canan_isik', 'cananisik', 'Aşık Veysel', 'Melike', 'Hatice', 'Melikşah', 'Seniha', 'Onur', 'Sinan', 'Kadir',
      'Kardelen', 'Şık Şeyma', 'kurtcan', 'bozkurt', 'mehmettopal', 'aysekiroglu', 'fatmazencirci', 'kadehidoldur',
    ]) {
      expect(containsBanned(text), text).toBe(false);
      expect(containsBannedName(text), text).toBe(false);
      expect(containsBannedTitle(text), text).toBe(false);
    }
  });
});

