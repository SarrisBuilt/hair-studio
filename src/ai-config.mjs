// Who does the AI work, from .env. Two layers that know nothing of each other:
//   text   the photo analysis and the stylist card, on any of seven providers
//   image  the pictures themselves (Nano Banana), which only Google offers: by API key or through a signed-in agy
// Each layer has one or two sources, "api" and "subscription". A mistake here turns that layer off with a message; the rest of the app still works.

const HTTP = {
  gemini: { label: 'Google Gemini', detect: 'GEMINI_API_KEY', model: 'gemini-3.5-flash-lite', models: ['gemini-3.5-flash-lite', 'gemini-3.8-flash'] },
  openai: { label: 'OpenAI', detect: 'OPENAI_API_KEY', model: 'gpt-6-luna', models: ['gpt-6-luna', 'gpt-6.1-terra', 'gpt-6.2-sol'] },
  anthropic: { label: 'Anthropic', detect: 'ANTHROPIC_API_KEY', model: 'claude-sonnet-4-6', models: ['claude-sonnet-4-6', 'claude-sonnet-5-5', 'claude-opus-5-5'] },
  // No default model: only the person running the server knows what it serves.
  'openai-compatible': { label: 'OpenAI-compatible server', detect: 'AI_BASE_URL', model: '', models: [] },
};
/** Programs on this machine, signed in to a subscription. Used only when .env names them, never because they happen to be installed. */
const CLI = {
  agy: { label: 'Antigravity CLI', model: 'Gemini Neon (Medium)', models: ['Gemini Neon (Medium)', 'Gemini Neon (High)', 'Gemini Helium (High)', 'Gemini Helium (Medium)', 'Gemini Carbon (Medium)'] },
  claude: { label: 'Claude CLI', model: 'sonnet', models: ['sonnet', 'opus', 'haiku'] },
  codex: { label: 'Codex CLI', model: 'gpt-6-astra', models: ['gpt-6-astra', 'gpt-5.6-luna'] },
};
const ALIASES = { compatible: 'openai-compatible', local: 'openai-compatible', antigravity: 'agy', 'claude-cli': 'claude', 'codex-cli': 'codex' };
const KEY_SETTINGS = ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'AI_API_KEY'];
const OUTPUT_MODES = ['auto', 'json_schema', 'json_object', 'prompt'];
const MAX_MODELS = 20;
/** agy models that hand the work to several agents of their own, which means tools. */
export const ORCHESTRATOR = /orchestrator/i;

/** .env is read once, at the start, so a change to it needs one of these. */
export const RELOAD = 'restart Hair Studio (in Docker, recreate the container)';
const NO_IMAGE = `Add GEMINI_API_KEY to .env, or set IMAGE_PROVIDER=agy to use a signed-in Antigravity CLI, then ${RELOAD} to start rendering.`;
const NO_TEXT = `Add an API key such as GEMINI_API_KEY to .env, or set TEXT_PROVIDER to agy, claude or codex, then ${RELOAD} to use the analysis and the notes.`;

/** What is wrong in .env. Never repeats the bad value: it could be a key pasted into the wrong line. */
class Bad extends Error {}
const layer = (read) => { try { return read(); } catch (e) { if (!(e instanceof Bad)) throw e; return { state: 'invalid', error: e.message, mode: null, sources: {} }; } };
const disabled = (error) => ({ state: 'disabled', error, mode: null, sources: {} });

/** A program name to look up in PATH, or a full path. No shell ever sees it, and nothing that would mean something to one is accepted. */
const isBinary = (s) => s !== '' && !/[\s\p{Cc}"'`$&|;<>()[\]{}*?!~#%^\\]/u.test(s) && !s.startsWith('-') && (!s.includes('/') || s.startsWith('/'));
const list = (s) => s.split(',').map((x) => x.trim()).filter(Boolean);

/** The models on offer: `named` from .env, `known` from here. `where` is the setting to look at when one is no good. */
function offer(provider, named, known, where) {
  // To a program, a name that starts with a dash would be an option.
  if (named.some((m) => m.length > 120 || /\p{Cc}/u.test(m) || (Object.hasOwn(CLI, provider) && m.startsWith('-')))) throw new Bad(`${where} in .env must hold model names of 120 characters or less.`);
  if (provider === 'agy' && named.some((m) => ORCHESTRATOR.test(m))) throw new Bad(`${where} in .env cannot name an Orchestrator model. Those run several agents with tools.`);
  const models = [...new Set([...named, ...known])];
  if (models.length > MAX_MODELS) throw new Bad(`${where} in .env makes the list too long. The app can offer ${MAX_MODELS} models in all, its own included.`);
  return models;
}

/** { text, image, secrets }. A layer is { state: 'ready' | 'disabled' | 'invalid', error, mode, sources: { api?, subscription? } }; mode is the one used unless another is picked. */
export function readAi(env = process.env) {
  const val = (k) => (env[k] ?? '').trim(), flag = (k) => /^(1|true|yes|on)$/i.test(val(k));
  const mode = (value, where) => { const m = value.toLowerCase(); if (m && !['api', 'subscription'].includes(m)) throw new Bad(`${where} in .env must be api or subscription.`); return m; };
  const known = (value, names, where) => {
    const asked = value.toLowerCase(), name = Object.hasOwn(ALIASES, asked) ? ALIASES[asked] : asked;
    if (name && !names.includes(name)) throw new Bad(`${where} in .env is not a provider this app knows. Use one of: ${names.join(', ')}.`);
    return name;
  };
  /** The mode to start with. One that .env asks for by name but does not set up is a mistake, never a reason to use the other. */
  const ready = (sources, asked, standard, where) => {
    if (asked && !sources[asked]) throw new Bad(`${where}=${asked} in .env, but no ${asked === 'api' ? 'API provider' : 'subscription CLI'} is set up for it.`);
    return { state: 'ready', error: null, mode: asked || standard, sources };
  };

  function program(provider) {
    const setting = `${provider.toUpperCase()}_BIN`, bin = val(setting) || provider;
    if (!isBinary(bin)) throw new Bad(`${setting} in .env must be a program name or a full path, without spaces or special characters.`);
    const cli = { mode: 'subscription', provider, label: CLI[provider].label, billing: 'subscription', bin, baseUrl: '' };
    if (provider !== 'agy') return cli;
    const quotaReserve = Number(val('AGY_QUOTA_RESERVE') || 0.03), requireTier = val('AGY_REQUIRE_TIER');
    if (!(quotaReserve >= 0 && quotaReserve <= 0.95)) throw new Bad('AGY_QUOTA_RESERVE must be a share from 0 to 0.95, like 0.03. 0 holds nothing back.');
    if (requireTier.length > 120 || /\p{Cc}/u.test(requireTier)) throw new Bad('AGY_REQUIRE_TIER must be a plan name of 120 characters or less.');
    return { ...cli, quotaReserve, requireTier };
  }
  function http(provider) {
    const { label, detect } = HTTP[provider], raw = val(detect);
    if (!raw) throw new Bad(`The provider is set to ${provider}, but ${detect} is empty. Set it in .env.`);
    const api = { mode: 'api', provider, label, billing: 'api', apiKey: raw, baseUrl: '', outputMode: 'json_schema', costPerCallUsd: null };
    if (provider !== 'openai-compatible') return api;
    // On the raw text: a bare trailing ? or # leaves url.search and url.hash empty but stays in url.href.
    if (/[?#]/.test(raw)) throw new Bad('AI_BASE_URL must not contain a ? or # part.');
    const url = URL.canParse(raw) ? new URL(raw) : null;
    if (!url || !['http:', 'https:'].includes(url.protocol)) throw new Bad('AI_BASE_URL must be a full http:// or https:// address, such as http://127.0.0.1:11434/v1.');
    if (url.username || url.password) throw new Bad('AI_BASE_URL must not contain a username or password. Put the key in AI_API_KEY instead.');
    const outputMode = val('AI_OUTPUT_MODE').toLowerCase() || 'auto', cost = val('AI_COST_PER_CALL_USD'), costPerCallUsd = cost ? Number(cost) : null;
    if (!OUTPUT_MODES.includes(outputMode)) throw new Bad(`AI_OUTPUT_MODE in .env is not valid. Use one of: ${OUTPUT_MODES.join(', ')}.`);
    if (cost && !(Number.isFinite(costPerCallUsd) && costPerCallUsd >= 0)) throw new Bad('AI_COST_PER_CALL_USD must be an amount in dollars, like 0.02. Use 0 for a server that costs nothing.');
    return { ...api, apiKey: val('AI_API_KEY'), baseUrl: url.href.replace(/\/+$/, ''), outputMode, costPerCallUsd };
  }

  const imageProvider = () => known(val('IMAGE_PROVIDER'), ['gemini', 'agy'], 'IMAGE_PROVIDER');

  function readText() {
    const either = (k) => val(`TEXT_${k}`) || val(`AI_${k}`), said = (k) => `TEXT_${k} (or AI_${k})`;
    const asked = known(either('PROVIDER'), [...Object.keys(HTTP), ...Object.keys(CLI)], said('PROVIDER'));
    let cli = known(either('SUB_PROVIDER'), Object.keys(CLI), said('SUB_PROVIDER')), api = '';
    if (Object.hasOwn(CLI, asked)) {
      if (cli && cli !== asked) throw new Bad(`${said('PROVIDER')} and ${said('SUB_PROVIDER')} in .env name two different subscription CLIs. Keep one.`);
      cli = asked;
    } else if (asked) api = asked;
    else {
      const found = Object.keys(HTTP).filter((p) => val(HTTP[p].detect));
      // Guessing here could bill the wrong account.
      if (found.length > 1) throw new Bad(`More than one AI provider is set up (${found.join(', ')}). Set TEXT_PROVIDER in .env to pick the one for the analysis and the notes.`);
      api = found[0] ?? '';
      if (!api && !cli && (imageProvider() === 'agy' || flag('AGY_IMAGE_ENABLED'))) cli = 'agy'; // already opted in, for the pictures
    }
    if (!api && !cli) return disabled(NO_TEXT);
    const sources = {}, add = (source, table, model, extra, where) => {
      const models = offer(source.provider, [model || table.model, ...list(extra)].filter(Boolean), table.models, where);
      if (!model && !table.model) throw new Bad('AI_BASE_URL needs a model name. Set TEXT_MODEL in .env to a vision model your server offers.');
      sources[source.mode] = { ...source, model: models[0], models };
    };
    if (api) add(http(api), HTTP[api], either('MODEL'), either('MODELS'), 'TEXT_MODEL or TEXT_MODELS');
    // With both set up, TEXT_MODEL belongs to the API and the CLI has settings of its own.
    if (cli) add(program(cli), CLI[cli], either('SUB_MODEL') || (api ? '' : either('MODEL')), either('SUB_MODELS') || (api ? '' : either('MODELS')), 'TEXT_SUB_MODEL or TEXT_SUB_MODELS');
    return ready(sources, mode(either('MODE'), said('MODE')), api ? 'api' : 'subscription', said('MODE'));
  }

  function readImage() {
    const asked = imageProvider(), key = val('GEMINI_API_KEY'), both = flag('AGY_IMAGE_ENABLED'), sources = {};
    if (asked === 'gemini' && !key) throw new Bad('IMAGE_PROVIDER=gemini in .env needs GEMINI_API_KEY.');
    const add = (source, standard, pro, prefix) => {
      const standardModel = val(`${prefix}IMAGE_MODEL`) || standard, proModel = val(`${prefix}IMAGE_MODEL_PRO`) || pro;
      sources[source.mode] = { ...source, model: standardModel, standardModel, proModel, models: offer(source.provider, [standardModel, proModel, ...list(val(`${prefix}IMAGE_MODELS`))], [], `${prefix}IMAGE_MODEL, ${prefix}IMAGE_MODEL_PRO or ${prefix}IMAGE_MODELS`) };
    };
    if (key && (asked !== 'agy' || both)) add(http('gemini'), 'gemini-3.1-flash-image', 'gemini-3-pro-image', '');
    if (asked === 'agy' || both) add(program('agy'), 'Gemini Helium (Low)', 'Gemini Neon (Medium)', 'AGY_');
    if (!Object.keys(sources).length) return disabled(NO_IMAGE);
    return ready(sources, mode(val('IMAGE_MODE'), 'IMAGE_MODE'), asked === 'agy' || !sources.api ? 'subscription' : 'api', 'IMAGE_MODE');
  }

  // Every configured key, also those of providers not in use, so that none can end up in a message or the log.
  return { text: layer(readText), image: layer(readImage), secrets: KEY_SETTINGS.map(val).filter(Boolean) };
}
