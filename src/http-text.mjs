// A question about photos to OpenAI, Anthropic or any server that speaks the OpenAI API: plain fetch, on the user's own
// key, each request counted against the monthly limit before it is sent. (Google has a file of its own, gemini.mjs.)
import { RELOAD, isHeavy } from './ai-config.mjs';
import { AppError, redact } from './errors.mjs';
import { actualOtherUsd, estimateOtherUsd } from './pricing.mjs';
import { createSpend } from './spend.mjs';

const MAX_OUT = 8192, MAX_REPLY = 2 * 1024 * 1024;
/** Network errors that can only happen before a single byte of the request has left. */
const NEVER_SENT = ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT'];

/** The body of a reply as text, or null when it is larger than MAX_REPLY. The rest of such a reply is never read. */
async function readReply(res) {
  if (!res.body) return '';
  const reader = res.body.getReader(), parts = [];
  for (let size = 0; ;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(parts).toString('utf8');
    size += value.length; if (size > MAX_REPLY) { reader.cancel().catch(() => {}); return null; }
    parts.push(value);
  }
}
/** The error message fields of a reply, or "" when it has none. */
function upstreamError(json) {
  const body = (Array.isArray(json) ? json[0] : json) ?? {}, e = body.error !== null && typeof body.error === 'object' ? body.error : { message: body.error ?? body.message };
  const t = (v) => (typeof v === 'string' ? v : '');
  return { message: t(e.message), about: [e.message, e.param, e.code].map(t).join(' ') };
}
// Both halves must match, so a bad model or a too long prompt is not mistaken for a server without this response format.
const NAMES_FORMAT = /response[ _]format|json_schema/i;
const SAYS_UNSUPPORTED = /unsupported|(?:not|n't) (?:currently )?support|unavailable|not (?:available|allowed|permitted|implemented)|unknown|unrecogni[sz]ed|unexpected|extra inputs|must be (?:one of|'|")|should be '/i;

// ---- one adapter per provider: the request it wants, and where its answer keeps things ----
// read() returns { text, usage, stop }, where stop is 'refused', 'length' or null. The prompts call the photos "Image 1", "Image 2" and so on.
const sum = (...n) => n.reduce((a, b) => a + (b ?? 0), 0);
const chat = (url, limit) => ({
  request: ({ source, model, effort, prompt, images, schema, mode, maxOut }) => ({
    url: url(source),
    // Only this provider's own key ever goes here.
    headers: source.apiKey ? { Authorization: `Bearer ${source.apiKey}` } : {},
    body: {
      model, [limit]: maxOut, ...(effort && { reasoning_effort: effort }),
      messages: [{ role: 'user', content: [...images.flatMap((p, i) => [{ type: 'text', text: `Image ${i + 1}:` }, { type: 'image_url', image_url: { url: `data:${p.mimeType};base64,${p.data}`, detail: 'high' } }]), { type: 'text', text: prompt }] }],
      ...(mode === 'json_schema' && { response_format: { type: 'json_schema', json_schema: { name: schema.name, strict: true, schema: schema.schema } } }),
      ...(mode === 'json_object' && { response_format: { type: 'json_object' } }),
    },
  }),
  read(reply) {
    const c = reply.choices?.[0], content = c?.message?.content ?? '', u = reply.usage, parts = Array.isArray(content) ? content : [{ text: String(content) }];
    return {
      text: parts.map((p) => p?.text ?? '').join(''),
      usage: u && { input: u.prompt_tokens, output: u.completion_tokens, total: u.total_tokens },
      stop: c?.message?.refusal || c?.finish_reason === 'content_filter' || parts.some((p) => p?.type === 'refusal') ? 'refused' : c?.finish_reason === 'length' ? 'length' : null,
    };
  },
});
const ADAPTERS = {
  openai: chat(() => 'https://api.openai.com/v1/chat/completions', 'max_completion_tokens'),
  'openai-compatible': chat((source) => `${source.baseUrl}/chat/completions`, 'max_tokens'),
  anthropic: {
    request: ({ source, model, effort, prompt, images, schema, maxOut }) => ({
      url: 'https://api.anthropic.com/v1/messages',
      headers: { 'x-api-key': source.apiKey, 'anthropic-version': '2023-06-01' },
      body: {
        model, max_tokens: maxOut,
        messages: [{ role: 'user', content: [...images.flatMap((p, i) => [{ type: 'text', text: `Image ${i + 1}:` }, { type: 'image', source: { type: 'base64', media_type: p.mimeType, data: p.data } }]), { type: 'text', text: prompt }] }],
        output_config: { format: { type: 'json_schema', schema: schema.schema }, ...(effort && { effort }) },
      },
    }),
    read(reply) {
      const u = reply.usage;
      return {
        text: (reply.content ?? []).filter((b) => b.type === 'text').map((b) => b.text ?? '').join(''),
        usage: u && { input: sum(u.input_tokens, u.cache_creation_input_tokens, u.cache_read_input_tokens), output: u.output_tokens },
        stop: reply.stop_reason === 'refusal' ? 'refused' : reply.stop_reason === 'max_tokens' ? 'length' : null,
      };
    },
  },
};

/** secrets: every configured key, so that none can end up in a message or the log. */
export function createHttpText({ fetchImpl = globalThis.fetch, db, monthlyBudgetUsd, now, secrets = [] }) {
  const spending = createSpend({ db, monthlyBudgetUsd, now }), clean = (s) => redact(s, secrets).replace(/[\s\p{Cc}]+/gu, ' ').trim();
  /** detail is for the server log only. Both texts are free of keys. */
  const fail = (status, message, code, detail = '') => Object.assign(new AppError(status, message, code), { detail: clean(detail).slice(0, 600) });

  function classify({ label, provider }, model, status, said) {
    const detail = `HTTP ${status}: ${said}`, why = clean(said).slice(0, 200);
    if (status === 401 || status === 403) return fail(502, `${label} refused the API key. Check it in .env, then ${RELOAD}.`, 'bad_key', detail);
    if (status === 404) return fail(502, provider === 'openai-compatible' ? `The AI server does not know this address or model. Check AI_BASE_URL, including its prefix such as /v1, and the model names in .env, then ${RELOAD}. A model added in Settings can be changed there.` : `${label} does not offer the model "${model}" to this key. Pick another one, or check the model names in .env.`, 'bad_model', detail);
    if (status === 429) return fail(429, `${label} says too many requests, or no credit left. Wait a minute, then tap Retry.`, 'rate_limit', detail);
    return fail(502, `${label} returned an error (HTTP ${status})${why ? `: ${why}` : '.'}`, 'provider', detail);
  }

  /** One request, with its own reservation. Until there is a clear answer the reservation stays: the work may have been done, and billed. */
  async function send({ source, model, effort, prompt, images, schema, mode, signal, timeoutMs }) {
    if (signal?.aborted) throw fail(499, 'Stopped.', 'stopped');
    const { label } = source, maxOut = isHeavy(effort) ? 4 * MAX_OUT : MAX_OUT, asked = ADAPTERS[source.provider].request({ source, model, effort, prompt, images, schema, mode, maxOut }); // thinking counts as output
    let headers; try { headers = new Headers({ 'Content-Type': 'application/json', ...asked.headers }); } catch { throw fail(502, 'The API key has characters that cannot be sent. Check it in .env.', 'bad_key'); }
    const est = estimateOtherUsd(source, model, { chars: prompt.length + JSON.stringify(schema).length * 2, images: images.length, maxOut });
    const spend = spending.reserve('text', model, est), timeout = AbortSignal.timeout(timeoutMs);
    let res, raw;
    try {
      // Following a redirect could hand the key and the photos to another host.
      res = await fetchImpl(asked.url, { method: 'POST', headers, body: JSON.stringify(asked.body), redirect: 'error', signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
      raw = await readReply(res);
    } catch (e) {
      if (signal?.aborted) throw fail(499, 'Stopped.', 'stopped');
      if (timeout.aborted || e?.name === 'TimeoutError') throw fail(504, `${label} took too long to answer. Tap Retry.`, 'timeout', `no answer in ${timeoutMs} ms`);
      const why = e?.cause?.code ?? e?.code ?? '';
      if (!res && NEVER_SENT.includes(why)) spending.settle(spend, 'released', 0);
      throw fail(502, `Could not reach ${label}. Check the server's connection, then tap Retry.`, 'network', `${e?.message ?? e} ${why}`);
    }
    // Whatever its status says: what was billed for it is unknown, so the reservation stays.
    if (raw === null) throw fail(502, `${label} returned a response that was too large.`, 'too_large', `HTTP ${res.status}`);
    let json = null; try { json = JSON.parse(raw); } catch { /* a proxy's error page, or a cut-off answer */ }
    const isJson = json !== null && typeof json === 'object';
    if (!res.ok || !isJson || json.error) { // some gateways report a failure with status 200
      if (isJson && res.status >= 400 && res.status < 500) spending.settle(spend, 'released', 0); // refused before any work was done
      if (res.ok && !isJson) throw fail(502, `${label} gave an answer this app could not read. Tap Retry.`, 'provider', 'the answer was not JSON');
      const { message, about } = upstreamError(json);
      throw Object.assign(classify(source, model, res.status, message), { formatUnsupported: res.status === 400 && NAMES_FORMAT.test(about) && SAYS_UNSUPPORTED.test(about) });
    }
    const answer = ADAPTERS[source.provider].read(json), actual = actualOtherUsd(source, model, answer.usage);
    if (actual !== null) spending.settle(spend, 'settled', actual); // without usable counts the estimate stands
    return answer;
  }

  return {
    /** Resolves to the text of the answer, which should be JSON; the caller checks it. */
    async askJson({ source, model, effort, prompt, images, schema, signal, timeoutMs = isHeavy(effort) ? 240_000 : 90_000 }) {
      const { label, outputMode } = source, ask = (mode) => send({ source, model, effort, prompt, images, schema, mode, signal, timeoutMs });
      let answer;
      if (outputMode !== 'auto') answer = await ask(outputMode);
      else {
        try { answer = await ask('json_schema'); } catch (e) {
          if (!e.formatUnsupported) throw e;
          answer = await ask('json_object'); // once, and with its own place in the budget
        }
      }
      if (answer.stop === 'refused') throw fail(502, `${label} declined to answer for this photo. Try another photo.`, 'no_answer', 'refused');
      if (answer.stop === 'length') throw fail(502, `${label} ran out of room before it finished its answer. Tap Retry, or pick another model.`, 'too_long');
      if (!answer.text.trim()) throw fail(502, `${label} did not answer for this photo. Try another photo.`, 'no_answer');
      return answer.text;
    },
  };
}
