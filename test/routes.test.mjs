// Which provider a job goes to: picked on the phone, checked by the server, kept with the job, and never changed afterwards.
import test from 'node:test';
import assert from 'node:assert/strict';
import { FRONT, KEY, LEAKS, MODELS, SIDE, build, errorAnswer, sandbox, serve, tempDir, until } from '../support/helpers.mjs';
import { phone } from '../support/phone.mjs';

const G = { GEMINI_API_KEY: KEY };
/** Both layers with both sources: Gemini by key, Claude for the text and agy for the pictures on a subscription. */
const DUAL = { ...G, TEXT_SUB_PROVIDER: 'claude', AGY_IMAGE_ENABLED: '1' };
const count = (a, table) => a.db.get(`SELECT count(*) n FROM ${table}`).n;
const jobRoutes = (a) => a.db.all('SELECT kind, input_json FROM jobs ORDER BY rowid').map((j) => [j.kind, Object.values(JSON.parse(j.input_json).route).join('|')]);
const idle = (p) => until(() => p.run('loaded && !asking && !ui.sending.size'));
const post = (a, url, b = {}) => a.call('POST', url, b);

test('the state says who does the work, and nothing that is private', async (t) => {
  const a = await serve(t, { sb: sandbox(t), settings: { ...DUAL, IMAGE_MODELS: 'extra-image', CLAUDE_BIN: '/opt/private/claude' } }), { text, image } = (await a.state()).ai;
  assert.deepEqual([text.state, text.mode, text.modes, text.provider, text.label, text.model, text.billing, text.error], ['ready', 'api', ['api', 'subscription'], 'gemini', 'Google Gemini', MODELS.text, 'api', null]); assert.ok(text.models.includes('gemini-3.8-flash'));
  assert.deepEqual([image.state, image.mode, image.modes, image.provider, image.standardModel, image.proModel, image.models, image.billing, image.error], ['ready', 'api', ['api', 'subscription'], 'gemini', MODELS.standard, MODELS.pro, [MODELS.standard, MODELS.pro, 'extra-image'], 'api', null]);
  assert.deepEqual([image.sources.api.usd[MODELS.pro], image.sources.subscription.usd, image.sources.subscription.provider, text.sources.subscription.models], [0.134, null, 'agy', ['sonnet', 'opus', 'haiku']]);
  const raw = (await a.call('GET', '/api/state')).text; for (const x of [KEY, '/opt/private', a.dataDir]) assert.ok(!raw.includes(x), x);
});
test('on a subscription there is no price, no spend and no key needed', async (t) => {
  const sb = sandbox(t), a = await serve(t, { sb, settings: { IMAGE_PROVIDER: 'agy' }, monthlyBudgetUsd: 0.001 }), s = await a.addSet({ side: SIDE }); let x = await a.state(); assert.deepEqual([x.configured, x.image_usd, x.ai.text.provider, x.ai.image.billing], [true, null, 'agy', 'subscription']);
  await post(a, `/api/photo-sets/${s.id}/analyze`); await a.settle(); const c = await a.addCut(s); await a.settle(); const k = (await post(a, `/api/renders/${c.id}/tweak`, { instruction: 'Higher fade' })).body; await a.settle(); await post(a, `/api/renders/${k.id}/barber`); await a.settle();
  const done = await a.cut(k.id); assert.deepEqual([done.status, done.error, !!done.side, done.barber_status], ['done', null, true, 'done']); assert.deepEqual([a.fake.calls.length, count(a, 'spend_events'), (await a.state()).budget.spent_usd], [0, 0, 0]);
  assert.deepEqual(sb.prompts().map((p) => p.images.length + Object.keys(p.files).length), [2, 1, 2, 2, 3, 3]); // the same photos as over the API, in the same order
});
test('text and pictures go their own ways', async (t) => {
  const sb = sandbox(t), a = await serve(t, { sb, settings: { ...DUAL, TEXT_MODE: 'subscription' } }), s = await a.addSet(); await post(a, `/api/photo-sets/${s.id}/analyze`); await a.settle(); assert.equal((await a.firstSet()).analysis_status, 'done'); assert.equal(a.fake.calls.length, 0); assert.equal(sb.cli().length, 2);
  await a.addCut(s); await a.settle(); assert.deepEqual([a.fake.calls.map((c) => c.kind), sb.starts().length], [['image'], 0]); assert.deepEqual(jobRoutes(a), [['analyze', 'subscription|claude|sonnet|'], ['render', `api|gemini|${MODELS.standard}|`]]);
});
test('a model or source picked on the phone is the one that runs', async (t) => {
  const sb = sandbox(t), a = await serve(t, { sb, settings: { ...DUAL, IMAGE_MODELS: 'extra-image' } }), s = await a.addSet();
  await post(a, `/api/photo-sets/${s.id}/analyze`, { text_mode: 'subscription', text_model: 'opus' }); await a.settle(); await post(a, `/api/photo-sets/${s.id}/analyze`, { text_mode: 'api', text_model: 'gemini-3.8-flash' }); await a.settle();
  const c = await a.addCut(s, { image_mode: 'subscription', options: { quality: 'pro' } }); await a.settle(); await a.addCut(s, { image_model: 'extra-image' }); await a.settle(); await post(a, `/api/renders/${c.id}/barber`, { text_mode: 'subscription', text_model: 'haiku' }); await a.settle();
  assert.deepEqual(jobRoutes(a).map(([, r]) => r), ['subscription|claude|opus|', 'api|gemini|gemini-3.8-flash|', 'subscription|agy|Gemini Neon (Medium)|', 'api|gemini|extra-image|', 'subscription|claude|haiku|']); assert.deepEqual(a.fake.calls.map((x) => x.model), ['gemini-3.8-flash', 'extra-image']); assert.deepEqual(sb.cli().filter((r) => r.args[0] === '-p').map((r) => r.args.at(-1)), ['opus', 'haiku']);
});
test('anything not on offer is a 400 that queues, saves and sends nothing', async (t) => {
  const a = await serve(t, { settings: G }), s = await a.addSet(), c = await a.addCut(s); await a.settle(); const before = [count(a, 'jobs'), count(a, 'renders'), count(a, 'photo_sets'), a.fake.calls.length];
  for (const text of [{ text_model: 'opus' }, { text_model: '' }, { text_model: null }, { text_model: [MODELS.text] }, { text_model: MODELS.standard }, { text_mode: 'subscription' }, { text_mode: 'constructor' }, { text_mode: ['api'] }, { text_mode: null }]) for (const [u, b] of [[`/api/photo-sets/${s.id}/analyze`, {}], [`/api/renders/${c.id}/barber`, {}], ['/api/photo-sets', { front: FRONT }]]) { const r = await post(a, u, { ...b, ...text }); assert.deepEqual([r.status, r.body.code], [400, 'ai_choice'], u + JSON.stringify(text)); }
  for (const image of [{ image_model: 'nope' }, { image_model: MODELS.text }, { image_model: 5 }, { image_mode: 'subscription' }, { image_mode: '__proto__' }]) for (const [u, b] of [['/api/renders', { photo_set_id: s.id, mode: 'preset', style_key: 'ivy-league' }], [`/api/renders/${c.id}/tweak`, { instruction: 'x' }], [`/api/renders/${c.id}/retry`, {}]]) assert.equal((await post(a, u, { ...b, ...image })).status, 400, u + JSON.stringify(image));
  assert.deepEqual([count(a, 'jobs'), count(a, 'renders'), count(a, 'photo_sets'), a.fake.calls.length], before);
});
test('a subscription that fails is a failure: no key is ever used instead', async (t) => {
  const sb = sandbox(t, { remaining: 0, claudeAuth: { loggedIn: false } }), a = await serve(t, { sb, settings: { ...DUAL, TEXT_MODE: 'subscription', IMAGE_MODE: 'subscription' } }), s = await a.addSet(); await post(a, `/api/photo-sets/${s.id}/analyze`); const c = await a.addCut(s); await a.settle();
  assert.match((await a.firstSet()).analysis_error, /not signed in/); assert.match((await a.cut(c.id)).error, /at its limit/); assert.deepEqual([a.fake.calls.length, count(a, 'spend_events')], [0, 0]);
  sb.setConf({ tier: 'api-key' }); await post(a, `/api/renders/${c.id}/retry`); await a.settle(); assert.match((await a.cut(c.id)).error, /not signed in to a plan/); assert.equal(a.fake.calls.length, 0);
  sb.setConf({}); await post(a, `/api/renders/${c.id}/retry`); await a.settle(); assert.equal((await a.cut(c.id)).status, 'done'); assert.equal(a.fake.calls.length, 0);
});
test('a key that fails is a failure: no subscription is ever used instead', async (t) => {
  const sb = sandbox(t), a = await serve(t, { sb, settings: DUAL }), s = await a.addSet(); a.fake.answer = () => errorAnswer(429, 'slow down'); await post(a, `/api/photo-sets/${s.id}/analyze`); await a.addCut(s); await a.settle(); assert.deepEqual([a.fake.calls.length, sb.cli().length, sb.starts().length], [2, 0, 0]); assert.equal((await a.firstSet()).analysis_status, 'failed');
});
test('trying again or changing a cut stays on its source unless another is picked', async (t) => {
  const sb = sandbox(t, { remaining: 0 }), a = await serve(t, { sb, settings: DUAL }), s = await a.addSet(), c = await a.addCut(s, { image_mode: 'subscription' }); await a.settle(); sb.setConf({}); await post(a, `/api/renders/${c.id}/retry`); await a.settle(); await post(a, `/api/renders/${c.id}/tweak`, { instruction: 'x' }); await a.settle(); assert.equal(a.fake.calls.length, 0); // the default is the key
  await post(a, `/api/renders/${c.id}/tweak`, { instruction: 'x', image_mode: 'api' }); await a.settle(); assert.deepEqual(a.fake.calls.map((x) => x.model), [MODELS.standard]);
});
test('an analysis or notes that failed on a subscription are tried again there, or turned away, whatever .env says by now', async (t) => {
  const dataDir = tempDir(t), sb = sandbox(t, { claudeAuth: { loggedIn: false } }), at = (settings) => serve(t, { dataDir, sb, settings }), sub = 'subscription|claude|opus|', retries = (s, c) => [`/api/photo-sets/${s.id}/analyze`, `/api/renders/${c.id}/barber`];
  const first = await at({ TEXT_PROVIDER: 'claude', TEXT_MODEL: 'opus', IMAGE_PROVIDER: 'agy' }), s = await first.addSet(), c = await first.addCut(s); await first.settle(); for (const u of retries(s, c)) await post(first, u); await first.settle(); assert.deepEqual([(await first.firstSet()).analysis_status, (await first.cut(c.id)).barber_status], ['failed', 'failed']);
  const jobs = count(first, 'jobs'), spent = (a) => [a.fake.calls.length, count(a, 'spend_events')];
  // The subscription is gone, or it is another one: nothing goes to the key, or to the other one, by itself.
  for (const settings of [G, { ...G, TEXT_PROVIDER: 'gemini', TEXT_MODELS: 'opus' }, { TEXT_PROVIDER: 'codex', TEXT_MODELS: 'opus' }, { ...DUAL, TEXT_SUB_PROVIDER: 'codex', TEXT_SUB_MODELS: 'opus' }]) { const a = await at(settings); for (const u of retries(s, c)) for (const b of [{}, { text_model: 'opus' }]) { const r = await post(a, u, b); assert.deepEqual([r.status, r.body.code], [400, 'ai_choice'], u + JSON.stringify([settings, b])); } assert.deepEqual([count(a, 'jobs'), ...spent(a)], [jobs, 0, 0]); }
  // It is still there, but .env starts with the key now.
  const a = await at(DUAL); assert.equal((await a.state()).ai.text.mode, 'api'); sb.setConf({}); for (const u of retries(s, c)) assert.equal((await post(a, u)).status, 202); await a.settle(); assert.deepEqual(jobRoutes(a).slice(-2), [['analyze', sub], ['barber', sub]]); assert.deepEqual([(await a.firstSet()).analysis_status, (await a.cut(c.id)).barber_status, ...spent(a)], ['done', 'done', 0, 0]);
  // Only when the key is asked for by name.
  for (const u of retries(s, c)) assert.equal((await post(a, u, { text_mode: 'api' })).status, 202); await a.settle(); assert.deepEqual(jobRoutes(a).slice(-2).map(([, r]) => r), Array(2).fill(`api|gemini|${MODELS.text}|`)); assert.equal(a.fake.calls.length, 2);
});
test('a job that waited over a change of settings runs where it was meant to go, or not at all', async (t) => {
  const dataDir = tempDir(t), sb = sandbox(t), first = build(t, { dataDir, sb, settings: { TEXT_PROVIDER: 'claude', IMAGE_PROVIDER: 'agy' }, handlers: {} }), { db, files, ai } = first;
  db.addPhotoSet({ id: 's', label: 'x', front_path: files.write('photos/f.jpg', Buffer.from(FRONT.split(',')[1], 'base64')) }); db.addRender({ id: 'r', photo_set_id: 's', mode: 'custom', style_name: 'n', prompt: 'p', options_json: '{"beardMode":"keep"}' }); db.addRender({ id: 'old', photo_set_id: 's', mode: 'custom', style_name: 'n', prompt: 'p', options_json: '{"beardMode":"keep"}' });
  db.addJob('analyze', 's', { route: ai.pick('text', {}) }); db.addJob('render', 'r', { route: ai.pick('image', {}) }); db.addJob('render', 'old'); db.close(); // the last one is from before jobs had a route
  const next = build(t, { dataDir, sb, settings: G }); next.queue.open(); await until(() => next.db.get("SELECT count(*) n FROM jobs WHERE status = 'failed'").n === 3); for (const e of [next.db.photoSet('s').analysis_error, next.db.render('r').error, next.db.render('old').error]) assert.match(e, /settings changed/); assert.equal(next.fake.calls.length, 0); await next.queue.close(); next.db.close();
});
test('the same provider at another address is another provider', (t) => {
  const own = { AI_BASE_URL: 'http://127.0.0.1:1/v1', TEXT_MODEL: 'm' }, a = build(t, { settings: own }), b = build(t, { settings: { ...own, AI_BASE_URL: 'https://elsewhere.example/v1' } }); t.after(() => { a.db.close(); b.db.close(); });
  return assert.rejects(b.ai.askJson({ route: a.ai.pick('text', {}), prompt: 'x', images: [], schema: {} }), { code: 'provider_changed' });
});
test('one layer set up without the other: only its own buttons work', async (t) => {
  const a = await serve(t, { settings: { OPENAI_API_KEY: LEAKS.OPENAI_API_KEY } }), s = await a.addSet(); let r = await post(a, '/api/renders', { photo_set_id: s.id, mode: 'preset', style_key: 'ivy-league' }); assert.deepEqual([r.status, r.body.code], [503, 'not_configured']); assert.match(r.body.error, /IMAGE_PROVIDER=agy/); r = await a.state(); assert.deepEqual([r.configured, r.ai.text.state, r.ai.image.state], [false, 'ready', 'disabled']);
  const p = phone({ fetch: a.send }); await idle(p); assert.equal(p.find('#setup').hidden, false); assert.match(p.find('#setupWhy').textContent, /^Pictures: not set up yet\.$/); assert.doesNotMatch(p.find('#current').innerHTML, /data-act="analyze" disabled/); assert.match(p.find('#styles').innerHTML, / disabled>/); assert.equal(p.find('#customGo').disabled, true);
  const b = await serve(t, { settings: { ...G, OPENAI_API_KEY: 'x' } }), q = phone({ fetch: b.send }); await idle(q); assert.match(q.find('#setupWhy').textContent, /^Analysis and notes: More than one AI provider/); // a mistake is spelled out
});

// ---- the phone ----
test('phone: one source and no extra models show no more than there is to choose', async (t) => {
  const a = await serve(t); await a.addSet(); const p = phone({ fetch: a.send }); await idle(p); assert.deepEqual(['#textSource', '#imageSource', '#imageModelRow', '#textAi'].map((x) => p.find(x).hidden), [true, true, true, false]); assert.match(p.find('#textModel').innerHTML, /<option value="gemini-3\.5-flash-lite" selected>/); assert.match(p.find('#textHint').textContent, /Google Gemini API key/); assert.match(p.find('#imageHint').textContent, /Estimated price/);
});
test('phone: source and model are sent, and remembered per source', async (t) => {
  const sb = sandbox(t), a = await serve(t, { sb, settings: { ...DUAL, IMAGE_MODELS: 'extra-image' } }); await a.addSet(); const p = phone({ fetch: a.send }); await idle(p); for (const x of ['#optLock', '#optGrow', '#optSide']) p.find(x).checked = false;
  assert.match(p.find('#textSource').innerHTML, /data-mode="api" aria-checked="true">API key<.*data-mode="subscription" aria-checked="false">Subscription</); assert.equal(p.find('#imageModelRow').hidden, false);
  p.run("actions.source({ kind: 'text', mode: 'subscription' })"); assert.match(p.find('#textHint').textContent, /Claude CLI.*not tracked here/); await p.fire('change', { id: 'textModel', value: 'opus', dataset: {} }); await p.run('actions.analyze()'); await a.settle(); await idle(p);
  await p.fire('change', { id: 'imageModel', value: 'extra-image', dataset: {} }); assert.doesNotMatch(p.find('#quality').innerHTML, /aria-checked="true"/); await p.run("actions.style({ key: 'ivy-league' })"); await a.settle(); await idle(p);
  p.run("actions.quality({ quality: 'pro' })"); assert.equal(p.find('#imageModel').value, MODELS.pro); p.run("actions.source({ kind: 'image', mode: 'subscription' })"); assert.doesNotMatch(p.find('#quality').innerHTML, /\$/); assert.match(p.find('#imageHint').textContent, /not tracked here/); assert.equal(p.find('#imageModelRow').hidden, true); await p.run("actions.style({ key: 'ivy-league' })"); await a.settle();
  assert.deepEqual(jobRoutes(a).map(([, r]) => r), ['subscription|claude|opus|', 'api|gemini|extra-image|', 'subscription|agy|Gemini Neon (Medium)|']);
  const saved = Object.fromEntries(p.store); assert.deepEqual([saved.textMode, saved['textModel:subscription:claude'], saved.imageMode], ['subscription', 'opus', 'subscription']); const again = phone({ fetch: a.send, saved }); await idle(again); assert.deepEqual([again.find('#textModel').value, again.run("choice('image').image_mode")], ['opus', 'subscription']);
});
test('phone: a source or model that is gone is never quietly swapped for another: the server says no until one is picked', async (t) => {
  const a = await serve(t, { settings: G }), s = await a.addSet(), p = phone({ fetch: a.send, saved: { textMode: 'subscription', imageMode: 'subscription' } }); await idle(p); for (const x of ['#optLock', '#optGrow', '#optSide']) p.find(x).checked = false;
  assert.deepEqual(['#textAi', '#textSource', '#imageSource'].map((x) => p.find(x).hidden), [false, false, false]); assert.doesNotMatch(p.find('#textSource').innerHTML + p.find('#imageSource').innerHTML, /aria-checked="true"/); for (const x of ['#textHint', '#imageHint']) assert.match(p.find(x).textContent, /not set up on the server any more/); assert.equal(p.find('#textModel').disabled, true); assert.doesNotMatch(p.find('#quality').innerHTML, /\$/);
  await p.run('actions.analyze()'); await p.run("actions.style({ key: 'ivy-league' })"); await idle(p); assert.deepEqual([count(a, 'jobs'), a.fake.calls.length], [0, 0]);
  p.run("actions.source({ kind: 'text', mode: 'api' }); actions.source({ kind: 'image', mode: 'api' })"); assert.deepEqual([p.find('#textModel').value, p.find('#textModel').disabled, p.find('#textSource').hidden], [MODELS.text, false, true]); await p.run('actions.analyze()'); await p.run("actions.style({ key: 'ivy-league' })"); await a.settle(); assert.deepEqual(jobRoutes(a).map(([, r]) => r.split('|')[0]), ['api', 'api']);
  const q = phone({ fetch: a.send, saved: { 'textModel:api:gemini': 'old-text', 'imageModel:api:gemini': 'old-image' } }); await idle(q); for (const x of ['#optLock', '#optGrow', '#optSide']) q.find(x).checked = false; for (const [x, m] of [['#textModel', 'old-text'], ['#imageModel', 'old-image']]) { assert.equal(q.find(x).value, m); assert.match(q.find(x).innerHTML, new RegExp(`${m} \\(not offered any more\\)`)); } assert.equal(q.find('#imageModelRow').hidden, false);
  const before = count(a, 'jobs'); await q.run('actions.analyze()'); await q.run("actions.style({ key: 'ivy-league' })"); await idle(q); assert.equal(count(a, 'jobs'), before); q.run("actions.quality({ quality: 'standard' })"); assert.equal(q.find('#imageModelRow').hidden, true); await q.run("actions.style({ key: 'ivy-league' })"); await a.settle(); assert.equal(count(a, 'jobs'), before + 1); assert.ok(s.id);
});
test('a cut from a subscription stays there when only another model is asked for', async (t) => {
  const sb = sandbox(t), a = await serve(t, { sb, settings: DUAL }), s = await a.addSet(), c = await a.addCut(s, { image_mode: 'subscription' }); await a.settle(); await post(a, `/api/renders/${c.id}/tweak`, { instruction: 'x', image_model: 'Gemini Neon (Medium)' }); await a.settle(); assert.equal(jobRoutes(a).at(-1)[1], 'subscription|agy|Gemini Neon (Medium)|');
  assert.equal((await post(a, `/api/renders/${c.id}/tweak`, { instruction: 'x', image_model: MODELS.pro })).status, 400); assert.equal(a.fake.calls.length, 0); // that one is only on the key
});
test('phone: retry, a change and new notes carry the choice too', async (t) => {
  const sb = sandbox(t), a = await serve(t, { sb, settings: DUAL }), s = await a.addSet(); a.fake.answer = () => errorAnswer(503, 'x'); const c = await a.addCut(s); await a.settle(); a.fake.calls.length = 0;
  const p = phone({ fetch: a.send, saved: { imageMode: 'subscription', textMode: 'subscription' } }); await idle(p); p.find('#detail').querySelector = p.find; p.run(`ui.detail = ${JSON.stringify(c.id)}`); await p.run('actions.retry()'); await a.settle(); await p.run('refresh()'); await idle(p); await p.run("sendTweak('Higher fade')"); await a.settle(); p.run(`ui.detail = ${JSON.stringify(c.id)}`); await p.run('actions.notes()'); await a.settle(); await idle(p);
  assert.deepEqual(jobRoutes(a).slice(1).map(([k, r]) => [k, r.split('|')[1]]), [['render', 'agy'], ['tweak', 'agy'], ['barber', 'claude']]); assert.equal(a.fake.calls.length, 0);
});
test('phone: on subscriptions only, the strip says so instead of showing dollars, and signing out still works', async (t) => {
  const a = await serve(t, { sb: sandbox(t), settings: { IMAGE_PROVIDER: 'agy' }, password: 'correct horse' }); await post(a, '/api/auth/login', { password: 'correct horse' }); const p = phone({ fetch: a.send }); await idle(p); const strip = p.find('#meter').innerHTML; assert.match(strip, /not tracked here.*Sign out/); assert.doesNotMatch(strip, /\$/);
});
