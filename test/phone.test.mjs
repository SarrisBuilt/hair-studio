import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FRONT, KEY, SIDE, sandbox, serve, until } from '../support/helpers.mjs';
import { phone } from '../support/phone.mjs';

const save = (p) => { p.run(`ui.picked.front = ${JSON.stringify(FRONT)}`); p.find('#newSet').on.submit({ preventDefault() {} }); };
const idle = (p) => until(() => p.run('loaded && !asking && !ui.sending.size'));

test('phone: a newly saved photo set is the one on screen, not the person before', async (t) => {
  const a = await serve(t), old = await a.addSet({ label: 'Before', style_group: 'mens' }), p = phone({ fetch: a.send, saved: { set: old.id } }); await idle(p); assert.equal(p.run('currentSet().label'), 'Before');
  p.find('#setLabel').value = 'After'; save(p); await until(() => p.store.get('set') !== old.id); assert.equal(p.run('currentSet().label'), 'After'); // at once, before the state is read again
  await idle(p); assert.deepEqual([p.run('currentSet().label'), p.run('ui.set') === p.store.get('set'), p.run('state.photo_sets.length')], ['After', true, 2]); assert.match(p.find('#current').innerHTML, /After/);
});
test('phone: opening the page again shows the set from last time, or the newest when it is gone', async (t) => {
  const a = await serve(t), old = await a.addSet({ label: 'Older' }); await a.addSet({ label: 'Newer' });
  for (const [set, label] of [[old.id, 'Older'], ['gone', 'Newer']]) { const p = phone({ fetch: a.send, saved: { set } }); await idle(p); assert.equal(p.run('currentSet().label'), label); }
});
test('phone: a state that was already on its way when the set was saved does not bring the old one back', async (t) => {
  const a = await serve(t), old = await a.addSet({ label: 'Before' }); let hold = null, held = false;
  const p = phone({ saved: { set: old.id }, fetch: async (url, o) => { const res = await a.send(url, o); if (url === '/api/state' && hold && !held) { held = true; await hold; } return res; } }); await idle(p);
  let release; hold = new Promise((r) => { release = r; }); const first = p.run('refresh()'); await until(() => held); // read before the save, delivered after it
  p.find('#setLabel').value = 'After'; save(p); await until(() => p.run('currentSet().label') === 'After'); release(); await first; assert.equal(p.run('currentSet().label'), 'After'); assert.equal(p.run('state.photo_sets.length'), 2); // the first caller waits until the second read is in
});
test('phone: the quality choice shows prices, is sent, and is remembered', async (t) => {
  const a = await serve(t); await a.addSet(); const p = phone({ fetch: a.send }); await idle(p); assert.match(p.find('#quality').innerHTML, /aria-checked="true">Standard \(~\$0\.07\)<.*aria-checked="false">Pro \(~\$0\.13\)</);
  for (const s of ['#optLock', '#optGrow', '#optSide']) p.find(s).checked = false;
  p.run("actions.quality({ quality: 'pro' })"); assert.match(p.find('#quality').innerHTML, /aria-checked="true">Pro/); await p.run("actions.style({ key: 'ivy-league' })"); await a.settle(); assert.equal(p.run('state.renders[0].options.quality'), 'pro'); // sent as it shows, whether it is kept yet or not
  await p.run('saving'); const again = phone({ fetch: a.send }); await idle(again); assert.equal(again.run('quality()'), 'pro');
});
test('phone: dark unless light was chosen, and the choice is remembered', async (t) => {
  const a = await serve(t), open = async (saved) => { const p = phone({ fetch: a.send, saved }); await idle(p); return p; }, tap = (p) => p.fire('click', { closest: () => ({ dataset: { act: 'theme' } }) });
  const look = (p) => { const b = p.find('#themeBtn'), icon = ['SUN', 'MOON'].find((n) => p.run(n) === b.innerHTML); return [p.run('document.documentElement.dataset.theme'), p.find('meta[name="color-scheme"]').content, p.find('meta[name="theme-color"]').content, b.attrs['aria-label'], b.title, icon]; };
  const DARK = ['dark', 'dark', '#0a0a0d', 'Switch to light theme', 'Switch to light theme', 'SUN'], LIGHT = ['light', 'light', '#fbfbfd', 'Switch to dark theme', 'Switch to dark theme', 'MOON'];
  for (const saved of [{}, { theme: '' }, { theme: 'odd' }, { theme: 'dark' }]) assert.deepEqual(look(await open(saved)), DARK, JSON.stringify(saved));
  const p = await open({}); await tap(p); assert.deepEqual(look(p), LIGHT); assert.equal(p.store.get('theme'), 'light');
  const again = await open(Object.fromEntries(p.store)); assert.deepEqual(look(again), LIGHT); await tap(again); assert.deepEqual(look(again), DARK); assert.equal(again.store.get('theme'), 'dark');
});
test('phone: what was spent is shown as an estimate, with and without a limit', async (t) => {
  for (const [monthlyBudgetUsd, want] of [[10, 'This month: $0.07 / $10.00 est.'], [0, 'This month: $0.07 est.']]) { const a = await serve(t, { monthlyBudgetUsd }), s = await a.addSet(); await a.addCut(s); await a.settle(); const p = phone({ fetch: a.send }); await idle(p); assert.ok(p.find('#meter').innerHTML.includes(want), p.find('#meter').innerHTML); assert.doesNotMatch(p.find('#meter').innerHTML, /Sign out/); }
});
test('phone: without a key it says so and every button that needs one is off', async (t) => {
  const a = await serve(t, { apiKey: '' }); await a.addSet(); const p = phone({ fetch: a.send }); await idle(p); assert.equal(p.find('#setup').hidden, false); assert.equal(p.find('#customGo').disabled, true);
  assert.match(p.find('#current').innerHTML, /data-act="analyze" disabled/); const cards = p.find('#styles').innerHTML; assert.equal(cards.match(/data-act="style"/g).length, cards.match(/ disabled>/g).length);
  const b = await serve(t); await b.addSet(); const q = phone({ fetch: b.send }); await idle(q); assert.equal(q.find('#setup').hidden, true); assert.equal(q.find('#customGo').disabled, false); assert.doesNotMatch(q.find('#styles').innerHTML, / disabled/);
});
test('phone: on subscriptions only, the strip says so instead of showing dollars, and signing out still works', async (t) => {
  const a = await serve(t, { sb: sandbox(t), settings: { TEXT_PROVIDER: 'agy', IMAGE_PROVIDER: 'agy' }, password: 'correct horse' }); await a.call('POST', '/api/auth/login', { password: 'correct horse' }); const p = phone({ fetch: a.send }); await idle(p); const strip = p.find('#meter').innerHTML; assert.match(strip, /not tracked here.*Sign out/); assert.doesNotMatch(strip, /\$/);
  await p.run('actions.settings()'); assert.equal(p.find('#settings').open, true); await p.run('actions.signout()'); assert.deepEqual([p.find('#settings').open, p.find('#settingsBtn').hidden, p.run('ui.links')], [false, true, null]); // nothing of it stays open over the sign-in
});
test('phone: without a key a finished cut cannot ask for its side view', async (t) => {
  const a = await serve(t), s = await a.addSet({ side: SIDE }), c = await a.addCut(s, { options: { renderSide: false } }); await a.settle(); const r = await a.cut(c.id); assert.deepEqual([r.status, r.error, r.side], ['done', null, null]);
  for (const [apiKey, button] of [['', 'data-act="retry" disabled>Add side view<'], [KEY, 'data-act="retry">Add side view<']]) {
    const b = await serve(t, { apiKey, dataDir: a.dataDir }), p = phone({ fetch: b.send }); await idle(p); p.find('#detail').querySelector = p.find; p.run(`ui.detail = ${JSON.stringify(c.id)}; draw()`);
    const info = p.find('#dInfo').innerHTML; assert.ok(info.includes(button), info); assert.ok(!info.includes('${off()}'), info);
  }
});
test('phone: sign in, a wrong password, sign out, and a session that ends by itself', async (t) => {
  const a = await serve(t, { password: 'correct horse' }), asked = []; const p = phone({ fetch: (u, o) => { asked.push(u); return a.send(u, o); } }), enter = async (x) => { p.find('#password').value = x; await p.find('#loginForm').on.submit({ preventDefault() {} }); };
  await until(() => p.run('locked() && !asking')); assert.deepEqual([p.find('#login').hidden, p.find('#main').inert, asked], [false, true, ['/api/auth/status']]);
  await enter('nope'); assert.deepEqual([p.find('#loginError').textContent, p.find('#login').hidden], ['That password is not right.', false]);
  await enter('correct horse'); await idle(p); assert.deepEqual([p.find('#login').hidden, p.find('#main').inert, p.find('#password').value, p.run('styles.length')], [true, false, '', 38]); assert.match(p.find('#meter').innerHTML, /Sign out/);
  await a.addSet({ label: 'Private' }); await p.run('refresh()'); assert.match(p.find('#current').innerHTML, /Private/); await p.run('actions.signout()'); assert.deepEqual([p.find('#login').hidden, p.run('state.photo_sets.length'), p.find('#current').innerHTML], [false, 0, '']);
  await enter('correct horse'); await idle(p); assert.match(p.find('#current').innerHTML, /Private/); a.jar.cookie = ''; await p.run('refresh()'); assert.equal(p.find('#login').hidden, false);
});
/** An app with one finished cut and its card. hold(): the next save waits until it is let go. */
async function withCard(t) {
  const a = await serve(t), c = await a.addCut(await a.addSet()); await a.settle(); await a.call('POST', `/api/renders/${c.id}/barber`, {}); await a.settle();
  const sent = [], gates = []; let holding = 0;
  const p = phone({ fetch: async (url, o) => { if (o.method === 'PATCH') { sent.push(JSON.parse(o.body).barber_notes); if (holding) { holding--; const fail = await new Promise((r) => { gates.push(r); }); if (fail) throw new TypeError('offline'); } } return a.send(url, o); } }); await idle(p);
  p.run(`ui.detail = ${JSON.stringify(c.id)}; ui.barber = true`);
  return { a, p, sent, gates, hold: (n = 1) => { holding = n; }, edit: (field, value) => p.fire('change', { dataset: { note: field, render: c.id }, value }), notes: async () => (await a.cut(c.id)).barber_notes, quiet: async () => { await until(() => p.run('!noteEdits.size')); await idle(p); } };
}
test('phone: an edit made while the one before is still saving is saved too', async (t) => {
  const { p, sent, gates, hold, edit, notes, quiet } = await withCard(t); hold(); edit('summary', 'one'); await until(() => gates.length);
  edit('summary', 'two'); edit('summary', 'three'); edit('styling_product', 'wax'); await until(() => sent.length === 2); assert.deepEqual(sent, [{ summary: 'one' }, { styling_product: 'wax' }]); // another line does not wait, the same line does
  await idle(p); p.run('drawBarber()'); assert.match(p.find('#barber').innerHTML, /data-note="summary"[^>]*>three</); // and a redraw meanwhile shows what was typed, not what the server still has
  gates[0](); await quiet(); assert.deepEqual(sent.slice(2), [{ summary: 'three' }]); const n = await notes(); assert.deepEqual([n.summary, n.styling_product], ['three', 'wax']);
  await edit('summary', 'four'); assert.equal((await notes()).summary, 'four');
});
test('phone: a save that fails does not take the newer edit with it', async (t) => {
  const { sent, gates, hold, edit, notes, quiet } = await withCard(t); hold(); edit('summary', 'one'); await until(() => gates.length); edit('summary', 'two'); gates[0](true); await quiet(); assert.equal(sent.length, 2); assert.equal((await notes()).summary, 'two');
  hold(); edit('summary', 'lost'); await until(() => gates.length === 2); gates[1](true); await quiet(); assert.equal((await notes()).summary, 'two'); await edit('summary', 'again'); assert.equal((await notes()).summary, 'again');
});
test('phone: a side photo goes to the set it was picked for, whatever is on screen by then', async (t) => {
  const a = await serve(t), one = await a.addSet({ label: 'One' }), two = await a.addSet({ label: 'Two' }), p = phone({ fetch: a.send, saved: { set: one.id } }); await idle(p); let decoded; p.run('shrink = (file) => file.decoded');
  const picked = p.fire('change', { dataset: { pick: 'late-side' }, value: 'x', files: [{ decoded: new Promise((r) => { decoded = r; }) }] }); p.run(`chooseSet(${JSON.stringify(two.id)})`); assert.equal(p.run('currentSet().label'), 'Two'); decoded(SIDE); await picked; await idle(p);
  const sets = Object.fromEntries((await a.call('GET', '/api/state')).body.photo_sets.map((s) => [s.label, !!s.side])); assert.deepEqual(sets, { One: true, Two: false }); assert.equal(p.run('currentSet().label'), 'Two');
});
test('phone: the page and the script agree on every id', () => {
  const read = (f) => readFileSync(new URL(`../public/${f}`, import.meta.url), 'utf8'), js = read('app.js'), ids = new Set([...(read('index.html') + js).matchAll(/\bid="([\w-]+)"/g)].map((m) => m[1]));
  for (const [, id] of js.matchAll(/\$\('#([\w-]+)'/g)) assert.ok(ids.has(id), id); const acts = new Set([...(read('index.html') + js).matchAll(/data-act="([\w-]+)"/g)].map((m) => m[1])); for (const x of acts) assert.match(js, new RegExp(`^  '?${x}'?: `, 'm'), x);
});
