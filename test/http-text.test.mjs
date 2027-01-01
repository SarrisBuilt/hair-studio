import test from 'node:test';
import assert from 'node:assert/strict';
import { createAi } from '../src/ai.mjs';
import { readAi } from '../src/ai-config.mjs';
import { openDb } from '../src/db.mjs';
import { actualOtherUsd, estimateOtherUsd } from '../src/pricing.mjs';
import { ANALYSIS_SCHEMA, BARBER_SCHEMA, readAnalysis } from '../src/prompts.mjs';
import { ANALYSIS, errorAnswer, hang } from '../support/helpers.mjs';

const PHOTOS = [{ mimeType: 'image/jpeg', data: 'QUFB' }, { mimeType: 'image/webp', data: 'QkJC' }], KEYS = { GEMINI_API_KEY: 'key-gemini-1', OPENAI_API_KEY: 'key-openai-2', ANTHROPIC_API_KEY: 'key-anthropic-3', AI_API_KEY: 'key-own-4' };
const chat = (text = JSON.stringify(ANALYSIS), more = {}) => Response.json({ choices: [{ message: { content: text }, finish_reason: 'stop', ...more }], usage: { prompt_tokens: 1000, completion_tokens: 500, total_tokens: 1500 } });
const claude = (text = JSON.stringify(ANALYSIS), more = {}) => Response.json({ content: [{ type: 'thinking', thinking: 'x' }, { type: 'text', text }], stop_reason: 'end_turn', usage: { input_tokens: 1000, output_tokens: 500 }, ...more });
/** The whole AI layer with every key set and one provider picked, and `answer` as its fetch. */
function client(t, provider, answer, { settings = {}, ...opts } = {}) {
  const sent = [], db = openDb(':memory:'); t.after(() => db.close());
  const ai = createAi({ config: readAi({ ...KEYS, TEXT_PROVIDER: provider, ...settings }), db, monthlyBudgetUsd: 100, dataDir: '/nowhere', fetchImpl: async (url, init) => { sent.push({ url, init, headers: Object.fromEntries(init.headers instanceof Headers ? init.headers : Object.entries(init.headers)), body: JSON.parse(init.body) }); return answer(url, init); }, ...opts });
  const ask = (o = {}) => ai.askJson({ route: ai.pick('text', o), prompt: 'what is this', images: PHOTOS, schema: ANALYSIS_SCHEMA, signal: o.signal });
  return { ai, db, sent, ask, rows: () => db.all('SELECT status, kind, model, est_usd, actual_usd FROM spend_events ORDER BY rowid').map((r) => ({ ...r })) };
}
const own = { AI_BASE_URL: 'http://127.0.0.1:11434/v1', TEXT_MODEL: 'llava' };
const failure = async (promise) => { try { await promise; } catch (e) { return e; } throw new Error('it should have failed'); };
const carries = (request, mine) => { const s = JSON.stringify([request.url, request.headers, request.body]); return Object.values(KEYS).filter((k) => s.includes(k)).join() === mine; };

test('openai: the photos as data addresses, a strict answer shape, its own key and nobody else\'s', async (t) => {
  const { ask, sent, rows } = client(t, 'openai', () => chat()); assert.equal(readAnalysis(await ask()).face_shape, 'Oval');
  const [{ url, init, headers, body }] = sent; assert.equal(url, 'https://api.openai.com/v1/chat/completions'); assert.deepEqual([init.method, init.redirect, headers.authorization, body.model, body.max_completion_tokens], ['POST', 'error', 'Bearer key-openai-2', 'gpt-6-luna', 8192]);
  assert.deepEqual(body.messages, [{ role: 'user', content: [{ type: 'text', text: 'Image 1:' }, { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,QUFB', detail: 'high' } }, { type: 'text', text: 'Image 2:' }, { type: 'image_url', image_url: { url: 'data:image/webp;base64,QkJC', detail: 'high' } }, { type: 'text', text: 'what is this' }] }]);
  assert.deepEqual(body.response_format, { type: 'json_schema', json_schema: { name: 'hair_analysis', strict: true, schema: ANALYSIS_SCHEMA.schema } }); assert.ok(carries(sent[0], KEYS.OPENAI_API_KEY));
  const [row] = rows(); assert.deepEqual([row.status, row.kind, row.model], ['settled', 'text', 'gpt-6-luna']); assert.ok(Math.abs(row.actual_usd - 0.00035) < 1e-9 && row.est_usd > row.actual_usd);
});
test('anthropic: the photos as base64 blocks, the shape in output_config, thinking left out', async (t) => {
  const { ask, sent, rows } = client(t, 'anthropic', () => claude('{"a":1}')); assert.equal(await ask({ model: 'claude-opus-5-5' }), '{"a":1}');
  const [{ url, headers, body }] = sent; assert.equal(url, 'https://api.anthropic.com/v1/messages'); assert.deepEqual([headers['x-api-key'], headers['anthropic-version'], headers.authorization, body.model], [KEYS.ANTHROPIC_API_KEY, '2023-06-01', undefined, 'claude-opus-5-5']);
  assert.deepEqual(body.messages[0].content, [{ type: 'text', text: 'Image 1:' }, { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'QUFB' } }, { type: 'text', text: 'Image 2:' }, { type: 'image', source: { type: 'base64', media_type: 'image/webp', data: 'QkJC' } }, { type: 'text', text: 'what is this' }]);
  assert.deepEqual(body.output_config, { format: { type: 'json_schema', schema: ANALYSIS_SCHEMA.schema } }); assert.ok(carries(sent[0], KEYS.ANTHROPIC_API_KEY)); assert.equal(rows()[0].status, 'settled');
});
test('gemini: the same request as ever', async (t) => {
  const { ask, sent } = client(t, 'gemini', () => Response.json({ candidates: [{ content: { parts: [{ text: '{"a":1}' }] } }] })); assert.equal(await ask(), '{"a":1}'); assert.match(sent[0].url, /models\/gemini-3\.5-flash-lite:generateContent$/);
  assert.deepEqual(sent[0].body.contents[0].parts, [...PHOTOS.map((inlineData) => ({ inlineData })), { text: 'what is this' }]); assert.ok(carries(sent[0], KEYS.GEMINI_API_KEY));
});
test('effort: every level goes out in the provider\'s own words, "default" is not sent at all, and a heavy one gets more room', async (t) => {
  const google = () => Response.json({ candidates: [{ content: { parts: [{ text: '{"a":1}' }] } }] }), usual = ['low', 'medium', 'high', 'xhigh'];
  for (const [provider, answer, model, levels, sent, room, settings] of [
    ['openai', chat, 'gpt-6-luna', usual, (b) => b.reasoning_effort, (b) => b.max_completion_tokens, {}], ['openai', chat, 'gpt-6.2-sol', usual, (b) => b.reasoning_effort, (b) => b.max_completion_tokens, {}], ['local', chat, 'llava', usual, (b) => b.reasoning_effort, (b) => b.max_tokens, own],
    ['anthropic', claude, 'claude-sonnet-4-6', ['low', 'medium', 'high', 'max'], (b) => b.output_config.effort, (b) => b.max_tokens, {}], ...['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-sonnet-5-6', 'claude-opus-5-6'].map((m) => ['anthropic', claude, m, [...usual, 'max'], (b) => b.output_config.effort, (b) => b.max_tokens, {}]),
    ...[['gemini-3.5-flash-lite', ['minimal', 'low', 'medium', 'high']], ['gemini-3.8-flash', ['low', 'medium', 'high']]].map(([m, own]) => ['gemini', google, m, own, (b) => b.generationConfig.thinkingConfig?.thinkingLevel, (b) => b.generationConfig.maxOutputTokens, {}]),
  ]) {
    const c = client(t, provider, () => answer(), { settings }), ask = async (o) => { await c.ask({ model, ...o }); return c.sent.at(-1).body; };
    for (const effort of levels) assert.equal(sent(await ask({ effort })), provider === 'gemini' ? effort.toUpperCase() : effort, `${model} ${effort}`); // Google's names are in capitals
    for (const effort of ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'].filter((x) => !levels.includes(x))) assert.throws(() => c.ai.pick('text', { model, effort }), { status: 400 }, `${model} ${effort}`); for (const o of [{ effort: 'default' }, {}]) { const b = await ask(o); assert.equal(sent(b), undefined, model); assert.doesNotMatch(JSON.stringify(b), /effort|thinking|"default"/); }
    assert.equal(room(await ask({ effort: 'high' })), 4 * room(await ask({ effort: 'low' }))); for (const effort of ['ultra', 'none', '', 5, null]) assert.throws(() => c.ai.pick('text', { model, effort }), { status: 400 }, String(effort));
  }
  for (const [provider, answer] of [['openai', chat], ['anthropic', claude], ['gemini', google]]) { const m = client(t, provider, () => answer(), { settings: { TEXT_MODEL: 'my-model' } }); await m.ask(); await m.ask({ effort: 'default' }); for (const s of m.sent) assert.doesNotMatch(JSON.stringify(s.body), /effort|thinking/, provider); assert.throws(() => m.ai.pick('text', { effort: 'low' }), { status: 400 }); }
  const c = client(t, 'anthropic', () => claude()); await c.ask({ model: 'claude-haiku-4-5' }); assert.deepEqual(Object.keys(c.sent[0].body.output_config), ['format']); assert.throws(() => c.ai.pick('text', { model: 'claude-haiku-4-5', effort: 'low' }), { status: 400 });
});
test('a server of your own: its address, its key or none, and what it costs', async (t) => {
  let c = client(t, 'local', () => chat(), { settings: { ...own, AI_API_KEY: '', AI_COST_PER_CALL_USD: '0' }, monthlyBudgetUsd: 0.0001 }); await c.ask(); assert.deepEqual([c.sent[0].url, c.sent[0].headers.authorization, c.sent[0].body.max_tokens, c.rows()[0].actual_usd], ['http://127.0.0.1:11434/v1/chat/completions', undefined, 8192, 0]); assert.ok(carries(c.sent[0], '')); assert.equal(c.sent[0].body.messages[0].content[1].image_url.url, 'data:image/jpeg;base64,QUFB');
  c = client(t, 'compatible', () => chat(), { settings: own }); await c.ask(); assert.equal(c.sent[0].headers.authorization, 'Bearer key-own-4'); assert.ok(c.rows()[0].actual_usd > 0.01); // nobody said it is free
});
test('a server of your own: auto asks once more without the shape, only when the shape was the trouble', async (t) => {
  const modes = (c) => c.sent.map((s) => s.body.response_format?.type ?? 'none');
  let n = 0, c = client(t, 'local', () => (n++ ? chat() : errorAnswer(400, "response_format 'json_schema' is not supported")), { settings: own }); await c.ask(); assert.deepEqual(modes(c), ['json_schema', 'json_object']); assert.deepEqual(c.rows().map((r) => r.status), ['released', 'settled']);
  c = client(t, 'local', () => errorAnswer(400, 'prompt too long'), { settings: own }); await failure(c.ask()); assert.deepEqual(modes(c), ['json_schema']);
  for (const [AI_OUTPUT_MODE, want] of [['json_object', 'json_object'], ['prompt', 'none'], ['json_schema', 'json_schema']]) { c = client(t, 'local', () => chat(), { settings: { ...own, AI_OUTPUT_MODE } }); await c.ask(); assert.deepEqual(modes(c), [want]); }
});
test('refusals and broken answers are plain failures, on the provider that was asked and no other', async (t) => {
  for (const [provider, answer, code, status, words] of [
    ['openai', () => errorAnswer(401, 'bad key key-openai-2'), 'bad_key', 'released', /OpenAI API refused the API key/], ['anthropic', () => errorAnswer(404, 'x'), 'bad_model', 'released', /claude-sonnet-4-6/], ['openai', () => errorAnswer(429, 'slow'), 'rate_limit', 'released', /Wait a minute/],
    ['openai', () => errorAnswer(500, 'key-openai-2 oops'), 'provider', 'reserved', /HTTP 500/], ['openai', () => new Response('<html>'), 'provider', 'reserved', /could not read/], ['openai', () => chat('', { message: { refusal: 'no' } }), 'no_answer', 'settled', /declined/], ['openai', () => chat('{', { finish_reason: 'length' }), 'too_long', 'settled', /ran out of room/], ['anthropic', () => claude('', { content: [] }), 'no_answer', 'settled', /did not answer/],
    ['anthropic', () => { throw Object.assign(new Error('x'), { cause: { code: 'ECONNREFUSED' } }); }, 'network', 'released', /Could not reach/], ['anthropic', () => { throw new Error('cut off key-anthropic-3'); }, 'network', 'reserved', /Could not reach/], ['openai', () => new Response('x'.repeat(3 * 1024 * 1024)), 'too_large', 'reserved', /too large/],
  ]) {
    const c = client(t, provider, answer), e = await failure(c.ask()); assert.equal(e.code, code, e.message); assert.match(e.message, words); assert.deepEqual([c.sent.length, c.rows()[0].status], [1, status], e.message);
    for (const k of Object.values(KEYS)) assert.ok(!`${e.message} ${e.detail} ${e.stack}`.includes(k));
  }
});
test('stopped, over the limit, or a key that cannot be sent', async (t) => {
  const stop = new AbortController(); let c = client(t, 'openai', hang); const waiting = failure(c.ask({ signal: stop.signal })); stop.abort(); assert.equal((await waiting).code, 'stopped'); assert.equal(c.rows()[0].status, 'reserved');
  c = client(t, 'openai', () => chat(), { monthlyBudgetUsd: 0.001 }); assert.equal((await failure(c.ask())).code, 'budget_limit'); assert.equal(c.sent.length, 0);
  c = client(t, 'openai', () => chat(), { settings: { OPENAI_API_KEY: 'bad key' } }); assert.equal((await failure(c.ask())).code, 'bad_key'); assert.deepEqual([c.sent.length, c.rows().length], [0, 0]);
});
test('what the other providers cost: known prices, and careful ones for the rest', () => {
  const s = (provider, costPerCallUsd = null) => ({ provider, costPerCallUsd }), u = { input: 1e6, output: 1e6 }, near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);
  near(actualOtherUsd(s('openai'), 'gpt-6-luna', u), 0.6); near(actualOtherUsd(s('anthropic'), 'claude-opus-5-5', u), 24); for (const [p, m] of [['openai', 'new'], ['openai', 'constructor'], ['openai-compatible', 'gpt-6-luna']]) near(actualOtherUsd(s(p), m, u), 60);
  for (const bad of [undefined, null, {}, { input: 0, output: 5 }, { input: 5, output: 5, total: 11 }, { input: '5', output: 5 }]) assert.equal(actualOtherUsd(s('openai'), 'gpt-6-luna', bad), null); assert.equal(estimateOtherUsd(s('x', 0.02), 'm', { chars: 1, images: 1, maxOut: 1 }), 0.02);
});
test('the answer shapes are ones every provider accepts', () => {
  const check = (n) => { if (n.type === 'object') { assert.equal(n.additionalProperties, false); assert.deepEqual(n.required, Object.keys(n.properties)); Object.values(n.properties).forEach(check); } else if (n.type === 'array') check(n.items); else assert.equal(n.type, 'string'); for (const k of Object.keys(n)) assert.ok(['type', 'properties', 'required', 'additionalProperties', 'items', 'enum'].includes(k), k); };
  for (const { name, schema } of [ANALYSIS_SCHEMA, BARBER_SCHEMA]) { assert.match(name, /^\w+$/); check(schema); }
});
test('a model added in Settings runs on every API under its own name, at the price of one nobody knows, or at the one set for your own server', async (t) => {
  const google = () => Response.json({ candidates: [{ content: { parts: [{ text: '{"a":1}' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 500 } });
  for (const [provider, id, answer, usd, settings] of [
    ['gemini', 'gemini-2.5-pro', google, 0.008], ['openai', 'gpt-5.4', chat, 0.035], ['anthropic', 'claude-opus-4-6', claude, 0.035], // the prices of a model that is not listed: 2 and 12, or 10 and 50, for a million tokens
    ['openai-compatible', 'maker/vision:free', chat, 0.035, own], ['openai-compatible', 'llama3.2-vision:11b', chat, 0, { ...own, AI_COST_PER_CALL_USD: '0' }], ['openai-compatible', 'llama3.2-vision:11b', chat, 0.02, { ...own, AI_COST_PER_CALL_USD: '0.02' }],
  ]) {
    const { ai, ask, sent, rows } = client(t, provider, () => answer('{"a":1}'), { settings }), name = `${provider} ${id} ${usd}`; assert.throws(() => ask({ model: id }), { code: 'ai_choice' }, name); await ai.save({ text_api_models: { [provider]: { add: id } }, text: { mode: 'api', provider, model: id } });
    assert.equal(await ask(), '{"a":1}', name); const [{ url, body }] = sent, [row] = rows(); assert.deepEqual([sent.length, row.model, row.status], [1, id, 'settled'], name); assert.ok(Math.abs(row.actual_usd - usd) < 1e-9 && (usd === 0 || settings?.AI_COST_PER_CALL_USD ? row.est_usd === usd : row.est_usd > usd), `${name}: ${JSON.stringify(row)}`);
    if (provider === 'gemini') { assert.equal(new URL(url).pathname, `/v1beta/models/${id}:generateContent`); assert.equal(body.generationConfig.thinkingConfig, undefined); } else { assert.equal(body.model, id, name); assert.ok(!('reasoning_effort' in body) && !body.output_config?.effort, name); } // no level is made up for it
  }
  const broke = client(t, 'openai', () => chat(), { monthlyBudgetUsd: 0.1 }); await broke.ai.save({ text_api_models: { openai: { add: 'gpt-5.4' } }, text: { provider: 'openai', model: 'gpt-5.4' } }); await assert.rejects(broke.ask(), { code: 'budget_limit' }); assert.equal(broke.sent.length, 0);
  const free = client(t, 'openai-compatible', () => chat(), { monthlyBudgetUsd: 0.1, settings: { ...own, AI_COST_PER_CALL_USD: '0' } }); await free.ai.save({ text_api_models: { 'openai-compatible': { add: 'x:y' } }, text: { provider: 'openai-compatible', model: 'x:y' } }); await free.ask(); assert.equal(free.sent.length, 1);
});
