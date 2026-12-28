// The only file that talks to Google: two kinds of call to the Gemini REST API, on the user's own key, each one
// counted against the monthly limit before it is sent.
import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { AppError } from './errors.mjs';
import { checkRender } from './files.mjs';
import { AS_OF, actualTextUsd, estimateTextUsd, imageUsd } from './pricing.mjs';

const BASE = 'https://generativelanguage.googleapis.com/v1beta/models';
const MAX_OUT = 4096;
/** Google stopped this answer on purpose. Whatever came with it is not to be used. */
const WITHHELD = ['SAFETY', 'RECITATION', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'SPII', 'IMAGE_SAFETY', 'IMAGE_PROHIBITED_CONTENT', 'IMAGE_RECITATION'];
export const NOT_CONFIGURED = 'Add GEMINI_API_KEY to .env and restart Hair Studio to start rendering.';

/** Reads a .env file into env. A variable that is already set is never replaced. */
export function loadDotEnv(file, env = process.env) {
  if (!existsSync(file)) return;
  for (const [k, v] of Object.entries(parseEnv(readFileSync(file, 'utf8')))) if (env[k] === undefined) env[k] = v;
}

/** Google's refusal in words that say what to do. `detail` is for the server log and must already be free of the key. */
function classify(status, data, detail, model) {
  const said = `${data?.error?.message ?? ''} ${JSON.stringify(data?.error?.details ?? '')}`;
  const make = (code, message, as = 502) => Object.assign(new AppError(as, message, code), { detail });
  if (status === 401 || status === 403 || /API_KEY_INVALID|API key not valid|API key expired/i.test(said)) return make('bad_key', 'Google refused the API key. Check GEMINI_API_KEY in .env and restart.');
  // Without billing, the picture models have a quota of zero, which Google reports as "too many requests".
  if (status === 402 || (status === 400 && /billing/i.test(said)) || (status === 429 && /limit: 0\b/.test(said))) return make('billing', 'Google needs billing turned on for this API key. Set it up in Google AI Studio, then tap Retry.');
  if (status === 429) return make('rate_limit', 'Google says too many requests right now. Wait a minute, then tap Retry.', 429);
  if (status === 404) return make('bad_model', `Google does not offer the model "${model}" to this key. Check the model names in .env.`);
  if (status >= 500) return make('provider', 'Gemini has a problem right now. Tap Retry in a moment.');
  return make('provider', 'Gemini did not accept this request. Try again or tweak the request.');
}

export function createGemini({ apiKey, fetchImpl = globalThis.fetch, db, monthlyBudgetUsd = 10, now = () => new Date() }) {
  const redact = (s) => (apiKey ? String(s).replaceAll(apiKey, '<redacted>') : String(s));
  const fail = (status, message, code, detail) => Object.assign(new AppError(status, message, code), detail ? { detail: redact(detail) } : {});
  const month = () => now().toISOString().slice(0, 7);

  /** Checks the limit and writes the reservation in one transaction, so two calls at once cannot both take the last of it. */
  const reserve = (kind, model, est_usd) => db.tx(() => {
    const m = month();
    if (monthlyBudgetUsd > 0 && db.monthSpend(m) + est_usd > monthlyBudgetUsd + 1e-9) throw fail(429, 'Monthly local budget limit reached. Raise MONTHLY_BUDGET_USD in .env to continue.', 'budget_limit');
    return db.addSpend({ month: m, kind, model, est_usd }).id;
  });

  async function call({ kind, model, estUsd, actualUsd, prompt, images, generationConfig, signal, timeoutMs }) {
    if (!apiKey) throw fail(503, NOT_CONFIGURED, 'not_configured');
    if (signal?.aborted) throw fail(499, 'Stopped.', 'stopped');
    const spend = reserve(kind, model, estUsd);
    const timeout = AbortSignal.timeout(timeoutMs);
    let res, text;
    // From here on, a call without a clear answer keeps its reservation: Google may have done the work and may bill it.
    try {
      res = await fetchImpl(`${BASE}/${encodeURIComponent(model)}:generateContent`, {
        method: 'POST', redirect: 'error', // the key goes to Google and nowhere else
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
        body: JSON.stringify({ contents: [{ role: 'user', parts: [...images.map((i) => ({ inlineData: { mimeType: i.mimeType, data: i.data } })), { text: prompt }] }], generationConfig }),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      text = await res.text();
    } catch (e) {
      if (signal?.aborted) throw fail(499, 'Stopped.', 'stopped');
      if (timeout.aborted || e?.name === 'TimeoutError') throw fail(504, 'Gemini took too long to answer. Tap Retry.', 'timeout', `no answer in ${timeoutMs} ms`);
      throw fail(502, 'Could not reach Gemini. Check the server\'s internet connection, then tap Retry.', 'network', `${e?.message ?? e} ${e?.cause?.code ?? ''}`);
    }
    let data = null;
    try { data = JSON.parse(text); } catch { /* a proxy's error page, or a cut-off answer */ }
    const isJson = data !== null && typeof data === 'object';
    if (!res.ok) {
      if (res.status >= 400 && res.status < 500 && isJson) db.setSpend(spend, { status: 'released', actual_usd: 0 }); // refused before any work was done
      throw classify(res.status, data, redact(`HTTP ${res.status}: ${data?.error?.message ?? text.slice(0, 300)}`), model);
    }
    if (!isJson) throw fail(502, 'Gemini gave an answer this app could not read. Tap Retry.', 'provider', 'the answer was not JSON');
    db.setSpend(spend, { status: 'settled', actual_usd: actualUsd(data) });
    const candidate = data.candidates?.[0], blockReason = data.promptFeedback?.blockReason, finishReason = candidate?.finishReason;
    return { finishReason, why: `blockReason ${blockReason ?? 'none'}, finishReason ${finishReason ?? 'none'}`, parts: blockReason || WITHHELD.includes(finishReason) ? [] : (candidate?.content?.parts ?? []).filter((p) => !p.thought) };
  }

  return {
    configured: !!apiKey,
    budget: () => ({ spent_usd: Math.round(db.monthSpend(month()) * 1e4) / 1e4, limit_usd: monthlyBudgetUsd, as_of: AS_OF }),

    /** A question about pictures. Resolves to the text of the answer, which should be JSON; the caller checks it. */
    async askJson({ model, prompt, images = [], signal, timeoutMs = 90_000 }) {
      const estUsd = estimateTextUsd(model, prompt.length, images.length, MAX_OUT, now());
      const { finishReason, why, parts } = await call({
        kind: 'text', model, prompt, images, signal, timeoutMs, estUsd,
        actualUsd: (d) => actualTextUsd(model, d.usageMetadata, now()) ?? estUsd,
        generationConfig: { responseMimeType: 'application/json', maxOutputTokens: MAX_OUT },
      });
      const text = parts.filter((p) => p.text).map((p) => p.text).join('');
      if (finishReason === 'MAX_TOKENS') throw fail(502, 'Gemini ran out of room before it finished its answer. Tap Retry, or set another TEXT_MODEL.', 'too_long', `${model}: finishReason MAX_TOKENS`);
      if (!text) throw fail(502, 'Gemini did not answer for this photo. Try another photo.', 'no_answer', why);
      return text;
    },

    /** One picture from a prompt and the photos it talks about, in order: { bytes, mime, ext }. */
    async renderImage({ model, prompt, images, aspectRatio, imageSize = '1K', signal, timeoutMs = 150_000 }) {
      const estUsd = imageUsd(model, imageSize, images.length);
      const { why, parts } = await call({
        kind: 'image', model, prompt, images, signal, timeoutMs, estUsd,
        actualUsd: () => estUsd, // a flat price per picture; one that was withheld counts too, to stay on the safe side
        generationConfig: { responseModalities: ['IMAGE', 'TEXT'], imageConfig: { aspectRatio, imageSize } },
      });
      const made = parts.find((p) => p.inlineData?.data);
      if (!made) throw fail(502, 'Gemini did not return an image for this prompt. Try again or tweak the request.', 'no_image', why);
      return checkRender(Buffer.from(made.inlineData.data, 'base64'));
    },
  };
}
