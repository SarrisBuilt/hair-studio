// Every AI job goes through here. A job is given a route { mode, provider, base_url, model, effort } when it is asked for, and runs
// on that route or not at all: whatever goes wrong, it is never sent to another provider, and never from a subscription to a key.
import { MAX_MODELS, ORCHESTRATOR, TEXT_APIS, TEXT_CLIS, badApiModelName, capability, isHeavy, labelOf, sentEffort, withAdded, withListed } from './ai-config.mjs';
import { AppError, redact } from './errors.mjs';
import { createAgy } from './agy.mjs';
import { CLI_TIMEOUT_MS, CliError } from './cli-exec.mjs';
import { askCli } from './cli-text.mjs';
import { createGemini } from './gemini.mjs';
import { createHttpText } from './http-text.mjs';
import { imageUsd } from './pricing.mjs';
import { createProbes } from './probe.mjs';
import { createSpend } from './spend.mjs';

/** What the phone shows when a program did not deliver. Its own words stay in the server log. */
const MESSAGES = {
  quota: ({ label }) => `The subscription behind ${label} is at its limit for now. Try again after it resets.`,
  quota_unknown: () => 'Could not read how much of the subscription is left, so nothing was sent. Tap Retry, or see AGY_QUOTA_RESERVE in .env.',
  auth: ({ label }) => `${label} is not signed in to a subscription on the server, so nothing was sent. Sign in there, then tap Retry.`,
  tier: ({ label }) => `${label} is not signed in to a plan this app may use, so nothing was sent. Sign in to the subscription on the server, or see AGY_REQUIRE_TIER in .env.`,
  model: ({ label }, model) => `${label} does not offer the model "${model}" on this subscription. Pick another one, or check the model names in .env.`,
  flags: ({ label }) => `${label} on the server is a version that cannot be kept away from tools and personal settings, so nothing was sent. Update it, then tap Retry.`,
  not_found: ({ label, provider }) => `${label} could not be started. Install it on the machine that runs Hair Studio, or set ${provider.toUpperCase()}_BIN in .env. On Windows that is the full path of its .exe file, or of its Node script.`,
  timeout: ({ label }) => `${label} took too long and was stopped. Tap Retry.`,
  too_large: ({ label }) => `${label} returned a response that was too large.`,
  policy: ({ label }) => `${label} tried something this app does not allow, so the job was stopped.`,
  gate: () => 'The job was stopped because the tool safety check failed. The server log says why.',
  jobs: ({ label }) => `Windows PowerShell on the server could not start ${label} in a way that keeps it under control. The server log says why.`,
  no_image: () => 'Gemini finished without making a picture. Tap Retry, or reword the request.',
  no_answer: ({ label }) => `${label} did not answer for this photo. Try another photo.`,
  crashed: ({ label }) => `${label} stopped unexpectedly. Tap Retry.`,
};
const KINDS = ['text', 'image'], QUALITIES = ['standard', 'pro'];
/** Where Settings keeps its switches, its picks and the models added there. */
const switchKey = (kind, provider) => `ai_${kind}_sub_enabled:${provider}`, pickKey = (kind) => `ai_${kind}_default`, modelsKey = (provider) => `ai_text_api_models:${provider}`;
const same = (a, b) => !!a && !!b && a.mode === b.mode && a.provider === b.provider;
const isObject = (o) => typeof o === 'object' && o !== null && !Array.isArray(o);
const no = (message) => new AppError(400, message, 'ai_choice');
const hasLevel = (cap, effort) => (cap.efforts.length ? cap.efforts.includes(effort) : effort === '');

/** config: what readAi returned. dataDir and env are for the CLIs: where they work, and what their environment is picked from. */
export function createAi({ config, db, monthlyBudgetUsd, fetchImpl, now, dataDir, env = process.env, timeoutMs = CLI_TIMEOUT_MS, log }) {
  const { secrets } = config, all = KINDS.flatMap((kind) => config[kind].sources).filter((s) => !s.error), programs = Object.fromEntries(TEXT_CLIS.map((p) => [p, all.find((s) => s.provider === p)]));
  const key = all.find((s) => s.provider === 'gemini')?.apiKey;
  const gemini = key ? createGemini({ apiKey: key, fetchImpl, db, monthlyBudgetUsd, now }) : null, http = createHttpText({ fetchImpl, db, monthlyBudgetUsd, now, secrets });
  const agy = programs.agy ? createAgy({ source: programs.agy, dataDir, env, timeoutMs }) : null;
  const probes = createProbes({ sources: programs, agy, dataDir, env, timeoutMs, secrets, log });

  async function viaCli(source, model, signal, work) {
    try { return await work(); } catch (e) {
      if (e instanceof AppError) throw e;
      if (signal?.aborted || e.code === 'stopped') throw new AppError(499, 'Stopped.', 'stopped');
      const code = e instanceof CliError && Object.hasOwn(MESSAGES, e.code) ? e.code : 'crashed';
      if (['auth', 'tier', 'flags', 'not_found', 'gate', 'jobs'].includes(code)) probes.doubt(source.provider);
      // Cleaned as a whole before it is cut, so that no half of a token is left. What went wrong stands at the end.
      throw Object.assign(new AppError(code === 'timeout' ? 504 : 502, MESSAGES[code](source, model), code), { detail: redact(e instanceof CliError ? e.detail || e.code : e.stack, secrets).slice(-600) });
    }
  }

  // ---- what can be picked ----
  /** A key counts once .env sets it up. A CLI needs a yes: the switch in Settings, or .env for as long as nobody touched the switch. */
  function isOn(kind, s) {
    if (s.mode === 'api') return true;
    const set = db.getSetting(switchKey(kind, s.provider)); return set === null ? s.optIn : set === '1';
  }
  /** The models added in Settings to an API for the text. A row that cannot be read is as good as none, and so is a name in it that is no good. */
  function savedTextApiModels(provider) {
    try { const o = JSON.parse(db.getSetting(modelsKey(provider))); return Array.isArray(o) ? [...new Set(o.filter((m) => !badApiModelName(provider, m)))] : []; } catch { return []; }
  }
  /** With the models added in Settings (text by API only), or those agy or codex listed itself once it was looked at. Until then only the ones named here or in .env. */
  function live(kind, s) {
    if (kind === 'text' && s.mode === 'api') return withAdded(s, savedTextApiModels(s.provider));
    const listed = probes.last(s.provider)?.models; if (!listed || s.error) return s;
    if (s.provider === 'codex') return withListed(s, listed);
    const models = [...listed].sort((a, b) => s.models.some((m) => m.id === b) - s.models.some((m) => m.id === a)).map((id) => capability(id, 'live'));
    const model = listed.includes(s.model) ? s.model : models[0].id; return { ...s, models, model, ...(s.standardModel && { standardModel: model, proModel: model }) };
  }
  const sourcesOn = (kind) => config[kind].sources.filter((s) => isOn(kind, s)).map((s) => live(kind, s));
  /** Every CLI of a kind, always all of them: a mistake in .env leaves none in the sources, and one that was turned on must still be there to turn off. */
  const clis = (kind) => (kind === 'text' ? TEXT_CLIS : ['agy']).map((provider) => config[kind].sources.find((s) => s.provider === provider)
    ?? { mode: 'subscription', provider, label: labelOf(provider), optIn: false, error: 'Cannot be used until the problem in .env is fixed.' });
  /** Why a source that is on cannot run now, or null. */
  const blocked = (s) => (s.mode === 'api' ? null : s.error ?? probes.last(s.provider)?.message ?? null);
  /** The pick kept in the settings, or null. A row that cannot be read is as good as none. */
  function savedPick(kind) { try { const o = JSON.parse(db.getSetting(pickKey(kind))); return isObject(o) ? o : null; } catch { return null; } }
  /**
   * What is used when a request names nothing: the last pick, else what .env starts with, also when it is off or gone by now. Never something else instead.
   * A saved pick with `env` was made by .env and not by somebody (see the end of createAi): it follows .env from one subscription to another, and to nothing else.
   */
  function chosen(kind) {
    const saved = savedPick(kind), { start, wants, sources } = config[kind];
    let first = start && sources.find((s) => same(s, start));
    if (!first && wants === 'subscription') { const on = sources.filter((s) => s.mode === 'subscription' && !s.error && isOn(kind, s)); first = on.find((s) => same(s, saved)) ?? on[0]; }
    if (saved && !(saved.env && first?.mode === 'subscription')) { const { env: byEnv, ...pick } = saved; return kind === 'image' && pick.provider === 'agy' ? { ...pick, model: '' } : pick; } // nobody picks a model for pictures by agy; one kept from when that was possible does not count
    return first ? startOf(kind, first) : null;
  }
  /** What a source begins with. Whether that is on offer is for paused() to say. */
  function startOf(kind, source) {
    const { mode, provider, model, effort } = live(kind, source);
    return kind === 'text' ? { mode, provider, model, effort } : { mode, provider, model: '', quality: 'standard' };
  }

  /** The source a request means, and the route or pick its missing parts are taken from. */
  function resolve(kind, { mode, provider, before } = {}) {
    const { state, error } = config[kind]; if (state === 'invalid') throw new AppError(503, error, 'not_configured');
    const on = sourcesOn(kind), named = mode !== undefined || provider !== undefined, current = chosen(kind);
    if (named) {
      if ([mode, provider].some((v) => v !== undefined && typeof v !== 'string')) throw no('That source is not set up on this server. Reload the page and pick again.');
      let hits = on.filter((s) => (mode === undefined || s.mode === mode) && (provider === undefined || s.provider === provider));
      if (hits.length > 1) hits = hits.filter((s) => same(s, current)); // "a subscription", with several of them on: only the one in use can be meant
      if (hits.length !== 1) throw no('That source is not set up or not turned on. Reload the page and pick again.');
      return { source: hits[0], base: same(hits[0], current) ? current : null };
    }
    if (before) {
      const source = on.find((s) => same(s, before) && s.baseUrl === before.base_url);
      if (!source) throw no('The AI that did this before is turned off or not set up any more. Pick a source and model, then try again.');
      return { source, base: before };
    }
    if (!on.length || !current) throw new AppError(503, error ?? 'Every source for this is turned off. Turn one on in Settings.', 'not_configured');
    const source = on.find((s) => same(s, current)); if (!source) throw no('The AI picked for this is turned off or not set up any more. Pick another one first.');
    return { source, base: current };
  }
  /**
   * Checks what a request asks for and returns the route to keep with the job: { mode, provider, base_url, model, effort }. What is left out
   * comes from the pick in use. before: the route of an earlier job this one carries on from. Then it goes to that very source, or is turned away.
   */
  function pick(kind, wants = {}) {
    const { source: s, base } = resolve(kind, wants), why = blocked(s); if (why) throw no(`${s.label}: ${why} Nothing was sent.`);
    const { model, effort, quality, before } = wants, preset = (q) => (q === 'pro' ? s.proModel : s.standardModel);
    const name = model !== undefined ? model
      : kind === 'text' ? base?.model ?? s.model
        : base && (base === before || quality === undefined) && base.model ? base.model : preset(quality ?? base?.quality);
    const cap = s.models.find((m) => m.id === name); if (!cap) throw no('That model is not on offer here. Reload the page and pick again.');
    const level = effort !== undefined ? effort : base?.effort !== undefined && base.model === name ? base.effort : name === s.model ? s.effort : cap.defaultEffort;
    if (!hasLevel(cap, level)) throw no('That effort level is not one this model has. Reload the page and pick again.');
    return { mode: s.mode, provider: s.provider, base_url: s.baseUrl, model: name, effort: level };
  }
  /** Looks at the CLI a request is about to use, when that was not done yet. Anything wrong with the request itself is left to pick(). */
  async function prepare(kind, wants) {
    let source; try { ({ source } = resolve(kind, wants)); } catch { return; }
    if (source.mode === 'subscription' && !source.error) await probes.ready(source.provider);
  }

  /** What codex offers is looked at before each of its jobs: a waiting one may be from before a restart, and its model or level gone since then. */
  async function knowCodex({ model }, signal) {
    const s = config.text.sources.find((x) => x.provider === 'codex'); if (!s || s.error || !isOn('text', s)) return; // sourceOf() says so
    const { error } = await probes.check('codex'); if (error) await viaCli(s, model, signal, () => { throw error; });
  }
  /** The source a route was made for. Gone, turned off or changed since then means the job does not run. */
  function sourceOf(kind, route) {
    const { state, error } = config[kind]; if (state === 'invalid') throw new AppError(503, error, 'not_configured');
    const s = sourcesOn(kind).find((x) => same(x, route) && x.baseUrl === route.base_url), cap = s?.models.find((m) => m.id === route.model);
    // agy says itself, in the job's own session, whether it has the model.
    const fits = s?.provider === 'agy' ? !ORCHESTRATOR.test(route.model) : cap && (route.effort === undefined || hasLevel(cap, route.effort));
    if (!s || s.error || !fits) throw new AppError(409, 'The AI settings changed since this was asked for, so nothing was sent. Pick a model and try again.', 'provider_changed');
    return s;
  }

  // ---- what the phone may know: no key, address, account or program path ----
  /** Why what is in use cannot run now, or null. What else could be picked makes no difference: pick() would refuse as well. */
  function paused(kind, on, current) {
    if (!current) return config[kind].error ?? 'Every source for this is turned off. Turn one on in Settings.';
    const s = on.find((x) => same(x, current)), label = config[kind].sources.find((x) => same(x, current))?.label ?? 'The provider picked for this';
    if (!s) return `${label} is turned off or not set up any more, so this is paused. ${on.length ? 'Pick an available provider to go on.' : 'Turn a provider on in Settings.'}`;
    const why = blocked(s); if (why) return `${s.label}: ${why}`;
    if (['agy', 'codex'].includes(s.provider) && !probes.last(s.provider)) return null; // what it offers is not known yet, and is looked at before a job is taken
    const cap = s.models.find((m) => m.id === (current.model || (current.quality === 'pro' ? s.proModel : s.standardModel)));
    return cap && hasLevel(cap, current.effort ?? cap.defaultEffort) ? null : `${s.label} does not offer the model or effort picked for this any more, so this is paused. Pick another one to go on.`;
  }
  /** Every provider there is for a kind, for the menu: { mode, provider, label, why }. why: what keeps it from being picked now, in a few words, or null. */
  function options(kind, usable) {
    const { apis, state } = config[kind], broken = '.env needs a fix', out = { not_set: 'not set in .env', excluded: state === 'invalid' ? broken : 'excluded by .env' };
    return [...clis(kind).map((s) => ({ ...s, why: s.error ? broken : probes.last(s.provider)?.connected === false ? 'not connected' : 'off' })), ...apis.map((a) => ({ ...a, mode: 'api', why: out[a.status] }))]
      .map(({ mode, provider, label, why }) => ({ mode, provider, label, why: usable.some((s) => same(s, { mode, provider })) ? null : why }));
  }
  function show(kind) {
    const { state, error } = config[kind], on = state === 'invalid' ? [] : sourcesOn(kind), usable = on.filter((s) => !blocked(s)), current = chosen(kind), why = state === 'invalid' ? error : paused(kind, on, current), saved = savedPick(kind);
    const seen = ({ mode, provider, label, billing, model, effort, models, standardModel, proModel }) => ({ mode, provider, label, billing, model, effort, models,
      ...(kind === 'image' && { standardModel, proModel, usd: billing === 'api' ? Object.fromEntries(models.map((m) => [m.id, imageUsd(m.id)])) : null }) });
    // picked: somebody made this pick, here or on another phone. Otherwise it is only what .env starts with.
    return { state: state === 'invalid' ? state : why === null ? 'ready' : on.length || current ? 'unavailable' : 'disabled', error: why, current, picked: saved !== null && !saved.env, sources: usable.map(seen),
      options: options(kind, usable), enabled_sources: on.map(({ mode, provider }) => ({ mode, provider })), // also those that cannot run right now
      checking: usable.some((s) => s.mode === 'subscription' && !probes.last(s.provider)) };
  }
  const status = () => ({ text: show('text'), image: show('image') });
  function connections(kind) {
    return clis(kind).map((s) => {
      const last = probes.last(s.provider);
      return { provider: s.provider, label: s.label, enabled: isOn(kind, s), connected: !s.error && last?.connected === true, message: blocked(s), checked_at: last?.at ?? null };
    });
  }
  const settings = () => ({ ai: status(), connections: { text: connections('text'), image: connections('image') },
    api_providers: { text: config.text.apis, image: config.image.apis } });

  /** What to keep for a pick from Settings or from the page. For pictures, model "" stands for Standard or Pro, whatever those are at the time. */
  function toKeep(kind, b) {
    if (!isObject(b) || typeof b.provider !== 'string') throw no('Pick a provider first.');
    const { mode, provider, model, effort, quality = chosen('image')?.quality ?? 'standard' } = b;
    if (!QUALITIES.includes(quality)) throw no('Pick Standard or Pro quality.');
    const { base_url, ...route } = pick(kind, kind === 'text' ? { mode, provider, model, effort } : { mode, provider, model: model || undefined, quality });
    if (kind === 'text') return route;
    const s = sourcesOn(kind).find((x) => same(x, route)), preset = !model || model === s.standardModel || model === s.proModel;
    return { mode: route.mode, provider, model: preset ? '' : model, quality: !preset || !model ? quality : model === s.standardModel ? 'standard' : 'pro' };
  }
  /** What is asked for in text_api_models, as [provider, { add, remove }]. Only its shape is checked here, see changeModels. */
  function modelChanges(asked = {}) {
    const fine = (c) => isObject(c) && Object.keys(c).length > 0 && Object.entries(c).every(([k, v]) => ['add', 'remove'].includes(k) && typeof v === 'string');
    if (!isObject(asked) || !Object.entries(asked).every(([provider, c]) => TEXT_APIS.includes(provider) && fine(c))) throw no('Those models could not be read.');
    return Object.entries(asked);
  }
  /** Takes a model out of an API for the text, then puts one in. A pick that loses its model stays the pick and is paused: nothing else steps in for it. */
  function changeModels(provider, { add, remove }) {
    const source = config.text.sources.find((s) => s.mode === 'api' && s.provider === provider); if (!source) throw no('That API is not set up for the analysis and the notes.');
    const write = (ids) => db.setSetting(modelsKey(provider), JSON.stringify(ids));
    if (remove !== undefined) {
      const ids = savedTextApiModels(provider);
      if (source.models.some((m) => m.id === remove)) throw no('That model comes with the app or from .env, so it cannot be removed here.');
      if (!ids.includes(remove)) throw no('That model is not one that was added here. Reload the page and try again.');
      write(ids.filter((id) => id !== remove));
    }
    if (add === undefined) return;
    if (badApiModelName(provider, add)) throw no('That is not a model ID this app can use. Copy it from the provider: 120 characters or less, without spaces.');
    const ids = savedTextApiModels(provider), { models } = withAdded(source, ids); if (models.some((m) => m.id === add)) return; // there already
    if (models.length >= MAX_MODELS) throw no(`${source.label} has ${MAX_MODELS} models here, which is the most. Remove one first.`);
    write([...ids, add]);
  }
  /**
   * { text_subscriptions: { claude: true }, image_subscriptions: { agy: false }, text_api_models: { gemini: { add, remove } }, text: { provider, model, effort },
   * image: { provider, model, quality } }, each one optional. All of it is saved, or nothing.
   */
  async function save(b) {
    const changes = modelChanges(b.text_api_models);
    const switches = KINDS.flatMap((kind) => {
      const asked = b[`${kind}_subscriptions`]; if (asked === undefined) return [];
      if (!isObject(asked)) throw no('Those settings could not be read.');
      return Object.entries(asked).map(([provider, on]) => {
        const source = clis(kind).find((s) => s.provider === provider);
        if (!source || typeof on !== 'boolean') throw no('That is not a subscription this app can turn on or off here.');
        if (on && config[kind].state === 'invalid') throw new AppError(503, config[kind].error, 'not_configured');
        return { kind, source, on };
      });
    });
    // Off always works. On needs a sign-in that is really there.
    for (const { source, on } of switches) if (on) {
      if (!source.error) await probes.check(source.provider);
      const why = blocked(source); if (why) throw no(`${source.label}: ${why}`);
    }
    for (const kind of KINDS) if (isObject(b[kind])) await prepare(kind, { mode: b[kind].mode, provider: b[kind].provider });
    db.tx(() => {
      const before = Object.fromEntries(KINDS.map((kind) => [kind, chosen(kind)])), wasSaved = Object.fromEntries(KINDS.map((kind) => { const o = savedPick(kind); return [kind, o !== null && !o.env]; }));
      for (const { kind, source, on } of switches) {
        db.setSetting(switchKey(kind, source.provider), on ? '1' : '0');
        // The source .env started with is turned off: written down as the pick, or a later .env without it would start with the key next to it, and bill that.
        if (!on && b[kind] === undefined && !wasSaved[kind] && same(before[kind], source)) db.setSetting(pickKey(kind), JSON.stringify(before[kind]));
        if (on && !before[kind] && !savedPick(kind)) db.setSetting(pickKey(kind), JSON.stringify(startOf(kind, source))); // the first one there is
      }
      for (const change of changes) changeModels(...change); // first, so that the pick below can be a model that is new
      for (const kind of KINDS) if (b[kind] !== undefined) db.setSetting(pickKey(kind), JSON.stringify(toKeep(kind, b[kind])));
    });
    return settings();
  }

  // A subscription that is in use because of .env is written down, once, as what is in use. Taken out of .env later, it is then missed and asked about.
  // Without this the next start would find only the key that stood next to it, and bill that.
  for (const kind of KINDS) {
    const saved = savedPick(kind), now = chosen(kind);
    if (now?.mode === 'subscription' && (!saved || saved.env)) db.setSetting(pickKey(kind), JSON.stringify({ ...now, env: true }));
  }

  return {
    get status() { return status(); },
    budget: createSpend({ db, monthlyBudgetUsd, now }).budget,
    /** What is left of the agy subscription, or null when it is not in use. */
    quota: async () => (agy && KINDS.some((kind) => sourcesOn(kind).some((s) => s.provider === 'agy')) ? viaCli(programs.agy, '', null, () => agy.quota()) : null),
    pick, prepare, save,
    /** For the Settings page. fresh: look again now, whenever the last look was. */
    async settings({ fresh = false } = {}) { await Promise.all(TEXT_CLIS.map((p) => probes.check(p, { fresh }))); return settings(); },
    /** At the start: look at the CLIs that are on, so that the first page already knows. */
    warm: () => Promise.all([...new Set(KINDS.flatMap(sourcesOn).filter((s) => s.mode === 'subscription' && !s.error).map((s) => s.provider))].map((p) => probes.check(p))),

    /** A question about photos on a text route. images: [{ mimeType, data }], data in base64. Resolves to the text of the answer; the caller checks it. */
    async askJson({ route, prompt, images, schema, signal }) {
      if (route.provider === 'codex') await knowCodex(route, signal);
      const source = sourceOf('text', route), { model } = route, effort = sentEffort(route.effort ?? source.models.find((m) => m.id === model)?.defaultEffort);
      if (source.provider === 'gemini') return gemini.askJson({ model, effort, prompt, images, signal });
      if (source.billing === 'api') return http.askJson({ source, model, effort, prompt, images, schema, signal });
      const text = await viaCli(source, model, signal, () => (source.provider === 'agy'
        ? agy.ask({ model, images, signal, prompt: `Use no tools. ${prompt}` })
        : askCli({ source, dataDir, env, timeoutMs: isHeavy(effort) ? 2 * timeoutMs : timeoutMs, model, effort, prompt, images, schema, signal })));
      if (!text.trim()) throw new AppError(502, MESSAGES.no_answer(source), 'no_answer');
      return text;
    },
    /** One picture on an image route, from a prompt and the photos it talks about, in order: { bytes, mime, ext }. */
    async renderImage({ route, prompt, images, aspectRatio, signal }) {
      const source = sourceOf('image', route), { model } = route;
      if (source.billing === 'api') return gemini.renderImage({ model, prompt, images, aspectRatio, signal });
      return viaCli(source, model, signal, () => agy.draw({ model, prompt, images, aspectRatio, signal }));
    },
  };
}
