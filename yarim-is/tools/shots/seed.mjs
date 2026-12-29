// Builds the story the three screenshots show, through the real API, by moving the server's clock.
// Usage: API_URL=http://127.0.0.1:4996 node seed.mjs <out story.json>
import { writeFileSync } from 'node:fs';

const API_URL = process.env.API_URL ?? 'http://127.0.0.1:4996';
const IST = 3 * 3600_000;
/** an Istanbul wall-clock time as an instant */
const ist = (y, m, d, hh = 0, mm = 0, ss = 0, ms = 0) => new Date(Date.UTC(y, m - 1, d, hh, mm, ss, ms) - IST);
const key = (y, m, d) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

class Api {
  constructor() {
    this.token = null;
    this.me = null;
  }
  async call(method, path, body) {
    const response = await fetch(`${API_URL}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    const payload = text ? JSON.parse(text) : null;
    if (!response.ok) throw new Error(`${method} ${path} -> ${response.status} ${text}`);
    return payload;
  }
}

let clockNow = null;
async function clock(at) {
  const r = await new Api().call('POST', '/__clock', { at: at.toISOString() });
  if (!r.ok) throw new Error('clock not set');
  clockNow = at;
}
const advance = () => new Api().call('POST', '/dev/advance', {});

async function register(username, displayName, level) {
  const api = new Api();
  const result = await api.call('POST', '/auth/register', { username, password: 'koydum123', displayName, timezone: 'Europe/Istanbul' });
  api.token = result.token;
  api.me = result.me;
  if (level && result.me.vulgarityMax !== level) api.me = await api.call('PATCH', '/me', { vulgarityMax: level });
  return api;
}
async function befriend(a, b) {
  await a.call('POST', '/friends/request', { username: b.me.username });
  const friends = await b.call('GET', '/friends');
  const incoming = friends.incoming.find((row) => row.user.username === a.me.username);
  await b.call('POST', `/friends/${incoming.id}/accept`);
}
const entry = (api, id, body) => api.call('POST', `/challenges/${id}/entries`, { clientTime: clockNow.toISOString(), ...body });
const checkin = (api, id, dayKey) => entry(api, id, { dayKey, value: 1, source: 'checkin' });

const LEVEL = Number(process.env.READER_LEVEL ?? 2);

// ---------------------------------------------------------------- people (23 Dec, evening)
await clock(ist(2026, 12, 23, 20, 0));
const me = await register('deniz', 'Deniz', LEVEL);
const kaan = await register('kaan', 'Kaan', 2);
const serkan = await register('serkan', 'Serkan', 2);
const emre = await register('emre', 'Emre', 2);
const tolga = await register('tolga', 'Tolga', 2);
for (const other of [kaan, serkan, emre, tolga]) await befriend(me, other);

// ---------------------------------------------------------------- the finished "Erken Kalkan" (24-26 Dec)
const done = await me.call('POST', '/challenges', {
  typeKey: 'erken_kus',
  title: 'Erken Kalkan',
  startsAt: ist(2026, 12, 24).toISOString(),
  endsAt: ist(2026, 12, 26, 23, 59, 59, 999).toISOString(),
  participantIds: [kaan.me.id, serkan.me.id, emre.me.id, tolga.me.id],
  rewardText: 'Kaybeden kazanana kahvaltı ısmarlar',
  deadlineTime: '07:00',
});
for (const other of [kaan, serkan, emre, tolga]) await other.call('POST', `/challenges/${done.id}/accept`);
await clock(ist(2026, 12, 24, 6, 50));
await advance();
for (const who of [kaan, serkan, emre]) await checkin(who, done.id, key(2026, 12, 24));
await clock(ist(2026, 12, 25, 6, 52));
for (const who of [kaan, serkan]) await checkin(who, done.id, key(2026, 12, 25));
await clock(ist(2026, 12, 26, 6, 47));
await checkin(kaan, done.id, key(2026, 12, 26));
await clock(ist(2026, 12, 27, 0, 10));
await advance();
let results = await kaan.call('GET', `/challenges/${done.id}/results`);
if (results.challenge.status !== 'finished') {
  await me.call('POST', `/dev/finalize/${done.id}`);
  results = await kaan.call('GET', `/challenges/${done.id}/results`);
}
if (results.challenge.winnerId !== kaan.me.id) throw new Error(`expected Kaan to win: ${JSON.stringify(results.challenge)}`);
// the winner's laf to the reader: a template of the reader's level, as the picker offers it
const templates = (results.tauntTemplatesForWinner ?? []).filter((t) => (t.level ?? 1) <= LEVEL);
const template = [...templates].sort((x, y) => (y.level ?? 0) - (x.level ?? 0))[0];
if (template) await kaan.call('POST', `/challenges/${done.id}/taunt`, { toUserId: me.me.id, templateId: template.id });

// ---------------------------------------------------------------- what runs now (from 28 Dec)
await clock(ist(2026, 12, 27, 21, 0));
const days = (first, n) => ({ startsAt: ist(2026, 12, first).toISOString(), endsAt: new Date(ist(2026, 12, first).getTime() + n * 86_400_000 - 1).toISOString() });
const early = await me.call('POST', '/challenges', {
  typeKey: 'erken_kus', title: 'Erken Kalkan', ...days(28, 3), participantIds: [kaan.me.id],
  rewardText: 'Kaybeden kahvaltı ısmarlar', deadlineTime: '07:00',
});
await kaan.call('POST', `/challenges/${early.id}/accept`);
const sugar = await me.call('POST', '/challenges', { typeKey: 'sekersiz_gun', title: 'Şekersiz Günler', ...days(28, 7), participantIds: [serkan.me.id] });
await serkan.call('POST', `/challenges/${sugar.id}/accept`);
const water = await me.call('POST', '/challenges', { typeKey: 'su_bardak', title: 'Su Bardağı', ...days(28, 5), participantIds: [emre.me.id] });
await emre.call('POST', `/challenges/${water.id}/accept`);
const steps = await me.call('POST', '/challenges', { typeKey: 'adim_yarisi', title: 'Adım Yarışı', ...days(28, 7), participantIds: [kaan.me.id, tolga.me.id] });
for (const other of [kaan, tolga]) await other.call('POST', `/challenges/${steps.id}/accept`);

await clock(ist(2026, 12, 28, 6, 48));
await advance();
await checkin(kaan, early.id, key(2026, 12, 28));
await clock(ist(2026, 12, 28, 21, 30));
const stepDay = (dayKey, n) => ({ days: [{ dayKey, steps: n, source: 'pedometer' }] });
await kaan.call('POST', '/me/steps', stepDay(key(2026, 12, 28), 38_640));
await me.call('POST', '/me/steps', stepDay(key(2026, 12, 28), 19_870)).catch(() => entry(me, steps.id, { dayKey: key(2026, 12, 28), value: 19_870, source: 'manual' }));
await tolga.call('POST', '/me/steps', stepDay(key(2026, 12, 28), 8_950));
await entry(me, sugar.id, { dayKey: key(2026, 12, 28), value: 1, source: 'manual' });
await entry(serkan, sugar.id, { dayKey: key(2026, 12, 28), value: 1, source: 'manual' });
const mine = await entry(me, water.id, { dayKey: key(2026, 12, 28), value: 6, source: 'manual' });
await entry(emre, water.id, { dayKey: key(2026, 12, 28), value: 8, source: 'manual' });
// an itiraz on the reader's glasses: two players, so one itiraz starts the 12 hours
await clock(ist(2026, 12, 28, 23, 5));
const mineId = mine.entry?.id ?? mine.id;
await emre.call('POST', `/challenges/${water.id}/entries/${mineId}/dispute`, { reason: 'Altı bardak mı? Fotoğraf görmeden inanmam.' });

// something that has not started, and an invitation waiting for the reader
const books = await me.call('POST', '/challenges', { typeKey: 'kitap_sayfa', title: 'Kitap Kurdu', ...days(30, 7), participantIds: [tolga.me.id] });
await tolga.call('POST', `/challenges/${books.id}/accept`);
const shower = await serkan.call('POST', '/challenges', {
  typeKey: 'soguk_dus', title: 'Soğuk Duş', ...days(30, 5), participantIds: [me.me.id], rewardText: 'Kaybeden bir hafta çay demler',
});

// ---------------------------------------------------------------- the morning of the pictures: 29 Dec, 07.22
await clock(ist(2026, 12, 29, 6, 51));
await advance();
await checkin(kaan, early.id, key(2026, 12, 29));
await kaan.call('POST', '/me/steps', stepDay(key(2026, 12, 29), 2_250));
await tolga.call('POST', '/me/steps', stepDay(key(2026, 12, 29), 350));
await me.call('POST', '/me/steps', stepDay(key(2026, 12, 29), 710)).catch(() => entry(me, steps.id, { dayKey: key(2026, 12, 29), value: 710, source: 'manual' }));
await entry(me, water.id, { dayKey: key(2026, 12, 29), value: 1, source: 'manual' });
const shot = ist(2026, 12, 29, 7, 22);
await clock(shot);
await advance();

const session = (api) => ({ token: api.token, me: api.me });
writeFileSync(process.argv[2], JSON.stringify({
  apiUrl: API_URL,
  at: shot.toISOString(),
  reader: session(me), kaan: session(kaan), serkan: session(serkan), emre: session(emre), tolga: session(tolga),
  ids: { done: done.id, early: early.id, sugar: sugar.id, water: water.id, steps: steps.id, books: books.id, shower: shower.id },
}, null, 2));
console.log('story written', process.argv[2]);
