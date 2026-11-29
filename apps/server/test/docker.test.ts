/**
 * The Docker files at the repository root. No Docker daemon runs here, so these
 * read the files: an image built from a checkout that has already run the server
 * must not carry its database, JWT secret, photos or .env, and compose must let
 * the owner set TRUST_PROXY without trusting a whole network by default.
 */
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';

const lines = (name: string) =>
  fs
    .readFileSync(new URL(`../../../${name}`, import.meta.url), 'utf8')
    .split(/\r?\n/)
    .map((line) => line.trim());

describe('.dockerignore', () => {
  it("keeps the server's runtime data, host installs and .env files out of the image", () => {
    const dockerignore = lines('.dockerignore');
    const gitignore = lines('.gitignore');
    const start = gitignore.indexOf('# server runtime data');
    expect(start).toBeGreaterThan(-1);
    const end = gitignore.findIndex((line, i) => i > start && (line === '' || line.startsWith('#')));
    const runtimeData = gitignore.slice(start + 1, end === -1 ? undefined : end);
    expect(runtimeData).toContain('apps/server/data/');
    for (const folder of runtimeData) expect(dockerignore).toContain(folder);

    expect(dockerignore).toEqual(expect.arrayContaining(['**/node_modules', '**/.env', '**/.env.*']));
    // the last matching line wins, so the template is let back in after `.env.*`
    expect(dockerignore.indexOf('!**/.env.example')).toBeGreaterThan(dockerignore.indexOf('**/.env.*'));
  });
});

describe('docker-compose.yml', () => {
  it('passes TRUST_PROXY through, empty (loopback) unless the owner sets it', () => {
    expect(lines('docker-compose.yml')).toContain('TRUST_PROXY: ${TRUST_PROXY:-}');
  });
});
