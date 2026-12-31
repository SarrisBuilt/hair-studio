import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { openDb } from '../src/db.mjs';
import { checkRender, createFiles, decodeUpload, sniff } from '../src/files.mjs';
import { RESTARTED } from '../src/queue.mjs';
import { WINDOWS, build, dataUrl, fakeGemini, hang, jpeg, tempDir, until } from '../support/helpers.mjs';

const PRIVATE = WINDOWS ? 0o666 : 0o600; // Windows has no such bits, and always says this
const RENDER = { photo_set_id: 'set', mode: 'custom', style_name: 'S', prompt: 'p', options_json: JSON.stringify({ beardMode: 'keep', lockNaturalHair: true, styleGroup: 'mens', quality: 'standard' }) };
const ROUTE = { route: { mode: 'api', provider: 'gemini', model: 'gemini-3.1-flash-image', base_url: '' } };
const seed = ({ db, files }, n = 1) => { db.addPhotoSet({ id: 'set', label: 'L', front_path: files.write('photos/set-front.jpg', jpeg()) }); for (let i = 0; i < n; i++) db.addRender({ id: `r${i}`, ...RENDER }); };

test('database: made once, private, keeps rows, enforces links and states', (t) => {
  const file = path.join(tempDir(t), 'a.db'); let db = openDb(file);
  assert.deepEqual([db.get('PRAGMA journal_mode').journal_mode, db.get('PRAGMA foreign_keys').foreign_keys, db.get('PRAGMA user_version').user_version, statSync(file).mode & 0o777], ['wal', 1, 2, PRIVATE]);
  assert.deepEqual(db.all("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").map((r) => r.name), ['jobs', 'photo_sets', 'renders', 'settings', 'spend_events']);
  db.addPhotoSet({ id: 'set', label: 'x', front_path: 'f' }); assert.equal(db.photoSet('set').style_group, 'auto'); db.addRender({ id: 'a', ...RENDER }); db.addRender({ id: 'b', ...RENDER, parent_render_id: 'a', mode: 'tweak' });
  for (const bad of [() => db.addRender({ id: 'c', ...RENDER, photo_set_id: 'nope' }), () => db.setRender('a', { status: 'odd' }), () => db.setPhotoSet('set', { style_group: 'kids' }), () => db.setPhotoSet('set', { style_group: null }), () => db.addJob('video', 'a'), () => db.addSpend({ month: 'm', kind: 'k', model: 'm', est_usd: 1, status: 'odd' })]) assert.throws(bad);
  assert.throws(() => db.tx(() => { db.setPhotoSet('set', { label: 'lost' }); throw new Error('x'); }));
  db.close(); db = openDb(file); assert.equal(db.photoSet('set').label, 'x');
  db.run('DELETE FROM renders WHERE id = ?', 'a'); assert.equal(db.render('b').parent_render_id, null); db.run('DELETE FROM photo_sets WHERE id = ?', 'set'); assert.equal(db.render('b'), undefined); db.close();
});
test('what ships: no long dashes, no paths of one machine, no packages', () => {
  const root = new URL('../', import.meta.url), text = readdirSync(root, { recursive: true, withFileTypes: true }).filter((f) => f.isFile() && /\.(mjs|js|css|html|md|json|yml|svg|webmanifest)$|^(\.env\.example|Dockerfile|CNAME|LICENSE)$/.test(f.name)).map((f) => path.join(f.parentPath, f.name).replaceAll('\\', '/')).filter((f) => !/\/(\.git|data|node_modules)\//.test(f)); assert.ok(text.length > 40);
  for (const f of text) { const s = readFileSync(f, 'utf8'); assert.ok(!s.includes(String.fromCodePoint(0x2014)), f); if (!/\/(test|support)\//.test(f)) assert.doesNotMatch(s, /\/(?:home|mnt|Users)\/[a-z]/, f); }
  const pkg = JSON.parse(readFileSync(new URL('package.json', root), 'utf8')); assert.deepEqual([pkg.dependencies, pkg.devDependencies], [undefined, undefined]);
});
test('database: one from before there were settings gets the table and keeps every row', (t) => {
  const file = path.join(tempDir(t), 'a.db'); let db = openDb(file); db.addPhotoSet({ id: 'set', label: 'x', front_path: 'f' }); db.addRender({ id: 'a', ...RENDER }); db.addJob('render', 'a', { route: 1 }); db.addSpend({ month: '2026-12', kind: 'k', model: 'm', est_usd: 1 });
  const rows = () => ['photo_sets', 'renders', 'jobs', 'spend_events'].map((name) => db.all(`SELECT * FROM ${name}`).map((r) => ({ ...r }))), before = rows(); db.raw.exec('DROP TABLE settings; PRAGMA user_version = 1'); db.close();
  db = openDb(file); assert.deepEqual([rows(), db.allSettings(), db.getSetting('x')], [before, {}, null]); db.setSetting('x', '1'); db.setSetting('x', '0'); db.setSetting('y', 'z'); db.close(); db = openDb(file); assert.deepEqual([db.getSetting('x'), db.allSettings()], ['0', { x: '0', y: 'z' }]); db.close();
});
test('database: what a month has cost', () => {
  const db = openDb(':memory:'), add = (month, status, est_usd, actual_usd = null) => db.addSpend({ month, kind: 'image', model: 'm', status, est_usd, actual_usd });
  assert.equal(db.monthSpend('2026-01'), 0); add('2026-01', 'reserved', 1); add('2026-01', 'settled', 1, 0.25); add('2026-01', 'released', 1, 0); add('2026-02', 'settled', 1, 1); assert.equal(db.monthSpend('2026-01'), 1.25); db.close();
});
test('pictures are judged by their bytes', () => {
  const png = Buffer.alloc(64); Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]).copy(png); png.write('IHDR', 12, 'latin1'); png.writeUInt32BE(640, 16); png.writeUInt32BE(480, 20);
  const webp = Buffer.alloc(64); webp.write('RIFF', 0, 'latin1'); webp.write('WEBPVP8X', 8, 'latin1'); webp.writeUIntLE(799, 24, 3); webp.writeUIntLE(599, 27, 3);
  assert.deepEqual([sniff(jpeg()), sniff(png), sniff(webp)], [{ mime: 'image/jpeg', width: 900, height: 1200 }, { mime: 'image/png', width: 640, height: 480 }, { mime: 'image/webp', width: 800, height: 600 }]);
  for (const b of [Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'), Buffer.alloc(100), Buffer.alloc(3), jpeg().subarray(0, 24)]) assert.equal(sniff(b), null);
  assert.equal(decodeUpload(dataUrl(png, 'image/jpeg')).mime, 'image/png'); // the label is not believed
  for (const v of [undefined, 5, '', 'data:text/html;base64,aaaa', 'data:image/jpeg;base64,!!', dataUrl(Buffer.from('<script>alert(1)</script>'.repeat(9)))]) assert.throws(() => decodeUpload(v), { status: 400 });
  assert.throws(() => decodeUpload(dataUrl(jpeg(100, 100))), /200/); assert.throws(() => decodeUpload(dataUrl(jpeg(9000, 900))), /8000/); assert.throws(() => decodeUpload(dataUrl(jpeg(900, 1200, 13 * 1024 * 1024))), { status: 413 });
  assert.equal(checkRender(jpeg()).ext, 'jpg'); for (const b of [jpeg(9, 9, 4000), Buffer.alloc(9000), Buffer.alloc(21 * 1024 * 1024)]) assert.throws(() => checkRender(b), { code: 'bad_image' });
});
test('files stay in the data folder', (t) => {
  const files = createFiles(path.join(tempDir(t), 'data')); assert.equal(files.saveRender('r', 'front', { bytes: jpeg(), ext: 'jpg' }), 'renders/r-front.jpg'); assert.deepEqual(readdirSync(path.join(files.root, 'renders')), ['r-front.jpg']); assert.equal(statSync(files.abs('renders/r-front.jpg')).mode & 0o777, PRIVATE);
  for (const p of ['../x', '/etc/passwd', '.', 'photos/../../data-2/x', process.execPath, 'photos\\..\\..\\x']) assert.throws(() => files.read(p), /outside/); files.remove('renders/r-front.jpg', null, undefined); assert.deepEqual(readdirSync(path.join(files.root, 'renders')), []);
});

test('queue: two jobs at a time, oldest first', async (t) => {
  let now = 0, most = 0; const order = [], p = build(t, { handlers: { render: async ({ job }) => { order.push(job.target_id); most = Math.max(most, ++now); await new Promise((r) => setTimeout(r, 20)); now--; } } });
  seed(p, 5); for (let i = 0; i < 5; i++) p.db.addJob('render', `r${i}`); p.queue.open();
  await until(() => p.db.get("SELECT count(*) n FROM jobs WHERE status = 'done'").n === 5); assert.equal(most, 2); assert.deepEqual(order, ['r0', 'r1', 'r2', 'r3', 'r4']); await p.queue.close(); p.db.close();
});
test('queue: an unexpected error is logged in full and shown in one plain line', async (t) => {
  const logs = [], p = build(t, { log: (s) => logs.push(s), handlers: { render: async () => { throw new Error('ENOENT /srv/secret'); } } }); seed(p); p.db.addJob('render', 'r0'); p.queue.open(); await until(() => p.db.render('r0').status === 'failed');
  assert.equal(p.db.render('r0').error, 'Something went wrong on the server. Tap Retry.'); assert.match(logs[0], /secret/); await p.queue.close(); p.db.close();
});
test('restart: cut-off jobs fail with a clear line and are not paid for again, waiting ones still run', async (t) => {
  const dataDir = tempDir(t); let p = build(t, { dataDir, handlers: {} }); seed(p, 3); for (const id of ['r0', 'r1', 'r2']) p.db.addJob('render', id, ROUTE);
  const [a, b] = p.db.all('SELECT id FROM jobs ORDER BY rowid'); p.db.setJob(a.id, { status: 'running' }); p.db.setRender('r0', { status: 'rendering_front' }); p.db.setJob(b.id, { status: 'running' }); p.db.setRender('r1', { status: 'rendering_side', front_out_path: p.files.write('renders/r1-front.jpg', jpeg()) }); p.db.close();
  p = build(t, { dataDir }); p.queue.open(); assert.deepEqual([p.db.render('r0').status, p.db.render('r0').error], ['failed', RESTARTED]); assert.deepEqual([p.db.render('r1').status, p.db.render('r1').error], ['done', `Side view: ${RESTARTED}`]);
  await until(() => p.db.render('r2').status === 'done'); assert.equal(p.fake.calls.length, 1); await p.queue.close(); p.db.close();
});
test('shutdown stops a running call, says so, and keeps its reservation', async (t) => {
  const fake = fakeGemini(), p = build(t, { fake }); fake.answer = (call, init) => hang(call.url, init); seed(p); p.db.addJob('render', 'r0', ROUTE); p.queue.open(); await until(() => fake.calls.length); await p.queue.close();
  assert.equal(p.db.render('r0').error, RESTARTED); assert.equal(p.db.get('SELECT status FROM spend_events').status, 'reserved'); p.db.close();
});
