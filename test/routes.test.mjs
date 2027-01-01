// Which provider a job goes to: picked on the phone, checked by the server, kept with the job, and never changed afterwards.
import test from 'node:test';
import assert from 'node:assert/strict';
import { AGY_MODELS, FRONT, KEY, LEAKS, MODELS, OTHER_MODELS, SIDE, build, errorAnswer, sandbox, serve, tempDir, until } from '../support/helpers.mjs';
import { phone } from '../support/phone.mjs';

const G = { GEMINI_API_KEY: KEY };
/** Both layers with both sources: Gemini by key, Claude for the text and agy for the pictures on a subscription. */
const DUAL = { ...G, TEXT_SUB_PROVIDER: 'claude', AGY_IMAGE_ENABLED: '1' }, AGY = { TEXT_PROVIDER: 'agy', IMAGE_PROVIDER: 'agy' };
const count = (a, table) => a.db.get(`SELECT count(*) n FROM ${table}`).n;
/** Every job so far as [kind, 'mode|provider|model|effort']. */
const jobRoutes = (a) => a.db.all('SELECT kind, input_json FROM jobs ORDER BY rowid').map((j) => { const { mode, provider, model, effort } = JSON.parse(j.input_json).route; return [j.kind, [mode, provider, model, effort].join('|')]; });
const of = (layer, provider) => layer.sources.find((s) => s.provider === provider), ids = (s) => s.models.map((m) => m.id);
const idle = (p) => until(() => p.run('loaded && !asking && !ui.sending.size && !unsaved && !ui.looking'));
/** Picks something in one of the menus. */
const use = (p, kind, choose, value) => p.fire('change', { value, dataset: { kind, choose } });
const plain = (p) => { for (const x of ['#optLock', '#optGrow', '#optSide']) p.find(x).checked = false; };
const post = (a, url, b = {}) => a.call('POST', url, b);

test('the state says who does the work, and nothing that is private', async (t) => {
  const a = await serve(t, { sb: sandbox(t), settings: { ...DUAL, IMAGE_MODELS: 'extra-image', CLAUDE_BIN: '/opt/private/claude' } }), { text, image } = (await a.state()).ai;
  assert.deepEqual([text.state, text.error, text.current, text.sources.map((s) => [s.mode, s.provider, s.label, s.billing])], ['ready', null, { mode: 'api', provider: 'gemini', model: MODELS.text, effort: 'default' }, [['api', 'gemini', 'Gemini API', 'api'], ['subscription', 'claude', 'Claude CLI', 'subscription']]]);
  assert.deepEqual(of(text, 'gemini').models[1], { id: 'gemini-3.8-flash', label: 'gemini-3.8-flash', efforts: ['default', 'low', 'medium', 'high'], defaultEffort: 'default', source: 'builtin' }); assert.deepEqual(ids(of(text, 'claude')), ['sonnet', 'opus', 'haiku']);
  assert.deepEqual([image.state, image.error, image.current, image.sources.map((s) => s.provider)], ['ready', null, { mode: 'api', provider: 'gemini', model: '', quality: 'standard' }, ['gemini', 'agy']]);
  const key = of(image, 'gemini'); assert.deepEqual([key.standardModel, key.proModel, ids(key), key.usd[MODELS.pro], of(image, 'agy').usd], [MODELS.standard, MODELS.pro, [MODELS.standard, MODELS.pro, 'extra-image'], 0.134, null]);
  const raw = (await a.call('GET', '/api/state')).text; for (const x of [KEY, '/opt/private', a.dataDir]) assert.ok(!raw.includes(x), x);
});
test('on a subscription there is no price, no spend and no key needed', async (t) => {
  const sb = sandbox(t), a = await serve(t, { sb, settings: AGY, monthlyBudgetUsd: 0.001 }), s = await a.addSet({ side: SIDE }); let x = await a.state(); assert.deepEqual([x.configured, x.image_usd, x.ai.text.current.provider, x.ai.image.sources[0].billing], [true, null, 'agy', 'subscription']);
  await post(a, `/api/photo-sets/${s.id}/analyze`); await a.settle(); const c = await a.addCut(s); await a.settle(); const k = (await post(a, `/api/renders/${c.id}/tweak`, { instruction: 'Higher fade' })).body; await a.settle(); await post(a, `/api/renders/${k.id}/barber`); await a.settle();
  const done = await a.cut(k.id); assert.deepEqual([done.status, done.error, !!done.side, done.barber_status], ['done', null, true, 'done']); assert.deepEqual([a.fake.calls.length, count(a, 'spend_events'), (await a.state()).budget.spent_usd], [0, 0, 0]);
  assert.deepEqual(sb.prompts().map((p) => p.images.length + Object.keys(p.files).length), [2, 1, 2, 2, 3, 3]); // the same photos as over the API, in the same order
});
test('text and pictures go their own ways', async (t) => {
  const sb = sandbox(t), a = await serve(t, { sb, settings: { ...DUAL, TEXT_MODE: 'subscription' } }), s = await a.addSet(); await post(a, `/api/photo-sets/${s.id}/analyze`); await a.settle(); assert.equal((await a.firstSet()).analysis_status, 'done'); assert.equal(a.fake.calls.length, 0); assert.deepEqual(sb.cli().map((r) => r.args[0]), ['auth', 'auth', '-p']); // looked at once before the job was taken, and again by the job itself
  await a.addCut(s); await a.settle(); assert.deepEqual([a.fake.calls.map((c) => c.kind), sb.starts().length], [['image'], 0]); assert.deepEqual(jobRoutes(a), [['analyze', 'subscription|claude|sonnet|high'], ['render', `api|gemini|${MODELS.standard}|`]]);
});
test('a model, effort or source picked on the phone is the one that runs', async (t) => {
  const sb = sandbox(t), a = await serve(t, { sb, settings: { ...DUAL, IMAGE_MODELS: 'extra-image' } }), s = await a.addSet(), analyze = async (b) => { await post(a, `/api/photo-sets/${s.id}/analyze`, b); await a.settle(); };
  await analyze({ text_mode: 'subscription', text_model: 'opus', text_effort: 'max' }); await analyze({ text_mode: 'api', text_model: 'gemini-3.8-flash' }); await analyze({ text_provider: 'gemini', text_effort: 'high' });
  const c = await a.addCut(s, { image_mode: 'subscription', options: { quality: 'pro' } }); await a.settle(); await a.addCut(s, { image_model: 'extra-image' }); await a.settle(); await post(a, `/api/renders/${c.id}/barber`, { text_mode: 'subscription', text_provider: 'claude', text_model: 'haiku' }); await a.settle();
  assert.deepEqual(jobRoutes(a).map(([, r]) => r), ['subscription|claude|opus|max', 'api|gemini|gemini-3.8-flash|default', `api|gemini|${MODELS.text}|high`, 'subscription|agy|Gemini Helium (Low)|', 'api|gemini|extra-image|', 'subscription|claude|haiku|']); assert.deepEqual(a.fake.calls.map((x) => x.model), ['gemini-3.8-flash', MODELS.text, 'extra-image']);
  assert.deepEqual(sb.cli().filter((r) => r.args[0] === '-p').map((r) => r.args.slice(r.args.indexOf('--model'))), [['--model', 'opus', '--effort', 'max'], ['--model', 'haiku']]);
});
test('anything not on offer is a 400 that queues, saves and sends nothing', async (t) => {
  const sb = sandbox(t), a = await serve(t, { sb, settings: G }), s = await a.addSet(), c = await a.addCut(s); await a.settle(); const before = [count(a, 'jobs'), count(a, 'renders'), count(a, 'photo_sets'), a.fake.calls.length];
  for (const text of [{ text_model: 'opus' }, { text_model: '' }, { text_model: null }, { text_model: [MODELS.text] }, { text_model: MODELS.standard }, { text_mode: 'subscription' }, { text_mode: 'constructor' }, { text_mode: ['api'] }, { text_mode: null }, { text_provider: 'claude' }, { text_provider: 'openai' }, { text_provider: '__proto__' }, { text_provider: null }, { text_provider: ['gemini'] }, { text_mode: 'subscription', text_provider: 'gemini' }, { text_effort: 'max' }, { text_effort: '' }, { text_effort: null }, { text_effort: ['low'] }]) for (const [u, b] of [[`/api/photo-sets/${s.id}/analyze`, {}], [`/api/renders/${c.id}/barber`, {}], ['/api/photo-sets', { front: FRONT }]]) { const r = await post(a, u, { ...b, ...text }); assert.deepEqual([r.status, r.body.code], [400, 'ai_choice'], u + JSON.stringify(text)); }
  for (const image of [{ image_model: 'nope' }, { image_model: MODELS.text }, { image_model: 5 }, { image_mode: 'subscription' }, { image_mode: '__proto__' }, { image_provider: 'agy' }, { image_provider: 'claude' }, { image_effort: 'high' }]) for (const [u, b] of [['/api/renders', { photo_set_id: s.id, mode: 'preset', style_key: 'ivy-league' }], [`/api/renders/${c.id}/tweak`, { instruction: 'x' }], [`/api/renders/${c.id}/retry`, {}]]) assert.equal((await post(a, u, { ...b, ...image })).status, 400, u + JSON.stringify(image));
  assert.deepEqual([count(a, 'jobs'), count(a, 'renders'), count(a, 'photo_sets'), a.fake.calls.length], before); assert.deepEqual([sb.cli(), sb.starts()], [[], []]);
});
test('a subscription without a sign-in is refused before anything is queued: no key is ever used instead', async (t) => {
  const sb = sandbox(t, { claudeAuth: { loggedIn: false }, tier: 'api-key' }), a = await serve(t, { sb, settings: { ...DUAL, TEXT_MODE: 'subscription', IMAGE_MODE: 'subscription' } }), s = await a.addSet();
  let r = await post(a, `/api/photo-sets/${s.id}/analyze`); assert.deepEqual([r.status, r.body.code], [400, 'ai_choice']); assert.match(r.body.error, /Claude CLI: Not signed in.*Nothing was sent/); r = await post(a, '/api/renders', { photo_set_id: s.id, mode: 'preset', style_key: 'ivy-league' }); assert.equal(r.status, 400); assert.match(r.body.error, /not to a plan/);
  assert.deepEqual([count(a, 'jobs'), a.fake.calls.length, count(a, 'spend_events'), sb.prompts().length], [0, 0, 0, 0]); const { text, image } = (await a.state()).ai; assert.deepEqual([text.sources.map((x) => x.provider), text.current.provider, image.sources.map((x) => x.provider)], [['gemini'], 'claude', ['gemini']]); // cannot be picked any more, and is still what was picked
});
test('a subscription that fails during a job is a failure: no key is ever used instead', async (t) => {
  const sb = sandbox(t, { remaining: 0 }), a = await serve(t, { sb, settings: { ...DUAL, TEXT_MODE: 'subscription', IMAGE_MODE: 'subscription' } }), s = await a.addSet(); await post(a, `/api/photo-sets/${s.id}/analyze`); await a.settle(); sb.setConf({ remaining: 0, claudeAuth: { loggedIn: false } }); assert.equal((await post(a, `/api/photo-sets/${s.id}/analyze`)).status, 202); const c = await a.addCut(s); await a.settle(); // it was signed in a moment ago
  assert.match((await a.firstSet()).analysis_error, /not signed in/); assert.match((await a.cut(c.id)).error, /at its limit/); assert.deepEqual([a.fake.calls.length, count(a, 'spend_events')], [0, 0]);
  assert.equal((await post(a, `/api/photo-sets/${s.id}/analyze`)).status, 400); // after that failure it is looked at again first
  sb.setConf({}); await post(a, `/api/renders/${c.id}/retry`); await a.settle(); assert.equal((await a.cut(c.id)).status, 'done'); assert.equal(a.fake.calls.length, 0);
});
test('a key that fails is a failure: no subscription is ever used instead', async (t) => {
  const sb = sandbox(t), a = await serve(t, { sb, settings: DUAL }), s = await a.addSet(); a.fake.answer = () => errorAnswer(429, 'slow down'); await post(a, `/api/photo-sets/${s.id}/analyze`); await a.addCut(s); await a.settle(); assert.deepEqual([a.fake.calls.length, sb.cli().length, sb.starts().length], [2, 0, 0]); assert.equal((await a.firstSet()).analysis_status, 'failed');
});
test('trying again or changing a cut stays on its source unless another is picked', async (t) => {
  const sb = sandbox(t, { remaining: 0 }), a = await serve(t, { sb, settings: DUAL }), s = await a.addSet(), c = await a.addCut(s, { image_mode: 'subscription' }); await a.settle(); sb.setConf({}); await post(a, `/api/renders/${c.id}/retry`); await a.settle(); await post(a, `/api/renders/${c.id}/tweak`, { instruction: 'x' }); await a.settle(); assert.equal(a.fake.calls.length, 0); // the default is the key
  await post(a, `/api/renders/${c.id}/tweak`, { instruction: 'x', image_mode: 'api' }); await a.settle(); assert.deepEqual(a.fake.calls.map((x) => x.model), [MODELS.standard]);
});
test('an analysis or notes that failed on a subscription are tried again there, with the same model and effort, or turned away, whatever .env says by now', async (t) => {
  const dataDir = tempDir(t), sb = sandbox(t, { lines: [], exit: 1 }), at = (settings) => serve(t, { dataDir, sb, settings }), sub = 'subscription|claude|opus|max', retries = (s, c) => [`/api/photo-sets/${s.id}/analyze`, `/api/renders/${c.id}/barber`];
  const first = await at({ TEXT_PROVIDER: 'claude', TEXT_MODEL: 'opus', TEXT_EFFORT: 'max', IMAGE_PROVIDER: 'agy' }), s = await first.addSet(), c = await first.addCut(s); await first.settle(); for (const u of retries(s, c)) await post(first, u); await first.settle(); assert.deepEqual([(await first.firstSet()).analysis_status, (await first.cut(c.id)).barber_status], ['failed', 'failed']);
  const jobs = count(first, 'jobs'), spent = (a) => [a.fake.calls.length, count(a, 'spend_events')];
  // The subscription is gone, or it is another one: nothing goes to the key, or to the other one, by itself.
  for (const settings of [G, { ...G, TEXT_PROVIDER: 'gemini', TEXT_MODELS: 'opus' }, { TEXT_PROVIDER: 'codex', TEXT_MODELS: 'opus' }, { ...DUAL, TEXT_SUB_PROVIDER: 'codex', TEXT_SUB_MODELS: 'opus' }, {}]) { const a = await at(settings); for (const u of retries(s, c)) for (const b of [{}, { text_model: 'opus' }]) { const r = await post(a, u, b); assert.deepEqual([r.status, r.body.code], [400, 'ai_choice'], u + JSON.stringify([settings, b])); } assert.deepEqual([count(a, 'jobs'), ...spent(a)], [jobs, 0, 0]); }
  // It is still there, but .env starts with the key now, and somebody picked that key.
  const a = await at(DUAL); assert.equal((await a.state()).ai.text.current.mode, 'subscription'); await post(a, '/api/ai/settings', { text: { provider: 'gemini' } }); assert.equal((await a.state()).ai.text.current.mode, 'api'); sb.setConf({}); for (const u of retries(s, c)) assert.equal((await post(a, u)).status, 202); await a.settle(); assert.deepEqual(jobRoutes(a).slice(-2), [['analyze', sub], ['barber', sub]]); assert.deepEqual([(await a.firstSet()).analysis_status, (await a.cut(c.id)).barber_status, ...spent(a)], ['done', 'done', 0, 0]);
  // Only when the key is asked for by name.
  for (const u of retries(s, c)) assert.equal((await post(a, u, { text_mode: 'api' })).status, 202); await a.settle(); assert.deepEqual(jobRoutes(a).slice(-2).map(([, r]) => r), Array(2).fill(`api|gemini|${MODELS.text}|default`)); assert.equal(a.fake.calls.length, 2);
});
test('a job that waited over a change of settings runs where it was meant to go, or not at all', async (t) => {
  const dataDir = tempDir(t), sb = sandbox(t), first = build(t, { dataDir, sb, settings: { TEXT_PROVIDER: 'claude', IMAGE_PROVIDER: 'agy' }, handlers: {} }), { db, files, ai } = first;
  db.addPhotoSet({ id: 's', label: 'x', front_path: files.write('photos/f.jpg', Buffer.from(FRONT.split(',')[1], 'base64')) }); db.addRender({ id: 'r', photo_set_id: 's', mode: 'custom', style_name: 'n', prompt: 'p', options_json: '{"beardMode":"keep"}' }); db.addRender({ id: 'old', photo_set_id: 's', mode: 'custom', style_name: 'n', prompt: 'p', options_json: '{"beardMode":"keep"}' });
  db.addJob('analyze', 's', { route: ai.pick('text', {}) }); db.addJob('render', 'r', { route: ai.pick('image', {}) }); db.addJob('render', 'old'); db.close(); // the last one is from before jobs had a route
  const next = build(t, { dataDir, sb, settings: G }); next.queue.open(); await until(() => next.db.get("SELECT count(*) n FROM jobs WHERE status = 'failed'").n === 3); for (const e of [next.db.photoSet('s').analysis_error, next.db.render('r').error, next.db.render('old').error]) assert.match(e, /settings changed/); assert.equal(next.fake.calls.length, 0); await next.queue.close(); next.db.close();
});
test('a route from before there were effort levels still counts, at the usual level', async (t) => {
  const a = await serve(t, { settings: G }), s = await a.addSet(); a.db.addJob('analyze', s.id, { route: { mode: 'api', provider: 'gemini', model: 'gemini-3.8-flash', base_url: '' } }); a.queue.pump(); await a.settle(); assert.equal((await a.firstSet()).analysis_status, 'done');
  await post(a, `/api/photo-sets/${s.id}/analyze`); await a.settle(); assert.equal(jobRoutes(a).at(-1)[1], 'api|gemini|gemini-3.8-flash|default'); assert.equal(a.fake.calls[0].body.generationConfig.thinkingConfig, undefined);
});
test('the same provider at another address is another provider', (t) => {
  const own = { AI_BASE_URL: 'http://127.0.0.1:1/v1', TEXT_MODEL: 'm' }, a = build(t, { settings: own }), b = build(t, { settings: { ...own, AI_BASE_URL: 'https://elsewhere.example/v1' } }); t.after(() => { a.db.close(); b.db.close(); });
  return assert.rejects(b.ai.askJson({ route: a.ai.pick('text', {}), prompt: 'x', images: [], schema: {} }), { code: 'provider_changed' });
});
test('one layer set up without the other: only its own buttons work', async (t) => {
  const a = await serve(t, { settings: { OPENAI_API_KEY: LEAKS.OPENAI_API_KEY } }), s = await a.addSet(); let r = await post(a, '/api/renders', { photo_set_id: s.id, mode: 'preset', style_key: 'ivy-league' }); assert.deepEqual([r.status, r.body.code], [503, 'not_configured']); assert.match(r.body.error, /Settings.*IMAGE_PROVIDER=agy/); r = await a.state(); assert.deepEqual([r.configured, r.ai.text.state, r.ai.image.state], [false, 'ready', 'disabled']);
  const p = phone({ fetch: a.send }); await idle(p); assert.equal(p.find('#setup').hidden, false); assert.match(p.find('#setupWhy').textContent, /^Pictures: /); assert.doesNotMatch(p.find('#current').innerHTML, /data-act="analyze" disabled/); assert.match(p.find('#styles').innerHTML, / disabled>/); assert.equal(p.find('#customGo').disabled, true);
  const b = await serve(t, { settings: { ...G, OPENAI_API_KEY: 'x' } }), q = phone({ fetch: b.send }); await idle(q); assert.match(q.find('#setupWhy').textContent, /^Analysis and notes: More than one AI provider/); // a mistake is spelled out
});
test('a cut from a subscription stays there when only another model is asked for', async (t) => {
  const sb = sandbox(t), a = await serve(t, { sb, settings: DUAL }), s = await a.addSet(), c = await a.addCut(s, { image_mode: 'subscription' }); await a.settle(); await post(a, `/api/renders/${c.id}/tweak`, { instruction: 'x', image_model: 'Gemini Neon (Medium)' }); await a.settle(); assert.equal(jobRoutes(a).at(-1)[1], 'subscription|agy|Gemini Neon (Medium)|');
  assert.equal((await post(a, `/api/renders/${c.id}/tweak`, { instruction: 'x', image_model: MODELS.pro })).status, 400); assert.equal(a.fake.calls.length, 0); // that one is only on the key
});

// ---- the phone ----
test('phone: one source and no extra models show no more than there is to choose', async (t) => {
  const a = await serve(t, { settings: G }); await a.addSet(); const p = phone({ fetch: a.send }); await idle(p); assert.deepEqual(['#textProviderRow', '#imageProviderRow', '#imageModelRow', '#textAi', '#textEffortRow'].map((x) => p.find(x).hidden), [true, true, true, false, false]);
  assert.deepEqual([p.find('#textModel').value, p.find('#textEffort').value], [MODELS.text, 'default']); assert.match(p.find('#textEffort').innerHTML, /value="minimal">Minimal<.*value="high">High</); assert.match(p.find('#textHint').textContent, /billed to your own Gemini API key/); assert.match(p.find('#imageHint').textContent, /billed to your own Gemini API key\. Estimated price per picture \(~\$0\.07\)/);
});
test('phone: provider, model and effort are sent, and kept on the server', async (t) => {
  const sb = sandbox(t), a = await serve(t, { sb, settings: { ...DUAL, IMAGE_MODELS: 'extra-image' } }); await a.addSet(); const p = phone({ fetch: a.send }); await idle(p); plain(p);
  assert.match(p.find('#textProvider').innerHTML, /label="Subscription">.*value="subscription:claude">Claude CLI<.*label="API key or own server">.*value="api:gemini">Gemini API</); assert.deepEqual([p.find('#textProvider').value, p.find('#imageModelRow').hidden], ['api:gemini', false]);
  await use(p, 'text', 'provider', 'subscription:claude'); assert.match(p.find('#textHint').textContent, /Claude CLI.*not tracked here/); assert.deepEqual([p.find('#textModel').value, p.find('#textEffort').value], ['sonnet', 'high']);
  await use(p, 'text', 'effort', 'low'); await use(p, 'text', 'model', 'opus'); assert.equal(p.find('#textEffort').value, 'low'); await p.run('actions.analyze()'); await a.settle(); await idle(p); // the level goes along to a model that has it
  await use(p, 'text', 'model', 'haiku'); assert.equal(p.find('#textEffortRow').hidden, true); await p.run('actions.analyze()'); await a.settle(); await idle(p);
  await use(p, 'image', 'model', 'extra-image'); assert.doesNotMatch(p.find('#quality').innerHTML, /aria-checked="true"/); await p.run("actions.style({ key: 'ivy-league' })"); await a.settle(); await idle(p);
  await p.run("actions.quality({ quality: 'pro' })"); assert.equal(p.find('#imageModel').value, MODELS.pro); await use(p, 'image', 'provider', 'subscription:agy'); assert.doesNotMatch(p.find('#quality').innerHTML, /\$/); assert.match(p.find('#imageHint').textContent, /not tracked here/); assert.equal(p.find('#imageModelRow').hidden, true); await p.run("actions.style({ key: 'ivy-league' })"); await a.settle();
  assert.deepEqual(jobRoutes(a).map(([, r]) => r), ['subscription|claude|opus|low', 'subscription|claude|haiku|', 'api|gemini|extra-image|', 'subscription|agy|Gemini Helium (Low)|']);
  const other = phone({ fetch: a.send }); await idle(other); assert.deepEqual([other.find('#textProvider').value, other.find('#textModel').value, JSON.stringify(other.run("choice('image')")), other.run('quality()')], ['subscription:claude', 'haiku', '{"image_mode":"subscription","image_provider":"agy"}', 'pro']); // another phone
  const { ai } = await a.state(); assert.deepEqual([ai.text.current, ai.image.current], [{ mode: 'subscription', provider: 'claude', model: 'haiku', effort: '' }, { mode: 'subscription', provider: 'agy', model: '', quality: 'pro' }]);
});
test('phone: pictures by agy need no model and show none to pick, and the key keeps its menus', async (t) => {
  const HIDDEN = ['#quality', '#imageModelRow', '#s-imageModelRow'], AGY_ALL = { models: [...AGY_MODELS, ...OTHER_MODELS] }, rows = (p) => HIDDEN.map((x) => p.find(x).hidden), cut = async (a, p) => { await p.run("actions.style({ key: 'ivy-league' })"); await a.settle(); await idle(p); return [jobsOf(a).at(-1), (await a.state()).renders[0].status]; };
  const sb = sandbox(t, AGY_ALL), a = await serve(t, { sb, settings: { ...DUAL, IMAGE_MODELS: 'extra-image' } }); await a.ai.settings(); await a.addSet(); const p = phone({ fetch: a.send }); await idle(p); plain(p); assert.deepEqual(rows(p), [false, false, false]);
  await p.run("actions.quality({ quality: 'pro' })"); await use(p, 'image', 'provider', 'subscription:agy'); assert.deepEqual(rows(p), [true, true, true]); assert.equal(p.run("JSON.stringify(choice('image'))"), '{"image_mode":"subscription","image_provider":"agy"}');
  const fast = ['subscription|agy|Gemini Helium (Low)|', 'done']; assert.deepEqual(await cut(a, p), fast); assert.equal(a.fake.calls.length, 0); await p.run('actions.settings()'); assert.deepEqual(rows(p), [true, true, true]);
  a.db.setSetting('ai_image_default', JSON.stringify({ mode: 'subscription', provider: 'agy', model: 'Gemini Carbon (High)', quality: 'pro' })); const q = phone({ fetch: a.send }); await idle(q); plain(q); assert.deepEqual(rows(q), [true, true, true]); assert.deepEqual(await cut(a, q), fast); // a model kept from before
  await use(q, 'text', 'provider', 'subscription:claude'); assert.deepEqual([q.find('#textEffortRow').hidden, q.find('#textModel').value], [false, 'sonnet']);
  await use(q, 'image', 'provider', 'api:gemini'); assert.deepEqual(rows(q), [false, false, false]); assert.match(q.find('#s-imageModel').innerHTML, /extra-image/); assert.deepEqual(await cut(a, q), [`api|gemini|${MODELS.pro}|`, 'done']); // Pro was picked for the key, and still is
  const other = sandbox(t, { models: [{ modelId: 'gemini-new-low', name: 'Gemini New (Low)' }] }), b = await serve(t, { sb: other, settings: AGY }); await b.ai.settings(); await b.addSet(); const r = phone({ fetch: b.send }); await idle(r); plain(r); assert.deepEqual([rows(r), await cut(b, r)], [[true, true, true], ['subscription|agy|Gemini New (Low)|', 'done']]); // the usual one is not offered any more
});
test('phone: a pick shows at once, and an older state that arrives later does not bring the one before back', async (t) => {
  const a = await serve(t, { settings: G }); await a.addSet(); let release, held = false; const wait = new Promise((r) => { release = r; }), p = phone({ fetch: async (u, o) => { if (u === '/api/ai/settings') { held = true; await wait; } return a.send(u, o); } }); await idle(p);
  const saved = use(p, 'text', 'model', 'gemini-3.8-flash'); assert.equal(p.find('#textModel').value, 'gemini-3.8-flash'); await until(() => held); await p.run('refresh()'); assert.equal(p.find('#textModel').value, 'gemini-3.8-flash'); release(); await saved; assert.equal((await a.state()).ai.text.current.model, 'gemini-3.8-flash');
});
test('phone: a source or model that is gone is never quietly swapped for another: the server says no until one is picked', async (t) => {
  const dataDir = tempDir(t), sb = sandbox(t), first = await serve(t, { dataDir, sb, settings: DUAL }); for (const b of [{ text: { provider: 'claude', model: 'opus', effort: 'low' } }, { image: { provider: 'agy' } }]) assert.equal((await post(first, '/api/ai/settings', b)).status, 200);
  const a = await serve(t, { dataDir, sb, settings: G }); await a.addSet(); const p = phone({ fetch: a.send }); await idle(p); plain(p);
  assert.deepEqual(['#textAi', '#textProviderRow', '#imageProviderRow'].map((x) => p.find(x).hidden), [false, false, false]); assert.deepEqual([p.find('#textProvider').value, p.find('#imageProvider').value], ['', '']); assert.match(p.find('#textProvider').innerHTML, /Pick one/); for (const x of ['#textHint', '#imageHint']) assert.match(p.find(x).textContent, /turned off or not set up any more/); assert.equal(p.find('#textModel').disabled, true); assert.doesNotMatch(p.find('#quality').innerHTML, /\$/);
  await p.run('actions.analyze()'); await p.run("actions.style({ key: 'ivy-league' })"); await idle(p); assert.deepEqual([count(a, 'jobs'), a.fake.calls.length], [0, 0]);
  await use(p, 'text', 'provider', 'api:gemini'); await use(p, 'image', 'provider', 'api:gemini'); assert.deepEqual([p.find('#textModel').value, p.find('#textModel').disabled, p.find('#textProviderRow').hidden], [MODELS.text, false, true]); await p.run('actions.analyze()'); await p.run("actions.style({ key: 'ivy-league' })"); await a.settle(); assert.deepEqual(jobRoutes(a).map(([, r]) => r.split('|')[0]), ['api', 'api']);
  a.db.setSetting('ai_text_default', JSON.stringify({ mode: 'api', provider: 'gemini', model: 'old-text', effort: 'default' })); a.db.setSetting('ai_image_default', JSON.stringify({ mode: 'api', provider: 'gemini', model: 'old-image', quality: 'pro' }));
  const q = phone({ fetch: a.send }); await idle(q); plain(q); for (const [x, m] of [['#textModel', 'old-text'], ['#imageModel', 'old-image']]) { assert.equal(q.find(x).value, m); assert.match(q.find(x).innerHTML, new RegExp(`${m} \\(not offered any more\\)`)); } assert.equal(q.find('#imageModelRow').hidden, false);
  const before = count(a, 'jobs'); await q.run('actions.analyze()'); await q.run("actions.style({ key: 'ivy-league' })"); await idle(q); assert.equal(count(a, 'jobs'), before); await q.run("actions.quality({ quality: 'standard' })"); assert.equal(q.find('#imageModelRow').hidden, true); await q.run("actions.style({ key: 'ivy-league' })"); await a.settle(); assert.equal(count(a, 'jobs'), before + 1);
});
const V1 = { textMode: 'subscription', imageMode: 'subscription' }, left = (p) => [...p.store.keys()].filter((k) => /^(?:text|image)(?:Mode|Model)|^quality$/.test(k)).sort();
const jobsOf = (a) => jobRoutes(a).map(([, r]) => r), tryBoth = async (p, a) => { await p.run('actions.analyze()'); await p.run("actions.style({ key: 'ivy-league' })"); await a.settle(); await idle(p); };
/** Which of the buttons that start AI work can be tapped: [analyze, a style, describe your own]. */
const buttons = (p) => [!/data-act="analyze" disabled/.test(p.find('#current').innerHTML), !/ disabled>/.test(p.find('#styles').innerHTML), !p.find('#customGo').disabled];
test('phone, coming from 1.1: what this browser had picked still runs there, and never on the key .env starts with', async (t) => {
  for (const [saved, want, menus] of [
    [V1, ['subscription|claude|sonnet|high', 'subscription|agy|Gemini Helium (Low)|'], ['subscription:claude', 'sonnet', 'subscription:agy']],
    [{ ...V1, 'textModel:subscription:claude': 'opus', 'textModel:api:gemini': 'gemini-3.8-flash', 'imageModel:subscription:agy': '', quality: 'pro' }, ['subscription|claude|opus|high', 'subscription|agy|Gemini Helium (Low)|'], ['subscription:claude', 'opus', 'subscription:agy']],
    [{ ...V1, 'imageModel:subscription:agy': 'old-image' }, ['subscription|claude|sonnet|high', 'subscription|agy|Gemini Helium (Low)|'], ['subscription:claude', 'sonnet', 'subscription:agy']], // for pictures there is no model to pick with agy any more
    [{ textMode: 'api', 'textModel:api:gemini': 'gemini-3.8-flash', imageMode: 'api', 'imageModel:api:gemini': 'extra-image' }, ['api|gemini|gemini-3.8-flash|default', 'api|gemini|extra-image|'], ['api:gemini', 'gemini-3.8-flash', 'api:gemini']],
    [{ 'textModel:api:gemini': 'gemini-3.8-flash', quality: 'pro' }, ['api|gemini|gemini-3.8-flash|default', `api|gemini|${MODELS.pro}|`], ['api:gemini', 'gemini-3.8-flash', 'api:gemini']], // no mode: it used what .env starts with
  ]) {
    const name = JSON.stringify(saved), a = await serve(t, { sb: sandbox(t), settings: { ...DUAL, IMAGE_MODELS: 'extra-image' } }); await a.addSet(); const p = phone({ fetch: a.send, saved }); await idle(p); plain(p); assert.deepEqual([p.find('#textProvider').value, p.find('#textModel').value, p.find('#imageProvider').value, buttons(p)], [...menus, [true, true, true]], name);
    await tryBoth(p, a); assert.deepEqual(jobsOf(a), want, name); assert.equal(a.fake.calls.length, want.filter((r) => r.startsWith('api')).length, name); assert.deepEqual([left(p), a.db.allSettings()], [Object.keys(saved).sort(), {}], name); // still only this browser's
    const other = phone({ fetch: a.send }); await idle(other); assert.equal(other.find('#textProvider').value, 'api:gemini'); // another phone is not moved by it
    await use(p, 'text', 'provider', 'subscription:claude'); assert.deepEqual(left(p), Object.keys(saved).filter((k) => !k.startsWith('text')).sort(), name); await use(p, 'image', 'provider', 'subscription:agy'); assert.deepEqual(left(p), [], name); assert.equal((await a.state()).ai.image.current.quality, saved.quality ?? 'standard', name); // picked now: the server keeps it
    const again = phone({ fetch: a.send, saved: { ...V1, textMode: 'api' } }); await idle(again); assert.deepEqual([again.find('#textProvider').value, left(again)], ['subscription:claude', []], name); // a pick somebody made in the new version wins
  }
});
test('phone, coming from 1.1: a pick that is not there now pauses the work until a new one is made, and no key steps in', async (t) => {
  const OUT = { claudeAuth: { loggedIn: false }, tier: 'api-key' }, TWO = { ...G, TEXT_API_PROVIDERS: 'gemini', TEXT_SUB_PROVIDERS: 'claude,codex', AGY_IMAGE_ENABLED: '1' };
  for (const [what, conf, settings, saved] of [
    ['both signed out', OUT, DUAL, V1], ['both taken out of .env', {}, G, V1], ['another CLI in its place', {}, { ...DUAL, TEXT_SUB_PROVIDER: 'codex', AGY_IMAGE_ENABLED: '' }, { ...V1, 'textModel:subscription:claude': 'opus' }], ['two of them, and nothing says which', { tier: 'api-key' }, TWO, V1],
    ['models that are gone', {}, DUAL, { textMode: 'subscription', imageMode: 'api', 'textModel:subscription:claude': 'old-text', 'imageModel:api:gemini': 'old-image' }], ['gone from the key', {}, G, { 'textModel:api:gemini': 'old-text', 'imageModel:api:gemini': 'old-image' }], ['nonsense', {}, DUAL, { textMode: 'odd', imageMode: 'odd' }],
  ]) {
    const a = await serve(t, { sb: sandbox(t, conf), settings }); await a.ai.warm(); await a.addSet(); const p = phone({ fetch: a.send, saved }); await idle(p); plain(p);
    assert.deepEqual([buttons(p), p.find('#stealGo').disabled, p.find('#setup').hidden], [[false, false, false], true, false], what); assert.match(p.find('#setupWhy').textContent, /Pictures: What this phone used before.*Analysis and notes: What this phone used before.*Pick a provider/, what);
    await tryBoth(p, a); await p.run('refresh()'); await p.run('actions.settings()'); p.run("actions['settings-close']()"); p.find('#settings').open = false; await tryBoth(p, a); assert.deepEqual([count(a, 'jobs'), a.fake.calls.length, left(p), a.db.allSettings()], [0, 0, Object.keys(saved).sort(), {}], what); // asked in every way there is, and nothing is forgotten
    assert.deepEqual([p.find('#textProviderRow').hidden, p.find('#textProvider').disabled, p.find('#textProvider').value, p.find('#imageProviderRow').hidden, p.find('#imageProvider').disabled], [false, false, '', false, false], what); assert.match(p.find('#textProvider').innerHTML, /Pick one.*api:gemini/, what);
    await use(p, 'text', 'provider', 'api:gemini'); assert.deepEqual([buttons(p), left(p)], [[true, false, false], Object.keys(saved).filter((k) => k.startsWith('image')).sort()], what); await use(p, 'image', 'provider', 'api:gemini'); assert.deepEqual([buttons(p), left(p), p.find('#setup').hidden], [[true, true, true], [], true], what);
    await tryBoth(p, a); assert.deepEqual(jobsOf(a), [`api|gemini|${MODELS.text}|default`, `api|gemini|${MODELS.standard}|`], what);
  }
});
test('phone, coming from 1.1: when one of two subscriptions that are on fails, the other one does not take its place by itself', async (t) => {
  const settings = { ...G, TEXT_API_PROVIDERS: 'gemini', TEXT_SUB_PROVIDERS: 'claude,codex' }, model = (p) => `textModel:subscription:${p}`;
  for (const [saved, conf] of [[{ textMode: 'subscription' }, { claudeAuth: { loggedIn: false } }], [{ textMode: 'subscription' }, { codexAuth: 'Not logged in' }], [{ textMode: 'subscription', [model('claude')]: 'opus', [model('codex')]: 'gpt-6-astra' }, { claudeAuth: { loggedIn: false } }], [{ textMode: 'subscription', [model('claude')]: 'opus' }, { claudeAuth: { loggedIn: false } }]]) {
    const failing = conf.codexAuth ? 'codex' : 'claude', works = conf.codexAuth ? 'claude' : 'codex', named = Object.keys(saved).length === 2, name = JSON.stringify([saved, failing]), sb = sandbox(t), a = await serve(t, { sb, settings }); await a.ai.warm(); await a.addSet();
    const p = phone({ fetch: a.send, saved }); await idle(p); plain(p); assert.equal(buttons(p)[0], named, name); // two that work: only a model says which one it was
    sb.setConf(conf); await post(a, '/api/ai/connections/refresh'); await p.run('refresh()'); const l = (await a.state()).ai.text, asked = sb.cli().length; assert.deepEqual([l.sources.map((x) => x.provider), l.enabled_sources.map((x) => x.provider)], [['gemini', works], ['gemini', 'claude', 'codex']], name);
    const late = phone({ fetch: a.send, saved }); await idle(late); for (const q of [p, late]) { assert.deepEqual([buttons(q)[0], q.find('#textProvider').value, q.find('#textProvider').disabled], [false, '', false], name); assert.match(q.find('#setupWhy').textContent, /What this phone used before the update.*Pick a provider/, name); await q.run('actions.analyze()'); await idle(q); assert.deepEqual(left(q), Object.keys(saved).sort(), name); }
    assert.deepEqual([count(a, 'jobs'), a.fake.calls.length, sb.cli().length], [0, 0, asked], name); await use(p, 'text', 'provider', `subscription:${works}`); assert.equal(buttons(p)[0], true, name); await p.run('actions.analyze()'); await a.settle(); assert.deepEqual([jobsOf(a).map((r) => r.split('|')[1]), left(p)], [[works], []], name); // picked now
  }
});
test('a selected subscription that is turned off pauses its work, with the key next to it still there to pick', async (t) => {
  const a = await serve(t, { sb: sandbox(t), settings: DUAL }), s = await a.addSet(), sub = { text: { provider: 'claude' }, image: { provider: 'agy' } }; assert.equal((await post(a, '/api/ai/settings', sub)).status, 200); const p = phone({ fetch: a.send }); await idle(p); plain(p); assert.deepEqual(buttons(p), [true, true, true]);
  const off = (await post(a, '/api/ai/settings', { text_subscriptions: { claude: false }, image_subscriptions: { agy: false } })).body.ai;
  for (const [kind, provider, label] of [['text', 'claude', 'Claude CLI'], ['image', 'agy', 'Antigravity CLI']]) { const l = off[kind]; assert.deepEqual([l.state, l.current.provider, l.sources.map((x) => x.provider)], ['unavailable', provider, ['gemini']]); assert.equal(l.error, `${label} is turned off or not set up any more, so this is paused. Pick an available provider to go on.`); assert.throws(() => a.ai.pick(kind), { status: 400 }); } assert.equal((await a.state()).configured, false);
  await p.run('refresh()'); assert.deepEqual([buttons(p), p.find('#stealGo').disabled, p.find('#setup').hidden], [[false, false, false], true, false]); assert.match(p.find('#setupWhy').textContent, /Antigravity CLI is turned off.*Claude CLI is turned off/); await tryBoth(p, a); assert.equal((await post(a, `/api/photo-sets/${s.id}/analyze`)).status, 400); assert.deepEqual([count(a, 'jobs'), a.fake.calls.length], [0, 0]);
  for (const x of ['', 's-']) for (const kind of ['text', 'image']) assert.deepEqual([p.find(`#${x}${kind}Provider`).disabled, p.find(`#${x}${kind}Provider`).value], [false, '']);
  await use(p, 'text', 'provider', 'api:gemini'); assert.deepEqual(buttons(p), [true, false, false]); await use(p, 'image', 'provider', 'api:gemini'); assert.deepEqual([buttons(p), p.find('#setup').hidden, (await a.state()).ai.text.state, (await a.state()).ai.image.state], [[true, true, true], true, 'ready', 'ready']); await tryBoth(p, a); assert.deepEqual(jobsOf(a), [`api|gemini|${MODELS.text}|default`, `api|gemini|${MODELS.standard}|`]);
});
test('what the state says is what a bare request gets, for every way a selection can fail', async (t) => {
  const sb = sandbox(t), a = await serve(t, { sb, settings: { ...DUAL, IMAGE_MODELS: 'extra-image' } }), put = (kind, o) => a.db.setSetting(`ai_${kind}_default`, JSON.stringify(o)), agree = async (kind, ready, words) => { const l = (await a.state()).ai[kind]; assert.equal(l.state, ready ? 'ready' : 'unavailable', l.error); assert.ok(l.sources.some((x) => x.provider === 'gemini')); if (ready) { assert.equal(l.error, null); a.ai.pick(kind); } else { assert.match(l.error, words); assert.throws(() => a.ai.pick(kind)); } };
  const api = { mode: 'api', provider: 'gemini' }, sub = { mode: 'subscription' }, GONE = /does not offer the model or effort.*Pick another/, OFF = /turned off or not set up.*Pick an available provider/;
  put('image', { ...sub, provider: 'agy', model: 'Gemini Nothing', quality: 'pro' }); await agree('image', true); await a.ai.settings(); await agree('image', true); assert.equal(a.ai.pick('image').model, 'Gemini Helium (Low)'); // kept from when a model could be picked there
  for (const [kind, o, ready, words] of [['text', { ...api, model: MODELS.text, effort: 'low' }, true], ['text', { ...api, model: 'old', effort: 'default' }, false, GONE], ['text', { ...api, model: 'gemini-3.8-flash', effort: 'minimal' }, false, GONE], ['text', { ...sub, provider: 'codex', model: 'gpt-6-astra', effort: 'low' }, false, OFF], ['text', { mode: 'api', provider: 'openai', model: 'x', effort: 'low' }, false, /^The provider picked for this is turned off/], ['text', { ...sub, provider: 'claude', model: 'opus', effort: 'max' }, true],
    ['image', { ...api, model: '', quality: 'pro' }, true], ['image', { ...api, model: 'extra-image', quality: 'standard' }, true], ['image', { ...api, model: 'old-image', quality: 'pro' }, false, GONE], ['image', { ...sub, provider: 'agy', model: '', quality: 'pro' }, true]]) { put(kind, o); await agree(kind, ready, words); }
  sb.setConf({ claudeAuth: { loggedIn: false }, tier: 'api-key' }); await a.ai.settings({ fresh: true }); await agree('text', false, /^Claude CLI: Not signed in/); await agree('image', false, /^Antigravity CLI: .*not to a plan/);
});
test('phone: retry, a change and new notes carry the choice too', async (t) => {
  const sb = sandbox(t), a = await serve(t, { sb, settings: DUAL }), s = await a.addSet(); a.fake.answer = () => errorAnswer(503, 'x'); const c = await a.addCut(s); await a.settle(); a.fake.calls.length = 0;
  const p = phone({ fetch: a.send }); await idle(p); await use(p, 'image', 'provider', 'subscription:agy'); await use(p, 'text', 'provider', 'subscription:claude');
  p.find('#detail').querySelector = p.find; p.run(`ui.detail = ${JSON.stringify(c.id)}`); await p.run('actions.retry()'); await a.settle(); await p.run('refresh()'); await idle(p); await p.run("sendTweak('Higher fade')"); await a.settle(); p.run(`ui.detail = ${JSON.stringify(c.id)}`); await p.run('actions.notes()'); await a.settle(); await idle(p);
  assert.deepEqual(jobRoutes(a).slice(1).map(([k, r]) => [k, r.split('|')[1]]), [['render', 'agy'], ['tweak', 'agy'], ['barber', 'claude']]); assert.equal(a.fake.calls.length, 0);
});
test('phone: a server that was not restarted yet: nothing to pick, and everything still works', async (t) => {
  const a = await serve(t, { settings: G }); await a.addSet(); const old = { text: { state: 'ready', mode: 'api', modes: ['api'], sources: { api: {} } }, image: { state: 'ready', mode: 'api', modes: ['api'], sources: { api: {} } } };
  const p = phone({ fetch: async (u, o) => { const r = await a.send(u, o); return u === '/api/state' ? Response.json({ ...await r.json(), ai: old }) : r; } }); await idle(p); plain(p); assert.equal(p.find('#textAi').hidden, true); await p.run('actions.analyze()'); await p.run("actions.style({ key: 'ivy-league' })"); await a.settle(); assert.equal(a.fake.calls.length, 2);
});
