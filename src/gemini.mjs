// The only file that talks to Google: two kinds of call to the Gemini REST API, on the user's own key, each one
// counted against the monthly limit before it is sent.
import { existsSync, readFileSync } from 'node:fs';
import { AppError } from './errors.mjs';
import { checkRender } from './files.mjs';
import { AS_OF, actualTextUsd, estimateTextUsd, imageUsd } from './pricing.mjs';

const BASE = 'https://generativelanguage.googleapis.com/v1beta/models';
const MAX_OUT = 4096;
/** Google stopped this answer on purpose. Whatever came with it is not to be used. */
const WITHHELD = ['SAFETY', 'RECITATION', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'SPII', 'IMAGE_SAFETY', 'IMAGE_PROHIBITED_CONTENT', 'IMAGE_RECITATION'];
/** .env is read once, at the start, so a change to it needs one of these. */
const RELOAD = 'restart Hair Studio (in Docker, recreate the container)';
export const NOT_CONFIGURED = `Add GEMINI_API_KEY to .env, then ${RELOAD} to start rendering.`;

const ENV_LINE = /^[ \t]*(?:export[ \t]+)?([A-Za-z_][A-Za-z0-9_]*)[ \t]*=(.*)$/s;
const SINGLE = /^'([^']*)'[ \t]*(?:#.*)?$/s, DOUBLE = /^"((?:[^"\\]|\\.)*)"[ \t]*(?:#.*)?$/s;
const ESCAPES = { n: '\n', r: '\r', t: '\t', '"': '"', '\\': '\\' };
/**
 * The text of a .env file as { KEY: value }. Not node:util's parseEnv: that one reads "KEY=   " as the whole next line.
 * One line, one value: a value never reaches into the next line. Blank lines, # lines and malformed lines are skipped.
 *   KEY=plain # note     outer spaces go, and so does a # with a space or tab before it; abc#123 stays whole
 *   KEY='as $is #1'      exactly what is between the quotes; Docker Compose can refuse one that ends in a backslash
 *   KEY="a\tb"           the same, but \n \r \t \" \\ are expanded; $ is never replaced
 * After a closing quote only a # note may follow. "export " in front of the key is allowed.
 */
export function parseDotEnv(text) {
  const out = Object.create(null); // so a key named __proto__ is a key like any other
  for (const line of text.replace(/^\uFEFF/, '').split(/\r\n?|\n/)) {
    const [, key, rest] = ENV_LINE.exec(line) ?? []; if (!key) continue;
    const value = rest.replace(/^[ \t]+/, '');
    if (value[0] === "'") { const m = SINGLE.exec(value); if (m) out[key] = m[1]; }
    else if (value[0] === '"') { const m = DOUBLE.exec(value); if (m) out[key] = m[1].replace(/\\([nrt"\\])/g, (_, c) => ESCAPES[c]); }
    else out[key] = rest.replace(/[ \t]#.*$/s, '').replace(/^[ \t]+|[ \t]+$/g, '');
  }
  return out;
}

/** Reads a .env file into env. A variable that is already set is never replaced. */
export function loadDotEnv(file, env = process.env) {
  if (!existsSync(file)) return;
  for (const [k, value] of Object.entries(parseDotEnv(readFileSync(file, 'utf8')))) if (!Object.hasOwn(env, k)) Object.defineProperty(env, k, { value, enumerable: true, writable: true, configurable: true });
}

/** Google's refusal in words that say what to do. `detail` is for the server log and must already be free of the key. */
function classify(status, data, detail, model) {
  const said = `${data?.error?.status ?? ''} ${data?.error?.message ?? ''} ${JSON.stringify(data?.error?.details ?? '')}`;
  const make = (code, message, as = 502) => Object.assign(new AppError(as, message, code), { detail });
  const badKey = () => make('bad_key', `Google refused the API key. Check GEMINI_API_KEY in .env, then ${RELOAD}.`);
  if (status === 401 || /API_KEY_INVALID|API key not valid|API key expired|API key was reported as leaked/i.test(said)) return badKey();
  // Without billing, the picture models have a quota of zero, which Google reports as "too many requests".
  // The word alone proves nothing in a 429: Google's everyday "slow down" also says "check your plan and billing details".
  if (status === 402 || (status < 500 && status !== 429 && /billing/i.test(said)) || (status === 429 && /\blimit\s*:\s*0\b(?!\.\d)/i.test(said))) return make('billing', 'Google needs billing turned on for this API key. Set it up in Google AI Studio, then tap Retry.');
  if (status === 403 && /SERVICE_DISABLED|API has not been used|not enabled|restrict|PERMISSION_DENIED/i.test(said)) return make('permission', 'Google does not let this API key use Gemini. In Google AI Studio or Cloud Console, check that the Gemini API is enabled for its project and that the key restrictions allow it, then tap Retry.');
  if (status === 403) return badKey();
  if (status === 429) return make('rate_limit', 'Google says too many requests right now. Wait a minute, then tap Retry.', 429);
  if (status === 404) return make('bad_model', `Google does not offer the model "${model}" to this key. Check the model names in .env, then ${RELOAD}.`);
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
    if (monthlyBudgetUsd > 0 && db.monthSpend(m) + est_usd > monthlyBudgetUsd + 1e-9) throw fail(429, `Monthly local budget limit reached. Raise MONTHLY_BUDGET_USD in .env, then ${RELOAD}.`, 'budget_limit');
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
