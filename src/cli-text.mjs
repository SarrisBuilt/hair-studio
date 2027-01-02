// A question about photos to claude or codex, on the subscription they are signed in to: no key and no tools. The program and
// its sign-in are checked before anything is sent, and a tool that starts anyway ends the run.
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { LEVELS, capability, isName } from './ai-config.mjs';
import { CLI_TIMEOUT_MS, CliError, REPORT_TIMEOUT_MS, checkFlags, ended, event, homeOf, plain, readRegular, report, runJob } from './cli-exec.mjs';
import { EXT } from './files.mjs';

const NO_TOOLS = 'Use no tools, commands, scripts or file reads. Every photo is already attached to this message: look at them and answer at once.';

// ---- claude: one message in, a stream of events out ----
const CLAUDE_FLAGS = ['--tools', '--setting-sources', '--safe-mode', '--strict-mcp-config', '--mcp-config', '--permission-mode', '--permission-prompts', '--json-schema', '--no-session-persistence', '--disable-slash-commands', '--effort'];
/** Its answer goes in through a tool of its own, and the prompt says to use none. */
const CLAUDE_ANSWER = 'The one exception: hand in the JSON object with StructuredOutput.';
/** Is it a version that can be shut in, and signed in to a subscription? Returns how to run it from there. */
async function claudeReady(run, { bin }) {
  await checkFlags(run, bin, ['--help'], CLAUDE_FLAGS);
  const { out, code } = await report(run, ['auth', 'status', '--json']);
  let who = null; try { who = JSON.parse(out); } catch { /* checked below */ }
  if (code !== 0 || who?.loggedIn !== true || who.authMethod !== 'claude.ai' || typeof who.subscriptionType !== 'string' || !who.subscriptionType) throw new CliError('auth', `auth status, exit ${code}: loggedIn ${who?.loggedIn === true}, authMethod ${plain(who?.authMethod)}`);
  return run;
}
async function claude(run, { model, effort, prompt, images, schema }) {
  return run({
    args: ['-p', '--verbose', '--input-format', 'stream-json', '--output-format', 'stream-json',
      '--json-schema', JSON.stringify(schema.schema), '--system-prompt', `${NO_TOOLS} ${CLAUDE_ANSWER}`,
      '--tools', '', '--setting-sources', '', '--safe-mode', // the last two keep the user's own hooks, settings and CLAUDE.md files out
      '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}',
      '--no-session-persistence', '--disable-slash-commands', '--permission-mode', 'dontAsk', '--permission-prompts', 'none', '--model', model, ...(effort ? ['--effort', effort] : [])],
    async session(io) {
      let result, structured;
      io.onLine((line) => {
        const e = event(line), content = e.type === 'assistant' ? e.message?.content : null;
        for (const b of Array.isArray(content) ? content : []) {
          if (!/tool_use$/.test(b?.type)) continue;
          if (b.name !== 'StructuredOutput') throw new CliError('policy', `${plain(b.type)}: ${plain(b.name)}`); // that one is how it hands in its answer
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
const CODEX_FLAGS = ['--ephemeral', '--ignore-user-config', '--ignore-rules', '--disable', '--sandbox', '--output-schema', '--skip-git-repo-check', '--json'];
const TOOLS_OFF = ['shell_tool', 'unified_exec', 'apps', 'browser_use', 'computer_use', 'image_generation', 'multi_agent'].flatMap((f) => ['--disable', f]); // the sandbox alone still lets it run commands

/** Left on a sign-in token when a job has used all of its time: room for the clock, for ending the program and for a slow start. */
const TOKEN_MARGIN_MS = 5 * 60_000;
const isObject = (o) => typeof o === 'object' && o !== null && !Array.isArray(o);
const codexHome = (env) => env.CODEX_HOME || path.join(homeOf(env), '.codex');
/** When a sign-in token runs out, in ms, or null when it is not a well-formed token that says so. */
function expiry(token) {
  try {
    // Node skips what is not base64url, so only a part that comes out the same again counts.
    const parts = token.split('.'), bytes = parts.map((p) => Buffer.from(p, 'base64url'));
    if (parts.length !== 3 || parts.some((p, i) => !p || bytes[i].toString('base64url') !== p)) return null;
    const [header, payload] = bytes.slice(0, 2).map((b) => JSON.parse(b.toString('utf8')));
    return isObject(header) && isObject(payload) && typeof payload.exp === 'number' && Number.isFinite(payload.exp * 1000) ? payload.exp * 1000 : null;
  } catch { return null; }
}
/**
 * A private home folder for one codex job, holding the ChatGPT sign-in and nothing else. codex reads AGENTS.md from its home folder
 * whatever its switches say, so it never gets the real one. The sign-in is judged and copied from one and the same read: what
 * happens to the original afterwards changes nothing. lastsMs: how long the job may take at most. Returns the folder.
 */
export function snapshotCodexHome(env, jobDir, lastsMs) {
  const file = path.join(codexHome(env), 'auth.json'), no = (why) => new CliError('auth', `auth.json: ${why}`);
  // Windows has neither owners nor modes like these: there the user's own profile folder is what keeps others out.
  const bytes = readRegular(file, 'auth.json', (st) => { if (process.getuid && Number(st.uid) !== process.getuid()) throw no('belongs to somebody else'); if (process.getuid && (Number(st.mode) & 0o077) !== 0) throw no('others can read it; run chmod 600 on it'); });
  if (!bytes) throw no('there is none; run codex login');
  let auth = null; try { auth = JSON.parse(bytes.toString('utf8')); } catch { /* checked below */ }
  if (auth?.auth_mode !== 'chatgpt' || auth.OPENAI_API_KEY) throw no('not a ChatGPT sign-in');
  // A token that ends during the job would be renewed inside the copy, and the original, which can be renewed only once, would stop working.
  const end = expiry(auth.tokens?.access_token); if (end === null) throw no('the sign-in does not say how long it lasts; run codex login');
  if (end <= Date.now() + lastsMs + TOKEN_MARGIN_MS) throw no('the sign-in runs out too soon for this job; use codex once, or run codex login');
  const home = path.join(jobDir, 'codex-home'); mkdirSync(home, { mode: 0o700 }); writeFileSync(path.join(home, 'auth.json'), bytes, { mode: 0o600 });
  return home;
}
/**
 * The models codex itself last wrote down for the account, with the levels each one has. An empty list is an answer too: none of them is for
 * this app. null: there is no such list, or it is not in the expected shape.
 */
export function codexModels(env) {
  try {
    const { models } = JSON.parse(readRegular(path.join(codexHome(env), 'models_cache.json'), 'models_cache.json')), found = models
      .filter((m) => m.visibility === 'list' && typeof m.slug === 'string' && m.slug && isName(m.slug) && (m.input_modalities ?? ['image']).includes('image')) // it has to see the photos
      .map((m) => {
        const has = LEVELS.filter((x) => x !== 'default' && m.supported_reasoning_levels.some((l) => l.effort === x));
        return capability(m.slug, 'live', has.length ? { efforts: ['default', ...has], usual: has.includes(m.default_reasoning_level) ? m.default_reasoning_level : 'default' } : undefined);
      });
    return new Set(found.map((m) => m.id)).size === found.length ? found : null;
  } catch { return null; }
}
/** The same as claudeReady for codex, which from there on runs in a home of its own. */
async function codexReady(start, { bin, env, jobDir, timeoutMs }) {
  const set = { CODEX_HOME: snapshotCodexHome(env, jobDir, timeoutMs + 2 * REPORT_TIMEOUT_MS) }, run = (o) => start({ set, ...o }); // the same copy for every step below
  await checkFlags(run, bin, ['exec', '--help'], CODEX_FLAGS);
  const who = await report(run, ['login', 'status']);
  if (who.code !== 0 || !/Logged in using ChatGPT/i.test(`${who.out}\n${who.stderr}`)) throw new CliError('auth', `login status, exit ${who.code}: not signed in with ChatGPT`);
  return run;
}
async function codex(run, { jobDir, model, effort, prompt, images, schema }) {
  const shape = path.join(jobDir, 'schema.json'), files = images.map((p, i) => path.join(jobDir, `image-${i + 1}.${EXT[p.mimeType]}`));
  writeFileSync(shape, JSON.stringify(schema.schema), { mode: 0o600 }); files.forEach((f, i) => writeFileSync(f, Buffer.from(images[i].data, 'base64'), { mode: 0o600 }));
  return run({
    args: ['exec', '--ephemeral', '--skip-git-repo-check', '--ignore-user-config', '--ignore-rules', ...TOOLS_OFF, '--sandbox', 'read-only', '-c', 'web_search="disabled"', '-c', 'mcp_servers={}',
      '-c', 'project_doc_max_bytes=0', // no AGENTS.md from the folders above the job either
      ...(effort ? ['-c', `model_reasoning_effort="${effort}"`] : []),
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
        else if (item && !['agent_message', 'reasoning'].includes(item.type)) throw new CliError('policy', `${plain(type)}: ${plain(item.type)}`);
        else if (type === 'item.completed' && item?.type === 'agent_message') answer = String(item.text ?? '');
      });
      io.end(`${NO_TOOLS}\n\n${prompt}`);
      const end = await io.closed; if (end.code !== 0 || failed || !completed) throw ended(end, said); // a message from a turn that did not finish is not the answer
      return answer;
    },
  });
}

const CLIS = { claude: { ready: claudeReady, ask: claude }, codex: { ready: codexReady, ask: codex } };
/** Only looks: every check that comes before a question, and no question. Fails with a CliError. */
export const checkCli = ({ source: { provider, bin }, dataDir, env = process.env, timeoutMs = CLI_TIMEOUT_MS, signal }, next = () => {}) =>
  runJob({ dataDir, signal }, async (jobDir, start) => next(await CLIS[provider].ready((o) => start({ bin, env, timeoutMs, ...o }), { bin, env, jobDir, timeoutMs }), jobDir));
/** Resolves to the text of the answer and fails with a CliError. effort: a level this model has, or nothing. */
export const askCli = ({ model, effort, prompt, images, schema, ...o }) =>
  checkCli(o, (run, jobDir) => CLIS[o.source.provider].ask(run, { jobDir, model, effort, prompt, images, schema }));
