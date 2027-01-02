// Who does the AI work, from .env. Two layers that know nothing of each other:
//   text   the photo analysis and the stylist card, on any of seven providers
//   image  the pictures themselves (Nano Banana), which only Google offers: by API key or through a signed-in agy
// Each layer lists its sources: API keys that .env sets up, and every subscription CLI the layer could use. A CLI is off until
// .env names it (optIn) or somebody switches it on in Settings (ai.mjs). A mistake here turns that layer off with a message; the
// rest of the app still works.

/** The levels one model really has, checked model by model. "default" sends none, so the provider decides. usual: the one used until another is picked. */
const levels = (list, usual = 'default') => ({ efforts: ['default', ...list.split(' ').filter(Boolean)], usual });
/** Every level there is on any provider, in order. TEXT_CUSTOM_EFFORTS picks from these. */
export const LEVELS = ['default', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
/** For a model that has no such setting, or whose name says it. */
const NONE = { efforts: [], usual: '' };
const TO_XHIGH = levels('low medium high xhigh'), TO_MAX = levels('low medium high xhigh max');
/** For a model that is only named in .env. Which levels it has is not known here, so none is made up: TEXT_CUSTOM_EFFORTS says it. Your own server is asked for the usual ones. */
const CUSTOM = { gemini: levels(''), openai: levels(''), 'openai-compatible': TO_XHIGH, anthropic: levels(''), claude: levels(''), codex: levels(''), agy: NONE };
/** detect: the setting that says there is one. models: the ones on offer without any setting, the first one is the default. */
const HTTP = {
  gemini: { label: 'Gemini API',detect: 'GEMINI_API_KEY', models: { 'gemini-3.5-flash-lite': levels('minimal low medium high'), 'gemini-3.8-flash': levels('low medium high') } },
  openai: { label: 'OpenAI API',detect: 'OPENAI_API_KEY', models: { 'gpt-6-luna': TO_XHIGH, 'gpt-6.1-terra': TO_XHIGH, 'gpt-6.2-sol': TO_XHIGH } },
  anthropic: { label: 'Anthropic API',detect: 'ANTHROPIC_API_KEY', models: { 'claude-sonnet-4-6': levels('low medium high max'), 'claude-haiku-4-5': NONE, 'claude-sonnet-5-5': TO_MAX, 'claude-opus-5-5': TO_MAX, 'claude-sonnet-5-6': TO_MAX, 'claude-opus-5-6': TO_MAX } },
  // No default model: only the person running the server knows what it serves.
  'openai-compatible': { label: 'OpenAI-compatible / local server',detect: 'AI_BASE_URL', models: {} },
};
/**
 * Programs on this machine, signed in to a subscription. What agy offers is asked of agy itself (probe.mjs), with the level in the name. What codex offers is in a list
 * it keeps itself (cli-text.mjs); the ones here are for when there is none.
 */
const CLI = {
  agy: { label: 'Antigravity CLI', models: { 'Gemini Neon (Medium)': NONE } },
  claude: { label: 'Claude CLI', models: { sonnet: { ...TO_MAX, usual: 'high' }, opus: { ...TO_MAX, usual: 'high' }, haiku: NONE } },
  codex: { label: 'Codex CLI', models: { 'gpt-6-astra': levels('low medium high xhigh max ultra', 'medium'), 'gpt-5.6-luna': { ...TO_MAX, usual: 'medium' } } },
};
/** Models that are known but not in the menu until .env names them: the Claude CLI also takes Anthropic's full names. */
const KNOWN = { claude: Object.fromEntries(Object.entries(HTTP.anthropic.models).map(([id, m]) => [id, m === NONE ? m : { ...m, usual: 'high' }])) };
/** Whose model a name is, as far as a name says. A setting that is meant for whichever CLI gets turned on goes only to the ones it can be for. */
const FAMILY = { agy: /^gemini/i, claude: /claude|^(?:opus|sonnet|haiku)\b/i, codex: /^(?:gpt|codex|o\d)/i };
const suits = (provider, model) => isName(model) && !ORCHESTRATOR.test(model) && (FAMILY[provider].test(model) || (provider !== 'agy' && !Object.values(FAMILY).some((f) => f.test(model))));
const TABLE = { ...HTTP, ...CLI };
export const TEXT_APIS = Object.keys(HTTP), TEXT_CLIS = Object.keys(CLI), labelOf = (provider) => TABLE[provider].label;
/** Google's picture models. Nothing else may be offered for the pictures: a text model would be paid for and draw nothing. */
const IMAGE_MODELS = ['gemini-3.1-flash-image', 'gemini-3-pro-image'], DRAWS = /(?:^|[-/])image(?:-|$)|nano-?banana/i;
const ALIASES = { compatible: 'openai-compatible', local: 'openai-compatible', antigravity: 'agy', 'claude-cli': 'claude', 'codex-cli': 'codex' };
/** How a provider is called in settings of its own, such as TEXT_CLAUDE_MODEL. */
const NAME = { gemini: 'GEMINI', openai: 'OPENAI', anthropic: 'ANTHROPIC', 'openai-compatible': 'COMPATIBLE', agy: 'AGY', claude: 'CLAUDE', codex: 'CODEX' };
const KEY_SETTINGS = ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'AI_API_KEY'];
const OUTPUT_MODES = ['auto', 'json_schema', 'json_object', 'prompt'];
export const MAX_MODELS = 50;
/** agy models that hand the work to several agents of their own, which means tools. */
export const ORCHESTRATOR = /orchestrator/i;
/** Levels at which a model thinks long enough to need more time and more room for its answer. */
export const isHeavy = (effort) => ['high', 'xhigh', 'max', 'ultra'].includes(effort);
/** The effort to put in a request, or undefined when the provider is to decide. */
export const sentEffort = (effort) => (effort && effort !== 'default' ? effort : undefined);

/** .env is read once, at the start, so a change to it needs one of these. */
export const RELOAD = 'restart Hair Studio (in Docker, recreate the container)';
const NO_IMAGE = `Turn on a signed-in Antigravity CLI in Settings, or add GEMINI_API_KEY to .env (or IMAGE_PROVIDER=agy for the CLI) and ${RELOAD} to start rendering.`;
const NO_TEXT = `Turn on a signed-in subscription in Settings, or add an API key such as GEMINI_API_KEY to .env (or set TEXT_PROVIDER to agy, claude or codex) and ${RELOAD} to use the analysis and the notes.`;

/** What is wrong in .env. Never repeats the bad value: it could be a key pasted into the wrong line. */
class Bad extends Error {}
const layer = (read) => { try { return read(); } catch (e) { if (!(e instanceof Bad)) throw e; return { state: 'invalid', error: e.message, start: null, sources: [] }; } };

/**
 * A program name to look up in PATH, or a full path: /opt/claude, C:\Program Files (x86)\Claude\claude.exe. No shell ever sees it, and nothing that would mean
 * something to one is accepted, except the spaces and brackets such folders have. Not a network folder, and not a way up to another one.
 */
export function isBinary(s) {
  const windows = /^[a-z]:[\\/]/i.test(s), full = windows || /^\/(?!\/)/.test(s);
  if (!s || s !== s.trim() || s.startsWith('-') || /[^\S ]|[\p{Cc}"'`$&|;<>[\]{}*?!~#%^]/u.test(s) || s.split(/[\\/]/).includes('..')) return false;
  return windows ? !s.includes(':', 2) : full ? !/[\\()]/.test(s) : !/[\\/:() ]/.test(s);
}
const list = (s) => s.split(',').map((x) => x.trim()).filter(Boolean);

/** What one model can do: { id, label, efforts, defaultEffort, source }. No efforts: it has no such setting, or its name says it. source: 'builtin', 'env', 'settings' or 'live'. */
export const capability = (id, source, { efforts, usual } = NONE) => ({ id, label: id, efforts, defaultEffort: usual, source });
/** To a program, a name that starts with a dash would be an option. */
export const isName = (m, forProgram = true) => m.length <= 120 && !/\p{Cc}/u.test(m) && !(forProgram && m.startsWith('-'));
/**
 * True for a model name that Settings may not add to this API. It comes from a request, so it is held to more than a name in .env: no spaces, and nothing
 * that could mean something in an address. Google's goes into the path of one and has to be a single plain part of it; the others take "maker/model" and "model:tag".
 */
export function badApiModelName(provider, m) {
  if (!TEXT_APIS.includes(provider) || typeof m !== 'string' || !m || !isName(m) || /[\s?#%]/.test(m) || m.includes('..')) return true;
  return provider === 'gemini' && (m === '.' || !/^[A-Za-z0-9._-]+$/.test(m));
}
/** An API for the text with the models added in Settings behind the others. One that the app or .env offers too stays theirs, and what no longer fits is left out. */
export function withAdded(source, ids) {
  const more = ids.filter((id) => !source.models.some((m) => m.id === id)).map((id) => capability(id, 'settings', source.custom));
  return { ...source, models: [...source.models, ...more].slice(0, MAX_MODELS) };
}
/**
 * A CLI for the text with the models it listed itself, which know better than this file what there is and which levels it has. One that .env names stays on offer
 * even when it is not listed, and a level that .env names stays the one in use even when the model does not have it: then the text is paused, because nobody gets
 * another one unasked. The same goes for a list with nothing in it.
 */
export function withListed(source, listed) {
  const rank = ({ id }) => (id === source.model ? 2 : source.named.includes(id) ? 1 : 0), unlisted = source.models.filter((m) => source.named.includes(m.id) && !listed.some((l) => l.id === m.id));
  const models = [...listed, ...unlisted].sort((x, y) => rank(y) - rank(x)).slice(0, MAX_MODELS), [first] = models; // sorted first, so that only what nobody asked for is cut off
  return first ? { ...source, models, model: first.id, effort: source.askedEffort || first.defaultEffort } : { ...source, models };
}
/** The models on offer: `named` from .env, then the app's own. `where` is the setting to look at when one is no good. custom: what a model nobody here knows can do. */
function offer(provider, named, own, where, custom = CUSTOM[provider]) {
  if (named.some((m) => !isName(m, Object.hasOwn(CLI, provider)))) throw new Bad(`${where} in .env must hold model names of 120 characters or less.`);
  if (provider === 'agy' && named.some((m) => ORCHESTRATOR.test(m))) throw new Bad(`${where} in .env cannot name an Orchestrator model. Those run several agents with tools.`);
  const ids = [...new Set([...named, ...Object.keys(own)])];
  if (ids.length > MAX_MODELS) throw new Bad(`${where} in .env makes the list too long. The app can offer ${MAX_MODELS} models in all, its own included.`);
  const known = KNOWN[provider] ?? {};
  return ids.map((id) => (Object.hasOwn(own, id) ? capability(id, 'builtin', own[id]) : capability(id, 'env', Object.hasOwn(known, id) ? known[id] : custom)));
}

/**
 * { text, image, secrets }. A layer is { state: 'ready' | 'disabled' | 'invalid', error, start, wants, sources, apis }. state is what .env alone makes of it.
 * start: { mode, provider }, the source used until one is picked, or null. wants: the mode .env insists on, or ''. A source: { mode, provider, label, billing, optIn, model, effort, models, ... };
 * custom, on a text one: what a model that nobody here knows can do there. named, askedEffort: the models and the level .env itself asks for.
 * one with an `error` is a CLI that cannot be switched on until its settings are put right. apis: every API the layer could use, set up or not (see withApis).
 */
export function readAi(env = process.env) {
  const val = (k) => (env[k] ?? '').trim(), flag = (k) => /^(1|true|yes|on)$/i.test(val(k));
  const readMode = (value, where) => { const m = value.toLowerCase(); if (m && !['api', 'subscription'].includes(m)) throw new Bad(`${where} in .env must be api or subscription.`); return m; };
  const known = (value, names, where) => {
    const asked = value.toLowerCase(), name = Object.hasOwn(ALIASES, asked) ? ALIASES[asked] : asked;
    if (name && !names.includes(name)) throw new Bad(`${where} in .env is not a provider this app knows. Use one of: ${names.join(', ')}.`);
    return name;
  };
  /**
   * The source to start with: the first one of its mode. A mode that .env asks for by name but does not set up is never a reason to use the other.
   * For an API that is a mistake. A subscription may still be turned on in Settings, which only ai.mjs can see: until then there is no start.
   */
  function ready(sources, wants, standard, where, none) {
    const first = sources.find((s) => s.optIn && s.mode === (wants || standard));
    if (first) return { state: 'ready', error: null, start: { mode: first.mode, provider: first.provider }, wants, sources };
    if (wants === 'api') throw new Bad(`${where}=api in .env, but no API provider is set up for it.`);
    return { state: 'disabled', error: wants ? `${where}=subscription in .env, but no subscription CLI is turned on for it. Turn one on in Settings.` : none, start: null, wants, sources };
  }

  function program(provider) {
    const setting = `${provider.toUpperCase()}_BIN`, bin = val(setting) || provider;
    if (!isBinary(bin)) throw new Bad(`${setting} in .env must be a program name or a full path, without special characters.`);
    const cli = { mode: 'subscription', provider, label: CLI[provider].label, billing: 'subscription', bin, baseUrl: '' };
    if (provider !== 'agy') return cli;
    const quotaReserve = Number(val('AGY_QUOTA_RESERVE') || 0.03), requireTier = val('AGY_REQUIRE_TIER');
    if (!(quotaReserve >= 0 && quotaReserve <= 0.95)) throw new Bad('AGY_QUOTA_RESERVE must be a share from 0 to 0.95, like 0.03. 0 holds nothing back.');
    if (requireTier.length > 120 || /\p{Cc}/u.test(requireTier)) throw new Bad('AGY_REQUIRE_TIER must be a plan name of 120 characters or less.');
    return { ...cli, quotaReserve, requireTier };
  }
  /** A CLI nobody asked for may have bad settings without harm: it only cannot be switched on. */
  function candidate(provider, optIn, read) {
    try { return { ...read(), optIn }; } catch (e) {
      if (optIn || !(e instanceof Bad)) throw e;
      return { mode: 'subscription', provider, label: CLI[provider].label, billing: 'subscription', baseUrl: '', optIn, model: '', effort: '', models: [], error: e.message };
    }
  }
  function http(provider) {
    const { label, detect } = HTTP[provider], raw = val(detect);
    if (!raw) throw new Bad(`The provider is set to ${provider}, but ${detect} is empty. Set it in .env.`);
    const api = { mode: 'api', provider, label, billing: 'api', optIn: true, apiKey: raw, baseUrl: '', outputMode: 'json_schema', costPerCallUsd: null };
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

  function readText() {
    const either = (k) => val(`TEXT_${k}`) || val(`AI_${k}`), said = (k) => `TEXT_${k} (or AI_${k})`;
    const several = (k, names) => list(either(k)).map((p) => known(p, names, said(k)));
    const asked = known(either('PROVIDER'), Object.keys(TABLE), said('PROVIDER')), isCli = (p) => Object.hasOwn(CLI, p);
    const unique = (...names) => [...new Set(names.filter(Boolean))];
    const clis = unique(isCli(asked) && asked, known(either('SUB_PROVIDER'), TEXT_CLIS, said('SUB_PROVIDER')), ...several('SUB_PROVIDERS', TEXT_CLIS));
    const wants = readMode(either('MODE'), said('MODE'));
    let apis = unique(!isCli(asked) && asked, ...several('API_PROVIDERS', Object.keys(HTTP)));
    if (!asked && !apis.length) {
      apis = Object.keys(HTTP).filter((p) => val(HTTP[p].detect));
      // Guessing here could bill the wrong account. When a subscription is asked for, there is nothing to guess: none of the keys is for this.
      if (apis.length > 1 && wants === 'subscription') apis = [];
      if (apis.length > 1) throw new Bad(`More than one AI provider is set up (${apis.join(', ')}). Set TEXT_PROVIDER in .env to pick the one for the analysis and the notes, or TEXT_API_PROVIDERS to offer several.`);
    }
    /** What .env says a model nobody here knows can do, or undefined. "default" always works: it sends nothing. */
    function customLevels(k) {
      const named = list(either(k).toLowerCase()); if (!named.length) return undefined;
      if (named.some((x) => !LEVELS.includes(x))) throw new Bad(`${said(k)} in .env must hold effort levels, separated by commas. Use any of: ${LEVELS.join(', ')}.`);
      return levels(LEVELS.filter((x) => x !== 'default' && named.includes(x)).join(' '));
    }
    const forCustom = customLevels('CUSTOM_EFFORTS');
    /**
     * A model name means nothing to another provider: the general settings are for the first one of a kind, the others have settings of their own.
     * shared: .env names no CLI, so the general settings are for whichever is turned on in Settings. What cannot be meant for this one is left out.
     */
    function withModels(source, general, shared = false) {
      const { provider } = source, table = TABLE[provider].models, own = (k) => either(`${NAME[provider]}_${k}`), fits = (m) => !shared || suits(provider, m), where = `TEXT_MODEL, TEXT_SUB_MODEL or TEXT_${NAME[provider]}_MODEL (or its list)`;
      const askedModel = own('MODEL') || [general('MODEL')].filter(fits)[0], model = askedModel || Object.keys(table)[0], more = own('MODELS') ? list(own('MODELS')) : list(general('MODELS')).filter(fits);
      if (!model) throw new Bad('AI_BASE_URL needs a model name. Set TEXT_MODEL in .env (or TEXT_COMPATIBLE_MODEL next to another API) to a vision model your server offers.');
      const custom = (provider === 'agy' ? NONE : customLevels(`${NAME[provider]}_CUSTOM_EFFORTS`) ?? forCustom) ?? CUSTOM[provider], models = offer(provider, [model, ...more], table, where, custom), [first] = models;
      const meant = !shared || !!own('EFFORT'); let askedEffort = (own('EFFORT') || general('EFFORT')).toLowerCase();
      // codex may list the model itself, with other levels than are known here. So one that exists at all is judged once that list is there (ai.mjs).
      const levelsHere = provider === 'codex' ? LEVELS : first.efforts, fine = !askedEffort || levelsHere.includes(askedEffort);
      if (!fine && !meant) askedEffort = ''; else if (!fine) throw new Bad(`TEXT_EFFORT, TEXT_SUB_EFFORT or TEXT_${NAME[provider]}_EFFORT in .env is not a level its model has. ${levelsHere.length ? `Use one of: ${levelsHere.join(', ')}. TEXT_CUSTOM_EFFORTS says which ones a model of your own has.` : 'That model has none, so leave it blank.'}`);
      return { ...source, model: first.id, effort: askedEffort || first.defaultEffort, askedEffort, models, custom, named: [askedModel, ...more] };
    }
    const sources = [
      ...apis.map((p, i) => withModels(http(p), (k) => (i ? '' : either(k)))),
      // Next to an API, the general settings belong to the API and the CLI has settings of its own.
      ...unique(...clis, ...TEXT_CLIS).map((p) => candidate(p, clis.includes(p), () => withModels(program(p), (k) => (!clis.length || p === clis[0] ? either(`SUB_${k}`) || (apis.length ? '' : either(k)) : ''), !clis.length))),
    ];
    return ready(sources, wants, asked ? (isCli(asked) ? 'subscription' : 'api') : apis.length ? 'api' : 'subscription', said('MODE'), NO_TEXT);
  }

  function readImage() {
    const asked = known(val('IMAGE_PROVIDER'), ['gemini', 'agy'], 'IMAGE_PROVIDER'), key = val('GEMINI_API_KEY'), both = flag('AGY_IMAGE_ENABLED'), sources = [];
    if (asked === 'gemini' && !key) throw new Bad('IMAGE_PROVIDER=gemini in .env needs GEMINI_API_KEY.');
    function withModels(source, named, own, where) {
      const [standardModel, proModel] = named;
      if (source.mode === 'api' && named.some((m) => !DRAWS.test(m))) throw new Bad(`${where} in .env must hold Gemini picture models only, with "image" or "nano-banana" in the name.`);
      return { ...source, model: standardModel, effort: '', standardModel, proModel, models: offer(source.provider, named, own, where).map((m) => capability(m.id, m.source)) }; // a picture has no level to set
    }
    if (key && (asked !== 'agy' || both)) sources.push(withModels(http('gemini'), [val('IMAGE_MODEL') || IMAGE_MODELS[0], val('IMAGE_MODEL_PRO') || IMAGE_MODELS[1], ...list(val('IMAGE_MODELS'))], Object.fromEntries(IMAGE_MODELS.map((m) => [m, NONE])), 'IMAGE_MODEL, IMAGE_MODEL_PRO or IMAGE_MODELS'));
    // With agy this model only hands the job on. Nano Banana draws either way, so Standard and Pro are the same there.
    const passesOn = val('AGY_IMAGE_MODEL') || 'Gemini Helium (Low)'; sources.push(candidate('agy', asked === 'agy' || both, () => withModels(program('agy'), [passesOn, passesOn], {}, 'AGY_IMAGE_MODEL')));
    return ready(sources, readMode(val('IMAGE_MODE'), 'IMAGE_MODE'), asked === 'agy' || sources[0].mode !== 'api' ? 'subscription' : 'api', 'IMAGE_MODE', NO_IMAGE);
  }

  /**
   * Adds what Settings says about each API: { provider, label, status, hint }, also when the layer is invalid. status: 'configured' (can be picked), 'excluded'
   * (set in .env, and left out by something else in it) or 'not_set'. Only names of settings, never what is in them. leftOut: what to do about an excluded one.
   */
  const withApis = (l, providers, leftOut) => ({ ...l, apis: providers.map((provider) => {
    const { label, detect } = HTTP[provider], status = !val(detect) ? 'not_set' : l.sources.some((s) => s.provider === provider) ? 'configured' : 'excluded';
    const hint = status === 'configured' ? `${detect} is set in .env` : status === 'not_set' ? `Set ${detect}${provider === 'openai-compatible' ? ' and AI_MODEL' : ''} in .env`
      : `${detect} is set in .env, but ${l.state === 'invalid' ? 'not used until the problem there is fixed' : leftOut(provider)}.`;
    return { provider, label, status, hint };
  }) });
  const named = (...keys) => keys.map((k) => [`TEXT_${k}`, `AI_${k}`].find(val)).filter(Boolean).join(' and ');
  return {
    text: withApis(layer(readText), ['anthropic', 'openai', 'gemini', 'openai-compatible'], (p) => `left out by ${named('PROVIDER', 'API_PROVIDERS') || named('MODE')}. Add ${p} to TEXT_API_PROVIDERS to offer it`),
    image: withApis(layer(readImage), ['gemini'], () => 'left out by IMAGE_PROVIDER. Set AGY_IMAGE_ENABLED=1 to offer both'),
    secrets: KEY_SETTINGS.map(val).filter(Boolean), // every configured key, also those of providers not in use, so that none can end up in a message or the log
  };
}
