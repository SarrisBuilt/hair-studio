// Which subscription CLIs can really be used right now: installed, able to be shut in, and signed in to a subscription. Every check
// that comes before a question is made, and no question is ever asked, so looking uses nothing up. Neither what comes out
// nor what goes to the log holds an account, an address, a path or a word the program wrote.
import { CliError, UNKNOWN_SHIM, plain } from './cli-exec.mjs';
import { checkCli, codexModels } from './cli-text.mjs';
import { redact } from './errors.mjs';

/** How long a look counts, and how long one may take. */
const FRESH_MS = 15_000, LIMIT_MS = 30_000;
const WHY = {
  auth: 'Not signed in to a subscription on the server.',
  tier: 'Signed in on the server, but not to a plan this app may use.',
  flags: 'The version on the server cannot be kept away from tools and personal settings. Update it.',
  not_found: 'Not installed on the server.',
  shim: 'Installed, but started by a .cmd file this app does not know. Set AGY_BIN, CLAUDE_BIN or CODEX_BIN in .env to the full path of its .exe file, or of its Node script.',
  model: 'Offers no model this app can use.',
  timeout: 'Did not answer in time.',
  quota_unknown: 'Could not read what is left of the subscription.',
  gate: 'The check that keeps its tools under control does not work.',
  jobs: 'Windows PowerShell on the server could not start it in a way that keeps it under control. The server log says why.',
  config: 'Its settings in .env are not valid.',
};

/** sources: { provider: a source from readAi that can be started }. agy: from createAgy, or null. */
export function createProbes({ sources, agy, dataDir, env, timeoutMs, secrets, log = () => {}, now = Date.now }) {
  const seen = new Map(), going = new Map();
  /** { connected, models, message, error, at }. error: what a job that needs the program fails with, for the server only. models: the names agy lists, or codex's own list as capabilities; null when there is none. */
  async function look(provider) {
    const signal = AbortSignal.timeout(LIMIT_MS), source = sources[provider];
    try {
      if (!source) throw new CliError('config');
      const models = provider === 'agy' ? await agy.look(signal) : await checkCli({ source, dataDir, env, timeoutMs, signal }).then(() => (provider === 'codex' ? codexModels(env) : null));
      return { connected: true, models, message: null, error: null, at: now() };
    } catch (e) {
      const code = e.code === 'stopped' ? 'timeout' : e.detail === UNKNOWN_SHIM ? 'shim' : e.code;
      // Only for these does the code alone not say what to do.
      log(redact(`${provider} cannot be used: ${plain(code ?? 'error')}${e instanceof CliError && ['tier', 'flags', 'gate', 'jobs'].includes(code) ? ` (${e.detail})` : ''}`, secrets));
      return { connected: false, models: null, message: Object.hasOwn(WHY, code ?? '') ? WHY[code] : 'Could not be checked. The server log says why.', error: code === 'timeout' ? new CliError('timeout') : e, at: now() };
    }
  }
  /** Looks again unless the last look is still fresh. Looks at the same moment are one. */
  function check(provider, { fresh = false } = {}) {
    const last = seen.get(provider);
    if (!going.has(provider)) {
      if (!fresh && last && !last.doubted && now() - last.at < FRESH_MS) return Promise.resolve(last);
      going.set(provider, look(provider).then((r) => { seen.set(provider, r); return r; }).finally(() => going.delete(provider)));
    }
    return going.get(provider);
  }
  return {
    check,
    /** What the last look saw, however long ago, or undefined. */
    last: (provider) => seen.get(provider),
    /** Before a job: one good look is enough, since the job makes the same checks again. After a bad one, look again. */
    async ready(provider) { const last = seen.get(provider); if (!last?.connected || last.doubted) await check(provider); },
    /** A job just failed over its sign-in or its version. */
    doubt(provider) { const last = seen.get(provider); if (last) seen.set(provider, { ...last, doubted: true }); },
  };
}
