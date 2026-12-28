import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { openDb } from '../src/db.mjs';
import { createGemini, loadDotEnv } from '../src/gemini.mjs';
import { AS_OF, actualTextUsd, estimateTextUsd, imageUsd } from '../src/pricing.mjs';
import { KEY, USAGE, errorAnswer, hang, imageAnswer, jpeg, tempDir, textAnswer } from '../support/helpers.mjs';

const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);
const photo = (n = 1) => Array.from({ length: n }, (_, i) => ({ mimeType: 'image/jpeg', data: Buffer.from(`photo ${i}`).toString('base64') }));
const draw = { model: 'gemini-3.1-flash-image', prompt: 'a crop', images: photo(2), aspectRatio: '3:4' }, question = { model: 'gemini-2.5-flash', prompt: 'what is this', images: photo() };
const DRAW_USD = 0.067 + 2 * 0.002;

/** A Gemini client on its own database, with `answer` as its fetch. */
function client(t, answer, { file = ':memory:', ...opts } = {}) {
  const sent = [], db = openDb(file); t.after(() => { if (db.raw.isOpen) db.close(); });
  const gemini = createGemini({ apiKey: KEY, db, fetchImpl: async (url, init) => { sent.push({ url, init, body: JSON.parse(init.body) }); return answer(url, init); }, ...opts });
  return { gemini, db, sent, rows: () => db.all('SELECT status, est_usd, actual_usd, kind, model, month FROM spend_events ORDER BY rowid').map((r) => ({ ...r })) };
}
const failure = async (promise) => { try { await promise; } catch (e) { return e; } throw new Error('it should have failed'); };

test('prices: the table, the photo allowance and careful fallbacks', () => {
  assert.equal(AS_OF, '2026-12-27');
  near(imageUsd('gemini-3.1-flash-image'), 0.067); near(imageUsd('gemini-3-pro-image', '1K'), 0.134); near(imageUsd('gemini-3-pro-image', '1K', 3), 0.14);
  for (const m of ['something-new', 'constructor']) assert.ok(imageUsd(m) >= 0.134, m);
  const u = { promptTokenCount: 1e6, candidatesTokenCount: 5e5, thoughtsTokenCount: 5e5 }, now = new Date('2026-12-27');
  near(actualTextUsd('gemini-2.5-flash', u, now), 2.80); near(actualTextUsd('gemini-3.8-flash', u, now), 4.50); near(actualTextUsd('unknown', u, now), 14);
  near(actualTextUsd('gemini-3.8-flash', u, new Date('2027-01-01')), 9); // the change Google has announced
  const est = estimateTextUsd('gemini-2.5-flash', 3000, 2, 4096, now); assert.ok(est > actualTextUsd('gemini-2.5-flash', { promptTokenCount: 750 + 2 * 1548, candidatesTokenCount: 4096 }, now)); assert.ok(est < 0.02);
});

test('token counts that are missing or make no sense never make a call look free', async (t) => {
  const bad = [undefined, null, {}, { promptTokenCount: 1000 }, { candidatesTokenCount: 500 }, { promptTokenCount: 0, candidatesTokenCount: 500 }, { promptTokenCount: 1000, candidatesTokenCount: 0, thoughtsTokenCount: 0 }, { promptTokenCount: 1000, thoughtsTokenCount: 500 }, { promptTokenCount: 1000, thoughtsTokenCount: 1, totalTokenCount: 5000 }, { promptTokenCount: 1000, candidatesTokenCount: 500, totalTokenCount: 5000 }, { promptTokenCount: -1, candidatesTokenCount: 5 }, { promptTokenCount: 1000, candidatesTokenCount: 500, thoughtsTokenCount: -400 }, { promptTokenCount: '1000', candidatesTokenCount: 500 }, { promptTokenCount: 1000, candidatesTokenCount: '500' }];
  for (const usageMetadata of bad) {
    assert.equal(actualTextUsd('gemini-3.5-flash-lite', usageMetadata), null, JSON.stringify(usageMetadata));
    const { gemini, rows } = client(t, () => textAnswer('{}', { usageMetadata })); await gemini.askJson(question); const [row] = rows(); assert.equal(row.status, 'settled'); assert.ok(row.est_usd > 0.01); assert.equal(row.actual_usd, row.est_usd, JSON.stringify(usageMetadata));
  }
  for (const u of [{ promptTokenCount: 1000, candidatesTokenCount: 500 }, { promptTokenCount: 1000, candidatesTokenCount: 300, thoughtsTokenCount: 200, totalTokenCount: 1500 }]) near(actualTextUsd('gemini-3.5-flash-lite', u), 0.00155);
});

test('.env fills gaps only, and a missing file is fine', (t) => {
  const file = path.join(tempDir(t), '.env'), env = { PORT: '1', EMPTY: '' };
  writeFileSync(file, '# note\nPORT=2\nEMPTY=x\nGEMINI_API_KEY="abc"\nexport HOST=127.0.0.1\n'); loadDotEnv(file, env); loadDotEnv(`${file}.none`, env);
  assert.deepEqual(env, { PORT: '1', EMPTY: '', GEMINI_API_KEY: 'abc', HOST: '127.0.0.1' });
});

test('askJson: the request, the answer without the thinking, and the settled price', async (t) => {
  const { gemini, sent, rows } = client(t, () => textAnswer('{"a":1}'));
  assert.equal(await gemini.askJson(question), '{"a":1}');
  const [{ url, init, body }] = sent;
  assert.equal(url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent'); assert.ok(!url.includes(KEY));
  assert.deepEqual([init.method, init.redirect, init.headers['x-goog-api-key'], init.headers['Content-Type']], ['POST', 'error', KEY, 'application/json']);
  assert.deepEqual(body, { contents: [{ role: 'user', parts: [{ inlineData: photo()[0] }, { text: 'what is this' }] }], generationConfig: { responseMimeType: 'application/json', maxOutputTokens: 4096 } });
  const [row] = rows(); assert.deepEqual([row.status, row.kind, row.model], ['settled', 'text', 'gemini-2.5-flash']); near(row.actual_usd, (USAGE.promptTokenCount * 0.3 + 600 * 2.5) / 1e6); assert.ok(row.est_usd > row.actual_usd);
  near(gemini.budget().spent_usd, Math.round(row.actual_usd * 1e4) / 1e4);
});

test('renderImage: the request, pictures before words, and bytes that were checked', async (t) => {
  const { gemini, sent, rows } = client(t, () => imageAnswer());
  const made = await gemini.renderImage(draw); assert.deepEqual([made.bytes.length, made.mime, made.ext], [9000, 'image/jpeg', 'jpg']); // Gemini called it a PNG
  assert.deepEqual(sent[0].body, { contents: [{ role: 'user', parts: [...photo(2).map((inlineData) => ({ inlineData })), { text: 'a crop' }] }], generationConfig: { responseModalities: ['IMAGE', 'TEXT'], imageConfig: { aspectRatio: '3:4', imageSize: '1K' } } });
  const [row] = rows(); assert.deepEqual([row.status, row.kind], ['settled', 'image']); near(row.actual_usd, DRAW_USD);
  await gemini.renderImage({ ...draw, model: 'gemini-3-pro-image' }); assert.match(sent[1].url, /gemini-3-pro-image:generateContent$/); near(rows()[1].actual_usd, 0.138);
  await gemini.renderImage({ ...draw, model: 'odd/../name?x' }); assert.match(sent[2].url, /models\/odd%2F\.\.%2Fname%3Fx:generateContent$/);
});

test('a withheld, broken or tiny picture is a plain failure, and still counts', async (t) => {
  const thought = Response.json({ candidates: [{ content: { parts: [{ thought: true, inlineData: { mimeType: 'image/jpeg', data: jpeg().toString('base64') } }] } }] });
  for (const [answer, code] of [[Response.json({ promptFeedback: { blockReason: 'SAFETY' } }), 'no_image'], [Response.json({ candidates: [{ finishReason: 'IMAGE_SAFETY' }] }), 'no_image'], [thought, 'no_image'], [imageAnswer(jpeg(9, 9, 4000)), 'bad_image'], [imageAnswer(Buffer.alloc(9000)), 'bad_image'], [imageAnswer(jpeg(9, 9, 21 * 1024 * 1024)), 'bad_image']]) {
    const { gemini, rows } = client(t, () => answer), e = await failure(gemini.renderImage(draw)); assert.deepEqual([e.status, e.code], [502, code]); assert.equal(rows()[0].status, 'settled');
    if (code === 'no_image') assert.equal(e.message, 'Gemini did not return an image for this prompt. Try again or tweak the request.');
  }
});
test('a question that is blocked or cut off is a plain failure', async (t) => {
  const code = async (r) => (await failure(client(t, () => r).gemini.askJson(question))).code;
  assert.equal(await code(Response.json({ promptFeedback: { blockReason: 'OTHER' } })), 'no_answer');
  assert.equal(await code(Response.json({ candidates: [{ content: { parts: [{ text: '{"a":' }] }, finishReason: 'MAX_TOKENS' }] })), 'too_long');
});

test('an answer Google stopped for policy is not used, even when content came with it', async (t) => {
  const picture = { inlineData: { mimeType: 'image/jpeg', data: jpeg().toString('base64') } }, text = { text: '{"a":1}' };
  const stops = ['SAFETY', 'RECITATION', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'SPII', 'IMAGE_SAFETY', 'IMAGE_PROHIBITED_CONTENT', 'IMAGE_RECITATION'].map((finishReason) => [{ finishReason }, {}]);
  for (const [cand, top] of [...stops, [{ finishReason: 'STOP' }, { promptFeedback: { blockReason: 'SAFETY' } }]]) {
    const answer = (part) => () => Response.json({ candidates: [{ content: { parts: [part] }, ...cand }], usageMetadata: USAGE, ...top });
    let c = client(t, answer(picture)), e = await failure(c.gemini.renderImage(draw)); assert.deepEqual([e.status, e.code], [502, 'no_image'], cand.finishReason); assert.match(e.detail, new RegExp(cand.finishReason)); assert.equal(c.rows()[0].status, 'settled'); near(c.rows()[0].actual_usd, DRAW_USD);
    c = client(t, answer(text)); e = await failure(c.gemini.askJson(question)); assert.deepEqual([e.status, e.code], [502, 'no_answer'], cand.finishReason); assert.equal(c.rows()[0].status, 'settled'); assert.ok(c.rows()[0].actual_usd > 0);
  }
  for (const cand of [{}, { finishReason: 'STOP' }]) assert.equal(await client(t, () => Response.json({ candidates: [{ content: { parts: [text] }, ...cand }] })).gemini.askJson(question), '{"a":1}');
});

test('only a clear refusal gives the reservation back', async (t) => {
  const page = (status) => new Response('<html>no</html>', { status });
  const cases = [
    ['released', () => errorAnswer(400, 'bad request')], ['released', () => errorAnswer(403, 'no')], ['released', () => errorAnswer(429, 'slow down')],
    ['reserved', () => errorAnswer(500, 'oops')], ['reserved', () => errorAnswer(503, 'overloaded')], ['reserved', () => page(502)], ['reserved', () => page(400)], ['reserved', () => page(200)],
    ['reserved', () => { throw new TypeError('fetch failed'); }], ['reserved', () => new Response(new ReadableStream({ start(c) { c.error(new Error('cut off')); } }))],
  ];
  for (const [status, answer] of cases) {
    const { gemini, rows } = client(t, answer), e = await failure(gemini.renderImage(draw)), [row] = rows();
    assert.equal(row.status, status, String(answer)); assert.equal(row.actual_usd, status === 'released' ? 0 : null); near(gemini.budget().spent_usd, status === 'released' ? 0 : DRAW_USD); assert.ok(e.message.length > 20 && e.status);
  }
});
test('a call that takes too long or is stopped keeps its reservation', async (t) => {
  let c = client(t, hang), e = await failure(c.gemini.renderImage({ ...draw, timeoutMs: 20 })); assert.deepEqual([e.status, e.code, c.rows()[0].status], [504, 'timeout', 'reserved']);
  c = client(t, hang); const stop = new AbortController(), waiting = failure(c.gemini.askJson({ ...question, signal: stop.signal })); stop.abort('Deleted.'); assert.equal((await waiting).code, 'stopped'); assert.equal(c.rows()[0].status, 'reserved');
  e = await failure(c.gemini.askJson({ ...question, signal: stop.signal })); assert.deepEqual([e.code, c.sent.length, c.rows().length], ['stopped', 1, 1]); // stopped before it began: nothing sent, nothing reserved
});

test('the reservation is on disk before the call goes out', async (t) => {
  const file = path.join(tempDir(t), 'a.db'); let seen;
  const c = client(t, () => { const other = openDb(file); seen = other.all('SELECT status, est_usd FROM spend_events').map((r) => ({ ...r })); other.close(); return imageAnswer(); }, { file });
  await c.gemini.renderImage(draw); assert.equal(seen.length, 1); assert.equal(seen[0].status, 'reserved'); near(seen[0].est_usd, DRAW_USD);
});
test('the monthly limit holds for calls at the same time, and turns the rest away unsent', async (t) => {
  const c = client(t, async () => { await new Promise((r) => setTimeout(r, 10)); return imageAnswer(); }, { monthlyBudgetUsd: 3 * DRAW_USD });
  const all = await Promise.allSettled(Array.from({ length: 8 }, () => c.gemini.renderImage(draw)));
  assert.deepEqual([all.filter((r) => r.status === 'fulfilled').length, c.sent.length, c.rows().length], [3, 3, 3]);
  const { reason } = all.find((r) => r.status === 'rejected'); assert.deepEqual([reason.status, reason.code, reason.message], [429, 'budget_limit', 'Monthly local budget limit reached. Raise MONTHLY_BUDGET_USD in .env to continue.']);
});
test('two servers on one database share the limit', async (t) => {
  const file = path.join(tempDir(t), 'a.db'), [a, b] = [1, 2].map(() => client(t, () => imageAnswer(), { file, monthlyBudgetUsd: DRAW_USD }));
  await a.gemini.renderImage(draw); assert.equal((await failure(b.gemini.renderImage(draw))).code, 'budget_limit'); assert.equal(b.sent.length, 0);
});
test('a call without an answer counts against the limit, a refused one does not, and a new month starts at zero', async (t) => {
  let answer = () => errorAnswer(400, 'no'), when = new Date('2026-12-31T23:59:00Z');
  const c = client(t, () => answer(), { monthlyBudgetUsd: DRAW_USD, now: () => when });
  for (let i = 0; i < 3; i++) await failure(c.gemini.renderImage(draw)); assert.equal(c.sent.length, 3);
  answer = () => errorAnswer(500, 'no'); await failure(c.gemini.renderImage(draw)); assert.equal((await failure(c.gemini.renderImage(draw))).code, 'budget_limit'); assert.equal(c.sent.length, 4);
  when = new Date('2027-01-01T00:01:00Z'); assert.equal(c.gemini.budget().spent_usd, 0); answer = () => imageAnswer(); await c.gemini.renderImage(draw); assert.deepEqual(c.rows().map((r) => r.month).slice(-2), ['2026-12', '2027-01']);
});
test('a limit of zero means no limit', async (t) => { const c = client(t, () => imageAnswer(), { monthlyBudgetUsd: 0 }); for (let i = 0; i < 3; i++) await c.gemini.renderImage({ ...draw, model: 'unknown' }); assert.equal(c.sent.length, 3); assert.equal(c.gemini.budget().limit_usd, 0); });

test('the key is in no error, whatever Google or the network says', async (t) => {
  for (const answer of [() => errorAnswer(400, `key ${KEY} is bad ${KEY}`), () => errorAnswer(500, KEY), () => new Response(`<p>${KEY}</p>`, { status: 502 }), () => { throw new Error(`connect ${KEY}`); }, () => { throw KEY; }]) {
    const e = await failure(client(t, answer).gemini.askJson(question)); assert.ok(e.detail, 'the log gets a detail'); assert.match(e.detail, /<redacted>/);
    for (const s of [e.message, e.detail, e.stack, JSON.stringify(e)]) assert.ok(!s.includes(KEY)); assert.equal(e.cause, undefined);
  }
});
test('refusals say what to do', async (t) => {
  const says = async (r) => { const e = await failure(client(t, () => r).gemini.renderImage(draw)); return [e.code, e.message]; };
  for (const [r, code, words] of [
    [errorAnswer(401, 'x'), 'bad_key', /GEMINI_API_KEY/], [errorAnswer(403, 'x'), 'bad_key', /GEMINI_API_KEY/], [errorAnswer(400, 'API key not valid. Please pass a valid API key.'), 'bad_key', /GEMINI_API_KEY/],
    [errorAnswer(429, 'Too many'), 'rate_limit', /Wait a minute/], [errorAnswer(429, 'Quota exceeded for metric: free_tier_requests, limit: 0, model: x'), 'billing', /billing/], [errorAnswer(402, 'pay'), 'billing', /billing/], [errorAnswer(400, 'Please enable billing on project x'), 'billing', /billing/],
    [errorAnswer(404, 'x'), 'bad_model', /gemini-3\.1-flash-image/], [errorAnswer(503, 'x'), 'provider', /Retry/], [errorAnswer(400, 'other'), 'provider', /tweak the request/],
  ]) { const [c, m] = await says(r); assert.equal(c, code); assert.match(m, words); }
});
test('without a key nothing is sent and nothing is reserved', async (t) => { const c = client(t, () => imageAnswer(), { apiKey: '' }); assert.equal(c.gemini.configured, false); assert.equal((await failure(c.gemini.askJson(question))).code, 'not_configured'); assert.deepEqual([c.sent.length, c.rows().length], [0, 0]); });
