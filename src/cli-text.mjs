// A question about photos to claude or codex, on the subscription they are signed in to: no key and no tools. The program and
// its sign-in are checked before anything is sent, and a tool that starts anyway ends the run.
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { CLI_TIMEOUT_MS, CliError, REPORT_TIMEOUT_MS, checkFlags, ended, event, report, runJob } from './cli-exec.mjs';
import { EXT } from './files.mjs';

const NO_TOOLS = 'Use no tools, commands, scripts or file reads. Every photo is already attached to this message: look at them and answer at once.';

// ---- claude: one message in, a stream of events out ----
const CLAUDE_FLAGS = ['--tools', '--setting-sources', '--safe-mode', '--strict-mcp-config', '--mcp-config', '--permission-mode', '--json-schema'];
/** Its answer goes in through a tool of its own, and the prompt says to use none. */
const CLAUDE_ANSWER = 'The one exception: hand in the JSON object with StructuredOutput.';
async function claude(run, { bin, model, prompt, images, schema }) {
  await checkFlags(run, bin, ['--help'], CLAUDE_FLAGS);
  const { out, stderr, code } = await report(run, ['auth', 'status', '--json']);
  let who = null; try { who = JSON.parse(out); } catch { /* checked below */ }
  if (who?.loggedIn !== true || who.authMethod !== 'claude.ai' || !who.subscriptionType) throw new CliError('auth', `auth status, exit ${code}: loggedIn ${who?.loggedIn}, authMethod ${who?.authMethod} ${stderr}`);
  return run({
    args: ['-p', '--verbose', '--input-format', 'stream-json', '--output-format', 'stream-json',
      '--json-schema', JSON.stringify(schema.schema), '--system-prompt', `${NO_TOOLS} ${CLAUDE_ANSWER}`,
      '--tools', '', '--setting-sources', '', '--safe-mode', // the last two keep the user's own hooks, settings and CLAUDE.md files out
      '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}',
      '--no-session-persistence', '--disable-slash-commands', '--permission-mode', 'dontAsk', '--permission-prompts', 'none', '--model', model],
    async session(io) {
      let result, structured;
      io.onLine((line) => {
        const e = event(line), content = e.type === 'assistant' ? e.message?.content : null;
        for (const b of Array.isArray(content) ? content : []) {
          if (!/tool_use$/.test(b?.type)) continue;
          if (b.name !== 'StructuredOutput') throw new CliError('policy', `${b.type}: ${b.name}`); // that one is how it hands in its answer
          structured = b.input;
        }
        if (e.type === 'result') result = e;
      });
      const content = [...images.flatMap((p, i) => [{ type: 'text', text: `Image ${i + 1}:` }, { type: 'image', source: { type: 'base64', media_type: p.mimeType, data: p.data } }]), { type: 'text', text: prompt }];
      io.end(`${JSON.stringify({ type: 'user', message: { role: 'user', content } })}\n`);
      const end = await io.closed, answer = result?.structured_output ?? structured;
      if (end.code !== 0 || !result || result.is_error) throw ended(end, `${result?.subtype ?? 'no result'} ${result?.result ?? ''}`);
      return answer ? JSON.stringify(answer) : String(result.result ?? '');
    },
  });
}

// ---- codex: the photos as files, a stream of events out ----
const CODEX_FLAGS = ['--ephemeral', '--ignore-user-config', '--ignore-rules', '--disable', '--sandbox', '--output-schema'];
const TOOLS_OFF = ['shell_tool', 'unified_exec', 'apps', 'browser_use', 'computer_use', 'image_generation', 'multi_agent'].flatMap((f) => ['--disable', f]); // the sandbox alone still lets it run commands

/** Left on a sign-in token when a job has used all of its time: room for the clock, for ending the program and for a slow start. */
const TOKEN_MARGIN_MS = 5 * 60_000;
/** When a sign-in token runs out, in ms, or null when it is not a token that says so. */
function expiry(token) {
  const [, claims] = /^[\w-]+\.([\w-]+)\.[\w-]+$/.exec(typeof token === 'string' ? token : '') ?? [];
  let payload = null; try { payload = JSON.parse(Buffer.from(claims, 'base64url').toString('utf8')); } catch { /* checked below */ }
  const end = typeof payload?.exp === 'number' ? payload.exp * 1000 : NaN;
  return Number.isFinite(end) ? end : null;
}
/**
 * A private home folder for one codex job, holding the ChatGPT sign-in and nothing else. codex reads AGENTS.md from its home folder
 * whatever its switches say, so it never gets the real one. The sign-in is judged and copied from one and the same read: what
 * happens to the original afterwards changes nothing. lastsMs: how long the job may take at most. Returns the folder.
 */
export function snapshotCodexHome(env, jobDir, lastsMs) {
  const file = path.join(env.CODEX_HOME || path.join(env.HOME || homedir(), '.codex'), 'auth.json'), no = (why) => new CliError('auth', `${file}: ${why}`);
  const sound = (st) => { if (!st.isFile()) throw no('not a regular file'); if (process.getuid && st.uid !== process.getuid()) throw no('belongs to somebody else'); if (process.getuid && (st.mode & 0o077) !== 0) throw no('others can read it; run chmod 600 on it'); };
  let bytes, fd;
  try {
    const seen = lstatSync(file); sound(seen); // of the link itself, never of what it points to
    fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    const open = fstatSync(fd); sound(open); if (open.ino !== seen.ino || open.dev !== seen.dev) throw no('replaced while it was read');
    bytes = readFileSync(fd);
  } catch (e) { throw e instanceof CliError ? e : no(e.code ?? 'cannot be read'); } finally { if (fd !== undefined) closeSync(fd); }
  let auth = null; try { auth = JSON.parse(bytes.toString('utf8')); } catch { /* checked below */ }
  if (auth?.auth_mode !== 'chatgpt' || auth.OPENAI_API_KEY) throw no('not a ChatGPT sign-in');
  // A token that ends during the job would be renewed inside the copy, and the original, which can be renewed only once, would stop working.
  const end = expiry(auth.tokens?.access_token); if (end === null) throw no('the sign-in does not say how long it lasts; run codex login');
  if (end <= Date.now() + lastsMs + TOKEN_MARGIN_MS) throw no('the sign-in runs out too soon for this job; use codex once, or run codex login');
  const home = path.join(jobDir, 'codex-home'); mkdirSync(home, { mode: 0o700 }); writeFileSync(path.join(home, 'auth.json'), bytes, { mode: 0o600 });
  return home;
}
async function codex(start, { bin, env, jobDir, timeoutMs, model, prompt, images, schema }) {
  const set = { CODEX_HOME: snapshotCodexHome(env, jobDir, timeoutMs + 2 * REPORT_TIMEOUT_MS) }, run = (o) => start({ set, ...o }); // the same copy for every step below
  await checkFlags(run, bin, ['exec', '--help'], CODEX_FLAGS);
  const who = await report(run, ['login', 'status']);
  if (who.code !== 0 || !/Logged in using ChatGPT/i.test(`${who.out}\n${who.stderr}`)) throw new CliError('auth', `login status, exit ${who.code}: ${who.out} ${who.stderr}`);
  const shape = path.join(jobDir, 'schema.json'), files = images.map((p, i) => path.join(jobDir, `image-${i + 1}.${EXT[p.mimeType]}`));
  writeFileSync(shape, JSON.stringify(schema.schema), { mode: 0o600 }); files.forEach((f, i) => writeFileSync(f, Buffer.from(images[i].data, 'base64'), { mode: 0o600 }));
  return run({
    args: ['exec', '--ephemeral', '--skip-git-repo-check', '--ignore-user-config', '--ignore-rules', ...TOOLS_OFF, '--sandbox', 'read-only', '-c', 'web_search="disabled"', '-c', 'mcp_servers={}',
      '-c', 'project_doc_max_bytes=0', // no AGENTS.md from the folders above the job either
      '-C', jobDir, '-m', model, '--json', '--output-schema', shape, ...files.flatMap((f) => ['-i', f]), '-'],
    async session(io) {
      let answer = '', said = '', completed = false, failed = false;
      io.onLine((line) => {
        const { type, item, error, message } = event(line);
        if (type === 'turn.completed') completed = true; else if (type === 'turn.failed') failed = true;
        // An "error" event alone can be a retry that works out. Whether the turn did is up to the two above.
        if (type === 'error' || type === 'turn.failed') said = String(error?.message ?? message ?? said);
        // An "error" item is only a notice, such as a slower connection being used. Everything else that is not text is a tool.
        else if (item?.type === 'error') said = String(item.message ?? said);
        else if (item && !['agent_message', 'reasoning'].includes(item.type)) throw new CliError('policy', `${type}: ${item.type}`);
        else if (type === 'item.completed' && item?.type === 'agent_message') answer = String(item.text ?? '');
      });
      io.end(`${NO_TOOLS}\n\n${prompt}`);
      const end = await io.closed; if (end.code !== 0 || failed || !completed) throw ended(end, said); // a message from a turn that did not finish is not the answer
      return answer;
    },
  });
}

const CLIS = { claude, codex };
/** Resolves to the text of the answer and fails with a CliError. */
export const askCli = ({ source: { provider, bin }, dataDir, env = process.env, timeoutMs = CLI_TIMEOUT_MS, signal, ...question }) =>
  runJob({ dataDir, signal }, (jobDir, run) => CLIS[provider]((o) => run({ bin, env, timeoutMs, ...o }), { bin, env, jobDir, timeoutMs, ...question }));
