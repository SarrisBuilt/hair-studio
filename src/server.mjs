import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAi } from './ai.mjs';
import { createApp } from './app.mjs';
import { createAuth } from './auth.mjs';
import { cleanDeadJobDirs } from './cli-exec.mjs';
import { ConfigError, readConfig } from './config.mjs';
import { openDb } from './db.mjs';
import { loadDotEnv } from './dotenv.mjs';
import { redact } from './errors.mjs';
import { createFiles } from './files.mjs';
import { createQueue } from './queue.mjs';
import { createHandlers } from './worker.mjs';

if (process.platform !== 'win32') process.umask(0o077); // on Windows, who may read a file is up to the folder it is in
const stop = (message) => { console.error(message); process.exit(1); };

loadDotEnv(fileURLToPath(new URL('../.env', import.meta.url)));
let config, files, db;
try { config = readConfig(); } catch (e) { if (!(e instanceof ConfigError)) throw e; stop(`Hair Studio did not start.\n${e.message}`); }
const { host, port, monthlyBudgetUsd } = config;
try { files = createFiles(config.dataDir); db = openDb(path.join(files.root, 'hair.db')); } catch (e) { stop(`Hair Studio did not start.\nIt cannot write to its data folder ${config.dataDir} (${e.message}).`); }

const log = (line) => console.error(redact(line, config.ai.secrets));
const ai = createAi({ config: config.ai, db, monthlyBudgetUsd, dataDir: files.root, log });
const queue = createQueue({ db, handlers: createHandlers({ db, files, ai }), log });
const app = createApp({ db, files, queue, ai, log, auth: createAuth({ password: config.password }), hosts: config.hosts, trustProxy: config.trustProxy });

// The port first: a second copy started by mistake stops here, before it touches the first one's jobs.
app.on('error', (e) => stop(`Hair Studio cannot listen on ${host}:${port}: ${e.code}`));
app.listen(port, host, () => {
  ai.warm(); // it also logs what cannot be used, and why
  cleanDeadJobDirs(files.root).catch((e) => log(`old job folders: ${e.message}`)); // it touches nothing of this server's, so new jobs need not wait
  queue.open();
  console.log(`Hair Studio is running. Open ${[...config.hosts].map((h) => `http://${h}/`).join(' or ')}`);
  for (const [name, { state, error, current }] of [['Pictures', ai.status.image], ['Analysis and notes', ai.status.text]]) console.log(`${name}: ${state !== 'ready' ? error : current ? `${current.provider}, ${current.model || current.quality} (${current.mode})` : 'nothing picked yet'}`);
});

let closing = false;
async function close() {
  if (closing) return; closing = true;
  app.close(); app.closeAllConnections();
  await queue.close(); // ends every running job and writes down what was cut off
  db.close(); process.exit(0);
}
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, close);
