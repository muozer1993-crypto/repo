/**
 * The address this server answers to.
 *
 * `publicOrigin` is the address a link handed to somebody else should use.
 * With PUBLIC_URL set, that is the answer. Without it the configured value is
 * `http://localhost:4000`, which is only true on the server machine itself — a
 * friend's phone reaches it as `http://192.168.1.142:4000` or through a tunnel.
 * The request knows which address it came in on, so it is used instead.
 *
 * The Host and X-Forwarded-Proto headers are chosen by the requester, which is
 * fine there: the result only ever lands in a page or payload sent back to that
 * same requester. It is still validated, because it is written into HTML.
 *
 * `provableOrigin` is the address POST /auth/prove vouches for, and that answer
 * is trusted by a phone, not by the requester: the requester can be a relay
 * that names itself in Host to carry a session (and its token) over to itself.
 * So it never comes from a header. Without a public PUBLIC_URL it is the
 * address the connection was accepted on, which only the operating system
 * picks: a phone that reaches the server straight at `192.168.1.142:4000` gets
 * exactly that, and a relay gets the real address, which the phone refuses. A
 * loopback one means a tunnel or proxy on this machine is in front, and the
 * address the phone used is unknown, so there is none.
 *
 * A private address is not unique, though. Behind NAT or Docker (a container's
 * `172.18.0.2:4000`, a cloud VM's `10.0.0.5:4000`) it is one phones never use,
 * while the server is reachable from outside: whoever runs the network a phone
 * is on can route that address to a relay, which passes the question on to the
 * real server and gets a valid proof, and one tap on a link moves the phone off
 * https onto the relay's plain http. Such a server should set PUBLIC_URL.
 */
import type { FastifyRequest } from 'fastify';
import type { Config } from '../config.js';

const HOST_RE = /^(?:[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*|\[[0-9A-Fa-f:.]+\])(?::\d{1,5})?$/;

/** A PUBLIC_URL of localhost (the old .env.example value) names no public address at all. */
export const LOOPBACK_URL = /^https?:\/\/(?:localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|\[::1\])(?::\d+)?$/i;

export function publicOrigin(request: FastifyRequest, config: Pick<Config, 'publicUrl' | 'publicUrlExplicit'>): string {
  if (config.publicUrlExplicit && !LOOPBACK_URL.test(config.publicUrl)) return config.publicUrl;
  const host = String(request.headers.host ?? '').trim();
  if (!HOST_RE.test(host)) return config.publicUrl;
  const forwarded = String(request.headers['x-forwarded-proto'] ?? '')
    .split(',')[0]
    ?.trim()
    .toLowerCase();
  const proto = forwarded === 'https' || forwarded === 'http' ? forwarded : request.protocol === 'https' ? 'https' : 'http';
  return `${proto}://${host}`;
}

/** The address this server can vouch for as its own, or null when it knows none (see the top). */
export function provableOrigin(
  request: { socket?: { localAddress?: string; localPort?: number } | null },
  config: Pick<Config, 'publicUrl' | 'publicUrlExplicit'>,
): string | null {
  if (config.publicUrlExplicit && !LOOPBACK_URL.test(config.publicUrl)) return config.publicUrl;
  // a dual-stack socket names an IPv4 peer's connection ::ffff:192.168.1.142
  const address = request.socket?.localAddress?.replace(/^::ffff:/i, '');
  const port = request.socket?.localPort;
  if (!address || !port) return null;
  const origin = `http://${address.includes(':') ? `[${address}]` : address}:${port}`;
  return LOOPBACK_URL.test(origin) ? null : origin;
}
