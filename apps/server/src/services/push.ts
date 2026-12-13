/**
 * Expo push delivery (SPEC 2.4 step 4).
 *
 * The inbox is the source of truth: every unread notification row with
 * `pushed_at IS NULL AND push_error IS NULL`, at most `PUSH_MAX_AGE_MS` old, whose
 * user has a push token is a pending delivery. Rows written before the phone
 * registered that token are marked `before_token` by POST /me/push-token.
 * `flush()` is safe to call on a machine with no network — nothing is thrown, so
 * the scheduler never dies. A send that certainly never reached Expo puts its
 * rows back in the queue, and later passes try them again until the hour
 * expires them: a phone holding a token shows no row of its own, so one DNS
 * hiccup cost the friend that laf's sound for good. Every other failure is
 * recorded as `push_error` on the row, which is never sent again.
 *
 * A row is claimed (`pushed_at`) before Expo hears of it, and given back with
 * its `push_error` when the send fails. Marked after the send, a write that
 * failed (a full disk) left it pending, and every 30-second pass rang the same
 * laf on the friend's phone again, about 120 times in its hour. Now a disk that
 * takes no write sends nothing, and one that fails after the send loses at most
 * that row's error.
 *
 * Every send is bounded. node-fetch, under the Expo SDK, sets no timeout, and
 * Node 22 drops the agent's keepAlive on a TLS socket: a reply lost to a sleep
 * or a modem restart, or a peer that took the request and never answered, was
 * waited for forever, and with it every scheduler pass after it.
 *
 * An ok ticket only says Expo has the push; its receipt, a quarter of an hour
 * on, says whether Apple or Google took it. A missing Firebase key in EAS fails
 * every push there while the window said "gitti", so the receipts are read
 * (`readReceipts`): a refused push goes back as not pushed with its error, a
 * phone that is gone loses its token, and the owner hears what to fix.
 */
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { Expo, type ExpoPushMessage, type ExpoPushReceipt, type ExpoPushTicket } from 'expo-server-sdk';
import type { Config } from '../config.js';
import { nowIso, type Database, type Statement } from '../db/index.js';

export interface FlushResult {
  sent: number;
  failed: number;
  /** Rows a send that never reached Expo put back in the queue for the next pass; only when there were some. */
  deferred?: number;
  /**
   * Earlier pushes Expo took and Apple or Google then refused, by the receipt's
   * error (`{ InvalidCredentials: 3 }`); their rows went back as not pushed.
   * Only when a receipt said so.
   */
  undelivered?: Record<string, number>;
}

export interface PushSender {
  /** `now` is the scheduler's clock: it decides which rows are too old to push. */
  flush(db: Database, now?: Date): Promise<FlushResult>;
}

export interface PushSenderOptions {
  /** `PUSH_IDLE_TIMEOUT_MS`; the tests cut a silent peer within a fraction of a second. */
  idleTimeoutMs?: number;
}

/**
 * How long a connection to Expo may go without a byte either way before it is
 * cut, which fails its send: a peer that vanished, or one that keeps the
 * connection up and never answers (a hung upstream, an antivirus inspecting TLS).
 * Also how long it may take to get connected at all (the address lookup, the
 * connect, the TLS handshake); cut before that, the send never reached Expo.
 */
export const PUSH_IDLE_TIMEOUT_MS = 15_000;

/**
 * The longest one send may take, however slowly its answer trickles in. Past it
 * the chunk's rows are given back with `push_error = 'timeout'` and the flush ends.
 */
export const PUSH_SEND_TIMEOUT_MS = 30_000;

/** The code of the agent's cut of a socket that never got connected; node-fetch passes it on. */
const NOT_CONNECTED = 'PUSH_NOT_CONNECTED';

/**
 * The agent behind the Expo client: TCP keepalive, and a socket cut after
 * `idleTimeoutMs` of silence. Not a byte of the request goes out before the
 * socket is connected, its TLS handshake done (Node sends no early data), so a
 * cut before that says so (`NOT_CONNECTED`) and its rows wait for the next pass:
 * a lookup, a connect or a handshake that stalled while the line was down gave
 * the laf up for good. That stretch has a timer of its own: Node holds a
 * socket's idle timeout back once while a write is pending, and the request's
 * waits on the handshake, so a stalled handshake met the send's deadline first,
 * which gives rows up.
 */
function pushAgent(idleTimeoutMs: number): http.Agent {
  // EXPO_BASE_URL is Expo's own test setting, read by the SDK; an https agent refuses an http: address
  const plain = /^http:/i.test(process.env.EXPO_BASE_URL ?? '');
  const agent: http.Agent = plain ? new http.Agent() : new https.Agent();
  const connect = agent.createConnection.bind(agent);
  agent.createConnection = (options, callback) => {
    const socket = connect(options, callback);
    if (socket instanceof net.Socket) {
      let connected = false;
      const cut = (): void => {
        const error = new Error('push_timeout');
        socket.destroy(connected ? error : Object.assign(error, { code: NOT_CONNECTED }));
      };
      const connecting = setTimeout(cut, idleTimeoutMs);
      connecting.unref();
      socket.once(plain ? 'connect' : 'secureConnect', () => {
        connected = true;
        clearTimeout(connecting);
      });
      socket.once('close', () => clearTimeout(connecting));
      socket.setKeepAlive(true, 1_000);
      socket.setTimeout(idleTimeoutMs, cut);
    }
    return socket;
  };
  return agent;
}

/**
 * node-fetch's system errors that come before a byte of the request went out:
 * no address for the host, nobody listening, no route out, a socket the agent
 * cut before it got connected.
 */
const NEVER_SENT_CODES = new Set([
  'ENOTFOUND',
  'EAI_AGAIN',
  'ECONNREFUSED',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'ENETDOWN',
  NOT_CONNECTED,
]);

/**
 * Whether Expo certainly never took the batch: one of the codes above, or Expo
 * turning it away (429 after the SDK's own two retries, 503). A reset or a
 * timeout once the body went out, a 502 or 504 from the gateway, a reply that
 * makes no sense: Expo may have rung those, so they are never sent again.
 */
function neverReachedExpo(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const { type, code, statusCode } = err as { type?: unknown; code?: unknown; statusCode?: unknown };
  if (statusCode === 429 || statusCode === 503) return true;
  return type === 'system' && typeof code === 'string' && NEVER_SENT_CODES.has(code);
}

/** What `withDeadline` gives when the promise did not settle in time. */
const TIMED_OUT = Symbol('timed out');

/**
 * `promise`'s value, or `TIMED_OUT` once `ms` have passed first. The promise is
 * left to settle on its own; a late rejection is handled by the race, never fatal.
 */
async function withDeadline<T>(promise: Promise<T>, ms: number): Promise<T | typeof TIMED_OUT> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<typeof TIMED_OUT>((resolve) => {
        timer = setTimeout(() => resolve(TIMED_OUT), ms);
        timer.unref();
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** How many pending notifications one flush picks up. */
const BATCH_LIMIT = 200;

/**
 * A row older than this is never pushed; it stays in the inbox. A laf ringing an
 * hour late helps nobody, and without a limit the queue had no end: rows of every
 * account without a token waited forever, so the first token registered after
 * Firebase was turned on pulled that account's whole history, 200 rows a pass,
 * ahead of everybody's fresh "KOYDUM MU?".
 */
export const PUSH_MAX_AGE_MS = 60 * 60_000;

/** Expo's advice: a receipt is there about a quarter of an hour after the send. */
export const RECEIPT_DELAY_MS = 15 * 60_000;

/** Receipts are asked for at most this often. */
export const RECEIPT_CHECK_EVERY_MS = 5 * 60_000;

/** Expo keeps a receipt about a day: a ticket with none by then is forgotten. */
export const RECEIPT_KEEP_MS = 24 * 60 * 60_000;

/** The most tickets kept for their receipt; past it the oldest goes (a machine whose asks always fail). */
const RECEIPTS_AWAITED_MAX = 5_000;

/**
 * Receipt errors that mean the push key in EAS is missing, wrong or from another
 * Firebase project: every push fails until the owner fixes it, so the window
 * says so once an hour (scheduler).
 */
export const PUSH_KEY_ERRORS: ReadonlySet<string> = new Set(['InvalidCredentials', 'MismatchSenderId']);

/** An ok ticket waiting for its receipt. */
interface AwaitedTicket {
  rowId: string;
  userId: string;
  /** What the push went to: a phone gone clears this token, not one registered since. */
  token: string;
  sentAtMs: number;
}

interface PendingRow {
  id: string;
  user_id: string;
  type: string;
  title: string;
  body: string;
  data: string;
  push_token: string;
}

const PENDING_SQL = `
SELECT n.id, n.user_id, n.type, n.title, n.body, n.data, u.push_token
  FROM notifications n
  JOIN users u ON u.id = n.user_id
 WHERE n.pushed_at IS NULL
   AND n.push_error IS NULL
   AND n.read_at IS NULL
   AND n.created_at >= ?
   AND u.push_token IS NOT NULL
   AND u.deleted_at IS NULL
 ORDER BY n.created_at ASC
 LIMIT ?
`;

function parseData(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function createPushSender(config: Config, options: PushSenderOptions = {}): PushSender {
  const idleTimeoutMs = options.idleTimeoutMs ?? PUSH_IDLE_TIMEOUT_MS;
  const connect = (): Expo =>
    new Expo({
      ...(config.expoAccessToken ? { accessToken: config.expoAccessToken } : {}),
      useFcmV1: true,
      httpAgent: pushAgent(idleTimeoutMs),
    });
  let expo = connect();
  // ok tickets by id, oldest first, until their receipt is read; lost with a
  // restart, which costs only what the owner would have been told
  const awaiting = new Map<string, AwaitedTicket>();
  let receiptsReadAtMs = Number.NEGATIVE_INFINITY;

  const send = async (db: Database, now: Date): Promise<FlushResult> => {
    const claim = db.prepare('UPDATE notifications SET pushed_at = ? WHERE id = ? AND pushed_at IS NULL');
    const markFailed = db.prepare('UPDATE notifications SET push_error = ? WHERE id = ?');
    // a claimed row that did not go: not pushed, so the inbox does not say it was
    const giveBack = db.prepare('UPDATE notifications SET pushed_at = NULL, push_error = ? WHERE id = ?');
    const failClaimed = (row: PendingRow, error: string): void => {
      try {
        giveBack.run(error, row.id);
      } catch {
        // it stays claimed: never sent again, only not marked as failed
      }
    };
    // a claimed row Expo never heard of: waiting again, as it was
    const release = db.prepare('UPDATE notifications SET pushed_at = NULL WHERE id = ?');
    const unclaim = (row: PendingRow): void => {
      try {
        release.run(row.id);
      } catch {
        // it stays claimed: not sent now, and never sent twice
      }
    };
    const clearToken = db.prepare('UPDATE users SET push_token = NULL, push_platform = NULL WHERE id = ?');
    const cutoff = nowIso(new Date(now.getTime() - PUSH_MAX_AGE_MS));

    let pending: PendingRow[];
    try {
      // Marked rather than only skipped, so the queue (indexed on pushed_at,
      // push_error) stays the last hour and never walks the history again.
      // A read row is only skipped: it expires here within the hour.
      db.prepare(
        "UPDATE notifications SET push_error = 'expired' WHERE pushed_at IS NULL AND push_error IS NULL AND created_at < ?",
      ).run(cutoff);
      pending = db.prepare(PENDING_SQL).all(cutoff, BATCH_LIMIT) as PendingRow[];
    } catch {
      return { sent: 0, failed: 0 };
    }
    if (pending.length === 0) return { sent: 0, failed: 0 };

    let sent = 0;
    let failed = 0;

    // Rows whose token is not an Expo token can never be delivered: fail them now.
    const deliverable: PendingRow[] = [];
    for (const row of pending) {
      if (Expo.isExpoPushToken(row.push_token)) deliverable.push(row);
      else {
        markFailed.run('invalid_token', row.id);
        failed += 1;
      }
    }
    if (deliverable.length === 0) return { sent, failed };

    const messages: ExpoPushMessage[] = deliverable.map((row) => ({
      to: row.push_token,
      title: row.title,
      body: row.body,
      sound: 'default',
      channelId: 'koydum',
      priority: 'high',
      data: { ...parseData(row.data), notificationId: row.id, type: row.type },
    }));

    // Keep messages and their rows aligned across chunk boundaries.
    let offset = 0;
    for (const chunk of expo.chunkPushNotifications(messages)) {
      const chunkRows = deliverable.slice(offset, offset + chunk.length);
      offset += chunk.length;

      // Claimed in one write before anything is sent. A disk that takes no
      // write ends the flush here: nothing goes out that could go out again.
      const at = new Date().toISOString();
      let claimed: boolean[];
      try {
        claimed = db.transaction(() => chunkRows.map((row) => claim.run(at, row.id).changes > 0))();
      } catch {
        return { sent, failed };
      }
      const rows = chunkRows.filter((_, i) => claimed[i]);
      const toSend = chunk.filter((_, i) => claimed[i]);
      if (rows.length === 0) continue;

      let tickets: ExpoPushTicket[] | typeof TIMED_OUT;
      try {
        tickets = await withDeadline(expo.sendPushNotificationsAsync(toSend), PUSH_SEND_TIMEOUT_MS);
      } catch (err) {
        if (neverReachedExpo(err)) {
          // Nothing rang: the rows wait for the next pass, which tries them
          // again until the hour expires them. Not failed, so an outage writes
          // no line twice a minute; the next chunks would only fail the same way.
          for (const row of rows) unclaim(row);
          return { sent, failed, deferred: rows.length };
        }
        const message = err instanceof Error ? err.message.slice(0, 200) : 'push_failed';
        for (const row of rows) {
          failClaimed(row, message);
          failed += 1;
        }
        continue;
      }
      if (tickets === TIMED_OUT) {
        // Expo may have rung them or not: not pushed, and never sent again
        for (const row of rows) {
          failClaimed(row, 'timeout');
          failed += 1;
        }
        // The request may still hold one of the client's six slots; six such and
        // every later send would queue behind them, only ever to time out. The
        // next chunks wait for the next pass rather than for another deadline.
        expo = connect();
        return { sent, failed };
      }

      for (let i = 0; i < rows.length; i++) {
        const row = rows[i]!;
        const ticket = tickets[i];
        if (!ticket) {
          failClaimed(row, 'no_ticket');
          failed += 1;
          continue;
        }
        if (ticket.status === 'ok') {
          sent += 1;
          // only Expo has it: whether Apple or Google took it is in the receipt
          awaiting.set(ticket.id, { rowId: row.id, userId: row.user_id, token: row.push_token, sentAtMs: now.getTime() });
          if (awaiting.size > RECEIPTS_AWAITED_MAX) awaiting.delete(awaiting.keys().next().value!);
          continue;
        }
        failClaimed(row, (ticket.details?.error ?? ticket.message ?? 'push_error').slice(0, 200));
        failed += 1;
        if (ticket.details?.error === 'DeviceNotRegistered') {
          try {
            clearToken.run(row.user_id);
          } catch {
            // the next failed ticket for this phone tries again
          }
        }
      }
    }

    return { sent, failed };
  };

  /**
   * Reads the receipts of the tickets Expo took at least `RECEIPT_DELAY_MS`
   * ago, at most every `RECEIPT_CHECK_EVERY_MS`, and returns how many Apple or
   * Google refused, by error. Never throws: a failed ask leaves its tickets for
   * the next one.
   */
  const readReceipts = async (db: Database, now: Date): Promise<Record<string, number>> => {
    const undelivered: Record<string, number> = {};
    const nowMs = now.getTime();
    if (nowMs - receiptsReadAtMs < RECEIPT_CHECK_EVERY_MS) return undelivered;
    const due: string[] = [];
    for (const [id, ticket] of awaiting) {
      // Expo keeps a receipt about a day: one not there by then never will be
      if (nowMs - ticket.sentAtMs >= RECEIPT_KEEP_MS) awaiting.delete(id);
      else if (nowMs - ticket.sentAtMs >= RECEIPT_DELAY_MS) due.push(id);
    }
    if (due.length === 0) return undelivered;
    receiptsReadAtMs = nowMs;

    let giveBack: Statement;
    let clearToken: Statement;
    try {
      giveBack = db.prepare('UPDATE notifications SET pushed_at = NULL, push_error = ? WHERE id = ?');
      // the token the push went to, not one the phone registered since
      clearToken = db.prepare('UPDATE users SET push_token = NULL, push_platform = NULL WHERE id = ? AND push_token = ?');
    } catch {
      return undelivered;
    }
    for (const ids of expo.chunkPushNotificationReceiptIds(due)) {
      let receipts: Record<string, ExpoPushReceipt> | typeof TIMED_OUT;
      try {
        receipts = await withDeadline(expo.getPushNotificationReceiptsAsync(ids), PUSH_SEND_TIMEOUT_MS);
      } catch {
        break;
      }
      if (receipts === TIMED_OUT) break;
      for (const id of ids) {
        const receipt = receipts[id];
        const ticket = awaiting.get(id);
        // not there yet: asked again at the next check, until the day is out
        if (!receipt || !ticket) continue;
        awaiting.delete(id);
        if (receipt.status === 'ok') continue;
        const error = receipt.details?.error ?? 'push_error';
        try {
          giveBack.run((receipt.details?.error ?? receipt.message ?? 'push_error').slice(0, 200), ticket.rowId);
        } catch {
          // the row only goes on saying it was pushed
        }
        // A key error says nothing about the phone: its token stays. Cleared,
        // the phone would send it again at its next start, round and round.
        if (error === 'DeviceNotRegistered') {
          try {
            clearToken.run(ticket.userId, ticket.token);
          } catch {
            // the next push to that phone says so again
          }
        }
        undelivered[error] = (undelivered[error] ?? 0) + 1;
      }
    }
    return undelivered;
  };

  return {
    async flush(db: Database, now: Date = new Date()): Promise<FlushResult> {
      const result = await send(db, now);
      const undelivered = await readReceipts(db, now);
      return Object.keys(undelivered).length > 0 ? { ...result, undelivered } : result;
    },
  };
}
