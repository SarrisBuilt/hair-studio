import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.mjs';
import { createAuth } from './auth.mjs';
import { ConfigError, readConfig } from './config.mjs';
import { openDb } from './db.mjs';
import { createFiles } from './files.mjs';
import { NOT_CONFIGURED, createGemini, loadDotEnv } from './gemini.mjs';
import { createQueue } from './queue.mjs';
import { createHandlers } from './worker.mjs';

process.umask(0o077);
const stop = (message) => { console.error(message); process.exit(1); };

loadDotEnv(fileURLToPath(new URL('../.env', import.meta.url)));
let config, files, db;
try { config = readConfig(); } catch (e) { if (!(e instanceof ConfigError)) throw e; stop(`Hair Studio did not start.\n${e.message}`); }
const { host, port, models, monthlyBudgetUsd } = config;
try { files = createFiles(config.dataDir); db = openDb(path.join(files.root, 'hair.db')); } catch (e) { stop(`Hair Studio did not start.\nIt cannot write to its data folder ${config.dataDir} (${e.message}).`); }

const gemini = createGemini({ apiKey: config.apiKey, db, monthlyBudgetUsd });
const queue = createQueue({ db, handlers: createHandlers({ db, files, gemini, models }) });
const app = createApp({ db, files, queue, gemini, models, auth: createAuth({ password: config.password }), hosts: config.hosts, trustProxy: config.trustProxy });

// The port first: a second copy started by mistake stops here, before it touches the first one's jobs.
app.on('error', (e) => stop(`Hair Studio cannot listen on ${host}:${port}: ${e.code}`));
app.listen(port, host, () => {
  queue.open();
  console.log(`Hair Studio is running. Open ${[...config.hosts].map((h) => `http://${h}/`).join(' or ')}`);
  if (!gemini.configured) console.log(NOT_CONFIGURED);
});

let closing = false;
async function close() {
  if (closing) return; closing = true;
  app.close(); app.closeAllConnections();
  await queue.close(); // stops waiting for Gemini and writes down what was cut off
  db.close(); process.exit(0);
}
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, close);
