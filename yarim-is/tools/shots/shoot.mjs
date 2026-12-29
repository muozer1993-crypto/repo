// Takes the pictures. Usage: node shoot.mjs <story.json> <web export dir> <out dir> [tag]
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { startStaticServer } from '/home/user/repo/e2e/static-server.mjs';

const require = createRequire('/home/user/repo/package.json');
const { chromium } = require('playwright-core');
const [storyPath, webDir, outDir, tag = ''] = process.argv.slice(2);
const story = JSON.parse(readFileSync(storyPath, 'utf8'));
mkdirSync(outDir, { recursive: true });
const statics = await startStaticServer(webDir, Number(process.env.WEB_PORT ?? 4216));
const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium', headless: true, args: ['--no-sandbox'] });

async function page(session, { width = 390, height = 844 } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, locale: 'tr-TR', timezoneId: 'Europe/Istanbul' });
  // the browser's clock says what the server's says: no "phone clock is off" card, and "Şu an 07.22"
  await context.clock.setFixedTime(new Date(story.at));
  const p = await context.newPage();
  const errors = [];
  p.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  p.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text().slice(0, 300)}`); });
  await p.goto(`${statics.url}/`, { waitUntil: 'domcontentloaded' });
  await p.evaluate(([apiUrl, token, me]) => {
    window.localStorage.setItem('koydum.serverUrl', JSON.stringify(apiUrl));
    window.localStorage.setItem('koydum.token', JSON.stringify(token));
    window.localStorage.setItem('koydum.me', JSON.stringify(me));
    window.localStorage.setItem('koydum.onboarded', JSON.stringify(true));
  }, [story.apiUrl, session.token, session.me]);
  return { p, context, errors };
}

async function shot(name, session, path, { wait = 3500, fullPage = true, before } = {}) {
  const { p, context, errors } = await page(session);
  await p.goto(`${statics.url}${path}`, { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(wait);
  if (before) await before(p);
  const file = join(outDir, `${tag}${name}.png`);
  await p.screenshot({ path: file, fullPage });
  const text = await p.evaluate(() => document.body.innerText ?? '');
  console.log(`--- ${name} ${path}\n${text.slice(0, 1400)}\n${errors.length ? 'ERRORS: ' + errors.slice(0, 5).join(' | ') : ''}`);
  await context.close();
}

const only = process.env.ONLY ? process.env.ONLY.split(',') : null;
const want = (n) => !only || only.includes(n);
if (want('home')) await shot('1-ana-ekran', story.reader, '/');
if (want('page')) await shot('2-celinc-sayfasi', story.reader, `/challenge/${story.ids.early}`);
if (want('result')) await shot('3-sonuc', story.reader, `/challenge/${story.ids.done}/results`);
if (want('extra')) {
  await shot('4-sonuc-kazanan', story.kaan, `/challenge/${story.ids.done}/results`);
  await shot('5-sayfa-evet-hayir', story.reader, `/challenge/${story.ids.sugar}`);
  await shot('6-sayfa-sayac', story.reader, `/challenge/${story.ids.water}`);
  await shot('7-sayfa-adim', story.reader, `/challenge/${story.ids.steps}`);
}
await browser.close();
await statics.close();
