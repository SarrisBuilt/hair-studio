import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { ANALYSIS, FRONT, KEY, MODELS, REF, SIDE, WIDTH, errorAnswer, fakeGemini, hang, jpeg, serve, textAnswer, until } from '../support/helpers.mjs';

const { front: F, side: S, ref: R, made: M } = WIDTH;
const left = (a) => Object.fromEntries(['photos', 'refs', 'renders'].map((d) => [d, readdirSync(path.join(a.dataDir, d)).length]));
const EMPTY = { photos: 0, refs: 0, renders: 0 };
const analyze = async (a, s) => { await a.call('POST', `/api/photo-sets/${s.id}/analyze`, {}); await a.settle(); return a.firstSet(); };
const count = (a, table) => a.db.get(`SELECT count(*) n FROM ${table}`).n;

test('the guard on the running server, and nothing private in any answer', async (t) => {
  const a = await serve(t), body = JSON.stringify({ front: FRONT }), headers = { 'Content-Type': 'application/json' };
  assert.equal((await a.call('POST', '/api/photo-sets', { front: FRONT }, { Origin: 'http://evil.com' })).status, 403); assert.equal((await fetch(`${a.origin}/api/photo-sets`, { method: 'POST', headers, body })).status, 403); assert.equal((await a.call('POST', '/api/photo-sets', { front: FRONT }, { 'Content-Type': 'text/plain' })).status, 415);
  for (const [m, u, code] of [['GET', '/../package.json', 404], ['GET', '/src/app.mjs', 404], ['GET', '/.env', 404], ['GET', '/media/photo/x/front', 404], ['GET', '/media/photo/..%2f..%2fhair.db/front', 404], ['GET', '/media/hack/x/front', 404], ['DELETE', '/api/state', 405], ['GET', '/constructor', 404]]) assert.equal((await a.call(m, u)).status, code, u);
  const s = await a.addSet(), state = await a.call('GET', '/api/state'); for (const x of [a.dataDir, '_path', KEY]) assert.ok(!state.text.includes(x), x); assert.equal((await a.call('GET', `/media/photo/${s.id}/toString`)).status, 404);
  const page = await a.call('GET', '/'); assert.match(page.headers.get('content-security-policy'), /default-src 'none'.*frame-ancestors 'none'/); assert.deepEqual(['x-frame-options', 'x-content-type-options', 'referrer-policy'].map((h) => page.headers.get(h)), ['DENY', 'nosniff', 'no-referrer']); assert.deepEqual(page.text.match(/[^\s]*https?:\/\/[^\s]*/g), ['href="https://aistudio.google.com/apikey"']); assert.doesNotMatch(page.text, /<(?:link|script|img)[^>]*https?:/); /* one link to tap, nothing loaded from elsewhere */ assert.doesNotMatch(page.text, /\sstyle=|<style|<script(?![^>]*\ssrc=)/); assert.match(page.text, /capture="user"/);
});
test('photo sets: save, add a side later, rename, bad uploads leave nothing behind', async (t) => {
  const a = await serve(t); for (const b of [{}, { front: 'x' }, { front: FRONT, side: 'data:image/jpeg;base64,AAAA' }, { front: FRONT, label: 'x'.repeat(41) }, { front: FRONT, style_group: 'kids' }]) assert.equal((await a.call('POST', '/api/photo-sets', b)).status, 400); assert.deepEqual(left(a), EMPTY);
  const s = await a.addSet({ label: ' Friday ' }); assert.deepEqual([s.label, s.side, s.style_group], ['Friday', null, 'auto']); assert.ok((await a.addSet()).label);
  const img = await a.send(s.front); assert.deepEqual([img.headers.get('content-type'), (await img.arrayBuffer()).byteLength], ['image/jpeg', 8000]); assert.equal(img.headers.get('cache-control'), 'no-store'); const head = await a.send(s.front, { method: 'HEAD' }); assert.equal(head.headers.get('content-length'), '8000');
  assert.ok((await a.call('PATCH', `/api/photo-sets/${s.id}`, { side: SIDE, label: 'New' })).body.side); assert.equal((await a.call('PATCH', `/api/photo-sets/${s.id}`, { side: SIDE })).status, 409);
  for (const g of ['mens', 'auto', 'womens']) assert.equal((await a.call('PATCH', `/api/photo-sets/${s.id}`, { style_group: g })).body.style_group, g); for (const g of ['Mens', '', null, 1, ['mens'], {}]) assert.equal((await a.call('PATCH', `/api/photo-sets/${s.id}`, { style_group: g })).status, 400, String(g));
});
test('the whole way: analyze, try on, side view, tweak, notes, favorite, delete', async (t) => {
  const a = await serve(t), s = await a.addSet({ side: SIDE }), sent = () => a.fake.calls.map((c) => [c.kind, c.widths]);
  assert.equal((await a.call('POST', '/api/renders', { photo_set_id: s.id, mode: 'ai_pick', pick_id: 'pick-1' })).status, 400);
  let go; a.fake.answer = () => new Promise((r) => { go = r; }); assert.equal((await a.call('POST', `/api/photo-sets/${s.id}/analyze`, {})).status, 202); await until(() => go); await a.call('POST', `/api/photo-sets/${s.id}/analyze`, {}); a.fake.answer = null; go(); await a.settle(); // two taps, one call
  assert.deepEqual(sent(), [['text', [F, S]]]); assert.equal(a.fake.calls[0].model, MODELS.text);
  const got = await a.firstSet(); assert.deepEqual([got.analysis.recommendations.length, got.analysis.face_shape, got.style_group], [6, 'Oval', 'mens']);

  a.fake.calls.length = 0; const c = await a.addCut(s, { options: { beardMode: 'stubble' } }); assert.deepEqual(c.options, { lockNaturalHair: true, allowGrowOut: false, allowColor: false, beardMode: 'stubble', styleGroup: 'mens', quality: 'standard', renderSide: true });
  await a.settle(); const done = await a.cut(c.id); assert.deepEqual([done.status, done.error, !!done.front, !!done.side], ['done', null, true, true]);
  assert.deepEqual(sent(), [['image', [F]], ['image', [S, M]]]); assert.deepEqual(a.fake.calls.map((x) => x.body.generationConfig.imageConfig.aspectRatio), ['3:4', '3:4']); assert.match(a.fake.calls[1].text, /Image 2 is the rendered front view/);

  a.fake.calls.length = 0; const k = (await a.call('POST', `/api/renders/${c.id}/tweak`, { instruction: 'Higher fade' })).body; assert.deepEqual([k.parent_render_id, k.tweak, k.mode], [c.id, 'Higher fade', 'tweak']); await a.settle(); assert.equal((await a.cut(k.id)).status, 'done');
  assert.deepEqual(sent(), [['image', [F, M]], ['image', [S, M, M]]]); // the original photo is always there, so the face cannot drift
  assert.match(a.fake.calls[0].text, /Image 2 is the current render to tweak/); assert.match(a.fake.calls[1].text, /Image 3 is the earlier side view/);

  assert.equal((await a.call('PATCH', `/api/renders/${k.id}`, { barber_notes: { summary: 'x' } })).status, 409); await a.call('POST', `/api/renders/${k.id}/barber`, {}); await a.settle(); assert.deepEqual(sent().at(-1), ['text', [F, M, M]]); // the original first, so a new color can be told from their own
  let n = await a.cut(k.id); assert.deepEqual([n.barber_status, n.barber_notes.sides_and_back], ['done', '2 to 3']); await a.call('PATCH', `/api/renders/${k.id}`, { barber_notes: { sides_and_back: 'Number 1' }, is_favorite: true });
  n = await a.cut(k.id); assert.deepEqual([n.barber_notes.sides_and_back, n.barber_notes.summary, n.is_favorite], ['Number 1', 's', true]); assert.equal((await a.call('PATCH', `/api/renders/${k.id}`, { barber_notes: { __proto__x: 'y' } })).status, 400);

  assert.equal((await a.call('DELETE', `/api/renders/${c.id}`)).status, 200); assert.equal((await a.cut(k.id)).parent_render_id, null); assert.equal((await a.call('DELETE', `/api/renders/${c.id}`)).status, 404);
  assert.equal((await a.call('DELETE', `/api/photo-sets/${s.id}`)).status, 200); assert.deepEqual(left(a), EMPTY);
});
test('quality: standard unless asked, Pro uses the Pro model, a change keeps it, anything else is refused', async (t) => {
  const a = await serve(t), s = await a.addSet({ side: SIDE }), models = () => a.fake.calls.splice(0).map((c) => c.model); for (const quality of ['ultra', '', 1, MODELS.pro]) assert.equal((await a.call('POST', '/api/renders', { photo_set_id: s.id, mode: 'preset', style_key: 'ivy-league', options: { quality } })).status, 400); assert.equal(count(a, 'renders'), 0);
  await a.addCut(s); await a.settle(); assert.deepEqual(models(), [MODELS.standard, MODELS.standard]);
  const p = await a.addCut(s, { options: { quality: 'pro' } }); assert.equal(p.options.quality, 'pro'); await a.settle(); assert.deepEqual(models(), [MODELS.pro, MODELS.pro]);
  const k = (await a.call('POST', `/api/renders/${p.id}/tweak`, { instruction: 'x' })).body; assert.equal(k.options.quality, 'pro'); await a.settle(); assert.deepEqual(models(), [MODELS.pro, MODELS.pro]);
});
test('the state shows what was spent and what a picture costs', async (t) => {
  const a = await serve(t, { monthlyBudgetUsd: 10 }), s = await a.addSet(), state = async () => (await a.call('GET', '/api/state')).body; let x = await state(); assert.deepEqual([x.configured, x.budget, x.image_usd], [true, { spent_usd: 0, limit_usd: 10, as_of: '2026-12-27' }, { standard: 0.067, pro: 0.134 }]);
  await a.addCut(s); await a.settle(); x = await state(); assert.equal(x.budget.spent_usd, 0.069);
});
test('over the monthly limit: said plainly on the cut, nothing sent', async (t) => {
  const a = await serve(t, { monthlyBudgetUsd: 0.1 }), s = await a.addSet(), one = await a.addCut(s); await a.settle(); const two = await a.addCut(s); await a.settle();
  assert.equal((await a.cut(one.id)).status, 'done'); assert.deepEqual([(await a.cut(two.id)).status, (await a.cut(two.id)).error, a.fake.calls.length], ['failed', 'Monthly local budget limit reached. Raise MONTHLY_BUDGET_USD in .env, then restart Hair Studio (in Docker, recreate the container).', 1]);
});
test('without a key: photos can be saved, everything that needs Gemini says how to add one', async (t) => {
  const a = await serve(t, { apiKey: '' }), s = await a.addSet(); assert.equal((await a.call('GET', '/api/state')).body.configured, false); a.db.addRender({ id: 'r', photo_set_id: s.id, mode: 'custom', style_name: 'n', prompt: 'p', options_json: '{}', status: 'failed', front_out_path: 'renders/x.jpg' });
  for (const [u, b] of [[`/api/photo-sets/${s.id}/analyze`, {}], ['/api/renders', { photo_set_id: s.id, mode: 'preset', style_key: 'ivy-league' }], ['/api/renders/r/tweak', { instruction: 'x' }], ['/api/renders/r/retry', {}], ['/api/renders/r/barber', {}]]) { const r = await a.call('POST', u, b); assert.deepEqual([r.status, r.body.code], [503, 'not_configured'], u); assert.match(r.body.error, /GEMINI_API_KEY/); }
  assert.deepEqual([count(a, 'jobs'), a.fake.calls.length], [0, 0]);
});

test("the analysis finds out whether it is women's or men's, and a choice made by hand stands", async (t) => {
  const a = await serve(t), s = await a.addSet(), says = (style_group) => { a.fake.answer = (c) => (c.kind === 'text' ? textAnswer(JSON.stringify({ ...ANALYSIS, style_group })) : undefined); }, turn = (style_group) => a.call('PATCH', `/api/photo-sets/${s.id}`, { style_group }), last = () => a.fake.texts().at(-1);
  says('womens'); let x = await analyze(a, s); assert.deepEqual([x.style_group, x.analysis.style_group], ['womens', 'womens']); assert.match(last(), /decide whether women's salon cuts/);
  await turn('mens'); x = await analyze(a, s); assert.deepEqual([x.style_group, x.analysis.style_group], ['mens', 'mens']); assert.match(last(), /senior men's barber/); // even when the answer says otherwise
  says('mens'); await turn('womens'); x = await analyze(a, s); assert.deepEqual([x.style_group, x.analysis.style_group], ['womens', 'womens']); assert.match(last(), /women's salon stylist/); await turn('auto'); assert.equal((await analyze(a, s)).style_group, 'mens');
});
test('a tap while the analysis is running wins over what it finds', async (t) => {
  let go; const a = await serve(t), s = await a.addSet(); a.fake.answer = () => new Promise((r) => { go = r; }); await a.call('POST', `/api/photo-sets/${s.id}/analyze`, {}); await until(() => go);
  await a.call('PATCH', `/api/photo-sets/${s.id}`, { style_group: 'womens' }); go(); await a.settle(); const x = await a.firstSet(); assert.deepEqual([x.style_group, x.analysis.style_group, x.analysis_status], ['womens', 'mens', 'done']);
});
test('picks made for the other group are turned away until the photos are analyzed again', async (t) => {
  const a = await serve(t), s = await a.addSet(), pick = (n = 1) => a.call('POST', '/api/renders', { photo_set_id: s.id, mode: 'ai_pick', pick_id: `pick-${n}` }), turn = (style_group) => a.call('PATCH', `/api/photo-sets/${s.id}`, { style_group });
  await analyze(a, s); assert.equal((await pick()).status, 202); assert.equal((await pick(6)).body.options.allowGrowOut, true); await turn('womens'); const no = await pick(); assert.deepEqual([no.status, no.body.error, count(a, 'renders')], [409, 'Analyze again to get picks for this group.', 2]);
  await turn('auto'); assert.equal((await pick()).status, 202); await turn('womens'); await analyze(a, s); assert.equal((await pick()).status, 202); await a.settle();
});
test('the catalog comes with both groups, and without the prompts', async (t) => {
  const a = await serve(t), { styles, tweaks } = (await a.call('GET', '/api/styles')).body; assert.deepEqual([styles.filter((y) => y.group === 'mens').length, styles.filter((y) => y.group === 'womens').length, styles.some((y) => 'prompt' in y)], [19, 19, false]); assert.deepEqual([tweaks.mens.length, tweaks.womens.length, tweaks.womens[1]], [8, 8, 'Add curtain bangs']);
});
test("women's cuts: no beard whatever was asked, stylist's notes, and a men's set can still try one", async (t) => {
  const a = await serve(t), s = await a.addSet({ side: SIDE, style_group: 'womens' }), c = await a.addCut(s, { style_key: 'w-long-curtain-layers', options: { beardMode: 'full' } }); assert.deepEqual([c.style_group, c.options.beardMode, c.options.allowGrowOut], ['womens', 'keep', true]); await a.settle();
  const k = (await a.call('POST', `/api/renders/${c.id}/tweak`, { instruction: 'Add curtain bangs' })).body; await a.settle(); const own = await a.addCut(s, { mode: 'custom', prompt: 'lob', options: { beardMode: 'stubble' } }); assert.equal(own.options.beardMode, 'keep'); await a.settle();
  const drawn = a.fake.texts(); assert.equal(drawn.length, 6); for (const p of drawn) assert.doesNotMatch(p, /beard|stubble/i); assert.match(drawn[2], /parted in the middle, open at the eyebrows/); await a.call('POST', `/api/renders/${k.id}/barber`, {}); await a.settle(); assert.match(a.fake.texts().at(-1), /women's hairstylist/);
  const m = await a.addSet({ style_group: 'mens' }), w = await a.addCut(m, { style_key: 'w-bixie', options: { beardMode: 'full' } }), b = await a.addCut(m, { options: { beardMode: 'full' } }); assert.deepEqual([w.style_group, w.options.beardMode, b.style_group, b.options.beardMode], ['womens', 'keep', 'mens', 'full']); await a.settle();
  await a.call('POST', `/api/renders/${b.id}/barber`, {}); await a.settle(); assert.match(a.fake.texts().at(-1), /an experienced barber/);
});
test('switching the photo set later changes nothing about a cut that is already there', async (t) => {
  const a = await serve(t), last = () => a.fake.texts().at(-1);
  for (const [mine, other, notes] of [['mens', 'womens', /an experienced barber/], ['womens', 'mens', /experienced women's hairstylist/]]) {
    const s = await a.addSet({ side: SIDE, style_group: mine }), c = await a.addCut(s, { mode: 'custom', prompt: 'as described', options: { beardMode: 'full' } }); await a.settle(); await a.call('PATCH', `/api/photo-sets/${s.id}`, { style_group: other }); assert.equal((await a.cut(c.id)).style_group, mine);
    const k = (await a.call('POST', `/api/renders/${c.id}/tweak`, { instruction: 'a bit shorter' })).body; assert.equal(k.style_group, mine); await a.settle(); assert.equal(/beard/i.test(last()), mine === 'mens'); await a.call('POST', `/api/renders/${k.id}/barber`, {}); await a.settle(); assert.match(last(), notes);
    assert.equal((await a.addCut(s, { mode: 'custom', prompt: 'new' })).style_group, other); await a.settle(); // a new one follows the switch
  }
});
test('steal a cut, custom cuts, colors and refused options', async (t) => {
  const a = await serve(t), s = await a.addSet({ side: SIDE }); for (const b of [{ mode: 'steal' }, { mode: 'custom', prompt: ' ' }, { style_key: 'nope' }, { options: { beardMode: 'braids' } }, { options: null }, { mode: 'x' }]) assert.ok((await a.addCut(s, b)).error, JSON.stringify(b)); assert.deepEqual(left(a), { ...EMPTY, photos: 2 });
  const r = await a.addCut(s, { mode: 'steal', ref: REF }); assert.ok(r.ref); await a.settle(); assert.deepEqual(a.fake.calls.map((c) => c.widths), [[F, R], [S, M]]); assert.match(a.fake.calls[0].text, /Image 2 is the reference hairstyle photo/);
  assert.equal((await a.addCut(s, { style_key: 'platinum-crop' })).options.allowColor, true); const o = (await a.addCut(s, { mode: 'custom', prompt: 'Short', options: { lockNaturalHair: false, allowGrowOut: true, renderSide: false } })).options; assert.deepEqual([o.lockNaturalHair, o.allowGrowOut, o.renderSide], [false, true, false]); await a.settle();
});

const noSide = (c) => (c.text.includes('is the rendered front view') ? Response.json({ candidates: [{ finishReason: 'IMAGE_SAFETY' }] }) : undefined);
test('a failed side view keeps the front, and retry makes only the side', async (t) => {
  const a = await serve(t), s = await a.addSet({ side: SIDE }); a.fake.answer = noSide; const c = await a.addCut(s); await a.settle(); let r = await a.cut(c.id); assert.equal(r.status, 'done'); assert.ok(r.front && !r.side); assert.match(r.error, /^Side view: Gemini did not return an image/);
  a.fake.answer = null; a.fake.calls.length = 0; assert.equal((await a.call('POST', `/api/renders/${c.id}/retry`, {})).status, 202); await a.settle(); r = await a.cut(c.id); assert.ok(r.side && !r.error); assert.equal(a.fake.calls.length, 1); assert.equal((await a.call('POST', `/api/renders/${c.id}/retry`, {})).status, 409);
});
test('a refused key is said plainly, stays out of the log, and retry works once it is fixed', async (t) => {
  const logs = [], fake = fakeGemini(); fake.answer = () => errorAnswer(400, `API key not valid: ${KEY}`); const a = await serve(t, { fake, log: (x) => logs.push(x) }), s = await a.addSet(), c = await a.addCut(s); await a.settle(); assert.match((await a.cut(c.id)).error, /Check GEMINI_API_KEY/);
  fake.answer = null; await a.call('POST', `/api/renders/${c.id}/retry`, {}); await a.settle(); assert.equal((await a.cut(c.id)).status, 'done'); assert.ok(!logs.join().includes(KEY));
});
test('one garbled answer is asked again, two are a failure', async (t) => {
  const a = await serve(t), s = await a.addSet(); let n = 0; a.fake.answer = () => (n++ === 0 ? textAnswer('sorry') : undefined); let x = await analyze(a, s); assert.deepEqual([x.analysis_status, n], ['done', 2]);
  n = 0; a.fake.answer = () => { n++; return textAnswer('no'); }; x = await analyze(a, s); assert.deepEqual([x.analysis_status, n], ['failed', 2]); assert.match(x.analysis_error, /could not read/); assert.ok(x.analysis); // the earlier one is still there
});
test('notes that fail say why', async (t) => { const a = await serve(t), c = await a.addCut(await a.addSet()); await a.settle(); a.fake.answer = () => errorAnswer(503, 'x'); await a.call('POST', `/api/renders/${c.id}/barber`, {}); await a.settle(); const r = await a.cut(c.id); assert.equal(r.barber_status, 'failed'); assert.match(r.barber_error, /Retry/); });

test('deleting a cut that is being made stops the call', async (t) => {
  const a = await serve(t), s = await a.addSet(); let stopped = false; a.fake.answer = (c, init) => { init.signal.addEventListener('abort', () => { stopped = true; }); return hang(c.url, init); };
  const c = await a.addCut(s); await until(() => a.fake.calls.length); assert.equal((await a.call('DELETE', `/api/renders/${c.id}`)).status, 200); assert.ok(stopped); assert.equal((await a.call('GET', '/api/state')).body.active_jobs, 0); assert.equal(left(a).renders, 0);
});
test('a cut cannot be deleted while a change made from it is still being drawn', async (t) => {
  const a = await serve(t), s = await a.addSet({ side: SIDE }), p = await a.addCut(s); await a.settle(); let go; a.fake.answer = (c) => (c.text.includes('is the rendered front view') ? new Promise((r) => { go = r; }) : undefined);
  const k = (await a.call('POST', `/api/renders/${p.id}/tweak`, { instruction: 'Higher fade' })).body, del = () => a.call('DELETE', `/api/renders/${p.id}`); await until(() => go); assert.equal((await a.cut(k.id)).status, 'rendering_side'); // its front is done, its side is not
  const no = await del(); assert.deepEqual([no.status, no.body.error], [409, 'Wait until the tweaked version finishes before deleting this cut.']); assert.ok((await a.cut(p.id)).side); a.fake.answer = null; go(); await a.settle();
  const done = await a.cut(k.id); assert.deepEqual([done.status, done.error, !!done.front, !!done.side], ['done', null, true, true]); assert.deepEqual(a.fake.calls.at(-1).widths, [S, M, M]);
  a.fake.answer = () => new Promise((r) => { go = r; }); go = null; await a.call('POST', `/api/renders/${k.id}/barber`, {}); await until(() => go); assert.equal((await del()).status, 200); go(); await a.settle(); assert.equal((await a.cut(k.id)).barber_status, 'done'); // notes do not need the older cut
});
test('while a cut is being deleted, no change can start or restart from it', async (t) => {
  const a = await serve(t), s = await a.addSet(), p = await a.addCut(s); await a.settle(); a.fake.answer = () => errorAnswer(503, 'x'); const k = (await a.call('POST', `/api/renders/${p.id}/tweak`, { instruction: 'x' })).body; await a.settle(); assert.equal((await a.cut(k.id)).status, 'failed'); a.fake.answer = null;
  const cancel = a.queue.cancel; let go; a.queue.cancel = async (ids) => { await new Promise((r) => { go = r; }); return cancel(ids); }; const gone = a.call('DELETE', `/api/renders/${p.id}`); await until(() => go); const before = count(a, 'jobs');
  for (const [u, b] of [[`/api/renders/${p.id}/tweak`, { instruction: 'y' }], [`/api/renders/${k.id}/retry`, {}]]) assert.equal((await a.call('POST', u, b)).status, 409, u); assert.equal(count(a, 'jobs'), before); go(); assert.equal((await gone).status, 200);
});
/** An app whose render jobs, once told to stop, still need until finish() and leave a side picture behind. */
async function slowToStop(t) {
  let finish, stopping = false; const held = new Promise((r) => { finish = r; });
  const a = await serve(t, { handlers: { render: async ({ job, signal }) => { await new Promise((r) => { signal.addEventListener('abort', r); }); stopping = true; await held; a.db.setRender(job.target_id, { side_out_path: a.files.write(`renders/${job.target_id}-side.jpg`, jpeg()) }); throw new Error('stopped'); } } });
  const s = await a.addSet(), done = await a.addCut(s); a.db.setRender(done.id, { status: 'done', front_out_path: a.files.write(`renders/${done.id}-front.jpg`, jpeg()) });
  return { a, s, done, finish, stopped: () => until(() => stopping) };
}
test('deleting a photo set: nothing new gets in while the old work stops, and nothing is left', async (t) => {
  const { a, s, done, finish, stopped } = await slowToStop(t), gone = a.call('DELETE', `/api/photo-sets/${s.id}`); await stopped(); const before = count(a, 'jobs');
  for (const [m, u, b] of [['POST', '/api/renders', { photo_set_id: s.id, mode: 'preset', style_key: 'ivy-league' }], ['POST', '/api/renders', { photo_set_id: s.id, mode: 'steal', ref: REF }], ['POST', `/api/photo-sets/${s.id}/analyze`, {}], ['POST', `/api/renders/${done.id}/tweak`, { instruction: 'x' }], ['POST', `/api/renders/${done.id}/retry`, {}], ['POST', `/api/renders/${done.id}/barber`, {}], ['DELETE', `/api/renders/${done.id}`], ['DELETE', `/api/photo-sets/${s.id}`]]) assert.equal((await a.call(m, u, b)).status, 409, `${m} ${u}`);
  assert.equal(count(a, 'jobs'), before); finish(); assert.equal((await gone).status, 200); assert.deepEqual(left(a), EMPTY); assert.equal(a.queue.running(), 0); assert.equal((await a.addCut(s)).error, 'That is not here any more.');
});
test('deleting a cut leaves the others alone, and a delete that fails leaves it usable', async (t) => {
  const { a, s, done, finish, stopped } = await slowToStop(t), gone = a.call('DELETE', `/api/renders/${done.id}`); await stopped(); assert.equal((await a.addCut(s)).status, 'queued'); finish(); assert.equal((await gone).status, 200); assert.equal(left(a).renders, 0);
  const cancel = a.queue.cancel; a.queue.cancel = async () => { throw new Error('x'); }; assert.equal((await a.call('DELETE', `/api/photo-sets/${s.id}`)).status, 500); a.queue.cancel = cancel; assert.equal((await a.addCut(s)).status, 'queued'); assert.equal((await a.call('DELETE', `/api/photo-sets/${s.id}`)).status, 200); assert.deepEqual(left(a), EMPTY);
});
