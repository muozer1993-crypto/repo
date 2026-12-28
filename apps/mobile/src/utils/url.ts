import { uploadPathOf } from '@koydum/shared';

/**
 * Proof photos come back from the server as a path (`/uploads/x.jpg`), which
 * each phone resolves against the address IT uses for the server.
 *
 * Older servers answered with an absolute address: `http://localhost:4000/uploads/...`
 * when started without PUBLIC_URL (right for the laptop, wrong for every phone,
 * which would ask itself for the picture), or a tunnel's address that died with
 * the next restart. Any http(s) address whose path is `/uploads/<name>` is
 * rebased here too, so the old photos show up again without touching the
 * database. Any other address is somebody else's host: the phone would load it
 * unasked and tell that host who looked and when, so it gets null, no picture.
 */
export function resolveServerUrl(url: string, baseUrl: string): string | null {
  const base = baseUrl.replace(/\/+$/, '');
  const upload = uploadPathOf(url);
  if (upload) return `${base}${upload}`;
  if (url.startsWith('data:') || url.startsWith('file:')) return url;
  if (/^(https?:)?\/\//i.test(url)) return null;
  return `${base}/${url.replace(/^\/+/, '')}`;
}

/** "http://localhost:4000" → true: an address that only means this very device. */
export function isLoopbackUrl(url: string): boolean {
  const rest = url.replace(/^https?:\/\//i, '');
  const host = rest.split(/[/:]/)[0] ?? '';
  return host === 'localhost' || host === '0.0.0.0' || /^127\./.test(host) || rest.startsWith('[::1]');
}

/** "http://192.168.1.20:4000" → true: a link only people on the same network can open. */
export function isLocalNetworkUrl(url: string): boolean {
  const host = url.replace(/^https?:\/\//i, '').split(/[/:]/)[0] ?? '';
  return (
    host === 'localhost' ||
    host.endsWith('.local') ||
    /^127\./.test(host) ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host)
  );
}

/**
 * An address in somebody's home, seen from another device: it opens only on
 * the server's own network. Not this very device (localhost, the web build next
 * to its server), where no Wi-Fi is in between.
 */
export function needsSameNetwork(url: string): boolean {
  return isLocalNetworkUrl(url) && !isLoopbackUrl(url);
}

/** "1.10.0" > "1.9.2"; missing parts count as 0; anything unparsable compares as equal. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map((part) => Number.parseInt(part, 10));
  const pb = b.split('.').map((part) => Number.parseInt(part, 10));
  if (pa.some((n) => !Number.isFinite(n)) || pb.some((n) => !Number.isFinite(n))) return 0;
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  return 0;
}
