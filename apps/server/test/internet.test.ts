/**
 * `npm run internet` with a stand-in cloudflared: the script must read the
 * tunnel address, start the server with it as PUBLIC_URL (so /health reports
 * it and the app shares links with it), keep that address through a server
 * crash, through a run of crashes and through a start that waits for npm install
 * or another PORT, start the server from new code on y + Enter, load a backup
 * between dur and y behind the same tunnel, reopen a dropped tunnel without
 * taking the server down, serve the home Wi-Fi when no tunnel opens
 * at the start (never at cloudflared's own API address) until one does, and take
 * both down on Ctrl+C.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { hashPassword } from '../src/auth/password.js';
import { openDb } from '../src/db/index.js';
import { listenErrorMessage, startupErrorMessage } from '../src/listenError.js';
import { createUser } from '../src/services/accounts.js';

const serverRoot = path.resolve(__dirname, '..');
const script = path.join(serverRoot, 'scripts', 'internet.mjs');
const tsx = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
const tsxCli = createRequire(import.meta.url).resolve('tsx/cli');
let child: ChildProcess | null = null;
const dirs: string[] = [];
const servers: net.Server[] = [];

afterEach(async () => {
  // A test that failed before its own Ctrl+C: the script's Ctrl+C stops its
  // cloudflared and its server too, which a bare SIGKILL of the script would leave
  // running. SIGKILL only if that hangs: it leaves the IPC channel broken, and the
  // server shuts itself down on that.
  if (child && child.exitCode === null) {
    const running = child;
    const exited = new Promise((resolve) => running.once('exit', resolve));
    running.kill('SIGINT');
    const timer = setTimeout(() => running.kill('SIGKILL'), 20_000);
    await exited;
    clearTimeout(timer);
  }
  child = null;
  for (const srv of servers.splice(0)) srv.close();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
}, 30_000);

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const port = (srv.address() as net.AddressInfo).port;
      srv.close(() => resolve(port));
    });
  });
}

function stub(dir: string, body: string): string {
  const file = path.join(dir, 'cloudflared');
  fs.writeFileSync(file, `#!/bin/sh\n${body}\n`);
  fs.chmodSync(file, 0o755);
  return file;
}

async function waitFor<T>(check: () => Promise<T | null>, ms = 30_000): Promise<T> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const value = await check().catch(() => null);
    if (value) return value;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('timed out');
}

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'koydum-internet-'));
  dirs.push(dir);
  return dir;
}

/**
 * The restart after a crash, shortened for the tests through KOYDUM_RESTART_DELAYS_MS
 * (1 s in production). A check that no restart comes waits five times that after the
 * exit a restart would follow, so a wrong one has every chance to show.
 */
const RESTART_MS = 100;
const NO_RESTART_MS = 5 * RESTART_MS;

/** Resolves once the process is gone and reaped: its parent has seen the exit, which any restart follows. */
async function reaped(pid: number): Promise<void> {
  await waitFor(async () => {
    try {
      process.kill(pid, 0);
      return null;
    } catch {
      return true;
    }
  }, 10_000);
}

/** A stand-in cloudflared that stays up with https://tunel-<n>.trycloudflare.com, n counting the tunnels opened. */
function tunnelPerAddress(dir: string): string {
  return stub(
    dir,
    [
      `n=$(cat "${dir}/count" 2>/dev/null || echo 0)`,
      'n=$((n+1))',
      `echo $n > "${dir}/count"`,
      'echo "2026 INF |  https://tunel-$n.trycloudflare.com  |" 1>&2',
      'exec sleep 600',
    ].join('\n'),
  );
}

interface Run {
  /** Everything it printed so far. */
  output: () => string;
  /** The pids of every server it started, in order. */
  pids: () => number[];
  /** A line typed into its window; needs `keyboard`. */
  type: (line: string) => void;
}

/**
 * Runs `npm run internet` against the stub. Without `keyboard` its stdin is closed,
 * as when nobody can type into it.
 */
function runScript(port: number, fake: string, dir: string, options: { keyboard?: boolean; env?: NodeJS.ProcessEnv } = {}): Run {
  let output = '';
  child = spawn(process.execPath, [script], {
    env: {
      ...process.env,
      PORT: String(port),
      CLOUDFLARED: fake,
      DATA_DIR: path.join(dir, 'data'),
      LOG_LEVEL: 'warn',
      PUBLIC_URL: '',
      ...options.env,
    },
    stdio: [options.keyboard ? 'pipe' : 'ignore', 'pipe', 'pipe'],
  });
  child.stdout?.on('data', (d) => (output += d.toString()));
  child.stderr?.on('data', (d) => (output += d.toString()));
  return {
    output: () => output,
    pids: () => [...output.matchAll(/sunucu pid (\d+)/g)].map((m) => Number(m[1])),
    type: (line) => child!.stdin!.write(`${line}\n`),
  };
}

/** Whether nothing answers on the port: the server is down, not just slow. */
async function portClosed(port: number): Promise<boolean> {
  try {
    await fetch(`http://127.0.0.1:${port}/health`);
    return false;
  } catch {
    return true;
  }
}

/**
 * A `node --import` preload that makes `fastify` a package npm install never
 * fetched, as long as `flag` exists: the start a `git pull` with a new dependency
 * leaves behind.
 */
function withoutFastify(dir: string, flag: string): string {
  fs.writeFileSync(
    path.join(dir, 'hooks.mjs'),
    [
      "import fs from 'node:fs';",
      'export async function resolve(specifier, context, next) {',
      `  if (specifier === 'fastify' && fs.existsSync(${JSON.stringify(flag)})) {`,
      "    const error = new Error(`Cannot find package 'fastify' imported from ${context.parentURL}`);",
      "    throw Object.assign(error, { code: 'ERR_MODULE_NOT_FOUND' });",
      '  }',
      '  return next(specifier, context);',
      '}',
    ].join('\n'),
  );
  const preload = path.join(dir, 'preload.mjs');
  fs.writeFileSync(preload, "import { register } from 'node:module';\nregister('./hooks.mjs', import.meta.url);\n");
  return `--import=${pathToFileURL(preload).href}`;
}

/**
 * A `node --import` preload whose every listen fails the way a port inside a range
 * Windows reserved for WSL, Docker or Hyper-V does (Linux below 1024 the same):
 * Node's own `listen EACCES` error, with no privileged port really tried.
 */
function deniedListen(dir: string): string {
  const preload = path.join(dir, 'denied.mjs');
  fs.writeFileSync(
    preload,
    [
      "import net from 'node:net';",
      'net.Server.prototype.listen = function (options) {',
      "  const port = typeof options === 'object' ? options.port : Number(options);",
      '  const error = new Error(`listen EACCES: permission denied 0.0.0.0:${port}`);',
      "  Object.assign(error, { code: 'EACCES', errno: -13, syscall: 'listen', address: '0.0.0.0', port });",
      "  process.nextTick(() => this.emit('error', error));",
      '  return this;',
      '};',
    ].join('\n'),
  );
  return `--import=${pathToFileURL(preload).href}`;
}

/** `npm run yonet` against the data folder and port the supervised server uses. */
function yonet(port: number, dir: string, args: string[]): Promise<{ code: number | null; out: string; err: string }> {
  const cli = spawn(process.execPath, [tsxCli, 'src/cli/yonet.ts', ...args], {
    cwd: serverRoot,
    env: { ...process.env, PORT: String(port), DATA_DIR: path.join(dir, 'data'), JWT_SECRET: '', BACKUP_DIR: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  let err = '';
  cli.stdout.on('data', (d) => (out += d.toString()));
  cli.stderr.on('data', (d) => (err += d.toString()));
  return new Promise((resolve) => cli.on('close', (code) => resolve({ code, out, err })));
}

async function publicUrlOf(port: number): Promise<string | null> {
  const res = await fetch(`http://127.0.0.1:${port}/health`);
  return res.ok ? ((await res.json()) as { publicUrl: string | null }).publicUrl : null;
}

/** /health itself, null while nothing answers: tells "no address" from "no server", which publicUrlOf cannot. */
async function healthOf(port: number): Promise<{ publicUrl: string | null } | null> {
  const res = await fetch(`http://127.0.0.1:${port}/health`);
  return res.ok ? ((await res.json()) as { publicUrl: string | null }) : null;
}

/** A stand-in cloudflared that counts its starts in `count` and runs `body` with the count in $n. */
function countedStub(dir: string, body: string[]): string {
  return stub(dir, [`n=$(cat "${dir}/count" 2>/dev/null || echo 0)`, 'n=$((n+1))', `echo $n > "${dir}/count"`, ...body].join('\n'));
}

/** What cloudflared prints when the PC has no internet: the address in it is Cloudflare's own API, not a tunnel. */
const OFFLINE_LINE =
  '2026 ERR failed to request quick Tunnel: Post "https://api.trycloudflare.com/tunnel": dial tcp: lookup api.trycloudflare.com: no such host';

async function ctrlC(): Promise<number | null> {
  const exited = new Promise<number | null>((resolve) => child!.on('exit', (code) => resolve(code)));
  child!.kill('SIGINT');
  return exited;
}

/**
 * The supervisor tests need a POSIX shell: the stand-in cloudflared is a
 * `#!/bin/sh` script, which Windows cannot run (the script would only say
 * "cloudflared yok"), and Ctrl+C is a SIGINT, which Windows turns into a kill
 * that no handler sees. On the owner's PC `npm test` skips them rather than
 * hang for minutes and fail, which would read as a broken server.
 */
const onPosix = it.skipIf(process.platform === 'win32');

describe('npm run internet', () => {
  onPosix('starts the server with the tunnel address and stops both on Ctrl+C', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'koydum-internet-'));
    dirs.push(dir);
    // cloudflared prints the address on stderr inside a box, then keeps running
    const fake = stub(dir, `echo "2026 INF |  https://tatli-koydum-deneme.trycloudflare.com  |" 1>&2\nexec sleep 600`);
    const port = await freePort();
    let output = '';
    child = spawn(process.execPath, [script], {
      env: { ...process.env, PORT: String(port), CLOUDFLARED: fake, DATA_DIR: path.join(dir, 'data'), LOG_LEVEL: 'warn', PUBLIC_URL: '' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout?.on('data', (d) => (output += d.toString()));
    child.stderr?.on('data', (d) => (output += d.toString()));

    const health = await waitFor(async () => {
      const res = await fetch(`http://127.0.0.1:${port}/health`);
      return res.ok ? ((await res.json()) as { publicUrl: string | null }) : null;
    });
    expect(health.publicUrl).toBe('https://tatli-koydum-deneme.trycloudflare.com');
    expect(output).toContain('KOYDUM internette:  https://tatli-koydum-deneme.trycloudflare.com');

    const exited = new Promise<number | null>((resolve) => child!.on('exit', (code) => resolve(code)));
    child.kill('SIGINT');
    expect(await exited).toBe(0);
    // the port is free again: the server really went down
    await waitFor(async () => {
      try {
        await fetch(`http://127.0.0.1:${port}/health`);
        return null;
      } catch {
        return true;
      }
    }, 10_000);
  }, 60_000);

  onPosix('restarts a crashed server behind the same address', async () => {
    const dir = tempDir();
    const fake = stub(dir, `echo "2026 INF |  https://ayni-adres-kalsin.trycloudflare.com  |" 1>&2\nexec sleep 600`);
    const port = await freePort();
    const run = runScript(port, fake, dir);

    const url = 'https://ayni-adres-kalsin.trycloudflare.com';
    await waitFor(async () => ((await publicUrlOf(port)) === url ? true : null));
    const pid = Number(/sunucu pid (\d+)/.exec(run.output())?.[1]);
    expect(pid).toBeGreaterThan(0);

    const killed = Date.now();
    process.kill(pid, 'SIGKILL');
    await waitFor(async () => (run.output().includes('yeniden açıyorum') ? true : null), 10_000);
    expect(run.output()).toContain('Adres aynı, kimseye yeni bağlantı atma.');
    // no KOYDUM_RESTART_DELAYS_MS here: the production schedule, whose first restart
    // waits 1 s (900 ms leaves room for timer rounding, none for a shortened wait)
    await waitFor(async () => (run.pids().length === 2 ? true : null), 10_000);
    expect(Date.now() - killed).toBeGreaterThanOrEqual(900);

    // a new process, the same tunnel, the same address
    await waitFor(async () => ((await publicUrlOf(port)) === url ? true : null));
    const pids = [...run.output().matchAll(/sunucu pid (\d+)/g)].map((m) => Number(m[1]));
    expect(pids).toHaveLength(2);
    expect(pids[1]).not.toBe(pid);

    expect(await ctrlC()).toBe(0);
  }, 60_000);

  onPosix('starts the server from the new code on y + Enter and stops it on dur, behind the same tunnel', async () => {
    const dir = tempDir();
    const fake = tunnelPerAddress(dir);
    const port = await freePort();
    const run = runScript(port, fake, dir, { keyboard: true, env: { KOYDUM_RESTART_DELAYS_MS: String(RESTART_MS) } });
    const url = 'https://tunel-1.trycloudflare.com';
    await waitFor(async () => ((await publicUrlOf(port)) === url ? true : null));
    expect(run.output()).toContain("Kodu güncelledin mi (git pull, npm install)? Burada y yazıp\n    Enter'a bas");

    run.type('y');
    await waitFor(async () => (run.pids().length === 2 && (await publicUrlOf(port)) === url ? true : null));
    expect(run.pids()[1]).not.toBe(run.pids()[0]);
    expect(run.output()).toContain(`• Sunucu yeni kodla yeniden açılıyor, adres aynı: ${url}`);
    // a restart the owner asked for is not a crash
    expect(run.output()).not.toContain('Sunucu düştü');

    // dur: the server goes (npm install may replace its files) and nothing brings it back on its own
    run.type('DUR');
    await waitFor(async () => (run.output().includes('Sunucu durdu, tünel açık, adres aynı.') ? true : null), 20_000);
    expect(await portClosed(port)).toBe(true);
    // the held line is printed on the exit, which a restart would follow
    await new Promise((r) => setTimeout(r, NO_RESTART_MS));
    expect(run.pids()).toHaveLength(2);
    expect(child!.exitCode).toBeNull();

    run.type('naber');
    await waitFor(async () => (run.output().includes('dur yazarsan durur') ? true : null), 5_000);

    run.type(' y ');
    await waitFor(async () => ((await publicUrlOf(port)) === url ? true : null));
    expect(run.pids()).toHaveLength(3);
    // one cloudflared all along: a second would have printed tunel-2
    expect(fs.readFileSync(path.join(dir, 'count'), 'utf8').trim()).toBe('1');

    expect(await ctrlC()).toBe(0);
  }, 60_000);

  // What geri-yukle tells the owner to do must keep the address: closing this
  // window (its old advice) took cloudflared down too, and every friend needed a new link.
  onPosix('loads a backup between dur and y, behind the same tunnel, the way geri-yukle says', async () => {
    const dir = tempDir();
    const fake = tunnelPerAddress(dir);
    const port = await freePort();
    const backup = path.join(dir, 'koydum-2026-11-16.db');
    const old = openDb(path.join(dir, 'eski.db'));
    createUser(old, { username: 'ali', displayName: 'Ali', passwordHash: await hashPassword('sifre123'), timezone: 'Europe/Istanbul' });
    await old.backup(backup);
    old.close();
    const run = runScript(port, fake, dir, { keyboard: true });
    const url = 'https://tunel-1.trycloudflare.com';
    await waitFor(async () => ((await publicUrlOf(port)) === url ? true : null));

    const refused = await yonet(port, dir, ['geri-yukle', backup]);
    expect(refused.code).toBe(1);
    expect(refused.err).toContain("npm run internet ile açtıysan o pencerede dur yazıp Enter'a bas: tünel açık kalır, adres değişmez.");

    run.type('dur');
    await waitFor(async () => (run.output().includes("adres aynı. npm install ya da geri-yukle bitince burada y yazıp Enter'a bas.") ? true : null), 20_000);
    const restored = await yonet(port, dir, ['geri-yukle', backup]);
    expect(restored.err).toBe('');
    expect(restored.code).toBe(0);
    expect(restored.out).toContain("npm run internet penceresinde dur yazdıysan orada y yazıp Enter'a bas: adres değişmez.");

    run.type('y');
    await waitFor(async () => ((await publicUrlOf(port)) === url ? true : null));
    // the server reads the backup's accounts, behind the one tunnel it had
    const login = await fetch(`http://127.0.0.1:${port}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'ali', password: 'sifre123' }),
    });
    expect(login.status).toBe(200);
    expect(fs.readFileSync(path.join(dir, 'count'), 'utf8').trim()).toBe('1');

    expect(await ctrlC()).toBe(0);
  }, 90_000);

  onPosix('keeps the tunnel after five crashes in a row and starts again on y + Enter', async () => {
    const dir = tempDir();
    const fake = tunnelPerAddress(dir);
    // a file where the data folder goes: openDb cannot create the folder, every start fails
    fs.writeFileSync(path.join(dir, 'data'), '');
    const port = await freePort();
    // the pause outlasts the test: only y + Enter can bring the server back in time
    const run = runScript(port, fake, dir, {
      keyboard: true,
      env: { KOYDUM_CRASH_PAUSE_MS: '600000', KOYDUM_RESTART_DELAYS_MS: '100,200,300' },
    });
    const url = 'https://tunel-1.trycloudflare.com';

    // 0.1 + 0.2 + 0.3 + 0.3 s between the five starts (1 + 5 + 15 + 15 s in production)
    await waitFor(async () => (run.output().includes('Tüneli açık tutuyorum') ? true : null), 20_000);
    expect(run.output()).toContain(`Tüneli açık tutuyorum, adres aynı: ${url}`);
    expect(run.output()).toContain("10 dakikada bir yeniden deneyeceğim; düzelttiysen burada y yazıp Enter'a bas.");
    expect(run.pids()).toHaveLength(5);
    // the script and its cloudflared are still up
    expect(child!.exitCode).toBeNull();

    fs.rmSync(path.join(dir, 'data'));
    run.type('y');
    await waitFor(async () => ((await publicUrlOf(port)) === url ? true : null));
    expect(run.pids()).toHaveLength(6);
    expect(fs.readFileSync(path.join(dir, 'count'), 'utf8').trim()).toBe('1');

    expect(await ctrlC()).toBe(0);
  }, 60_000);

  onPosix('waits for y + Enter instead of crashing when a package is missing', async () => {
    const dir = tempDir();
    const fake = tunnelPerAddress(dir);
    const flag = path.join(dir, 'fastify-missing');
    fs.writeFileSync(flag, '');
    const port = await freePort();
    const run = runScript(port, fake, dir, {
      keyboard: true,
      env: { NODE_OPTIONS: withoutFastify(dir, flag), KOYDUM_CRASH_PAUSE_MS: '600000', KOYDUM_RESTART_DELAYS_MS: String(RESTART_MS) },
    });

    await waitFor(async () => (run.output().includes('Bir paket eksik (fastify)') ? true : null), 20_000);
    // not a crash: no restart a second later that would fail the same way
    await reaped(run.pids()[0]);
    await new Promise((r) => setTimeout(r, NO_RESTART_MS));
    expect(run.output()).not.toContain('Sunucu düştü');
    expect(run.pids()).toHaveLength(1);
    expect(child!.exitCode).toBeNull();

    // npm install brought the package
    fs.rmSync(flag);
    run.type('y');
    await waitFor(async () => ((await publicUrlOf(port)) === 'https://tunel-1.trycloudflare.com' ? true : null));
    expect(run.pids()).toHaveLength(2);

    expect(await ctrlC()).toBe(0);
  }, 60_000);

  onPosix('waits instead of crashing when the port is not allowed', async () => {
    const dir = tempDir();
    const fake = tunnelPerAddress(dir);
    const port = await freePort();
    const run = runScript(port, fake, dir, {
      env: { NODE_OPTIONS: deniedListen(dir), KOYDUM_CRASH_PAUSE_MS: '600000', KOYDUM_RESTART_DELAYS_MS: String(RESTART_MS) },
    });

    await waitFor(async () => (run.output().includes(`✗ ${port} portunu açmaya izin yok`) ? true : null), 20_000);
    // a restart a second later would be refused the same port: the window waits with the tunnel
    await reaped(run.pids()[0]);
    await new Promise((r) => setTimeout(r, NO_RESTART_MS));
    expect(run.output()).not.toContain('Sunucu düştü');
    expect(run.pids()).toHaveLength(1);
    expect(child!.exitCode).toBeNull();

    expect(await ctrlC()).toBe(0);
  }, 60_000);

  onPosix('keeps the server up while a dropped tunnel is reopened, then serves the new address', async () => {
    const dir = tempDir();
    // The first cloudflared dies once the test drops it (the home internet went);
    // every later one prints a fresh address and stays up.
    const fake = stub(
      dir,
      [
        `n=$(cat "${dir}/count" 2>/dev/null || echo 0)`,
        'n=$((n+1))',
        `echo $n > "${dir}/count"`,
        'echo "2026 INF |  https://tunel-$n.trycloudflare.com  |" 1>&2',
        `if [ "$n" = 1 ]; then while [ ! -f "${dir}/drop" ]; do sleep 0.1; done; exit 1; fi`,
        'exec sleep 600',
      ].join('\n'),
    );
    const port = await freePort();
    // the reopen 2 s after the drop (5 s in production), well after the Wi-Fi check below
    const run = runScript(port, fake, dir, { env: { KOYDUM_TUNNEL_RETRY_MS: '2000' } });

    await waitFor(async () => ((await publicUrlOf(port)) === 'https://tunel-1.trycloudflare.com' ? true : null));
    fs.writeFileSync(path.join(dir, 'drop'), '');
    await waitFor(async () => (run.output().includes('Tünel koptu') ? true : null), 10_000);
    // the Wi-Fi at home still reaches the server while the tunnel is down
    expect(await publicUrlOf(port)).toBe('https://tunel-1.trycloudflare.com');

    await waitFor(async () => ((await publicUrlOf(port)) === 'https://tunel-2.trycloudflare.com' ? true : null), 40_000);
    expect(run.output()).toContain('KOYDUM internette:  https://tunel-2.trycloudflare.com');
    expect(run.output()).toContain('Yeni adres: Kankalar > Paylaş ile gruba tekrar at.');
    // a planned restart for the new address is not a crash
    expect(run.output()).not.toContain('Sunucu düştü');

    expect(await ctrlC()).toBe(0);
  }, 60_000);

  onPosix('never says "tünel açık" or "adres aynı" for y, dur or a crash while a dropped tunnel is down', async () => {
    const dir = tempDir();
    // The first tunnel serves until the test drops it; every try after that finds no internet.
    const fake = countedStub(dir, [
      `if [ "$n" = 1 ]; then echo "2026 INF |  https://tunel-1.trycloudflare.com  |" 1>&2; while [ ! -f "${dir}/drop" ]; do sleep 0.1; done; exit 1; fi`,
      `echo '${OFFLINE_LINE}' 1>&2`,
      'exit 1',
    ]);
    const port = await freePort();
    const run = runScript(port, fake, dir, { keyboard: true, env: { KOYDUM_RESTART_DELAYS_MS: String(RESTART_MS) } });

    await waitFor(async () => ((await publicUrlOf(port)) === 'https://tunel-1.trycloudflare.com' ? true : null));
    fs.writeFileSync(path.join(dir, 'drop'), '');
    await waitFor(async () => (run.output().includes('Tünel koptu') ? true : null), 10_000);
    const before = run.output().length;
    const down = 'Tünel kopuk, yeniden deniyorum; açılınca adres burada yazar (çoğu zaman yenisi).';

    // the restore steps of the README, during the outage
    run.type('y');
    await waitFor(async () => (run.pids().length === 2 && (await healthOf(port)) ? true : null));
    run.type('dur');
    await waitFor(async () => (run.output().includes('• Sunucu durdu.') ? true : null), 20_000);
    run.type('y');
    await waitFor(async () => (run.pids().length === 3 && (await healthOf(port)) ? true : null));
    run.type('ne');
    // and a crash
    process.kill(run.pids()[2], 'SIGKILL');
    await waitFor(async () => (run.pids().length === 4 && (await healthOf(port)) ? true : null), 20_000);

    const during = run.output().slice(before);
    expect(during).toContain(`• Sunucu yeni kodla yeniden açılıyor. ${down}`);
    expect(during).toContain('• Sunucu kapanıyor...');
    expect(during).toContain(`• Sunucu durdu. ${down} npm install ya da geri-yukle bitince burada y yazıp Enter'a bas.`);
    expect(during).toContain('İkisinde de tüneli denemeye devam ederim.');
    expect(during).toContain('Sunucu düştü (SIGKILL), yeniden açıyorum.');
    // the old address is dead, and the next one will most likely be new
    expect(during).not.toContain('adres aynı');
    expect(during).not.toContain('Adres aynı');
    expect(during).not.toContain('tünel açık');
    expect(during).not.toContain('tünel ve adres kalır');

    expect(await ctrlC()).toBe(0);
  }, 90_000);

  onPosix("serves the home Wi-Fi when the internet is off at start, never at Cloudflare's API address, and y and dur still work", async () => {
    const dir = tempDir();
    const fake = countedStub(dir, ['echo "2026 INF Requesting new quick Tunnel on trycloudflare.com..." 1>&2', `echo '${OFFLINE_LINE}' 1>&2`, 'exit 1']);
    const port = await freePort();
    const run = runScript(port, fake, dir, { keyboard: true });

    const health = await waitFor(() => healthOf(port));
    // no tunnel, no address: invite links come from the address each phone used,
    // not from "null" or from https://api.trycloudflare.com, which answers 405
    expect(health.publicUrl).toBeNull();
    expect(run.output()).toContain('Tünel açılamadı: internet yok ya da Cloudflare şu an tünel vermiyor.');
    expect(run.output()).toContain("Sunucuyu yine de açıyorum, evdeki Wi-Fi'dan bağlananlar oynayabilir.");

    // it keeps trying, backing off, and says so once per try; no KOYDUM_TUNNEL_RETRY_MS
    // here, so this holds the production backoff: 5 s, then 10
    await waitFor(async () => (run.output().includes('Tünel hâlâ açılmadı, 10 saniye sonra yine deniyorum.') ? true : null), 15_000);
    expect(Number(fs.readFileSync(path.join(dir, 'count'), 'utf8'))).toBeGreaterThanOrEqual(2);

    run.type('y');
    await waitFor(async () => (run.pids().length === 2 && (await healthOf(port)) ? true : null));
    expect(run.output()).toContain('• Sunucu yeni kodla yeniden açılıyor. Tünel henüz açılmadı, açılınca adres burada yazar.');

    run.type('dur');
    await waitFor(async () => (run.output().includes("• Sunucu durdu. Tünel henüz açılmadı, açılınca adres burada yazar. npm install ya da geri-yukle bitince burada y yazıp Enter'a bas.") ? true : null), 20_000);
    expect(await portClosed(port)).toBe(true);

    run.type('y');
    await waitFor(async () => (run.pids().length === 3 && (await healthOf(port)) ? true : null));
    expect((await healthOf(port))?.publicUrl).toBeNull();

    const output = run.output();
    expect(output).not.toContain('KOYDUM internette');
    expect(output).not.toContain('Tünel geri geldi');
    expect(output).not.toContain('Tünel koptu');
    expect(output).not.toContain('adres aynı');
    expect(output).not.toContain('null');
    expect(output).not.toContain('Sunucu düştü');

    expect(await ctrlC()).toBe(0);
  }, 60_000);

  onPosix('starts the server without a tunnel after a timeout and a 429, then restarts it with the first address that comes', async () => {
    const dir = tempDir();
    const fake = countedStub(dir, [
      'echo "2026 INF Requesting new quick Tunnel on trycloudflare.com..." 1>&2',
      // 1st: no address before TUNNEL_TIMEOUT_MS; 2nd: Cloudflare hands out no tunnel; 3rd: the tunnel
      'if [ "$n" = 1 ]; then exec sleep 600; fi',
      `if [ "$n" = 2 ]; then echo '2026 ERR failed to request quick Tunnel: quick tunnel provisioning failed with status 429' 1>&2; exit 1; fi`,
      'echo "2026 INF |  https://tunel-$n.trycloudflare.com  |" 1>&2',
      'exec sleep 600',
    ]);
    const port = await freePort();
    // retries 2 s, then 4 (5 and 10 in production): the server started without a tunnel
    // has 6 s to answer /health before the third try restarts it with an address
    const run = runScript(port, fake, dir, { env: { TUNNEL_TIMEOUT_MS: '2000', KOYDUM_TUNNEL_RETRY_MS: '2000' } });

    // the home Wi-Fi gets a server before there is any tunnel
    const health = await waitFor(() => healthOf(port));
    expect(health.publicUrl).toBeNull();
    expect(run.output()).toContain('Tünel 2 saniyede açılmadı.');
    expect(run.output()).toContain('Tünel açılamadı');
    expect(run.output()).not.toContain('KOYDUM internette');

    const url = 'https://tunel-3.trycloudflare.com';
    await waitFor(async () => ((await publicUrlOf(port)) === url ? true : null), 40_000);
    // the 429 in between was the second try
    expect(fs.readFileSync(path.join(dir, 'count'), 'utf8').trim()).toBe('3');
    const output = run.output();
    expect(output).toContain('Tünel hâlâ açılmadı, 4 saniye sonra yine deniyorum.');
    // the first address the group hears of, once, with the first-time wording
    expect(output.match(/KOYDUM internette/g)).toHaveLength(1);
    expect(output).toContain(`KOYDUM internette:  ${url}`);
    expect(output).toContain('Kankalar > Paylaş artık bu adresle bağlantı gönderir');
    expect(output).not.toContain('Yeni adres: Kankalar > Paylaş');
    // restarted on purpose for PUBLIC_URL, not a crash
    expect(output).not.toContain('Sunucu düştü');
    expect(run.pids()).toHaveLength(2);

    expect(await ctrlC()).toBe(0);
  }, 60_000);

  onPosix("takes the tunnel's address, not the address of Cloudflare's API printed before it", async () => {
    const dir = tempDir();
    const fake = stub(dir, [`echo '${OFFLINE_LINE}' 1>&2`, 'echo "2026 INF |  https://tatli-kelimeler.trycloudflare.com  |" 1>&2', 'exec sleep 600'].join('\n'));
    const port = await freePort();
    runScript(port, fake, dir);

    expect(await waitFor(() => publicUrlOf(port))).toBe('https://tatli-kelimeler.trycloudflare.com');
    expect(await ctrlC()).toBe(0);
  }, 60_000);

  it('explains how to install cloudflared when it is missing', async () => {
    const port = await freePort();
    let output = '';
    child = spawn(process.execPath, [script], {
      env: { ...process.env, PORT: String(port), CLOUDFLARED: '/nonexistent/cloudflared' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout?.on('data', (d) => (output += d.toString()));
    child.stderr?.on('data', (d) => (output += d.toString()));
    const code = await new Promise<number | null>((resolve) => child!.on('exit', (c) => resolve(c)));
    expect(code).toBe(1);
    expect(output).toContain('winget install --id Cloudflare.cloudflared');
  }, 30_000);
});

describe('the server entry', () => {
  it('says in one Turkish line that another window holds the port, without a stack', async () => {
    const dir = tempDir();
    const port = await freePort();
    const taken = net.createServer();
    servers.push(taken);
    await new Promise<void>((resolve) => taken.listen(port, '127.0.0.1', resolve));

    let output = '';
    child = spawn(process.execPath, ['--import', tsx, 'src/index.ts'], {
      cwd: serverRoot,
      env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', DATA_DIR: path.join(dir, 'data'), LOG_LEVEL: 'warn' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout?.on('data', (d) => (output += d.toString()));
    child.stderr?.on('data', (d) => (output += d.toString()));
    const code = await new Promise<number | null>((resolve) => child!.on('exit', (c) => resolve(c)));

    expect(code).toBe(1);
    expect(output).toContain(`✗ ${port} portu dolu: başka bir pencerede KOYDUM sunucusu açık kalmış.`);
    expect(output).not.toMatch(/\n\s+at /);
  }, 30_000);

  it('says in Turkish that a package is missing, without a stack, and exits for the owner to act', async () => {
    const dir = tempDir();
    const flag = path.join(dir, 'fastify-missing');
    fs.writeFileSync(flag, '');
    let output = '';
    child = spawn(process.execPath, ['--import', tsx, 'src/index.ts'], {
      cwd: serverRoot,
      env: { ...process.env, NODE_OPTIONS: withoutFastify(dir, flag), DATA_DIR: path.join(dir, 'data'), LOG_LEVEL: 'warn' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout?.on('data', (d) => (output += d.toString()));
    child.stderr?.on('data', (d) => (output += d.toString()));
    const code = await new Promise<number | null>((resolve) => child!.on('exit', (c) => resolve(c)));

    expect(code).toBe(3);
    expect(output).toContain('✗ Bir paket eksik (fastify), git pull yeni bir paket getirmiş olabilir: kök klasörde npm install çalıştır');
    expect(output).not.toMatch(/\n\s+at /);
    expect(output).not.toContain('Cannot find package');
  }, 30_000);

  it('says in Turkish that the port is not allowed, without a stack, and exits for the owner to act', async () => {
    const dir = tempDir();
    let output = '';
    child = spawn(process.execPath, ['--import', tsx, 'src/index.ts'], {
      cwd: serverRoot,
      env: { ...process.env, NODE_OPTIONS: deniedListen(dir), PORT: '4000', DATA_DIR: path.join(dir, 'data'), LOG_LEVEL: 'warn' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout?.on('data', (d) => (output += d.toString()));
    child.stderr?.on('data', (d) => (output += d.toString()));
    const code = await new Promise<number | null>((resolve) => child!.on('exit', (c) => resolve(c)));

    // 3, not 1: npm run internet pauses on it instead of restarting it into the same refusal
    expect(code).toBe(3);
    expect(output).toContain("✗ 4000 portunu açmaya izin yok (Windows'ta WSL, Docker ya da Hyper-V bu portu kendine ayırmış olabilir)");
    expect(output).not.toMatch(/\n\s+at /);
    expect(output).not.toContain('permission denied');
  }, 30_000);

  it('turns only a busy port into the Turkish line', () => {
    const busy = Object.assign(new Error('listen EADDRINUSE: address already in use 0.0.0.0:4000'), {
      code: 'EADDRINUSE',
      port: 4000,
    });
    expect(listenErrorMessage(busy)).toBe(
      "✗ 4000 portu dolu: başka bir pencerede KOYDUM sunucusu açık kalmış. Onu kapat ya da .env'de PORT'u değiştir.",
    );
    expect(listenErrorMessage(new Error('boom'))).toBeNull();
    expect(listenErrorMessage(null)).toBeNull();
  });

  it('gives the start-up failures the owner can fix a Turkish line and an exit code', () => {
    const busy = Object.assign(new Error('listen EADDRINUSE'), { code: 'EADDRINUSE', port: 4000 });
    // a busy port is retried: it works once the other window is closed
    expect(startupErrorMessage(busy)).toEqual({ text: listenErrorMessage(busy), code: 1 });

    // a port Windows reserved never opens on a retry, and y keeps the PORT npm run internet read
    const denied = Object.assign(new Error('listen EACCES: permission denied 0.0.0.0:4000'), {
      code: 'EACCES',
      syscall: 'listen',
      port: 4000,
    });
    expect(startupErrorMessage(denied)).toEqual({
      text: "✗ 4000 portunu açmaya izin yok (Windows'ta WSL, Docker ya da Hyper-V bu portu kendine ayırmış olabilir): apps/server/.env'e PORT=4100 gibi başka bir port yaz, sonra sunucuyu yeniden aç. npm run internet açıksa y yetmez: Ctrl+C'ye basıp npm run internet'i yeniden aç; adres değişir, Paylaş'la yenisini gönder.",
      code: 3,
    });
    expect(startupErrorMessage(Object.assign(new Error('listen EACCES'), { code: 'EACCES', syscall: 'listen' }))?.text).toMatch(
      /^✗ Portu açmaya izin yok/,
    );
    // EACCES from anything but listen (a data folder it cannot write) needs its stack
    const unreadable = Object.assign(new Error("EACCES: permission denied, open '/koydum/apps/server/data/secret'"), {
      code: 'EACCES',
      syscall: 'open',
    });
    expect(startupErrorMessage(unreadable)).toBeNull();

    const esm = Object.assign(new Error("Cannot find package '@fastify/cors' imported from C:\\koydum\\apps\\server\\src\\app.ts"), {
      code: 'ERR_MODULE_NOT_FOUND',
    });
    expect(startupErrorMessage(esm)).toEqual({
      text: "✗ Bir paket eksik (@fastify/cors), git pull yeni bir paket getirmiş olabilir: kök klasörde npm install çalıştır, sonra sunucuyu yeniden aç. npm run internet açıksa kapatma: bu pencerede y yazıp Enter'a bas, adres değişmez.",
      code: 3,
    });
    const cjs = Object.assign(new Error("Cannot find module 'bindings'\nRequire stack:\n- /koydum/node_modules/better-sqlite3/lib/database.js"), {
      code: 'MODULE_NOT_FOUND',
    });
    expect(startupErrorMessage(cjs)?.text).toContain('Bir paket eksik (bindings)');
    // a half-finished install: a file missing inside a package
    const partial = Object.assign(new Error("Cannot find module '/koydum/node_modules/fastify/lib/route.js' imported from /koydum/node_modules/fastify/fastify.js"), {
      code: 'ERR_MODULE_NOT_FOUND',
    });
    expect(startupErrorMessage(partial)?.text).toContain('Bir paket eksik (fastify)');
    // one of the server's own files: npm install does not bring it back, the stack says which import broke
    const ours = Object.assign(new Error("Cannot find module '/koydum/apps/server/src/yok.js' imported from /koydum/apps/server/src/app.ts"), {
      code: 'ERR_MODULE_NOT_FOUND',
    });
    expect(startupErrorMessage(ours)).toBeNull();

    const version = new Error(
      "The module '\\\\?\\C:\\koydum\\node_modules\\better-sqlite3\\build\\Release\\better_sqlite3.node' was compiled against a different Node.js version using NODE_MODULE_VERSION 115. This version of Node.js requires NODE_MODULE_VERSION 127.",
    );
    expect(startupErrorMessage(version)).toEqual({
      text: "✗ better-sqlite3 bu Node.js sürümüyle açılmıyor (Node.js güncellenince olur): kök klasörde npm rebuild better-sqlite3 çalıştır, sonra sunucuyu yeniden aç. npm run internet açıksa kapatma: bu pencerede y yazıp Enter'a bas, adres değişmez.",
      code: 3,
    });
    const dlopen = Object.assign(new Error('\\\\?\\C:\\koydum\\better_sqlite3.node is not a valid Win32 application.'), { code: 'ERR_DLOPEN_FAILED' });
    expect(startupErrorMessage(dlopen)?.code).toBe(3);

    expect(startupErrorMessage(new Error('boom'))).toBeNull();
    expect(startupErrorMessage(null)).toBeNull();
  });
});
