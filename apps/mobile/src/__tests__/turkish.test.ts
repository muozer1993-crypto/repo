import { dativeTr, timeAblativeTr, timeLocativeTr, timeTr } from '@/utils/turkish';

describe('dativeTr', () => {
  it('follows the last vowel of the name', () => {
    expect(dativeTr('Can')).toBe("Can'a");
    expect(dativeTr('Gül')).toBe("Gül'e");
    expect(dativeTr('Mehmet')).toBe("Mehmet'e");
    expect(dativeTr('Oğuz')).toBe("Oğuz'a");
    expect(dativeTr('Ali Can')).toBe("Ali Can'a");
  });

  it('puts a "y" between a final vowel and the suffix', () => {
    expect(dativeTr('Ali')).toBe("Ali'ye");
    expect(dativeTr('Mustafa')).toBe("Mustafa'ya");
    expect(dativeTr('Emre')).toBe("Emre'ye");
    expect(dativeTr('Ayşegül ')).toBe("Ayşegül'e");
    // an initial that is a vowel is read as itself: "E'ye"
    expect(dativeTr('Ali E')).toBe("Ali E'ye");
    // a Turkish final "e" is sounded: a silent-e guess for "Mike" must not take these
    expect(dativeTr('Melike')).toBe("Melike'ye");
    expect(dativeTr('Hatice')).toBe("Hatice'ye");
  });

  it('fronts the suffix after the soft "l" of Kemal and Hilal', () => {
    expect(dativeTr('Kemal')).toBe("Kemal'e");
    expect(dativeTr('Mustafa Kemal')).toBe("Mustafa Kemal'e");
    expect(dativeTr('Celâl')).toBe("Celâl'e");
    expect(dativeTr('HİLAL')).toBe("HİLAL'e");
    expect(dativeTr('Şevval')).toBe("Şevval'e");
    expect(dativeTr('ŞEVVAL')).toBe("ŞEVVAL'e");
    expect(dativeTr('Sevval')).toBe("Sevval'e");
    expect(dativeTr('Zülal')).toBe("Zülal'e");
    expect(dativeTr('Hayal')).toBe("Hayal'e");
    expect(dativeTr('Visal')).toBe("Visal'e");
    expect(dativeTr('Resul')).toBe("Resul'e");
    // typed without Turkish letters: the "I" of İkbal, İclal and HİLAL
    expect(dativeTr('Ikbal')).toBe("Ikbal'e");
    expect(dativeTr('Iclal')).toBe("Iclal'e");
    expect(dativeTr('HILAL')).toBe("HILAL'e");
    // only the last word counts
    expect(dativeTr('Şevval Nur')).toBe("Şevval Nur'a");
    // a Turkish "l" stays back
    expect(dativeTr('Vural')).toBe("Vural'a");
  });

  it('reads capitals the Turkish way', () => {
    expect(dativeTr('EMRE')).toBe("EMRE'ye");
    expect(dativeTr('İLKER')).toBe("İLKER'e");
    expect(dativeTr('IRMAK')).toBe("IRMAK'a");
  });

  it('gives up where no suffix is right, so the caller can phrase around it', () => {
    expect(dativeTr('🔥')).toBeNull();
    expect(dativeTr('Ali 🔥')).toBeNull();
    expect(dativeTr('Ali2')).toBeNull();
    expect(dativeTr('MSN')).toBeNull();
    expect(dativeTr('')).toBeNull();
    // an initial or an acronym is read letter by letter ("Y'ye", "CK'ya"), so
    // the first name's vowel must not pick its suffix ("Ahmet Y'e", "Can CK'a")
    expect(dativeTr('Ahmet Y')).toBeNull();
    expect(dativeTr('Mehmet K')).toBeNull();
    expect(dativeTr('Can CK')).toBeNull();
    expect(dativeTr('Burak TR')).toBeNull();
    expect(dativeTr('Emre MSN')).toBeNull();
  });
});

describe('a clock time in a sentence', () => {
  it('is written with a dot', () => {
    expect(timeTr('07:00')).toBe('07.00');
    expect(timeTr('22:30')).toBe('22.30');
  });

  // the suffix follows the word the time ends on when it is read aloud
  it('takes the -de of its last spoken word', () => {
    expect(timeLocativeTr('06:45')).toBe('06.45’te'); // kırk beş'te
    expect(timeLocativeTr('07:00')).toBe('07.00’de'); // yedi'de
    expect(timeLocativeTr('09:00')).toBe('09.00’da'); // dokuz'da
    expect(timeLocativeTr('22:30')).toBe('22.30’da'); // otuz'da
    expect(timeLocativeTr('06:40')).toBe('06.40’ta'); // kırk'ta
    expect(timeLocativeTr('08:50')).toBe('08.50’de'); // elli'de
    expect(timeLocativeTr('10:00')).toBe('10.00’da'); // on'da
    expect(timeLocativeTr('20:00')).toBe('20.00’de'); // yirmi'de
    expect(timeLocativeTr('23:00')).toBe('23.00’te'); // yirmi üç'te
    expect(timeLocativeTr('04:00')).toBe('04.00’te'); // dört'te
    expect(timeLocativeTr('06:00')).toBe('06.00’da'); // altı'da
    expect(timeLocativeTr('00:00')).toBe('00.00’da'); // sıfır'da
    expect(timeLocativeTr('05:05')).toBe('05.05’te'); // sıfır beş'te
  });

  it('takes the -den the same way', () => {
    expect(timeAblativeTr('07:00')).toBe('07.00’den');
    expect(timeAblativeTr('23:00')).toBe('23.00’ten');
    expect(timeAblativeTr('09:00')).toBe('09.00’dan');
    expect(timeAblativeTr('06:40')).toBe('06.40’tan');
  });

  it('leaves what is not a time alone', () => {
    expect(timeLocativeTr('7')).toBe('7');
    expect(timeAblativeTr('')).toBe('');
    expect(timeLocativeTr('25:00')).toBe('25:00');
  });
});
