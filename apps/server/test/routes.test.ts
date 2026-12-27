/**
 * The seams: every endpoint SPEC 2.2 promises must be registered exactly once and
 * must actually answer.
 *
 * A route module that is never registered — or a path with a typo in it — passes
 * every other test in this suite, because those tests only ever call the routes
 * they know about. So this file walks Fastify's own route table (`printRoutes`)
 * instead of the source, and then proves reachability by injecting a request into
 * each path and refusing a 404.
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance, InjectOptions } from 'fastify';
import { makeApp, type TestApp } from './helpers.js';

let harness: TestApp | null = null;

afterEach(async () => {
  if (harness) {
    await harness.close();
    harness = null;
  }
});

type Route = { method: string; path: string };

/**
 * Flattens `app.printRoutes()` — a box-drawing tree whose children carry only
 * their own path segment — into `{ method, path }` rows.
 *
 * ```
 * ├── /challenges (GET, HEAD, POST)
 * │   └── /:id (GET, HEAD)
 * │       ├── /accept (POST)
 * ```
 * becomes GET/HEAD/POST /challenges, GET/HEAD /challenges/:id, POST /challenges/:id/accept.
 */
function routeTable(app: FastifyInstance): Route[] {
  const tree = app.printRoutes({ commonPrefix: false });
  const prefixes: string[] = [];
  const routes: Route[] = [];

  for (const line of tree.split('\n')) {
    const connector = line.search(/[├└]── /);
    if (connector < 0) continue;
    const depth = Math.floor(connector / 4);
    const rest = line.slice(connector + 4);

    const match = /^(.*?)\s*\(([^()]*)\)\s*$/.exec(rest);
    const segment = match ? match[1] : rest.trim();
    const methods = match ? match[2].split(',').map((m) => m.trim()) : [];

    prefixes.length = depth;
    prefixes[depth] = segment;
    const full = prefixes.slice(0, depth + 1).join('');
    for (const method of methods) routes.push({ method, path: full });
  }

  return routes;
}

/**
 * Comparable form of a path: parameter names are an implementation detail
 * (`/friends/:friendshipId/accept` and `/friends/:id/accept` are the same route),
 * and the tree prints the static plugin's wildcard as `/uploads` + `*`.
 */
function normalize(routePath: string): string {
  return routePath
    .replace(/:[A-Za-z0-9_]+(\|:[A-Za-z0-9_]+)*/g, ':p')
    .replace(/([^/])\*$/, '$1/*');
}

/** The verbs the SPEC uses — narrow enough for both `hasRoute` and `inject`. */
type SpecMethod = 'GET' | 'POST' | 'PATCH' | 'DELETE';

/** Every endpoint in the SPEC 2.2 table, in the order it is listed there. */
const SPEC_ENDPOINTS: [SpecMethod, string][] = [
  ['GET', '/health'],
  ['POST', '/auth/register'],
  ['POST', '/auth/login'],
  ['POST', '/auth/refresh'],
  ['POST', '/auth/prove'],
  ['GET', '/me'],
  ['PATCH', '/me'],
  ['DELETE', '/me'],
  ['POST', '/me/password'],
  ['POST', '/me/push-token'],
  ['DELETE', '/me/push-token'],
  ['POST', '/me/steps'],
  ['GET', '/me/inbox'],
  ['POST', '/me/inbox/read'],
  ['GET', '/me/inbox/unread'],
  ['GET', '/users/search'],
  ['GET', '/users/:id'],
  ['POST', '/users/:id/block'],
  ['POST', '/users/:id/unblock'],
  ['POST', '/users/:id/report'],
  ['GET', '/friends'],
  ['POST', '/friends/request'],
  ['POST', '/friends/:friendshipId/accept'],
  ['POST', '/friends/:friendshipId/decline'],
  ['DELETE', '/friends/:userId'],
  ['GET', '/catalog'],
  ['GET', '/challenges'],
  ['POST', '/challenges'],
  ['GET', '/challenges/:id'],
  ['GET', '/challenges/:id/feed'],
  ['POST', '/challenges/:id/accept'],
  ['POST', '/challenges/:id/decline'],
  ['POST', '/challenges/:id/leave'],
  ['POST', '/challenges/:id/cancel'],
  ['POST', '/challenges/:id/invite'],
  ['POST', '/challenges/:id/entries'],
  ['DELETE', '/challenges/:id/entries/:entryId'],
  ['POST', '/challenges/:id/entries/:entryId/dispute'],
  ['DELETE', '/challenges/:id/entries/:entryId/dispute'],
  ['POST', '/challenges/:id/entries/:entryId/proof'],
  ['POST', '/challenges/:id/poke'],
  ['POST', '/challenges/:id/taunt'],
  ['POST', '/challenges/:id/rematch'],
  ['GET', '/challenges/:id/results'],
  ['GET', '/leaderboard'],
  ['POST', '/uploads'],
  ['GET', '/uploads/*'],
];

/** A concrete URL to inject for each SPEC path — parameters filled with junk. */
function sampleUrl(specPath: string): string {
  return specPath.replace(/:[A-Za-z0-9_]+/g, 'yok').replace(/\*$/, 'yok.jpg');
}

describe('route modules', () => {
  const routeDir = new URL('../src/routes/', import.meta.url);

  it('registers every route file in src/routes, and each one default-exports a plugin', async () => {
    const appSource = fs.readFileSync(new URL('../src/app.ts', import.meta.url), 'utf8');
    const imported = [...appSource.matchAll(/from '\.\/routes\/([A-Za-z0-9_.-]+)\.js'/g)].map((m) => m[1]);
    const onDisk = fs
      .readdirSync(routeDir)
      .filter((file) => file.endsWith('.ts'))
      .map((file) => file.replace(/\.ts$/, ''));

    expect([...imported].sort()).toEqual([...onDisk].sort());

    for (const name of onDisk) {
      const module = (await import(new URL(`${name}.js`, routeDir).href)) as { default?: unknown };
      expect(typeof module.default, `src/routes/${name}.ts default export`).toBe('function');
      // A Fastify plugin takes the instance (and optionally its options).
      expect((module.default as (...args: unknown[]) => unknown).length).toBeGreaterThanOrEqual(1);
    }
  });
});

describe('SPEC 2.2 route table', () => {
  it('registers every endpoint the SPEC promises', async () => {
    harness = await makeApp();
    const table = routeTable(harness.app).map((r) => `${r.method} ${normalize(r.path)}`);

    const missing = SPEC_ENDPOINTS.filter(
      ([method, specPath]) => !table.includes(`${method} ${normalize(specPath)}`),
    ).map(([method, specPath]) => `${method} ${specPath}`);

    expect(missing).toEqual([]);
    // …and Fastify agrees, parameter names aside.
    for (const [method, specPath] of SPEC_ENDPOINTS) {
      expect(harness.app.hasRoute({ method, url: specPath }), `${method} ${specPath}`).toBe(true);
    }
  });

  it('registers each method+path exactly once', async () => {
    harness = await makeApp();
    const seen = new Map<string, number>();
    for (const route of routeTable(harness.app)) {
      const key = `${route.method} ${normalize(route.path)}`;
      seen.set(key, (seen.get(key) ?? 0) + 1);
    }
    expect([...seen.entries()].filter(([, count]) => count > 1)).toEqual([]);
  });

  it('answers on every endpoint instead of falling through to the 404 handler', async () => {
    harness = await makeApp();

    for (const [method, specPath] of SPEC_ENDPOINTS) {
      if (specPath === '/uploads/*') continue; // covered below, with a real file
      const options: InjectOptions = { method, url: sampleUrl(specPath) };
      const response = await harness.app.inject(options);
      expect(response.statusCode, `${method} ${specPath} → ${response.statusCode}`).not.toBe(404);
      // Everything behind `Authorization: Bearer` says so rather than 404-ing.
      if (specPath !== '/health' && specPath !== '/catalog' && !specPath.startsWith('/auth/')) {
        expect(response.json<{ error: { code: string } }>().error.code, `${method} ${specPath}`).toBe('unauthorized');
      }
    }
  });

  it('serves uploaded proof photos from the static mount', async () => {
    harness = await makeApp();
    // a name as POST /uploads gives it
    const name = '0f8b6f2e-4c1a-4d3b-9e7f-5a6b7c8d9e0f.jpg';
    fs.writeFileSync(path.join(harness.config.uploadDir, name), 'koydum');

    const response = await harness.app.inject({ method: 'GET', url: `/uploads/${name}` });
    expect(response.statusCode).toBe(200);
    expect(response.body).toBe('koydum');
    // a name is never reused, so a phone may keep the photo for good
    expect(response.headers['cache-control']).toContain('immutable');
    expect(response.headers['cache-control']).toContain('max-age=31536000');
    // and a browser treats it as what its extension says, with nothing allowed to run
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['content-security-policy']).toContain('sandbox');
  });

  // UPLOAD_DIR set to the data folder, to keep everything in one place: the
  // mount served the JWT secret and the database to anyone who asked by name
  it('serves nothing from the uploads folder but the names POST /uploads gives', async () => {
    harness = await makeApp();
    const dir = harness.config.uploadDir;
    fs.writeFileSync(path.join(dir, 'secret'), 'jwt');
    fs.writeFileSync(path.join(dir, 'koydum.db'), 'SQLite format 3');
    fs.writeFileSync(path.join(dir, '.hidden'), 'x');
    fs.writeFileSync(path.join(dir, 'kanit.txt'), 'x');
    fs.mkdirSync(path.join(dir, 'backups'));
    fs.writeFileSync(path.join(dir, 'backups', 'koydum.db'), 'SQLite format 3');
    const photo = '0f8b6f2e-4c1a-4d3b-9e7f-5a6b7c8d9e0f.png';
    fs.writeFileSync(path.join(dir, photo), 'png');
    fs.writeFileSync(path.join(dir, `${photo}.123.tmp`), 'half');

    for (const name of ['secret', 'koydum.db', '.hidden', 'kanit.txt', 'backups/koydum.db', `${photo}.123.tmp`]) {
      const response = await harness.app.inject({ method: 'GET', url: `/uploads/${name}` });
      expect(response.statusCode, name).toBe(404);
      expect(response.body, name).not.toContain('SQLite');
    }
    expect((await harness.app.inject({ method: 'GET', url: `/uploads/${photo}` })).statusCode).toBe(200);
    expect((await harness.app.inject({ method: 'GET', url: `/uploads/${photo}?v=2` })).statusCode).toBe(200);
  });

  it('mounts the dev routes only when they are enabled', async () => {
    harness = await makeApp({ config: { enableDevRoutes: false } });
    expect(harness.app.hasRoute({ method: 'POST', url: '/dev/reset' })).toBe(false);
    await harness.close();

    harness = await makeApp({ config: { enableDevRoutes: true } });
    expect(harness.app.hasRoute({ method: 'POST', url: '/dev/finalize/:id' })).toBe(true);
    expect(harness.app.hasRoute({ method: 'POST', url: '/dev/advance' })).toBe(true);
    expect(harness.app.hasRoute({ method: 'POST', url: '/dev/reset' })).toBe(true);
  });
});
