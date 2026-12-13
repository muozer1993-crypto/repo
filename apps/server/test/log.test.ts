/**
 * The owner's window (src/log.ts): pino's JSON turned into one Turkish line with
 * the Istanbul time, nothing for a pass that did nothing, the frames of an error's
 * stack, a date line when the day turns, and anything it does not know printed as
 * it came — and only for a console; a pipe or LOG_FORMAT=json keeps the JSON.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { ownerLogStream, wantsReadableLogs } from '../src/log.js';
import { scrubOldPhotos } from '../src/main.js';
import { JPEG_1X1 } from './helpers.js';

/** 2026-10-04 18:03:12 UTC: 21:03:12 in Istanbul. */
const AT = Date.UTC(2026, 9, 4, 18, 3, 12);

function capture(): { stream: ReturnType<typeof ownerLogStream>; output: () => string; lines: () => string[] } {
  const chunks: string[] = [];
  const stream = ownerLogStream({ write: (text) => chunks.push(text) });
  const output = (): string => chunks.join('');
  return { stream, output, lines: () => output().split('\n').filter(Boolean) };
}

/** One line the way pino writes it. */
function pino(fields: Record<string, unknown>, time = AT): string {
  return `${JSON.stringify({ level: 30, time, pid: 4242, hostname: 'ev-pc', ...fields })}\n`;
}

describe('ownerLogStream', () => {
  it('prints the startup line under the date, with the Istanbul time', () => {
    const { stream, output } = capture();
    stream.write(
      pino({
        port: 4000,
        host: '0.0.0.0',
        publicUrl: 'https://tatli-koydum.trycloudflare.com',
        db: 'data/koydum.db',
        msg: 'KOYDUM sunucusu ayakta',
      }),
    );
    expect(output()).toBe(
      '── 2026-10-04 ──\n' +
        '21:03:12 • KOYDUM sunucusu ayakta: port 4000, davet adresi https://tatli-koydum.trycloudflare.com, veritabanı data/koydum.db\n',
    );
  });

  it('leaves out an address nobody else can use, and names a host that is not every interface', () => {
    const { stream, lines } = capture();
    stream.write(pino({ port: 4001, host: '127.0.0.1', db: 'data/koydum.db', msg: 'KOYDUM sunucusu ayakta' }));
    stream.write(pino({ msg: 'Server listening at http://192.168.1.20:4000' }));
    expect(lines().slice(1)).toEqual([
      '21:03:12 • KOYDUM sunucusu ayakta: 127.0.0.1:4001, veritabanı data/koydum.db',
      '21:03:12 • şu adreste dinliyor: http://192.168.1.20:4000',
    ]);
  });

  it('says what a scheduler pass did and skips one that did nothing', () => {
    const { stream, lines } = capture();
    const pass = {
      activated: 0,
      disputes: 0,
      finalized: 0,
      cancelled: 0,
      reminders: 0,
      nudges: 0,
      recaps: 0,
      tauntFollowups: 0,
      msg: 'scheduler pass',
    };
    stream.write(pino(pass));
    expect(lines()).toEqual([]);

    stream.write(pino({ ...pass, activated: 1, finalized: 2, reminders: 3, tauntFollowups: 1 }));
    expect(lines()).toEqual([
      '── 2026-10-04 ──',
      '21:03:12 • zamanlayıcı: 1 çelınc başladı, 2 çelınc bitti, 3 kişiye günlük hatırlatma, 1 kazanana "hadi koy" hatırlatması',
    ]);

    // a count of people, not "a five-week summary"
    stream.write(pino({ ...pass, recaps: 5 }));
    expect(lines().at(-1)).toBe('21:03:12 • zamanlayıcı: 5 kişiye haftalık özet');
  });

  it('says how long the PC slept and that the results wait an hour, and when it cannot keep it awake', () => {
    const { stream, lines } = capture();
    stream.write(pino({ level: 40, minutes: 543, msg: 'scheduler resumed after a pause' }));
    stream.write(pino({ level: 40, minutes: 120, msg: 'scheduler resumed after a pause' }));
    stream.write(pino({ level: 40, minutes: 7, msg: 'scheduler resumed after a pause' }));
    stream.write(pino({ level: 40, err: { message: 'spawn powershell.exe ENOENT' }, msg: 'keep-awake helper failed' }));
    expect(lines().slice(1)).toEqual([
      '21:03:12 ! bilgisayar 9 saat 3 dakika uyumuş; telefonlara ve itiraza cevap verecek olanlara bir saat daha veriyorum',
      '21:03:12 ! bilgisayar 2 saat uyumuş; telefonlara ve itiraza cevap verecek olanlara bir saat daha veriyorum',
      '21:03:12 ! bilgisayar 7 dakika uyumuş; telefonlara ve itiraza cevap verecek olanlara bir saat daha veriyorum',
      '21:03:12 ! bilgisayarı uyanık tutamadım; uykuyu Ayarlar → Sistem → Güç\'ten kapat (README: "Bilgisayar uyumasın"): spawn powershell.exe ENOENT',
    ]);
  });

  it('tells a clock put forward from a sleep, and says when it could not write the time down', () => {
    const { stream, lines } = capture();
    stream.write(pino({ level: 40, minutes: 180, msg: 'clock moved forward' }));
    stream.write(pino({ level: 40, err: { message: 'SQLITE_BUSY: database is locked' }, msg: 'writing down when the server was off failed' }));
    expect(lines().slice(1)).toEqual([
      '21:03:12 ! bilgisayarın saati 3 saat ileri alındı; sunucu hep açıktı, bunu uyku saymıyorum',
      "21:03:12 ! sunucunun kapalı kaldığı saati yazamadım; o arada basılan check-in'ler sunucuya vardıkları saatle sayılır: SQLITE_BUSY: database is locked",
    ]);
  });

  it('counts the pushes that went and the ones that did not', () => {
    const { stream, lines } = capture();
    stream.write(pino({ sent: 4, failed: 1, msg: 'push flush' }));
    stream.write(pino({ sent: 3, failed: 0, msg: 'push flush' }));
    stream.write(pino({ sent: 0, failed: 2, msg: 'push flush' }));
    // rows put back for the next pass are no news: an outage would say so twice a minute
    stream.write(pino({ sent: 0, failed: 0, deferred: 3, msg: 'push flush' }));
    expect(lines().slice(1)).toEqual([
      '21:03:12 • push: 4 bildirim gitti, 1 tanesi gitmedi',
      '21:03:12 • push: 3 bildirim gitti',
      '21:03:12 • push: 2 bildirim gitmedi',
    ]);
  });

  it('says how many pushes Apple or Google refused later, and what the owner can do about a push key', () => {
    const { stream, lines } = capture();
    stream.write(pino({ level: 40, undelivered: 3, error: 'InvalidCredentials', msg: 'push receipts' }));
    stream.write(pino({ level: 40, undelivered: 1, error: 'MismatchSenderId', msg: 'push receipts' }));
    stream.write(pino({ level: 40, undelivered: 2, error: 'DeviceNotRegistered', msg: 'push receipts' }));
    stream.write(pino({ level: 40, undelivered: 1, error: 'MessageTooBig', msg: 'push receipts' }));
    expect(lines().slice(1)).toEqual([
      '21:03:12 ! push: 3 bildirim telefona ulaşmadı (InvalidCredentials): EAS\'teki push anahtarı yok ya da geçersiz; Android için README\'de "Anlık olsun istersen" 5. adımı yeniden yap',
      '21:03:12 ! push: 1 bildirim telefona ulaşmadı (MismatchSenderId): google-services.json ile EAS\'e yüklenen anahtar farklı Firebase projelerinden; README\'de "Anlık olsun istersen" adımlarını tek bir projeyle yeniden yap',
      '21:03:12 ! push: 2 bildirim telefona ulaşmadı (DeviceNotRegistered): uygulama o telefondan silinmiş ya da yeniden kurulmuş',
      '21:03:12 ! push: 1 bildirim telefona ulaşmadı (MessageTooBig)',
    ]);
  });

  it('says how many old proof photos lost their EXIF, and how many could not', () => {
    const { stream, lines } = capture();
    stream.write(pino({ cleaned: 12, msg: 'proof photos scrubbed' }));
    stream.write(pino({ level: 40, cleaned: 2, failed: 1, msg: 'proof photos scrubbed' }));
    stream.write(pino({ level: 40, cleaned: 0, failed: 3, msg: 'proof photos scrubbed' }));
    stream.write(pino({ cleaned: 0, failed: 0, msg: 'proof photos scrubbed' }));
    stream.write(pino({ level: 40, err: { message: 'EACCES: permission denied' }, msg: 'proof photo scrub failed' }));
    expect(lines().slice(1)).toEqual([
      // most old photos carried only the phone and the date: no line says they all had a location
      '21:03:12 • 12 eski kanıt fotoğrafının çekim bilgisi silindi (EXIF: telefon, tarih, varsa konum)',
      '21:03:12 ! 2 eski kanıt fotoğrafının çekim bilgisi silindi (EXIF: telefon, tarih, varsa konum); 1 fotoğrafta silinemedi, bir dahaki açılışta yine denerim',
      '21:03:12 ! 3 eski kanıt fotoğrafının çekim bilgisi silinemedi, bir dahaki açılışta yine denerim',
      '21:03:12 ! eski kanıt fotoğraflarının çekim bilgisi silinemedi, bir dahaki açılışta yine denerim: EACCES: permission denied',
    ]);
  });

  it('says how long looking at the proof photos held the start up', () => {
    const { stream, lines } = capture();
    stream.write(pino({ checked: 2860, ms: 4213, msg: 'slow proof photo scrub' }));
    stream.write(pino({ checked: 41, ms: 312_000, msg: 'slow proof photo scrub' }));
    expect(lines().slice(1)).toEqual([
      '21:03:12 • kanıt fotoğraflarının çekim bilgisine bakmak açılışı 4,2 saniye geciktirdi (2.860 fotoğraf)',
      '21:03:12 • kanıt fotoğraflarının çekim bilgisine bakmak açılışı 5 dakika geciktirdi (41 fotoğraf)',
    ]);
  });

  it('writes that line when the pass before listen took more than 2 seconds, and nothing when it did not', async () => {
    const { stream, lines } = capture();
    const uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'koydum-log-'));
    fs.writeFileSync(path.join(uploadDir, 'kanit.jpg'), JPEG_1X1);
    const built = await buildApp({
      config: {
        dataDir: ':memory:',
        dbPath: ':memory:',
        jwtSecret: 'test-secret-koydum',
        logLevel: 'info',
        publicUrl: 'http://test.local',
        uploadDir,
      },
      logStream: stream,
    });
    /** A clock that reads `times`, one a call. */
    const clock = (...times: number[]) => () => times.shift() ?? 0;
    try {
      await scrubOldPhotos(built.app, uploadDir, clock(1_000, 3_000));
      expect(lines()).toEqual([]);
      await scrubOldPhotos(built.app, uploadDir, clock(1_000, 5_213));
      const logged = lines().filter((line) => !line.startsWith('──'));
      expect(logged).toHaveLength(1);
      expect(logged[0]).toMatch(/^\d\d:\d\d:\d\d • kanıt fotoğraflarının çekim bilgisine bakmak açılışı 4,2 saniye geciktirdi \(1 fotoğraf\)$/);
    } finally {
      await built.app.close();
      fs.rmSync(uploadDir, { recursive: true, force: true });
    }
  });

  it('says how many entries of deleted accounts lost their note and photo', () => {
    const { stream, lines } = capture();
    stream.write(pino({ entries: 3, msg: 'deleted accounts cleared' }));
    stream.write(pino({ level: 40, err: { message: 'SQLITE_BUSY' }, msg: 'clearing deleted accounts failed' }));
    expect(lines().slice(1)).toEqual([
      '21:03:12 • silinen hesaplardan kalan 3 girişin notu ve kanıt fotoğrafı silindi',
      '21:03:12 ! silinen hesapların notları ve fotoğrafları silinemedi, bir sonraki turda yine denerim: SQLITE_BUSY',
    ]);
  });

  it('says how many proof photos nothing showed were deleted and how much room that made, and when it could not', () => {
    const { stream, lines } = capture();
    stream.write(pino({ removed: 4, mb: 7.5, msg: 'proof photos swept' }));
    stream.write(pino({ removed: 12, mb: 24, msg: 'proof photos swept' }));
    // a few KB rounds to 0 MB: the count is enough
    stream.write(pino({ removed: 1, mb: 0, msg: 'proof photos swept' }));
    stream.write(pino({ level: 40, err: { message: 'EACCES: permission denied' }, msg: 'proof photo sweep failed' }));
    expect(lines().slice(1)).toEqual([
      '21:03:12 • kullanılmayan 4 kanıt fotoğrafı silindi (7,5 MB)',
      '21:03:12 • kullanılmayan 12 kanıt fotoğrafı silindi (24 MB)',
      '21:03:12 • kullanılmayan 1 kanıt fotoğrafı silindi',
      '21:03:12 ! kullanılmayan kanıt fotoğrafları silinemedi, yarın yine denerim: EACCES: permission denied',
    ]);
  });

  it('says why photos are turned away: a nearly full disk, a full one, a spent day', () => {
    const { stream, lines } = capture();
    const dir = 'C:\\koydum\\apps\\server\\data\\uploads';
    stream.write(pino({ level: 40, freeMb: 1834, uploadDir: dir, msg: 'disk almost full, uploads refused' }));
    stream.write(
      pino({
        level: 40,
        uploadDir: dir,
        err: { message: 'ENOSPC: no space left on device, write' },
        msg: 'disk almost full, uploads refused',
      }),
    );
    stream.write(pino({ level: 40, mb: 2048, msg: 'daily upload budget used up' }));
    expect(lines().slice(1)).toEqual([
      `21:03:12 ! diskte 1.834 MB boş yer kaldı; veritabanı ve yedekler yazılabilsin diye kanıt fotoğrafı almıyorum, diskte yer aç (fotoğraflar: ${dir})`,
      `21:03:12 ! disk doldu; veritabanı ve yedekler yazılabilsin diye kanıt fotoğrafı almıyorum, diskte yer aç (fotoğraflar: ${dir}): ENOSPC: no space left on device, write`,
      '21:03:12 ! son 24 saatte 2.048 MB fotoğraf geldi, günlük sınır doldu; bir süre kanıt fotoğrafı almıyorum (kankalar bu kadar yüklemediyse biri diski doldurmaya çalışıyor)',
    ]);
  });

  it('says the disk is full and what that stops, and how much room the day’s backup wants', () => {
    const { stream, lines } = capture();
    stream.write(pino({ level: 40, freeMb: 3, msg: 'disk full, nothing can be saved' }));
    // a system that will not say how much is left
    stream.write(pino({ level: 40, msg: 'disk full, nothing can be saved' }));
    stream.write(pino({ level: 40, neededMb: 1240, msg: 'database backup did not fit on the disk, trying again in an hour' }));
    expect(lines().slice(1)).toEqual([
      '21:03:12 ! disk doldu (3 MB boş): kankaların girişleri ve adımları, yeni hesaplar kaydedilmiyor; diskte yer aç, sunucuyu yeniden başlatman gerekmez',
      '21:03:12 ! disk doldu: kankaların girişleri ve adımları, yeni hesaplar kaydedilmiyor; diskte yer aç, sunucuyu yeniden başlatman gerekmez',
      '21:03:12 ! diskte yer yok, günün yedeği alınamadı; yedek için ~1.240 MB lazım, bir saat sonra yine denerim',
    ]);
  });

  it('marks a failed request and a slow one as warnings', () => {
    const { stream, lines } = capture();
    stream.write(pino({ level: 40, reqId: 'req-7', method: 'POST', url: '/challenges', statusCode: 500, ms: 812, msg: 'request failed' }));
    stream.write(pino({ level: 40, reqId: 'req-8', method: 'GET', url: '/me/inbox', statusCode: 200, ms: 2412, msg: 'slow request' }));
    expect(lines().slice(1)).toEqual([
      '21:03:12 ! istek patladı: POST /challenges → 500 (812 ms)',
      '21:03:12 ! yavaş istek: GET /me/inbox → 200 (2412 ms)',
    ]);
  });

  it('puts three frames of an error under it, and the whole stack under a crash', () => {
    const stack = ['Error: kaboom', ...Array.from({ length: 6 }, (_, i) => `    at frame${i} (/koydum/src/x.ts:${i}:1)`)].join('\n');
    const err = { type: 'Error', message: 'kaboom', stack };
    const { stream, lines } = capture();
    stream.write(pino({ level: 50, reqId: 'req-1', err, msg: 'unhandled error' }));
    expect(lines().slice(1)).toEqual([
      '21:03:12 ✗ beklenmedik hata: kaboom',
      '           at frame0 (/koydum/src/x.ts:0:1)',
      '           at frame1 (/koydum/src/x.ts:1:1)',
      '           at frame2 (/koydum/src/x.ts:2:1)',
    ]);

    const crash = capture();
    crash.stream.write(pino({ level: 60, err, msg: 'uncaught exception' }));
    expect(crash.lines()[1]).toBe('21:03:12 ✗ sunucu çöktü: kaboom');
    expect(crash.lines()).toHaveLength(2 + 6);
  });

  it('prints a message it does not know with the rest of the entry as k=v', () => {
    const { stream, lines } = capture();
    stream.write(pino({ level: 40, reqId: 'req-3', step: 'finalize', count: 3, extra: { a: 1 }, err: { message: 'disk full' }, msg: 'something new' }));
    expect(lines()[1]).toBe('21:03:12 ! something new step=finalize count=3 extra={"a":1} err=disk full');
  });

  it('keeps a report on one line, without the escape codes a friend typed into it', () => {
    const { stream, lines } = capture();
    stream.write(
      pino({
        level: 40,
        reporter: 'ali',
        reported: 'veli',
        reason: 'küfür ediyor\nsahte satır \u001b[2J',
        msg: 'YENİ ŞİKAYET (npm run yonet -- sikayetler)',
      }),
    );
    expect(lines().slice(1)).toEqual([
      '21:03:12 ! YENİ ŞİKAYET: @ali, @veli hakkında: "küfür ediyor sahte satır [2J" (hepsi: npm run yonet -- sikayetler)',
    ]);
  });

  it('passes a line that is not pino JSON through unchanged', () => {
    const { stream, output } = capture();
    stream.write('düz bir satır, JSON değil\n');
    expect(output()).toBe('düz bir satır, JSON değil\n');
  });

  it('dates the first line of each Istanbul day, not every line', () => {
    const { stream, lines } = capture();
    // 23:59:59 UTC on the 4th is already 02:59:59 on the 5th in Istanbul
    stream.write(pino({ file: 'data/backups/koydum-2026-10-05.db', msg: 'database backup written' }, Date.UTC(2026, 9, 4, 23, 59, 59)));
    stream.write(pino({ reason: 'SIGINT', msg: 'shutting down' }, Date.UTC(2026, 9, 5, 0, 0, 5)));
    expect(lines()).toEqual([
      '── 2026-10-05 ──',
      '02:59:59 • günün yedeği alındı: data/backups/koydum-2026-10-05.db',
      '03:00:05 • sunucu kapanıyor (Ctrl+C)',
    ]);
  });

  it('turns the real lines of a failing request into Turkish', async () => {
    const { stream, lines } = capture();
    const built = await buildApp({
      config: {
        dataDir: ':memory:',
        dbPath: ':memory:',
        jwtSecret: 'test-secret-koydum',
        logLevel: 'info',
        publicUrl: 'http://test.local',
      },
      logStream: stream,
    });
    built.app.get('/patlat', async () => {
      throw new Error('kaboom');
    });
    try {
      await built.app.ready();
      expect((await built.app.inject({ method: 'GET', url: '/patlat?kod=GIZLI123' })).statusCode).toBe(500);
      const logged = lines().filter((line) => !line.startsWith('──'));
      expect(logged[0]).toMatch(/^\d\d:\d\d:\d\d ✗ beklenmedik hata: kaboom$/);
      expect(logged.slice(1, 4).every((line) => line.startsWith('           at '))).toBe(true);
      expect(logged[4]).toMatch(/^\d\d:\d\d:\d\d ! istek patladı: GET \/patlat → 500 \(\d+ ms\)$/);
      expect(lines().join('\n')).not.toContain('GIZLI123');
    } finally {
      await built.app.close();
    }
  });
});

describe('wantsReadableLogs', () => {
  it('is on for a console only, and LOG_FORMAT=json turns it off there too', () => {
    expect(wantsReadableLogs({}, { isTTY: true })).toBe(true);
    expect(wantsReadableLogs({ LOG_FORMAT: '' }, { isTTY: true })).toBe(true);
    expect(wantsReadableLogs({}, { isTTY: false })).toBe(false);
    expect(wantsReadableLogs({}, {})).toBe(false);
    expect(wantsReadableLogs({ LOG_FORMAT: 'json' }, { isTTY: true })).toBe(false);
    expect(wantsReadableLogs({ LOG_FORMAT: ' JSON ' }, { isTTY: true })).toBe(false);
  });
});
