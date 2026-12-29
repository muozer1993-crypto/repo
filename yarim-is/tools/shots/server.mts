// A KOYDUM server whose clock can be moved, for seeding a story over several days and
// for screenshots at a chosen time of day. Run from <checkout>/apps/server:
//   KOYDUM_SERVER_SRC=<checkout>/apps/server/src PORT=4996 HOST=127.0.0.1 DATA_DIR=<dir> npx tsx server.mts
const src = process.env.KOYDUM_SERVER_SRC;
if (!src) throw new Error('KOYDUM_SERVER_SRC is not set');
const { buildApp } = await import(`${src}/app.ts`);
const { loadConfig } = await import(`${src}/config.ts`);
const { openDb } = await import(`${src}/db/index.ts`);

let offset = 0;
const now = (): Date => new Date(Date.now() + offset);
const config = loadConfig();
const db = openDb(config.dbPath);
const { app } = await buildApp({ config, db, now });
app.post('/__clock', async (request: { body: unknown }) => {
  const at = Date.parse(String((request.body as { at?: string } | null)?.at));
  if (Number.isNaN(at)) return { ok: false };
  offset = at - Date.now();
  return { ok: true, now: now().toISOString() };
});
await app.listen({ port: config.port, host: config.host });
console.log(`shots server on ${config.host}:${config.port}`);
const stop = (): void => {
  void app.close().finally(() => process.exit(0));
};
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
