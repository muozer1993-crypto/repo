/**
 * Friendships (SPEC 2.2): GET /friends, POST /friends/request,
 * POST /friends/:friendshipId/accept | /decline, DELETE /friends/:userId (ends a
 * friendship, or takes back a request I sent that nobody answered yet).
 *
 * A request can be addressed either by `username` or by the 6-character `inviteCode`
 * printed on the profile screen. When the target has already asked us, the request
 * auto-accepts instead of creating a mirrored row — two people tapping "ekle" at the
 * same time end up friends rather than staring at two pending requests.
 *
 * A request by invite code from an account at most a week old is accepted on the
 * spot. The code is the inviter's own, shared by them with the people they want in,
 * and somebody who had just signed up through the link used to sit on "Önce bir
 * kanka ekle" until the inviter opened the app and tapped "Kabul" — often hours on a
 * phone without push. An older account still asks, and so does anybody the code's
 * owner has said no to since (removed, turned down or blocked: `friend_refusals`),
 * however new: the people one removes are mostly the ones who came by the link,
 * and the link still carries the code. A block also gives the blocker a new code
 * (routes/users.ts), so a fresh account cannot walk past it with the old link.
 * Wrong codes are counted per account: a guessed code is now a friendship.
 */
import type { FastifyInstance } from 'fastify';
import {
  FriendDeleteQuerySchema,
  FriendRequestBodySchema,
  type FriendAcceptResult,
  type FriendsView,
  type PublicUser,
  type VulgarityLevel,
} from '@koydum/shared';
import { newId, nowIso, type Database, type FriendshipRow, type UserRow } from '../db/index.js';
import { badRequest, conflict, forbidden, notFound, parseBody, parseQuery, tooMany } from '../errors.js';
import { requireUser } from '../plugins/auth.js';
import { asVulgarityLevel, toPublicUser } from '../serialize.js';
import { invitableFor } from '../services/challenges.js';
import {
  forgetRefusal,
  friendRows,
  friendshipBetween,
  incomingRequests,
  outgoingRequests,
  recordRefusal,
  refusedBy,
} from '../services/friends.js';
import { markAnsweredRead, notify } from '../services/notifications.js';
import { AttemptLimiter, retryAfterText } from '../services/throttle.js';

// ---------------------------------------------------------------------------
// Notification copy — always rendered at the RECIPIENT's vulgarity level
// ---------------------------------------------------------------------------

function requestCopy(level: VulgarityLevel, name: string): { title: string; body: string } {
  if (level === 1) return { title: 'Yeni kanka isteği', body: `${name} seninle kanka olmak istiyor.` };
  if (level === 3) {
    return { title: '🍆 Kanka isteği', body: `${name} seninle kanka olmak istiyor. Kabul et de belasını bulsun lan.` };
  }
  return { title: '👊 Kanka isteği', body: `${name} seninle kanka olmak istiyor. Kabul et, ne hali varsa görsün.` };
}

interface Copy {
  title: string;
  body: string;
}

/**
 * The last line of "kanka oldunuz": with a çelınc of the reader's that could
 * still take the new kanka (`open`, its title), call them into it rather than
 * open a second one that splits the group. The title sits in quotes before
 * "çelıncına", so no suffix has to agree with free text.
 */
function nextStep(level: VulgarityLevel, open: string | undefined, otherwise: string): string {
  if (open === undefined) return otherwise;
  if (level === 1) return `“${open}” çelıncına davet edebilirsin.`;
  if (level === 3) return `“${open}” çelıncına çek, o da yesin 🍆`;
  return `“${open}” çelıncına çağır, grubu bölme.`;
}

function acceptedCopy(level: VulgarityLevel, name: string, open?: string): Copy {
  if (level === 1) {
    return {
      title: 'Kanka isteğin kabul edildi',
      body: `${name} kanka isteğini kabul etti. ${nextStep(level, open, '')}`.trimEnd(),
    };
  }
  if (level === 3) {
    return {
      title: '🍆 Kanka oldunuz',
      body: `${name} kabul etti. ${nextStep(level, open, 'Muhabbet bitti, çelıncı aç.')}`,
    };
  }
  return {
    title: '🔥 Kanka oldunuz',
    body: `${name} kanka isteğini kabul etti. ${nextStep(level, open, 'Aç bir çelınc, arkadaşlığınız bitsin.')}`,
  };
}

/** To the code's owner: somebody came in through their invite and is a friend already. */
function joinedByCodeCopy(level: VulgarityLevel, name: string, open?: string): Copy {
  if (level === 1) {
    return {
      title: 'Davetin kabul gördü',
      body: `${name} davetinle katıldı, artık arkadaşsınız. ${nextStep(level, open, '')}`.trimEnd(),
    };
  }
  if (level === 3) {
    return {
      title: '🍆 Yeni kurban',
      body: `${name} davetine kandı, kurban hazır. ${nextStep(level, open, 'Soğutmadan çelınc aç.')}`,
    };
  }
  return {
    title: '🔥 Yeni kanka',
    body: `${name} davetinle geldi, artık kankasınız. ${nextStep(level, open, 'Aç bir çelınc, hoş geldin de.')}`,
  };
}

function levelOf(user: UserRow): VulgarityLevel {
  return asVulgarityLevel(user.vulgarity_max);
}

/**
 * `friend_accepted` to `recipient`: `friend` is their kanka now. When a çelınc
 * the recipient plays in could still take the new kanka (`invitableFor`, the
 * one ending soonest), the copy says so and `challengeId` sends the tap there
 * instead of to Kankalar.
 */
function tellFriendAccepted(
  db: Database,
  now: Date,
  recipient: UserRow,
  friend: UserRow,
  data: { friendshipId: string; via?: 'invite' },
  copyFor: (level: VulgarityLevel, name: string, open?: string) => Copy,
): void {
  const [open] = invitableFor(db, recipient.id, friend.id, now);
  const copy = copyFor(levelOf(recipient), friend.display_name, open?.title);
  notify(db, {
    userId: recipient.id,
    type: 'friend_accepted',
    title: copy.title,
    body: copy.body,
    data: { userId: friend.id, ...data, ...(open ? { challengeId: open.id } : {}) },
    createdAt: nowIso(now),
  });
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

/**
 * New requests from one person to another. Taking a request back ("Geri çek")
 * frees the pair for a fresh one, and each fresh one is a push on the other
 * phone: without a cap, request → withdraw → request buzzed a lock screen
 * every half minute for as long as somebody cared to.
 */
export const FRIEND_REQUESTS_PER_PAIR = { max: 3, windowMs: 24 * 60 * 60 * 1000 };

/**
 * New requests by username one account may send in an hour, to anybody. The
 * pair budget above stops one person buzzing one phone; this one stops a fresh
 * account asking the whole server, a push on every phone, from a name anybody can
 * pick. A newcomer adding the group by hand fits in it, and a request by invite
 * code is not counted: that needs the other's own code (and is budgeted by its
 * misses).
 */
export const NEW_FRIEND_REQUESTS_PER_USER = { max: 15, windowMs: 60 * 60 * 1000 };

/**
 * How young an account must be for its request by invite code to be accepted at
 * once: the same week the phone keeps a parked invite (apps/mobile/src/services/invite.ts).
 */
export const INVITE_AUTO_ACCEPT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Wrong invite codes one account may send. A friend copying a code off a
 * screenshot needs a few tries; hitting one of the 32^6 by guessing needs millions.
 */
export const INVITE_CODE_MISSES_PER_USER = { max: 20, windowMs: 60 * 60 * 1000 };

export default async function friendRoutes(app: FastifyInstance): Promise<void> {
  const { db } = app;
  const auth = { preHandler: app.authenticate };
  const requestsPerPair = new AttemptLimiter(FRIEND_REQUESTS_PER_PAIR.max, FRIEND_REQUESTS_PER_PAIR.windowMs);
  const codeMisses = new AttemptLimiter(INVITE_CODE_MISSES_PER_USER.max, INVITE_CODE_MISSES_PER_USER.windowMs);
  const newRequestsPerUser = new AttemptLimiter(NEW_FRIEND_REQUESTS_PER_USER.max, NEW_FRIEND_REQUESTS_PER_USER.windowMs);

  app.get('/friends', auth, async (request) => {
    const me = requireUser(request);
    const view: FriendsView = {
      friends: friendRows(db, me.id).map(toPublicUser),
      incoming: incomingRequests(db, me.id).map((r) => ({ id: r.friendship.id, user: toPublicUser(r.user) })),
      outgoing: outgoingRequests(db, me.id).map((r) => ({ id: r.friendship.id, user: toPublicUser(r.user) })),
    };
    return view;
  });

  app.post('/friends/request', auth, async (request, reply) => {
    const me = requireUser(request);
    const body = parseBody(FriendRequestBodySchema, request.body);
    const now = app.now();
    const at = nowIso(now);
    const byCode = body.inviteCode !== undefined;

    // Over the budget even a right code waits: otherwise the guess that hits
    // would still go through.
    if (byCode) {
      const waitMs = codeMisses.retryAfterMs(me.id, now);
      if (waitMs > 0) throw tooMany('too_many_requests', `Çok fazla yanlış kod denedin. ${retryAfterText(waitMs)}`);
    }

    const target = resolveTarget(db, body);
    if (!target) {
      if (byCode) codeMisses.record(me.id, now);
      throw notFound('user_not_found', 'Böyle bir kanka bulamadım.');
    }
    if (target.id === me.id) throw badRequest('cannot_friend_self', 'Kendine kanka isteği gönderemezsin.');

    const existing = friendshipBetween(db, me.id, target.id);

    if (existing?.status === 'blocked') {
      throw forbidden('blocked', 'Bu kişiyle aranızda engel var.');
    }
    if (existing?.status === 'accepted') {
      throw conflict('already_friends', 'Zaten kankasınız.');
    }
    // asking is a yes from me: a no I said to them earlier is over
    forgetRefusal(db, me.id, target.id);

    // The inviter's yes was given when they shared the code, unless they have
    // said no to me since; see the file header.
    const viaCode =
      byCode &&
      now.getTime() - Date.parse(me.row.created_at) <= INVITE_AUTO_ACCEPT_MAX_AGE_MS &&
      !refusedBy(db, target.id, me.id);
    const tellJoined = (friendshipId: string): void =>
      tellFriendAccepted(db, now, target, me.row, { friendshipId, via: 'invite' }, joinedByCodeCopy);

    if (existing?.status === 'pending' && existing.requester_id === me.id) {
      if (!viaCode) throw conflict('already_requested', 'İsteğini zaten gönderdin, cevabı bekle.');
      // Asked by username first, then came through the link: the waiting request
      // becomes the friendship, and its unread push goes like a withdrawn one's,
      // so nobody taps "Kabul" on a request that is no longer there.
      db.transaction(() => {
        db.prepare("UPDATE friendships SET status = 'accepted', updated_at = ? WHERE id = ?").run(at, existing.id);
        db.prepare(
          `DELETE FROM notifications
            WHERE user_id = ? AND type = 'friend_request' AND read_at IS NULL
              AND json_extract(data, '$.friendshipId') = ?`,
        ).run(target.id, existing.id);
        tellJoined(existing.id);
      })();
      return { status: 'accepted' as const, friendshipId: existing.id, user: toPublicUser(target) };
    }

    // They asked first → accept instead of piling up a second pending row. Their
    // request is answered, so its row in my inbox stops counting as unread.
    if (existing?.status === 'pending') {
      db.transaction(() => {
        db.prepare("UPDATE friendships SET status = 'accepted', updated_at = ? WHERE id = ?").run(at, existing.id);
        markAnsweredRead(db, me.id, ['friend_request'], 'friendshipId', existing.id, at);
        tellFriendAccepted(db, now, target, me.row, { friendshipId: existing.id }, acceptedCopy);
      })();
      return { status: 'accepted' as const, friendshipId: existing.id, user: toPublicUser(target) };
    }

    const pairKey = `${me.id}|${target.id}`;
    const waitMs = requestsPerPair.retryAfterMs(pairKey, now);
    if (waitMs > 0) {
      throw tooMany('too_many_requests', `Bu kişiye çok sık istek gönderdin. ${retryAfterText(waitMs)}`);
    }
    // checked before the pair's is spent, so a refused request costs that pair nothing
    if (!byCode) {
      const senderWaitMs = newRequestsPerUser.retryAfterMs(me.id, now);
      if (senderWaitMs > 0) {
        throw tooMany('too_many_requests', `Çok fazla kanka isteği gönderdin. ${retryAfterText(senderWaitMs)}`);
      }
    }
    requestsPerPair.record(pairKey, now);

    const friendshipId = newId();
    db.prepare(
      `INSERT INTO friendships (id, requester_id, addressee_id, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(friendshipId, me.id, target.id, viaCode ? 'accepted' : 'pending', at, at);
    if (!byCode) newRequestsPerUser.record(me.id, now);

    if (viaCode) {
      tellJoined(friendshipId);
      return { status: 'accepted' as const, friendshipId, user: toPublicUser(target) };
    }

    const copy = requestCopy(levelOf(target), me.row.display_name);
    notify(db, {
      userId: target.id,
      type: 'friend_request',
      title: copy.title,
      body: copy.body,
      data: { userId: me.id, friendshipId },
      createdAt: at,
    });

    return reply.code(201).send({ status: 'pending' as const, friendshipId, user: toPublicUser(target) });
  });

  app.post<{ Params: { id: string } }>('/friends/:id/accept', auth, async (request): Promise<FriendAcceptResult> => {
    const me = requireUser(request);
    const friendship = loadPendingForAddressee(db, request.params.id, me.id);
    const now = app.now();
    const at = nowIso(now);

    // wherever it was answered (Kankalar, a profile, Gelen), its row stops counting as unread
    db.transaction(() => {
      db.prepare("UPDATE friendships SET status = 'accepted', updated_at = ? WHERE id = ?").run(at, friendship.id);
      forgetRefusal(db, me.id, friendship.requester_id);
      markAnsweredRead(db, me.id, ['friend_request'], 'friendshipId', friendship.id, at);
    })();

    const requester = db.prepare('SELECT * FROM users WHERE id = ?').get(friendship.requester_id) as UserRow | undefined;
    const live = requester && requester.deleted_at === null ? requester : undefined;
    if (live) tellFriendAccepted(db, now, live, me.row, { friendshipId: friendship.id }, acceptedCopy);

    // the accepter's side of the same news: the app's toast offers the çelınc
    const invitable = live
      ? invitableFor(db, me.id, live.id, now).map((c) => ({ id: c.id, title: c.title, endsAt: c.ends_at }))
      : [];
    const friend: PublicUser | null = requester ? toPublicUser(requester) : null;
    return { status: 'accepted' as const, friendshipId: friendship.id, user: friend, invitable };
  });

  app.post<{ Params: { id: string } }>('/friends/:id/decline', auth, async (request) => {
    const me = requireUser(request);
    const friendship = loadPendingForAddressee(db, request.params.id, me.id);
    // Deleted rather than kept as 'declined': the schema has no such status and the
    // requester should be able to try again later. By asking: the no is kept, so
    // the invite code a new account came with does not turn it into a yes.
    const now = app.now();
    db.transaction(() => {
      db.prepare('DELETE FROM friendships WHERE id = ?').run(friendship.id);
      recordRefusal(db, me.id, friendship.requester_id, now);
      markAnsweredRead(db, me.id, ['friend_request'], 'friendshipId', friendship.id, nowIso(now));
    })();
    return { status: 'declined' as const, friendshipId: friendship.id };
  });

  app.delete<{ Params: { userId: string } }>('/friends/:userId', auth, async (request) => {
    const me = requireUser(request);
    const { only } = parseQuery(FriendDeleteQuerySchema, request.query ?? {});
    const existing = friendshipBetween(db, me.id, request.params.userId);

    // My own unanswered request: a request sent to the wrong "mehmet" used to sit
    // under "Gönderilen istekler" for ever. It goes together with the addressee's
    // unread notification, so nobody taps a request that is no longer there. One
    // they already read stays in their inbox as history. An incoming request is
    // not mine to delete here: the addressee answers it with /decline.
    if (existing?.status === 'pending' && existing.requester_id === me.id) {
      db.transaction(() => {
        db.prepare('DELETE FROM friendships WHERE id = ?').run(existing.id);
        db.prepare(
          `DELETE FROM notifications
            WHERE user_id = ? AND type = 'friend_request' AND read_at IS NULL
              AND json_extract(data, '$.friendshipId') = ?`,
        ).run(existing.addressee_id, existing.id);
      })();
      return { status: 'withdrawn' as const, userId: request.params.userId };
    }

    // "Geri çek" (`?only=request`) on a request that was accepted while the confirm
    // was open: the plain path below would end the new friendship without a word.
    if (only === 'request') {
      if (existing?.status === 'accepted') throw conflict('already_friends', 'İsteğini kabul etmiş, artık kankasınız.');
      throw notFound('friendship_not_found', 'Geri çekilecek bir istek yok.');
    }

    if (!existing || existing.status !== 'accepted') {
      throw notFound('friendship_not_found', 'Böyle bir kanka bağın yok.');
    }
    // the other one keeps my invite code in the link they came by: it only asks now
    db.transaction(() => {
      db.prepare('DELETE FROM friendships WHERE id = ?').run(existing.id);
      recordRefusal(db, me.id, request.params.userId, app.now());
    })();
    return { status: 'removed' as const, userId: request.params.userId };
  });
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Resolves the target of a friend request by username or invite code. */
function resolveTarget(db: Database, body: { username?: string; inviteCode?: string }): UserRow | undefined {
  if (body.username !== undefined) {
    return db.prepare('SELECT * FROM users WHERE username = ? AND deleted_at IS NULL').get(body.username) as
      | UserRow
      | undefined;
  }
  if (body.inviteCode !== undefined) {
    return db
      .prepare('SELECT * FROM users WHERE upper(invite_code) = ? AND deleted_at IS NULL')
      .get(body.inviteCode.trim().toUpperCase()) as UserRow | undefined;
  }
  return undefined;
}

/** The pending request `friendshipId`, which only its addressee may answer. */
function loadPendingForAddressee(db: Database, friendshipId: string, meId: string): FriendshipRow {
  const row = db.prepare('SELECT * FROM friendships WHERE id = ?').get(friendshipId) as FriendshipRow | undefined;
  if (!row) throw notFound('friendship_not_found', 'Böyle bir kanka isteği yok.');
  if (row.addressee_id !== meId) throw forbidden('forbidden', 'Bu isteği sen cevaplayamazsın.');
  if (row.status !== 'pending') throw conflict('not_pending', 'Bu istek zaten cevaplanmış.');
  return row;
}
