import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CHIPS, barberPrompt, hasColorChange, readBarber } from '../src/prompts.mjs';
import { STYLES } from '../src/styles.mjs';
import { BARBER, COLOR, SIDE, WIDTH, serve, textAnswer, until } from '../support/helpers.mjs';
import { phone } from '../support/phone.mjs';

const answer = (more) => JSON.stringify({ ...BARBER, ...more }), swatch = (more) => ({ color_formula: 'x', color_swatches: [{ ...COLOR.color_swatches[0], ...more }] });

test('color: a change is noticed in the options, the description and the change asked for', () => {
  const says = (prompt, tweak) => hasColorChange({ options: { allowColor: false }, prompt, tweak });
  assert.equal(hasColorChange({ options: { allowColor: true }, prompt: 'a bob' }), true); assert.deepEqual([hasColorChange(), hasColorChange({}), hasColorChange({ options: null, prompt: null, tweak: null })], [false, false, false]);
  for (const s of ['soft highlights', 'honey balayage', 'a warm copper gloss', 'go blonde', 'Blond on top', 'platinum', 'salt & pepper', 'salt-and-pepper', 'cover my grey', 'two shades darker', 'root smudge', 'colour it red', 'ombré ends', 'keep the length and go copper', 'keep my natural color at the root and add highlights']) { assert.equal(says(s), true, s); assert.equal(says('a short crop', s), true, s); }
  for (const s of ['Low taper, 5 cm on top, pushed forward, a bit messy', 'Higher fade', 'a bit shorter', 'keep my natural hair color', 'Keep their current color.', "don't change the color", 'no color change', 'textured crop in their natural hair color', 'leave the grey']) assert.equal(says(s, s), false, s);
  for (const s of STYLES) assert.equal(hasColorChange({ options: { allowColor: s.allowColorDefault }, prompt: s.prompt }), s.allowColorDefault, s.key);
  for (const s of STYLES.filter((x) => x.allowColorDefault)) assert.equal(says(s.prompt), true, s.key);
  for (const chip of Object.keys(CHIPS)) assert.equal(says('a short crop', chip), chip === 'Subtle warm highlights', chip);
});
test('color: the prompt names the photos in order and asks for the codes', () => {
  const p = (o) => barberPrompt({ styleName: 'Lob', prompt: 'long bob', ...o });
  assert.match(p({ hasBase: true, hasSide: true }), /Image 1 is the original photo of the client.*\nImage 2 is the finished haircut the client wants, from the front\.\nImage 3 is the same finished haircut, from the side\./);
  assert.match(p({ hasBase: true }), /Image 2 is the finished haircut/); assert.doesNotMatch(p({ hasBase: true }), /Image 3/); assert.match(p({ hasSide: true }), /Image 1 is the finished haircut.*\nImage 2 is the same finished haircut/); assert.doesNotMatch(p({}), /Image 2|original photo/);
  const [plain, asked, required] = [{}, { hasColor: true }, { hasColor: true, requireColor: true }].map((o) => p({ hasBase: true, ...o }));
  for (const x of [plain, asked, required]) { assert.match(x, /1 to 3 color_swatches/); assert.match(x, /salon level \(1 to 10\) and tone/); assert.match(x, /formulates against the client's actual hair/); assert.match(x, /name the color target in the script/); assert.doesNotMatch(x, /undefined|false/); }
  assert.match(plain, /If the finished hair visibly differs from the original photo \(Image 1\)/); assert.match(asked, /asked for a hair color change: fill in/); for (const x of [plain, asked]) assert.ok(x.includes('unchanged from the original photo (Image 1), answer "color_formula":"" and "color_swatches":[]'));
  assert.match(required, /always fill in/); assert.doesNotMatch(required, /"color_swatches":\[\]/); // an empty answer would be refused, so it is not offered
});
test('color: answers are checked before anything is kept', () => {
  const n = readBarber(answer(COLOR)); assert.equal(n.color_formula, COLOR.color_formula); assert.deepEqual(n.color_swatches.map((s) => s.hex), ['#5A3E2B', '#C89D66']);
  assert.deepEqual(readBarber(answer(swatch({ hex: '#a1b2c3', label: ' Ends ', extra: 'x' }))).color_swatches, [{ label: 'Ends', salon_code: '5N / 5.0 Natural Brown', hex: '#A1B2C3' }]);
  for (const x of [{}, { color_formula: '', color_swatches: [] }, { color_formula: null, color_swatches: null }]) { const r = readBarber(answer(x)); assert.deepEqual([r.color_formula, r.color_swatches, r.summary], ['', [], 's']); assert.throws(() => readBarber(answer(x), { requireColor: true }), { code: 'bad_output', detail: 'missing color details' }); }
  for (const x of [{ color_formula: 'Gloss' }, { color_swatches: COLOR.color_swatches }]) assert.ok(readBarber(answer(x), { requireColor: true }));
  const long = readBarber(answer({ ...swatch({ label: 'l'.repeat(99), salon_code: 'c'.repeat(99) }), color_formula: 'f'.repeat(2000) })); assert.deepEqual([long.color_formula.length, long.color_swatches[0].label.length, long.color_swatches[0].salon_code.length], [1000, 40, 60]);
  for (const hex of ['#fff', 'red', 'javascript:alert(1)', 'url(https://x)', '#12345G', '#1234567', '#123456"/><script>', '#123456\n', '', null, 123456, ['#123456']]) assert.throws(() => readBarber(answer(swatch({ hex }))), { code: 'bad_output' }, String(hex));
  for (const x of [swatch({ label: ' ' }), swatch({ salon_code: undefined }), { color_swatches: [null] }, { color_swatches: 'red' }, { color_swatches: {} }, { color_swatches: Array(4).fill(COLOR.color_swatches[0]) }]) assert.throws(() => readBarber(answer(x)), { code: 'bad_output' });
  assert.equal(readBarber(answer({ color_swatches: Array(3).fill(COLOR.color_swatches[0]) })).color_swatches.length, 3); const { summary, ...rest } = BARBER; assert.throws(() => readBarber(JSON.stringify({ ...rest, ...COLOR })), { code: 'bad_output' });
});
/** An app with one finished cut and the notes written for it. answers: what comes back for the notes, one per call. */
async function withNotes(t, { set = {}, cut = {}, tweak, answers }) {
  const a = await serve(t); let c = await a.addCut(await a.addSet(set), cut); await a.settle();
  if (tweak) { c = (await a.call('POST', `/api/renders/${c.id}/tweak`, { instruction: tweak })).body; await a.settle(); }
  a.fake.calls.length = 0; a.fake.answer = () => textAnswer(answers[a.fake.calls.length - 1]); await a.call('POST', `/api/renders/${c.id}/barber`, {}); await a.settle(); return { a, c, calls: a.fake.calls, made: await a.cut(c.id) };
}
const HONEY = { style_key: 'w-honey-balayage' };
test('color: the notes are written from the original, the finished front and the finished side', async (t) => {
  const { front: F, made: M } = WIDTH, plain = await withNotes(t, { set: { side: SIDE }, answers: [answer({})] }); assert.deepEqual(plain.calls.map((c) => c.widths), [[F, M, M]]); assert.deepEqual([plain.made.barber_status, plain.made.barber_notes.color_formula, plain.made.barber_notes.color_swatches], ['done', '', []]); assert.match(plain.calls[0].text, /Image 3 is the same finished haircut/); assert.match(plain.calls[0].text, /visibly differs/);
  const one = await withNotes(t, { tweak: 'Subtle warm highlights', answers: [answer(COLOR)] }); assert.deepEqual(one.calls[0].widths, [F, M]); assert.doesNotMatch(one.calls[0].text, /Image 3/); assert.match(one.calls[0].text, /asked for a hair color change/); assert.equal(one.made.barber_notes.color_swatches.length, 2);
});
test('color: a color look without codes, or with a bad one, is asked for once more', async (t) => {
  for (const first of [answer({}), answer(swatch({ hex: 'red' }))]) { const r = await withNotes(t, { cut: HONEY, answers: [first, answer(COLOR)] }); assert.deepEqual([r.made.barber_status, r.calls.length, r.made.barber_notes.color_swatches[1].hex], ['done', 2, '#C89D66']); assert.match(r.calls[0].text, /always fill in/); }
  const never = await withNotes(t, { cut: HONEY, answers: [answer({}), answer({})] }); assert.deepEqual([never.made.barber_status, never.calls.length, never.made.barber_notes], ['failed', 2, null]);
});
test('color: the formula can be edited, the swatches stay, and older cards still work', async (t) => {
  const { a, c } = await withNotes(t, { cut: HONEY, answers: [answer(COLOR)] }), edit = (barber_notes) => a.call('PATCH', `/api/renders/${c.id}`, { barber_notes }); const made = await a.cut(c.id); assert.deepEqual([made.barber_status, made.barber_notes.color_swatches.length], ['done', 2]);
  const n = (await edit({ color_formula: '20 vol, level 7' })).body.barber_notes; assert.equal(n.color_formula, '20 vol, level 7'); assert.deepEqual(n.color_swatches, made.barber_notes.color_swatches); assert.equal((await edit({ color_formula: '' })).body.barber_notes.color_formula, ''); assert.equal((await edit({ color_swatches: [] })).status, 400); assert.deepEqual((await a.cut(c.id)).barber_notes.color_swatches, made.barber_notes.color_swatches);
  const old = JSON.stringify({ ...BARBER, daily_routine: 'dry' }); a.db.setRender(c.id, { barber_notes_json: old }); assert.deepEqual((await a.cut(c.id)).barber_notes, JSON.parse(old)); assert.deepEqual((await edit({ summary: 'new' })).body.barber_notes, { ...JSON.parse(old), summary: 'new' });
});
test('phone: a color cut shows its swatches and codes, any other cut shows none', async (t) => {
  const { a, c } = await withNotes(t, { cut: HONEY, answers: [answer(COLOR)] }), p = phone({ fetch: a.send }); await until(() => p.run('loaded && !asking')); p.run(`ui.detail = ${JSON.stringify(c.id)}; ui.barber = true`);
  const card = () => { p.run('drawBarber()'); return p.find('#barber').innerHTML; }, lines = (html) => [...html.matchAll(/data-note="(\w+)"/g)].map((m) => m[1]), notes = (x) => p.run(`byId(ui.detail).barber_notes = ${JSON.stringify(x)}`);
  let html = card(); assert.match(html, /Color &amp; codes/); assert.deepEqual([...html.matchAll(/<svg class="swatch-dot" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10" fill="(#[0-9A-F]{6})"\/><\/svg>/g)].map((m) => m[1]), ['#5A3E2B', '#C89D66']);
  assert.match(html, /<span>Highlights<\/span><b class="swatch-code">8G \/ 8\.3 Warm Honey Blonde<\/b><code class="swatch-hex">#C89D66<\/code>/); assert.doesNotMatch(html, /\sstyle=/); assert.deepEqual(lines(html).slice(0, 2), ['color_formula', 'barber_script']); assert.ok(html.indexOf('Suggested estimates') < html.indexOf('Color &amp; codes')); assert.match(html, /data-note="color_formula"[^>]*>Balayage/);
  notes({ ...BARBER, color_formula: '', color_swatches: [{ label: '<b>', salon_code: '"&', hex: '#ffffff' }, { label: 'x', salon_code: 'x', hex: 'red"/><script>' }] }); html = card(); assert.equal(html.match(/swatch-item/g).length, 1); assert.match(html, /<span>&#60;b&#62;<\/span>/); assert.doesNotMatch(html, /<script|red/); assert.equal(lines(html)[0], 'color_formula');
  notes({ ...BARBER, color_formula: 'Clear gloss', color_swatches: [] }); html = card(); assert.match(html, /Clear gloss/); assert.doesNotMatch(html, /swatches/);
  for (const plain of [BARBER, { ...BARBER, color_formula: '', color_swatches: [] }]) { notes(plain); html = card(); assert.doesNotMatch(html, /Color &amp;|swatch|color_formula|undefined/); assert.equal(lines(html).length, 8); }
});
test('color: nothing the page draws carries an inline style', () => { for (const f of ['app.js', 'index.html']) assert.doesNotMatch(readFileSync(new URL(`../public/${f}`, import.meta.url), 'utf8'), /\sstyle=["'`$]/, f); });
