/**
 * API errors.
 *
 * Every failure the client can see is rendered as `{ error: { code, message, issues? } }`
 * with a Turkish `message` and a stable English `code` the app switches on.
 */
import type { FastifyReply, FastifyRequest } from 'fastify';
import { isDiskFull, warnDiskFull } from './services/disk.js';

export class HttpError extends Error {
  readonly code: string;
  readonly status: number;
  readonly issues?: unknown;

  constructor(status: number, code: string, message: string, issues?: unknown) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    if (issues !== undefined) this.issues = issues;
  }
}

export function isHttpError(err: unknown): err is HttpError {
  return err instanceof HttpError || (err instanceof Error && err.name === 'HttpError' && 'code' in err && 'status' in err);
}

/**
 * Error factories. They RETURN the error, so call sites read `throw badRequest(...)`.
 * The message is Turkish and user facing; the code is the machine contract.
 */
export const badRequest = (code = 'bad_request', message = 'İstek geçersiz.', issues?: unknown): HttpError =>
  new HttpError(400, code, message, issues);

export const unauthorized = (code = 'unauthorized', message = 'Giriş yapman gerekiyor.'): HttpError =>
  new HttpError(401, code, message);

export const forbidden = (code = 'forbidden', message = 'Bunu yapma yetkin yok.'): HttpError => new HttpError(403, code, message);

export const notFound = (code = 'not_found', message = 'Bulunamadı.'): HttpError => new HttpError(404, code, message);

export const conflict = (code = 'conflict', message = 'Bu işlem zaten yapılmış.'): HttpError => new HttpError(409, code, message);

export const tooMany = (code = 'too_many_requests', message = 'Çok hızlısın, biraz bekle.'): HttpError =>
  new HttpError(429, code, message);

// ---------------------------------------------------------------------------
// zod
// ---------------------------------------------------------------------------

interface ZodLikeError extends Error {
  issues: unknown[];
}

/** Duck typed so a second zod copy in the tree cannot break `instanceof`. */
export function isZodError(err: unknown): err is ZodLikeError {
  return err instanceof Error && err.name === 'ZodError' && Array.isArray((err as { issues?: unknown }).issues);
}

/**
 * Parses a request body with a zod schema, letting the ZodError bubble up to the
 * error handler (which renders 400 `validation` with the issue list).
 *
 * Structurally typed on `parse` so both call styles work:
 *   `parseBody(RegisterBodySchema, request.body)`            // inferred
 *   `parseBody<RegisterBody>(RegisterBodySchema, request.body)` // explicit
 */
export function parseBody<T>(schema: { parse: (value: unknown) => T }, value: unknown): T {
  return schema.parse(value);
}

/** Same as `parseBody` for query strings (kept separate for readable call sites). */
export function parseQuery<T>(schema: { parse: (value: unknown) => T }, value: unknown): T {
  return schema.parse(value);
}

// ---------------------------------------------------------------------------
// Fastify error handler
// ---------------------------------------------------------------------------

export interface ErrorBody {
  error: { code: string; message: string; issues?: unknown };
}

const FASTIFY_MESSAGES: Record<string, { status: number; code: string; message: string }> = {
  // Unreachable through our own JSON parser (it turns an empty payload into `{}`),
  // kept for any other content type Fastify parses itself.
  FST_ERR_CTP_EMPTY_JSON_BODY: { status: 400, code: 'empty_body', message: 'İstek gövdesi boş.' },
  FST_ERR_CTP_INVALID_JSON: { status: 400, code: 'invalid_json', message: 'Geçersiz JSON gönderdin.' },
  FST_ERR_CTP_INVALID_MEDIA_TYPE: { status: 415, code: 'invalid_media_type', message: 'Bu içerik tipi desteklenmiyor.' },
  FST_ERR_CTP_BODY_TOO_LARGE: { status: 413, code: 'body_too_large', message: 'Gönderdiğin veri çok büyük.' },
  FST_REQ_FILE_TOO_LARGE: { status: 413, code: 'file_too_large', message: 'Dosya çok büyük (en fazla 5 MB).' },
  FST_PARTS_LIMIT: { status: 400, code: 'too_many_parts', message: 'Çok fazla dosya gönderdin.' },
  FST_FILES_LIMIT: { status: 400, code: 'too_many_parts', message: 'Çok fazla dosya gönderdin.' },
  FST_FIELDS_LIMIT: { status: 400, code: 'too_many_parts', message: 'Fotoğrafın yanında çok fazla alan gönderdin.' },
  FST_INVALID_MULTIPART_CONTENT_TYPE: { status: 400, code: 'invalid_multipart', message: 'Dosya yüklemek için multipart form gerekli.' },
  // busboy/dicer give up on a truncated body with this one; a dropped mobile upload
  // is a client problem, not a server fault.
  ERR_STREAM_PREMATURE_CLOSE: { status: 400, code: 'invalid_multipart', message: 'Dosya yüklenemedi, bağlantı koptu. Tekrar dene.' },
};

/**
 * The same failures without a `code`: busboy throws plain Errors when the multipart
 * body ends mid-part, and those must not be logged as unhandled server errors.
 */
const MULTIPART_STREAM_MESSAGE = /multipart data|Premature close|Unexpected end of form/i;

/**
 * busboy cannot start on the request's Content-Type: no boundary in it (a client
 * that sets `multipart/form-data` by hand), or one longer than its search allows.
 * The same header would fail again, so it is not "the connection dropped".
 */
const MULTIPART_HEADER_MESSAGE = /Boundary not found|needle cannot/i;

/**
 * How many zod issues a 400 lists. The app only shows the message, and the first
 * few issues are all a person reading the reply needs; every bad item of a list
 * is an issue of its own, and a 64 KB body of them came back as megabytes of JSON.
 */
export const MAX_ISSUES = 20;

/** `app.setErrorHandler(errorHandler)` — the single renderer for every failure. */
export function errorHandler(error: Error, request: FastifyRequest, reply: FastifyReply): void {
  if (isZodError(error)) {
    const body: ErrorBody = {
      error: { code: 'validation', message: 'Gönderdiğin bilgiler geçersiz.', issues: error.issues.slice(0, MAX_ISSUES) },
    };
    void reply.code(400).send(body);
    return;
  }

  if (isHttpError(error)) {
    const body: ErrorBody = { error: { code: error.code, message: error.message } };
    if (error.issues !== undefined) body.error.issues = error.issues;
    void reply.code(error.status).send(body);
    return;
  }

  // Any write on a full disk: SQLite's "database or disk is full" (SQLITE_FULL), a
  // file's ENOSPC. As a 500 it told the friends nothing they could act on and
  // spent a try of every entry their phones had parked; the owner hears why once
  // an hour. Reads and logins write nothing that matters and keep working.
  if (isDiskFull(error)) {
    warnDiskFull(request.server, request.server.now().getTime());
    void reply.code(507).send({
      error: {
        code: 'disk_full',
        message: 'Sunucunun diski doldu, şimdilik hiçbir şey kaydedilemiyor. Sunucuyu açan kankana haber ver.',
      },
    } satisfies ErrorBody);
    return;
  }

  const fastifyCode = (error as { code?: string }).code;
  const known = fastifyCode ? FASTIFY_MESSAGES[fastifyCode] : undefined;
  if (known) {
    void reply.code(known.status).send({ error: { code: known.code, message: known.message } } satisfies ErrorBody);
    return;
  }

  if (typeof error.message === 'string' && MULTIPART_STREAM_MESSAGE.test(error.message)) {
    void reply.code(400).send({
      error: { code: 'invalid_multipart', message: 'Dosya yüklenemedi, bağlantı koptu. Tekrar dene.' },
    } satisfies ErrorBody);
    return;
  }

  if (typeof error.message === 'string' && MULTIPART_HEADER_MESSAGE.test(error.message)) {
    void reply.code(400).send({
      error: { code: 'invalid_multipart', message: 'Dosya yüklemek için multipart form gerekli.' },
    } satisfies ErrorBody);
    return;
  }

  // The client hung up before its body was in: node destroys the request with an
  // ECONNRESET "aborted" (abortIncoming), which @fastify/multipart hands on while
  // POST /uploads still waits for the photo's part. Nobody is left to read the
  // answer and nothing broke here. Keyed on the request itself, so a reset of
  // anything else the server talks to stays a 500.
  if (fastifyCode === 'ECONNRESET' && !request.raw.complete) {
    void reply.code(400).send({
      error: { code: 'invalid_multipart', message: 'Dosya yüklenemedi, bağlantı koptu. Tekrar dene.' },
    } satisfies ErrorBody);
    return;
  }

  const statusCode = (error as { statusCode?: number }).statusCode;
  if (typeof statusCode === 'number' && statusCode >= 400 && statusCode < 500) {
    // Headers the error carries stay, as Fastify's own handler keeps them: when a
    // range starts past the end of /koydum.apk, @fastify/send's 416 says the
    // file's real length in Content-Range ("bytes */<size>"), as RFC 9110 asks.
    const headers = (error as { headers?: Record<string, string> }).headers;
    if (headers) reply.headers(headers);
    void reply
      .code(statusCode)
      .send({ error: { code: fastifyCode ?? 'bad_request', message: 'İstek işlenemedi.' } } satisfies ErrorBody);
    return;
  }

  request.log.error({ err: error }, 'unhandled error');
  void reply
    .code(500)
    .send({ error: { code: 'internal', message: 'Sunucuda bir şeyler ters gitti. Birazdan tekrar dene.' } } satisfies ErrorBody);
}

/** `app.setNotFoundHandler(notFoundHandler)`. */
export function notFoundHandler(request: FastifyRequest, reply: FastifyReply): void {
  void reply.code(404).send({ error: { code: 'not_found', message: 'Böyle bir uç yok.' } } satisfies ErrorBody);
}
