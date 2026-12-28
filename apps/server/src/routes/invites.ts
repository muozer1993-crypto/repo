/**
 * Invite links — how a friend who does not have the app yet gets into a game.
 *
 *   GET /davet/:code    the page a shared link opens: who invites you, a button
 *                       that opens KOYDUM (Android intent with a download
 *                       fallback), the APK when this server hosts one
 *   GET /indir          the same page without an inviter
 *   GET /invites/:code  JSON for the app: who owns this code (public fields)
 *   GET /koydum.apk     the published Android build, when there is one
 *
 * The open button carries this server's address (`server=`) so the app can
 * point itself at it — the friend never types an IP. The app asks before it
 * switches servers; see apps/mobile/src/app/davet/[code].tsx. Android's
 * installer ends on its own "Aç", which starts the app with no link, so the
 * page also offers the link for copying: the app's login and register screens
 * take it pasted (ChooseServerCard). An APK older than 1.1.0 (or one of no known
 * version) gets the bare address instead, for its Sunucu screen.
 *
 * Lookups are rate-limited per IP: a code is only six characters and the page
 * answers with a display name, so it must not be an enumeration oracle.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import fastifyStatic from '@fastify/static';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { UserRow } from '../db/index.js';
import { notFound, tooMany } from '../errors.js';
import { asVulgarityLevel } from '../serialize.js';
import { APK_FILE, apkPath, currentRelease, type AppRelease } from '../services/appRelease.js';
import { publicOrigin } from '../services/origin.js';
import { AttemptLimiter, clientKey } from '../services/throttle.js';

export const INVITE_LOOKUPS_PER_IP = { max: 120, windowMs: 10 * 60 * 1000 } as const;

const CODE_RE = /^[A-Za-z0-9]{4,12}$/;
const ANDROID_PACKAGE = 'com.koydum.app';

/**
 * The page's one script: "Bağlantıyı kopyala". The clipboard API only exists
 * on https and localhost, and a LAN page is plain http, so without it the link
 * is selected (and execCommand tried) for a long press to copy. It is allowed
 * by its hash, not by 'unsafe-inline': nothing else on the page may run.
 */
const COPY_SCRIPT = `(function () {
  var button = document.getElementById('copy');
  var field = document.getElementById('link');
  if (!button || !field) return;
  function select() {
    field.focus();
    field.select();
    field.setSelectionRange(0, field.value.length);
    var copied = false;
    try { copied = document.execCommand('copy'); } catch (e) { copied = false; }
    button.textContent = copied ? 'Kopyalandı' : 'Seçtim, basılı tutup kopyala';
  }
  button.addEventListener('click', function () {
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(field.value).then(function () { button.textContent = 'Kopyalandı'; }, select);
    } else {
      select();
    }
  });
})();`;
const COPY_SCRIPT_HASH = `sha256-${createHash('sha256').update(COPY_SCRIPT).digest('base64')}`;

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatSize(bytes: number | null): string {
  if (!bytes) return '';
  const mb = bytes / (1024 * 1024);
  return `${mb >= 10 ? Math.round(mb) : mb.toFixed(1).replace('.', ',')} MB`;
}

interface PageInput {
  origin: string;
  code: string | null;
  inviter: Pick<UserRow, 'display_name' | 'avatar_emoji' | 'username' | 'vulgarity_max'> | null;
  release: AppRelease | null;
  android: boolean;
  unknownCode: boolean;
}

/** Deep link into the app; on Android an intent URL so a missing app falls back to /indir. */
function openHref(input: PageInput & { code: string }): string {
  const code = encodeURIComponent(input.code.toUpperCase());
  const path = `davet/${code}`;
  const query = `server=${encodeURIComponent(input.origin)}`;
  if (!input.android) return `koydum://${path}?${query}`;
  const fallback = `${input.origin}/indir?kod=${code}`;
  return `intent://${path}?${query}#Intent;scheme=koydum;package=${ANDROID_PACKAGE};S.browser_fallback_url=${encodeURIComponent(fallback)};end`;
}

/**
 * The first app that reads a whole pasted invite link (ChooseServerCard, the
 * Sunucu screen). An older one keeps `/davet/CODE` as part of the server
 * address, and every call after that is a 404.
 */
const PASTES_INVITE_LINK_SINCE = [1, 1, 0];

/** True when `version` is at least `PASTES_INVITE_LINK_SINCE`; unknown is not. */
function pastesInviteLink(version: string | null | undefined): boolean {
  if (!version) return false;
  const parts = version.split('.').map((part) => Number.parseInt(part, 10));
  if (parts.some((n) => !Number.isFinite(n))) return false;
  for (let i = 0; i < PASTES_INVITE_LINK_SINCE.length; i += 1) {
    const diff = (parts[i] ?? 0) - (PASTES_INVITE_LINK_SINCE[i] ?? 0);
    if (diff !== 0) return diff > 0;
  }
  return true;
}

/**
 * The line under a named inviter. The link is the inviter's own message, so
 * the page goes on in their register, as the text they shared did
 * (inviteShareText in the app): a "Nazik" inviter's friends are not met with
 * "kaybeden yer". The reader has no account yet, so no level of their own.
 */
function inviterLead(vulgarityMax: number): string {
  const opener = 'Kim çok yürüyor, kim telefonu bırakabiliyor, kim erken kalkıyor, burada belli oluyor:';
  const level = asVulgarityLevel(vulgarityMax);
  if (level === 1) return `${opener} kazanan mesaj yazar, kaybeden rövanş ister.`;
  if (level === 3) return `${opener} kazanan lafı sokar, kaybeden rövanş diye ağlar 🍆`;
  return `${opener} kazanan laf sokar, kaybeden rövanş ister.`;
}

/**
 * What stops a friend between the download and the app: the warnings at which
 * somebody who has never installed an APK thinks "virüs mü bu" and gives up,
 * and the inviter cannot see their screen to help. Then the one switch Android
 * 15 locks for an app from outside a store, usage access, which the app itself
 * can only send them to the greyed-out page for. Plain <details>, no script:
 * the CSP keeps the copy button's hash as the only code that may run.
 */
const INSTALL_HELP = `<details class="help">
        <summary>Kurulmuyor mu?</summary>
        <ul>
          <li>Chrome "dosya zararlı olabilir" derse <b>Yine de indir</b>'e bas, her APK'da bunu der.</li>
          <li>Play Protect taramak isterse tarat, bir dakika sürer. "Engellendi" ya da "tanımıyor" derse <b>Ayrıntılar</b>'ı aç, <b>Yine de yükle</b>'ye bas.</li>
          <li>Telefon Xiaomi, Redmi ya da POCO'ysa kendi güvenlik taramasını yapar: bitmesini bekle, uyarı çıkarsa yine de kurmayı seç.</li>
          <li>"Uygulama yüklenmedi" derse çoğu zaman telefonda başka yerden kurulmuş eski bir KOYDUM vardır: onu kaldırıp tekrar kur. Hesabın sunucuda durur, kullanıcı adın ve şifrenle girersin.</li>
          <li>Kurduktan sonra ekran süresi için <b>Kullanım erişimi</b> anahtarı gri kalıp "Kısıtlanmış ayar" derse (Android 15 ve sonrası, Play Store dışından kurulan uygulamada böyle yapar): anahtara bir kere dokun, sonra Ayarlar → Uygulamalar → KOYDUM → sağ üstteki ⋮ → <b>Kısıtlanmış ayarlara izin ver</b>, ardından anahtarı yeniden aç. Xiaomi, Redmi ve POCO'da bu seçenek ⋮ menüsünde değil, aynı sayfanın en altında olabilir.</li>
        </ul>
      </details>`;

function renderPage(input: PageInput): string {
  const name = input.inviter ? input.inviter.display_name : null;
  const title = input.unknownCode
    ? 'Bu davet bulunamadı'
    : name
      ? `${name} seni KOYDUM'a çağırıyor`
      : "KOYDUM'u indir";
  const lead = input.unknownCode
    ? 'Kod yanlış yazılmış ya da hesap silinmiş olabilir. Uygulamayı yine de indirip arkadaşını kullanıcı adıyla ekleyebilirsin.'
    : name && input.inviter
      ? inviterLead(input.inviter.vulgarity_max)
      : 'Arkadaşlar arası çelınc uygulaması. Kazanan konuşur, kaybeden dinler.';
  const code = input.code ? input.code.toUpperCase() : null;
  const host = input.origin.replace(/^https?:\/\//, '');
  const release = input.release;
  const version = release?.version ? ` · sürüm ${release.version}` : '';
  const size = release?.size ? ` · ${formatSize(release.size)}` : '';
  const emoji = input.inviter?.avatar_emoji || '🍆';

  const download = release
    ? `<a class="btn secondary" href="${escapeHtml(release.downloadUrl)}">Uygulamayı indir (Android)${escapeHtml(version + size)}</a>`
    : `<p class="note">Uygulama sende yoksa seni davet edene yaz, APK'yı o göndersin.</p>`;

  // What the app's "Önce sunucuyu seç" card reads: the server, and the code
  // when there is one. Built here rather than read from the address bar, so
  // the fallback /indir?kod= page hands over the same link as /davet.
  // The APK this page hands out decides what may be pasted: an app older than
  // 1.1.0 (or one this server cannot vouch for) only takes the bare address,
  // typed where both versions have it, under the login form.
  const link = code ? `${input.origin}/davet/${encodeURIComponent(code)}` : `${input.origin}/indir`;
  const copy = pastesInviteLink(release?.version)
    ? `<div class="copy">
          <span>Yükleyicideki <b>Aç</b>'a bastıysan: bu bağlantıyı kopyala, uygulamada yapıştır.</span>
          <input id="link" readonly value="${escapeHtml(link)}" aria-label="Davet bağlantısı">
          <button id="copy" type="button">Bağlantıyı kopyala</button>
        </div>`
    : `<div class="copy">
          <span>Yükleyicideki <b>Aç</b>'a bastıysan: uygulamada girişin altındaki <b>Sunucu · değiştir</b>'e bas, bu adresi yapıştır. Sonuna bir şey ekleme.</span>
          <input id="link" readonly value="${escapeHtml(input.origin)}" aria-label="Sunucu adresi">
          <button id="copy" type="button">Adresi kopyala</button>
        </div>`;

  const steps = code
    ? `<ol class="steps">
        <li>Uygulama telefonunda yoksa önce indirip kur. Android "bilinmeyen kaynak" diye sorarsa bir kere izin ver.</li>
        <li>Bu sayfaya geri dön, <b>KOYDUM'da aç</b>'a dokun.
        ${copy}</li>
        <li>Kayıt ol, kanka olursunuz.</li>
      </ol>`
    : `<ol class="steps">
        <li>Uygulamayı indirip kur. Android "bilinmeyen kaynak" diye sorarsa bir kere izin ver.</li>
        <li>Seni davet eden kişinin bağlantısına tekrar dokun ya da uygulamada kodunu yaz.
        ${copy}</li>
      </ol>`;

  // without a code there is nothing for the app to open (koydum://davet has no screen)
  const open = input.unknownCode || !code
    ? ''
    : `<a class="btn primary" href="${escapeHtml(openHref({ ...input, code }))}">KOYDUM'da aç</a>`;

  const manual = code
    ? `<div class="manual">
        <div><span>Sunucu</span><b>${escapeHtml(host)}</b></div>
        <div><span>Davet kodu</span><b class="code">${escapeHtml(code)}</b></div>
      </div>
      <p class="note">Düğme çalışmazsa uygulamada sunucu adresini ve kodu elle yazabilirsin.</p>`
    : '';

  const description = code && name ? `Davet kodu ${code}. Kanka olun, çelınc açın.` : 'Kazanan konuşur, kaybeden dinler.';

  return `<!doctype html>
<html lang="tr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escapeHtml(title)}</title>
<meta property="og:title" content="${escapeHtml(title)}">
<meta property="og:description" content="${escapeHtml(description)}">
<meta property="og:type" content="website">
<meta name="theme-color" content="#0B0B0F">
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; background: #0B0B0F; color: #F5F5F7;
    font: 16px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    display: flex; justify-content: center; padding: 32px 18px; }
  main { width: 100%; max-width: 440px; display: flex; flex-direction: column; gap: 18px; }
  .brand { font-weight: 900; letter-spacing: 2px; color: #FF3D71; font-size: 14px; }
  .avatar { font-size: 64px; line-height: 1; }
  h1 { margin: 0; font-size: 28px; line-height: 1.2; font-weight: 900; }
  p { margin: 0; color: #9A9AA5; }
  .btn { display: block; text-align: center; text-decoration: none; font-weight: 800;
    padding: 16px 18px; border-radius: 14px; font-size: 17px; }
  .primary { background: #FF3D71; color: #0B0B0F; }
  .secondary { background: #16161D; color: #F5F5F7; border: 1px solid #2A2A33; }
  .steps { margin: 0; padding: 16px 16px 16px 34px; background: #16161D; border-radius: 14px; color: #C9C9D1; }
  .steps li + li { margin-top: 8px; }
  .manual { display: flex; gap: 10px; }
  .manual div { flex: 1; background: #16161D; border-radius: 12px; padding: 10px 12px; min-width: 0; }
  .manual span { display: block; font-size: 12px; color: #9A9AA5; }
  .manual b { display: block; overflow-wrap: anywhere; }
  .code { color: #FFD400; letter-spacing: 3px; font-size: 20px; }
  .note { font-size: 13px; }
  .copy { margin-top: 10px; display: flex; flex-direction: column; gap: 8px; font-size: 14px; }
  .copy input { width: 100%; background: #0B0B0F; color: #F5F5F7; border: 1px solid #2A2A33;
    border-radius: 10px; padding: 10px 12px; font: inherit; }
  .copy button { align-self: flex-start; background: #2A2A33; color: #F5F5F7; border: 0;
    border-radius: 10px; padding: 10px 14px; font: inherit; font-weight: 800; }
  .help { background: #16161D; border-radius: 14px; padding: 14px 16px; color: #C9C9D1; font-size: 14px; }
  .help summary { cursor: pointer; font-weight: 800; color: #F5F5F7; font-size: 16px; }
  .help ul { margin: 10px 0 0; padding-left: 18px; }
  .help li + li { margin-top: 8px; }
</style>
</head>
<body>
<main>
  <div class="brand">KOYDUM</div>
  <div class="avatar">${escapeHtml(emoji)}</div>
  <h1>${escapeHtml(title)}</h1>
  <p>${escapeHtml(lead)}</p>
  ${open}
  ${download}
  ${steps}
  ${INSTALL_HELP}
  ${manual}
  <p class="note">iPhone sürümü şimdilik yok, KOYDUM'u Android telefona kurabilirsin.</p>
</main>
<script>${COPY_SCRIPT}</script>
</body>
</html>`;
}

function isAndroid(request: FastifyRequest): boolean {
  return /android/i.test(String(request.headers['user-agent'] ?? ''));
}

export default async function inviteRoutes(app: FastifyInstance): Promise<void> {
  const { db, config } = app;
  // Only for `reply.sendFile` on /koydum.apk, in this plugin's scope alone. No
  // root and nothing served: the plugin then checks no directory at boot, so a
  // missing or broken APP_DIR cannot take the API down (see /uploads in app.ts).
  await app.register(fastifyStatic, { serve: false });
  const lookups = new AttemptLimiter(INVITE_LOOKUPS_PER_IP.max, INVITE_LOOKUPS_PER_IP.windowMs);

  const throttle = (request: FastifyRequest): void => {
    const now = app.now();
    const client = clientKey(request.ip);
    const wait = lookups.retryAfterMs(client, now);
    if (wait > 0) {
      const minutes = Math.max(1, Math.ceil(wait / 60_000));
      throw tooMany('too_many_lookups', `Çok fazla davet denedin. ${minutes} dakika sonra tekrar dene.`);
    }
    lookups.record(client, now);
  };

  const findInviter = (code: string): UserRow | undefined => {
    if (!CODE_RE.test(code)) return undefined;
    return db
      .prepare('SELECT * FROM users WHERE upper(invite_code) = ? AND deleted_at IS NULL')
      .get(code.trim().toUpperCase()) as UserRow | undefined;
  };

  const sendPage = (reply: FastifyReply, status: number, html: string): FastifyReply =>
    reply
      .code(status)
      .header('content-type', 'text/html; charset=utf-8')
      .header('cache-control', 'no-store')
      .header('x-content-type-options', 'nosniff')
      .header('referrer-policy', 'no-referrer')
      // nothing on the page loads anything from elsewhere, and the copy
      // button's script is the only code allowed to run
      .header(
        'content-security-policy',
        `default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; script-src '${COPY_SCRIPT_HASH}'`,
      )
      .send(html);

  app.get<{ Params: { code: string } }>('/invites/:code', async (request) => {
    throttle(request);
    const inviter = findInviter(request.params.code);
    if (!inviter) throw notFound('invite_not_found', 'Bu davet kodu geçersiz.');
    return {
      code: inviter.invite_code.toUpperCase(),
      inviter: { username: inviter.username, displayName: inviter.display_name, avatarEmoji: inviter.avatar_emoji },
    };
  });

  app.get<{ Params: { code: string } }>('/davet/:code', async (request, reply) => {
    throttle(request);
    const origin = publicOrigin(request, config);
    const inviter = findInviter(request.params.code);
    const release = currentRelease(config, origin);
    const code = inviter ? inviter.invite_code : null;
    return sendPage(
      reply,
      inviter ? 200 : 404,
      renderPage({ origin, code, inviter: inviter ?? null, release, android: isAndroid(request), unknownCode: !inviter }),
    );
  });

  app.get<{ Querystring: { kod?: string } }>('/indir', async (request, reply) => {
    const origin = publicOrigin(request, config);
    const raw = typeof request.query.kod === 'string' ? request.query.kod : '';
    // the code is only echoed back as a link, never looked up here
    const code = CODE_RE.test(raw) ? raw.toUpperCase() : null;
    return sendPage(
      reply,
      200,
      renderPage({ origin, code, inviter: null, release: currentRelease(config, origin), android: isAndroid(request), unknownCode: false }),
    );
  });

  // browsers ask every page's host for one; the invite page lives here now
  app.get('/favicon.ico', async (_request, reply) => reply.code(204).header('cache-control', 'max-age=86400').send());

  // Friends download this over mobile data from the owner's home upload, so a
  // dropped 42 MB download must go on from where it stopped, not from byte 0.
  // @fastify/send answers Range (206, or 416 past the end) and HEAD, and its
  // Last-Modified (or ETag) is what a resuming browser sends back in If-Range:
  // after a new `apk:yayinla` it no longer matches, so the friend gets the
  // whole new file, never the old half glued to the new one.
  app.get('/koydum.apk', async (request, reply) => {
    const file = apkPath(config);
    try {
      const stat = fs.statSync(file);
      if (!stat.isFile() || stat.size === 0) throw new Error('empty');
    } catch {
      throw notFound('apk_not_found', 'Bu sunucuda yüklenmiş bir uygulama yok.');
    }
    const release = currentRelease(config, publicOrigin(request, config));
    const name = release?.version ? `koydum-${release.version}.apk` : 'koydum.apk';
    return reply
      .header('content-type', 'application/vnd.android.package-archive')
      .header('content-disposition', `attachment; filename="${name}"`)
      .header('cache-control', 'no-cache')
      // contentType/cacheControl off: the two headers above stay as they are
      .sendFile(APK_FILE, path.dirname(file), {
        acceptRanges: true,
        etag: true,
        lastModified: true,
        contentType: false,
        cacheControl: false,
      });
  });
}
