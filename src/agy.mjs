// agy, Google's Antigravity CLI, on the subscription it is signed in to: JSON-RPC over stdin and stdout (the Agent Client
// Protocol). Two kinds of job. "text" gets the photos inline and no tool at all. "image" may start the image subagent,
// which draws with Nano Banana from the photos in the job's own folder (policy.mjs has the rules).
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ORCHESTRATOR } from './ai-config.mjs';
import { CliError, checkFlags, classify, ended, event, plain, readRegular, report, runCli } from './cli-exec.mjs';
import { EXT, checkRender } from './files.mjs';
import { inside, mayRun, ranOutside } from './policy.mjs';

const HOOK = fileURLToPath(new URL('./gate-hook.mjs', import.meta.url));
const HELD_PER_JOB = 0.01;
/** The plans known to be a subscription. Anything else, also one that is only new, could be billed by use. */
const SUBSCRIPTION = /^(?:(?:ws-)?gemini-teams?-(?:standard|premium)-tier|(?:google-ai-|g1-)?(?:free|pro|ultra|individual|enterprise)(?:-tier)?|teams?-(?:standard|premium))$/i;

/** agy can be told in its settings to use an API key instead of its sign-in. Then, or when the settings cannot be read, it is not used at all. */
export function checkSettings(home) {
  const bytes = readRegular(path.join(home, '.gemini', 'antigravity-cli', 'settings.json'), 'settings.json'), no = (why) => new CliError('auth', `settings.json: ${why}`);
  if (!bytes) return; // none: it runs on its sign-in
  let settings = null; try { settings = JSON.parse(bytes.toString('utf8')); } catch { /* checked below */ }
  if (settings === null || typeof settings !== 'object' || Array.isArray(settings)) throw no('cannot be read as settings');
  if (settings.modelProvider) throw no('modelProvider is set, so it does not run on the subscription');
}

// ---- the gate ----
let gateWorks = false;
/** agy ignores a hook that fails to run, so the hook has to prove itself once before anything relies on it. */
export function checkGate() {
  if (gateWorks) return;
  const dir = path.join(path.dirname(HOOK), 'no-such-job');
  const ask = (kind, name, args) => JSON.parse(execFileSync(process.execPath, [HOOK, kind, dir], { input: JSON.stringify({ toolCall: { name, args } }), encoding: 'utf8', timeout: 10_000, env: {} })).decision;
  const draw = ['invoke_subagent', { TypeName: 'image-generator' }];
  let said; try { said = [ask('text', 'run_command', { CommandLine: 'id' }), ask('text', ...draw), ask('image', 'run_command', { CommandLine: 'id' }), ask('image', 'read_file', { Path: '/etc/passwd' }), ask('image', ...draw)].join(); } catch (e) { throw new CliError('gate', `the tool gate does not run: ${plain(e.code ?? e.name)}, exit ${e.status ?? 'unknown'}`); }
  if (said !== 'deny,deny,deny,deny,ask') throw new CliError('gate', `the tool gate answered ${said.split(',').map(plain).join()}`);
  gateWorks = true;
}
const quote = (s) => `'${s.replaceAll("'", `'\\''`)}'`;
function installGate(jobDir, kind) {
  checkGate();
  const dir = path.join(jobDir, '.agents'); mkdirSync(dir, { mode: 0o700 });
  const command = [process.execPath, HOOK, kind, jobDir].map(quote).join(' ');
  writeFileSync(path.join(dir, 'hooks.json'), JSON.stringify({ 'hair-studio-gate': { PreToolUse: [{ matcher: '.*', hooks: [{ type: 'command', command, timeout: 15 }] }] } }), { mode: 0o600 });
}

// ---- pictures ----
/** The outer message: one hand-off to the image subagent, with everything it needs written out. */
const handOff = ({ paths, aspectRatio, prompt }) => `Call the invoke_subagent tool exactly once, with TypeName "image-generator" and the full text between BRIEF START and BRIEF END as its Prompt, word for word. Use no other tool yourself. Wait for its answer. Then reply with only the absolute path of the picture it made.

BRIEF START
Make one edited photo with the generate_image tool.
ImagePaths, in this order: ${JSON.stringify(paths)}
AspectRatio: "${aspectRatio}"
ImageName: "hair"
The text below calls these files, in the same order, ${paths.map((p, i) => `Image ${i + 1} (${path.basename(p)})`).join(', ')}.
Look only at those files. Do not run commands, search the web or open anything else. Generate once. Generate a second time only if the face is no longer the same person or the requested cut is plainly missing. Reply with the absolute path of the best picture.

${prompt}
BRIEF END`;

const IMAGE_PATH = /\/[^\s"'`<>()[\]]+\.(?:jpe?g|png|webp)/gi;
/** The picture this session made: a path it named, else the newest one in its own folder. Never one of the photos we gave it. */
export function findImage(texts, { sessionId, jobDir, brainDir, given }) {
  const own = path.join(brainDir, sessionId), known = new Set(given.map((f) => path.resolve(f)));
  const ok = (p) => {
    if (known.has(path.resolve(p)) || !(inside(own, p) || inside(jobDir, p)) || !existsSync(p)) return false;
    return !given.some((f) => existsSync(f) && realpathSync(f) === realpathSync(p)) && statSync(p).isFile();
  };
  for (const text of texts) for (const p of (text.match(IMAGE_PATH) ?? []).reverse()) if (ok(p)) return p;
  let newest = null;
  try {
    for (const f of readdirSync(own)) {
      const p = path.join(own, f);
      if (/\.(jpe?g|png|webp)$/i.test(f) && ok(p) && (!newest || statSync(p).mtimeMs > statSync(newest).mtimeMs)) newest = p;
    }
  } catch { /* it made no folder */ }
  return newest;
}

/** source: an agy source from readAi. One of these per server: it counts the jobs of both layers against the one subscription. */
export function createAgy({ source: { bin, quotaReserve, requireTier }, dataDir, env = process.env, timeoutMs }) {
  const run = (o) => runCli({ dataDir, bin, env, timeoutMs, ...o }), home = env.HOME || homedir();
  const brainDir = path.join(home, '.gemini', 'antigravity-cli', 'brain');

  /** What is left of the subscription: [{ window, remaining, resets }]. Anything unreadable counts as unknown, never as enough. */
  async function quota(signal) {
    checkSettings(home);
    const said = await report(run, ['usage', '--json'], { signal }).then((r) => { if (r.code !== 0) throw ended(r, r.out); return r.out; })
      .catch((e) => { throw ['stopped', 'auth', 'not_found'].includes(e.code) ? e : new CliError('quota_unknown', `${e.code}: ${e.detail}`); });
    let left; try { left = JSON.parse(said).command.data.groups.find((g) => g.name === 'Gemini Models').buckets.map((b) => ({ window: b.window, remaining: b.remaining_fraction, resets: b.reset_time ?? null })); } catch { /* checked below */ }
    if (!left?.length || !left.every((b) => Number.isFinite(b.remaining) && b.remaining >= 0 && b.remaining <= 1)) throw new CliError('quota_unknown', 'usage --json shows no limits for Gemini Models');
    return left;
  }
  /** Everything that can be checked without a session. Resolves to what is left. */
  async function ready(signal) {
    checkSettings(home); await checkFlags(run, bin, ['acp', '--help'], ['--include-default-customizations'], { signal, onStderr: true });
    return quota(signal);
  }
  let queue = Promise.resolve(), inFlight = 0;
  /**
   * Lets one job in at a time, each on a fresh reading. A job still running may not show in that reading yet, so it holds back a share.
   * The reading also shows that there is a subscription at all, so it is taken even when the reserve is 0 and nothing is held back.
   */
  function admit(signal) {
    const turn = queue.then(async () => {
      const left = Math.min(...(await ready(signal)).map((b) => b.remaining));
      if (quotaReserve && left - inFlight * HELD_PER_JOB <= quotaReserve) throw new CliError('quota', `${left} left with ${inFlight} running`);
      inFlight++; return () => { inFlight--; };
    });
    queue = turn.catch(() => {});
    return turn;
  }

  /** A new session, once agy has said that it is on a subscription: { call, sessionId, messages, models }. Nothing is asked here yet. */
  async function open(io, { kind, jobDir }) {
    const waiting = new Map(), messages = [], policy = { kind, jobDir }; let nextId = 0, sessionId = '';
    const send = (m) => io.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
    const call = (method, params) => new Promise((resolve, reject) => { const id = ++nextId; waiting.set(id, { resolve, reject }); send({ id, method, params }); });
    io.onLine((line) => {
      const m = event(line), u = m.params?.update;
      if (m.method === 'session/request_permission') {
        // Only an answer that was offered counts, and "yes" only for this one time. Without a fitting one the question is called off, which is a no too.
        const offered = Array.isArray(m.params?.options) ? m.params.options.filter((o) => typeof o?.optionId === 'string') : [], named = (kinds, id) => kinds.map((k) => offered.find((o) => o.kind === k)).find(Boolean) ?? offered.find((o) => o.kind === undefined && o.optionId === id);
        const pick = mayRun(m.params?.toolCall, policy) ? named(['allow_once'], 'allow') : named(['reject_once', 'reject_always'], 'deny');
        send({ id: m.id, result: { outcome: pick ? { outcome: 'selected', optionId: pick.optionId } : { outcome: 'cancelled' } } });
      } else if (m.method === 'session/update') {
        if (u?.sessionUpdate === 'agent_message_chunk' && u.content?.type === 'text') {
          const last = messages.at(-1); if (last && last.id === u.messageId) last.text += u.content.text; else messages.push({ id: u.messageId, text: String(u.content.text) });
        } else if (['tool_call', 'tool_call_update'].includes(u?.sessionUpdate) && ranOutside(u, policy, sessionId)) throw new CliError('policy', `${plain(u.status)}: ${plain(u.name ?? u.title)}`); // killed on the spot
      } else if (m.method && m.id !== undefined) send({ id: m.id, error: { code: -32601, message: 'Not supported' } });
      else if (waiting.has(m.id)) {
        const { resolve, reject } = waiting.get(m.id); waiting.delete(m.id);
        if (m.error) reject(new CliError(classify(`${m.error.message} ${JSON.stringify(m.error.data ?? '')}`), `answered with error ${Number(m.error.code)}`)); else resolve(m.result);
      }
    });
    await call('initialize', { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }, clientInfo: { name: 'hair-studio', title: 'Hair Studio', version: '1.2.0' } });
    const session = await call('session/new', { cwd: jobDir, mcpServers: [] });
    sessionId = String(session?.sessionId ?? '');
    if (!/^[\w-]+$/.test(sessionId)) throw new CliError('crashed', 'no session id');
    // The plan agy says it is on. None at all, or one not known to be a subscription, could be somebody's bill.
    const tier = String(session._meta?.antigravity?.tier?.id ?? '').trim();
    if (!SUBSCRIPTION.test(tier) || (requireTier && !tier.toLowerCase().includes(requireTier.toLowerCase()))) throw new CliError('tier', tier ? `signed in to plan ${plain(tier)}` : 'signed in without a plan');
    // agy also lists other makers' models. Those are billed by use, outside the subscription and outside the quota read above.
    // Orchestrator models start agents of their own, and those need tools. Either name can give one away.
    const listed = Array.isArray(session.models?.availableModels) ? session.models.availableModels : [];
    const models = listed.filter((m) => /^gemini-/i.test(m?.modelId) && !ORCHESTRATOR.test(m.modelId) && !ORCHESTRATOR.test(m.name));
    return { call, sessionId, messages, models };
  }
  /** One prompt in one session. Resolves to { sessionId, texts }, the newest message first. */
  async function talk(io, { kind, jobDir, model: asked, prompt }) {
    const { call, sessionId, messages, models } = await open(io, { kind, jobDir }), model = models.find((m) => m.name === asked || m.modelId === asked);
    if (!model) throw new CliError('model', 'not a Gemini model in the list');
    await call('session/set_model', { sessionId, modelId: model.modelId });
    const done = await call('session/prompt', { sessionId, prompt });
    const texts = messages.map((m) => m.text.trim()).filter(Boolean).reverse();
    if (done?.stopReason !== 'end_turn') throw new CliError(classify(texts.join(' ')), `stopped: ${plain(done?.stopReason)}`);
    return { sessionId, texts };
  }
  const start = ({ kind, prepare, session, ...o }) => run({
    ...o, prepare: (jobDir) => { prepare?.(jobDir); installGate(jobDir, kind); return ['acp', '--include-default-customizations=false']; },
    session: (io, jobDir) => Promise.race([session(io, jobDir), io.closed.then((end) => { throw ended(end); })]),
  });
  async function job({ signal, ...o }) {
    const release = await admit(signal);
    try { return await start({ signal, ...o }); } finally { release(); } // after run, and so after the last of its processes
  }

  return {
    quota,
    /** Only looks: every check that comes before a question, and no question. Resolves to the names of the models on offer. */
    async look(signal) {
      await ready(signal);
      const models = await start({ kind: 'text', signal, session: async (io, jobDir) => (await open(io, { kind: 'text', jobDir })).models });
      if (!models.length) throw new CliError('model', 'no Gemini model in the list');
      return [...new Set(models.map((m) => (typeof m.name === 'string' && m.name) || m.modelId))];
    },
    /** Resolves to the text of the answer. */
    ask: ({ model, prompt, images, signal }) => job({
      kind: 'text', signal,
      session: async (io, jobDir) => (await talk(io, { kind: 'text', jobDir, model, prompt: [...images.flatMap((p, i) => [{ type: 'text', text: `Image ${i + 1}:` }, { type: 'image', mimeType: p.mimeType, data: p.data }]), { type: 'text', text: prompt }] })).texts[0] ?? '',
    }),
    /** One picture from a prompt and the photos it talks about, in order: { bytes, mime, ext }. */
    draw({ model, prompt, images, aspectRatio, signal }) {
      const at = (jobDir) => images.map((p, i) => path.join(jobDir, `image-${i + 1}.${EXT[p.mimeType]}`));
      return job({
        kind: 'image', signal,
        prepare: (jobDir) => at(jobDir).forEach((file, i) => writeFileSync(file, Buffer.from(images[i].data, 'base64'), { mode: 0o600 })),
        async session(io, jobDir) {
          const given = at(jobDir), { sessionId, texts } = await talk(io, { kind: 'image', jobDir, model, prompt: [{ type: 'text', text: handOff({ paths: given, aspectRatio, prompt }) }] });
          const made = findImage(texts, { sessionId, jobDir, brainDir, given });
          if (!made) throw new CliError(classify(texts.join(' '), 'no_image'), `finished with ${texts.length} messages and no picture`);
          return checkRender(readFileSync(made)); // read now: the job folder goes when this returns
        },
      });
    },
  };
}
