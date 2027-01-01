// Google by API key: two kinds of call to the Gemini REST API, on the user's own key, each one counted against the
// monthly limit before it is sent.
import { RELOAD, isHeavy } from './ai-config.mjs';
import { AppError, redact } from './errors.mjs';
import { checkRender } from './files.mjs';
import { actualTextUsd, estimateTextUsd, imageUsd } from './pricing.mjs';
import { createSpend } from './spend.mjs';

const BASE = 'https://generativelanguage.googleapis.com/v1beta/models';
const MAX_OUT = 4096;
/** Google stopped this answer on purpose. Whatever came with it is not to be used. */
const WITHHELD = ['SAFETY', 'RECITATION', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'SPII', 'IMAGE_SAFETY', 'IMAGE_PROHIBITED_CONTENT', 'IMAGE_RECITATION'];
/** Google's refusal in words that say what to do. `detail` is for the server log and must already be free of the key. */
function classify(status, data, detail, model, kind) {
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
  if (status === 404) return make('bad_model', `Google does not offer the model "${model}" to this key. ${kind === 'text' ? 'Pick another one in Settings, or check' : 'Check'} the model names in .env, then ${RELOAD}.`);
  if (status >= 500) return make('provider', 'Gemini has a problem right now. Tap Retry in a moment.');
  return make('provider', 'Gemini did not accept this request. Try again or tweak the request.');
}

export function createGemini({ apiKey, fetchImpl = globalThis.fetch, db, monthlyBudgetUsd = 10, now = () => new Date() }) {
  const spending = createSpend({ db, monthlyBudgetUsd, now }), clean = (s) => redact(s, apiKey ? [apiKey] : []);
  const fail = (status, message, code, detail) => Object.assign(new AppError(status, message, code), detail ? { detail: clean(detail) } : {});

  async function call({ kind, model, estUsd, actualUsd, prompt, images, generationConfig, signal, timeoutMs }) {
    if (signal?.aborted) throw fail(499, 'Stopped.', 'stopped');
    const spend = spending.reserve(kind, model, estUsd);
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
      if (res.status >= 400 && res.status < 500 && isJson) spending.settle(spend, 'released', 0); // refused before any work was done
      throw classify(res.status, data, clean(`HTTP ${res.status}: ${data?.error?.message ?? text.slice(0, 300)}`), model, kind);
    }
    if (!isJson) throw fail(502, 'Gemini gave an answer this app could not read. Tap Retry.', 'provider', 'the answer was not JSON');
    spending.settle(spend, 'settled', actualUsd(data));
    const candidate = data.candidates?.[0], blockReason = data.promptFeedback?.blockReason, finishReason = candidate?.finishReason;
    return { finishReason, why: `blockReason ${blockReason ?? 'none'}, finishReason ${finishReason ?? 'none'}`, parts: blockReason || WITHHELD.includes(finishReason) ? [] : (candidate?.content?.parts ?? []).filter((p) => !p.thought) };
  }

  return {
    /** A question about pictures. Resolves to the text of the answer, which should be JSON; the caller checks it. */
    async askJson({ model, effort, prompt, images = [], signal, timeoutMs = isHeavy(effort) ? 240_000 : 90_000 }) {
      const maxOut = isHeavy(effort) ? 4 * MAX_OUT : MAX_OUT, estUsd = estimateTextUsd(model, prompt.length, images.length, maxOut, now()); // thinking counts as output
      const { finishReason, why, parts } = await call({
        kind: 'text', model, prompt, images, signal, timeoutMs, estUsd,
        actualUsd: (d) => actualTextUsd(model, d.usageMetadata, now()) ?? estUsd,
        generationConfig: { responseMimeType: 'application/json', maxOutputTokens: maxOut, ...(effort && { thinkingConfig: { thinkingLevel: effort.toUpperCase() } }) },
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
