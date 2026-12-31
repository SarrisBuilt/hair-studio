// Every AI job goes through here. A job is given a route { mode, provider, model, base_url } when it is asked for, and runs on
// that route or not at all: whatever goes wrong, it is never sent to another provider, and never from a subscription to a key.
import { AppError, redact } from './errors.mjs';
import { createAgy } from './agy.mjs';
import { CLI_TIMEOUT_MS, CliError } from './cli-exec.mjs';
import { askCli } from './cli-text.mjs';
import { createGemini } from './gemini.mjs';
import { createHttpText } from './http-text.mjs';
import { imageUsd } from './pricing.mjs';
import { createSpend } from './spend.mjs';

/** What the phone shows when a program did not deliver. Its own words stay in the server log. */
const MESSAGES = {
  quota: ({ label }) => `The subscription behind ${label} is at its limit for now. Try again after it resets.`,
  quota_unknown: () => 'Could not read how much of the subscription is left, so nothing was sent. Tap Retry, or see AGY_QUOTA_RESERVE in .env.',
  auth: ({ label }) => `${label} is not signed in to a subscription on the server, so nothing was sent. Sign in there, then tap Retry.`,
  tier: ({ label }) => `${label} is not signed in to a plan this app may use, so nothing was sent. Sign in to the subscription on the server, or see AGY_REQUIRE_TIER in .env.`,
  model: ({ label }, model) => `${label} does not offer the model "${model}" on this subscription. Pick another one, or check the model names in .env.`,
  flags: ({ label }) => `${label} on the server is a version that cannot be kept away from tools and personal settings, so nothing was sent. Update it, then tap Retry.`,
  not_found: ({ label, provider }) => `${label} could not be started. Install it on the machine that runs Hair Studio, or set ${provider.toUpperCase()}_BIN in .env.`,
  timeout: ({ label }) => `${label} took too long and was stopped. Tap Retry.`,
  too_large: ({ label }) => `${label} returned a response that was too large.`,
  policy: ({ label }) => `${label} tried something this app does not allow, so the job was stopped.`,
  gate: () => 'The check that keeps tools under control did not work, so nothing was sent. The server log says why.',
  no_image: () => 'Gemini finished without making a picture. Tap Retry, or reword the request.',
  no_answer: ({ label }) => `${label} did not answer for this photo. Try another photo.`,
  crashed: ({ label }) => `${label} stopped unexpectedly. Tap Retry.`,
};

/** config: what readAi returned. dataDir and env are for the CLIs: where they work, and what their environment is picked from. */
export function createAi({ config, db, monthlyBudgetUsd, fetchImpl, now, dataDir, env = process.env, timeoutMs = CLI_TIMEOUT_MS }) {
  const { secrets } = config, all = ['text', 'image'].flatMap((kind) => Object.values(config[kind].sources));
  const key = all.find((s) => s.provider === 'gemini')?.apiKey, agySource = all.find((s) => s.provider === 'agy');
  const gemini = key ? createGemini({ apiKey: key, fetchImpl, db, monthlyBudgetUsd, now }) : null, http = createHttpText({ fetchImpl, db, monthlyBudgetUsd, now, secrets });
  const agy = agySource ? createAgy({ source: agySource, dataDir, env, timeoutMs }) : null;

  async function viaCli(source, model, signal, work) {
    try { return await work(); } catch (e) {
      if (e instanceof AppError) throw e;
      if (signal?.aborted || e.code === 'stopped') throw new AppError(499, 'Stopped.', 'stopped');
      const code = e instanceof CliError && Object.hasOwn(MESSAGES, e.code) ? e.code : 'crashed';
      // Cleaned as a whole before it is cut, so that no half of a token is left. What went wrong stands at the end.
      throw Object.assign(new AppError(code === 'timeout' ? 504 : 502, MESSAGES[code](source, model), code), { detail: redact(e.detail ?? e.stack, secrets).slice(-600) });
    }
  }
  /** The source a route was made for. Gone or changed since then, over a restart, means the job does not run. */
  function sourceOf(kind, route) {
    const layer = config[kind]; if (layer.state !== 'ready') throw new AppError(503, layer.error, 'not_configured');
    const s = Object.hasOwn(layer.sources, route?.mode ?? '') ? layer.sources[route.mode] : null;
    if (!s || s.provider !== route.provider || s.baseUrl !== route.base_url || !s.models.includes(route.model)) throw new AppError(409, 'The AI settings changed since this was asked for, so nothing was sent. Pick a model and try again.', 'provider_changed');
    return s;
  }

  const show = (kind) => {
    const { state, error, mode, sources } = config[kind];
    const seen = ({ provider, label, model, models, billing, standardModel, proModel, mode: m }) => ({ mode: m, provider, label, model, models, billing,
      ...(kind === 'image' && { standardModel, proModel, usd: billing === 'api' ? Object.fromEntries(models.map((x) => [x, imageUsd(x)])) : null }) });
    const none = { provider: null, label: null, model: null, models: [], billing: null, ...(kind === 'image' && { standardModel: null, proModel: null, usd: null }) };
    return { ...(mode ? seen(sources[mode]) : none), state, mode, modes: Object.keys(sources), error, sources: Object.fromEntries(Object.values(sources).map((s) => [s.mode, seen(s)])) };
  };

  return {
    /** What the phone may know, without any key, address or program path. */
    status: { text: show('text'), image: show('image') },
    budget: createSpend({ db, monthlyBudgetUsd, now }).budget,
    /** What is left of the agy subscription, or null when it is not in use. */
    quota: async () => (agy ? viaCli(agySource, '', null, () => agy.quota()) : null),

    /**
     * Checks what the phone picked and returns the route to keep with the job. Left out: the mode and model .env starts with.
     * before: the route of an earlier job this one carries on from. Then it goes to that very provider or is turned away.
     */
    pick(kind, { mode, model, quality, before } = {}) {
      const layer = config[kind]; if (layer.state !== 'ready') throw new AppError(503, layer.error, 'not_configured');
      if (mode !== undefined && !(typeof mode === 'string' && Object.hasOwn(layer.sources, mode))) throw new AppError(400, 'That source is not set up on this server. Reload the page and pick again.', 'ai_choice');
      const s = layer.sources[mode ?? layer.mode], name = model !== undefined ? model : quality === 'pro' ? s.proModel : s.model;
      if (before && (s.provider !== before.provider || s.baseUrl !== before.base_url)) throw new AppError(400, 'The AI that did this before is not set up on this server any more. Pick a source and model, then try again.', 'ai_choice');
      if (!s.models.includes(name)) throw new AppError(400, 'That model is not on offer here. Reload the page and pick again.', 'ai_choice');
      return { mode: s.mode, provider: s.provider, model: name, base_url: s.baseUrl };
    },

    /** A question about photos on a text route. images: [{ mimeType, data }], data in base64. Resolves to the text of the answer; the caller checks it. */
    async askJson({ route, prompt, images, schema, signal }) {
      const source = sourceOf('text', route), { model } = route;
      if (source.provider === 'gemini') return gemini.askJson({ model, prompt, images, signal });
      if (source.billing === 'api') return http.askJson({ source, model, prompt, images, schema, signal });
      const text = await viaCli(source, model, signal, () => (source.provider === 'agy'
        ? agy.ask({ model, images, signal, prompt: `Use no tools. ${prompt}` })
        : askCli({ source, dataDir, env, timeoutMs, model, prompt, images, schema, signal })));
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
