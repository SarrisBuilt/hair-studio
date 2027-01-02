// The Settings page: which subscriptions are there, which of them this app may use, and what it uses unless told otherwise.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { redact } from '../src/errors.mjs';
import { AGY_MODELS, KEY, LEAKS, MODELS, OTHER_MODELS, SIDE, WINDOWS, codexAuth, codexModel, jwt, sandbox, serve, tempDir, until } from '../support/helpers.mjs';
import { phone } from '../support/phone.mjs';

const G = { GEMINI_API_KEY: KEY }, URL_ = '/api/ai/settings', FULL = { models: [...OTHER_MODELS, ...AGY_MODELS] }, NAMES = AGY_MODELS.map((m) => m.name);
const get = (a) => a.call('GET', URL_).then((r) => r.body), save = (a, b) => a.call('POST', URL_, b), again = (a) => a.call('POST', '/api/ai/connections/refresh').then((r) => r.body);
const link = (s, kind, provider) => s.connections[kind].find((c) => c.provider === provider), of = (layer, provider) => layer.sources.find((s) => s.provider === provider);
const enabled = (s) => Object.fromEntries(s.connections.text.map((c) => [c.provider, c.enabled])), OFF = { agy: false, claude: false, codex: false };
const analyze = (a, s, b = {}) => a.call('POST', `/api/photo-sets/${s.id}/analyze`, b), lastRoute = (a) => JSON.parse(a.db.get('SELECT input_json FROM jobs ORDER BY rowid DESC LIMIT 1').input_json).route;

test('looking finds what is signed in, asks no question, uses nothing up and tells nothing private', async (t) => {
  const log = [], sb = sandbox(t, { ...FULL, claudeAuth: { loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'max', email: 'somebody@example.com', orgName: 'Private Org' } }), a = await serve(t, { sb, settings: G, log: (l) => log.push(l) }), r = await a.call('GET', URL_), s = r.body;
  for (const [kind, provider, label] of [['text', 'agy', 'Antigravity CLI'], ['text', 'claude', 'Claude CLI'], ['text', 'codex', 'Codex CLI'], ['image', 'agy', 'Antigravity CLI']]) { const { checked_at, ...c } = link(s, kind, provider); assert.deepEqual(c, { provider, label, enabled: false, connected: true, message: null }); assert.ok(checked_at > 0); }
  assert.deepEqual([sb.prompts(), sb.cli().map((x) => x.args.slice(0, 2).join(' ')).sort(), sb.starts().length, a.fake.calls.length, a.db.get('SELECT count(*) n FROM spend_events').n, a.db.allSettings()], [[], ['auth status', 'login status'], 1, 0, 0, {}]); // connected, and still off
  for (const x of [...Object.values(LEAKS).filter(Boolean), KEY, 'somebody', 'Private Org', sb.home, a.dataDir, 'auth.json', 'tier', 'eyJ']) assert.ok(!r.text.includes(x), x); assert.deepEqual(log, []);
  for (const run of [...sb.cli(), ...sb.starts(), ...sb.helps()]) for (const v of Object.values(LEAKS).filter(Boolean)) assert.ok(!JSON.stringify(run.env).includes(v), v);
});
test('a look counts for a while, looks at the same moment are one, and Refresh looks again', async (t) => {
  const sb = sandbox(t), a = await serve(t, { sb, settings: G }), looks = () => sb.cli().filter((r) => r.name === 'claude').length; await Promise.all([get(a), get(a), again(a)]); await get(a); await a.state(); assert.equal(looks(), 1);
  sb.setConf({ claudeAuth: { loggedIn: false } }); assert.equal(link(await get(a), 'text', 'claude').connected, true); const s = await again(a); assert.equal(looks(), 2); assert.deepEqual([link(s, 'text', 'claude').connected, link(s, 'text', 'claude').message], [false, 'Not signed in to a subscription on the server.']);
});
test('redact: tokens, accounts and folders go, web addresses and the rest stay', () => {
  const J = `${Buffer.from('{"alg":"RS256"}').toString('base64url')}.${Buffer.from('{"sub":"somebody"}').toString('base64url')}.c2ln-_`;
  for (const [text, want] of [
    ['open /home/example-user/.auth failed', 'open <path> failed'], ["ENOENT: open '/home/example user/My Files/x'", "ENOENT: open '<path>'"], ['cwd=/srv/a/b, HOME:/home/me/x', 'cwd=<path>, HOME:<path>'], ['~/.codex/auth.json', '~<path>'], ['at f (file:///home/me/app/x.mjs:12:3)', 'at f (<path>:12:3)'], ['at /home/me/app/x.mjs:12:3', 'at <path>:12:3'],
    ['C:\\Users\\Example User\\auth.json is gone', '<path> is gone'], ['{"p":"C:\\\\Users\\\\me\\\\x"}', '{"p":"<path>"}'], ['D:/data/me/x', '<path>'], ['\\\\server\\share\\me', '<path>'],
    ['as user@example.com, or first.last+tag@mail.example.co.uk.', 'as <email>, or <email>.'], [`access_token=${J}`, 'access_token=<redacted>'], ['access_token=eyJhbGciOi...', 'access_token=<redacted>'], ['a?id_token=abc123&x=1', 'a?id_token=<redacted>&x=1'], ['{"refresh_token":"rt_abc-1","n":1}', '{"refresh_token":"<redacted>","n":1}'], ['{\\"refresh_token\\": \\"rt_abc\\"}', '{\\"refresh_token\\": \\"<redacted>\\"}'], ["accessToken: 'abc'", "accessToken: '<redacted>'"],
    [`it said ${J} twice, _${J}`, 'it said <redacted> twice, _<redacted>'], ['Bearer abc.def', '<redacted>'], ['key my-key-1 here', 'key <redacted> here'],
    ...['see https://example.com/a/b/c?x=1 and http://127.0.0.1:11434/v1/chat', 'POST /api/ai/settings', 'POST /v1/chat/completions', 'models/gemini-3/x and/or 12/31/2026', 'exit 3', 'signed in to plan ws-gemini-teams-premium-tier'].map((s) => [s, s]),
  ]) assert.equal(redact(text, ['my-key-1']), want);
  const began = Date.now(); for (const s of ['a'.repeat(3e5), '/a'.repeat(1e5), 'eyJ'.repeat(1e5), 'C:\\'.repeat(1e5), '@'.repeat(3e5), '"/'.repeat(1e5)]) redact(s); assert.ok(Date.now() - began < 5000); // whatever a server sends back
});
test('whatever a CLI says when it fails, none of it reaches the log or the phone', async (t) => {
  const J = jwt('{"sub":"somebody"}'), NASTY = `panic at /home/example-user/.auth for user@example.com access_token=eyJhbGciOi.x ${J} "refresh_token":"rt_abc123" quota?`, LEAK = /example-user|user@|eyJ|rt_abc123|panic|somebody|\/home\//;
  const use = (name) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', name, input: {} }] } }), settings = (text) => (sb) => { const dir = sb.at('.gemini/antigravity-cli'); mkdirSync(dir, { recursive: true }); writeFileSync(path.join(dir, 'settings.json'), text); };
  for (const [provider, conf, make] of [
    ['claude', { claudeAuth: { loggedIn: NASTY, authMethod: NASTY } }], ['claude', { claudeAuth: NASTY }], ['claude', { claudeAuth: { loggedIn: true, authMethod: J } }], ['claude', { lacks: '--safe-mode' }], ['claude', {}, (sb) => sb.uninstall('claude')], ['claude', { lines: [use(NASTY)] }], ['claude', { lines: [], exit: 1, stderr: NASTY }], ['claude', { lines: [{ type: 'result', is_error: true, subtype: NASTY, result: NASTY }], exit: 1 }],
    ['codex', { codexAuth: NASTY }], ['codex', {}, (sb) => writeFileSync(sb.at('codex/auth.json'), NASTY)], ['codex', {}, (sb) => rmSync(sb.at('codex/auth.json'))], ...(WINDOWS ? [] : [['codex', {}, (sb) => chmodSync(sb.at('codex/auth.json'), 0o644)]]), ['codex', { lines: [{ type: 'item.started', item: { type: NASTY } }] }], ['codex', { lines: [{ type: 'turn.failed', error: { message: NASTY } }], stderr: NASTY, exit: 2 }],
    ['agy', { tier: NASTY }], ['agy', { tier: J }], ['agy', { usage: NASTY }], ['agy', { failNew: NASTY }], ['agy', {}, settings(NASTY)], ['agy', {}, settings(JSON.stringify({ modelProvider: NASTY }))], ['agy', { answers: [NASTY], stop: NASTY }], ['agy', { failPrompt: NASTY }],
  ]) {
    const log = [], sb = sandbox(t, conf); make?.(sb); const name = JSON.stringify([provider, Object.keys(conf)]), a = await serve(t, { sb, settings: { TEXT_PROVIDER: provider, IMAGE_PROVIDER: 'agy' }, log: (l) => log.push(l) }), s = await a.addSet(), said = [(await a.call('GET', URL_)).text, (await analyze(a, s)).text];
    // The checks above stop most of these. Asked directly, the job makes the same checks again and fails too.
    const e = await a.ai.askJson({ route: { mode: 'subscription', provider, base_url: '', model: { claude: 'sonnet', codex: 'gpt-6-astra', agy: 'Gemini Neon (Medium)' }[provider], effort: provider === 'agy' ? '' : 'low' }, prompt: 'x', images: [], schema: { schema: {} } }).then(() => null, (x) => x); assert.ok(e?.detail, name); said.push(e.message, e.detail);
    if (provider === 'agy') { const c = await a.addCut(s); await a.settle(); said.push(JSON.stringify(c)); } await a.settle(); said.push((await a.call('GET', '/api/state')).text); assert.ok(log.length > 0, name); for (const x of [...said, ...log]) { assert.doesNotMatch(x, LEAK, name); assert.ok(!x.includes(sb.home), name); }
  }
});
test('the log says which plan or which switch it was, and only the code for the rest', async (t) => {
  for (const [provider, conf, want] of [['agy', { tier: 'api-key-tier' }, 'agy cannot be used: tier (signed in to plan api-key-tier)'], ['agy', { tier: 'a b/c' }, 'agy cannot be used: tier (signed in to plan ?)'], ['agy', { tier: null }, 'agy cannot be used: tier (signed in without a plan)'], ['claude', { lacks: '--safe-mode' }, 'claude cannot be used: flags (--help: exit 0, missing --safe-mode)'], ['claude', { claudeAuth: 'x' }, 'claude cannot be used: auth'], ['agy', { usage: 'broken' }, 'agy cannot be used: quota_unknown']]) { const log = [], a = await serve(t, { sb: sandbox(t, conf), settings: G, log: (l) => log.push(l) }); await get(a); assert.ok(log.includes(want), `${want}: ${log}`); }
});
test('at the start only the CLIs that are on are looked at', async (t) => {
  const sb = sandbox(t), a = await serve(t, { sb, settings: { TEXT_PROVIDER: 'codex' } }); await a.ai.warm(); assert.deepEqual([sb.cli().map((r) => r.args.join(' ')), sb.starts().length, (await a.state()).ai.text.checking], [['login status'], 0, false]);
  const b = await serve(t, { sb: sandbox(t), settings: G }); await b.ai.warm(); assert.deepEqual([b.sb.cli(), b.sb.starts(), b.sb.helps()], [[], [], []]);
});
test('a CLI that is not there, not signed in, on a key or unclear is not connected, cannot be turned on, and is not run by a list of names', async (t) => {
  const settings = (sb, text) => { const dir = sb.at('.gemini/antigravity-cli'); mkdirSync(dir, { recursive: true }); writeFileSync(path.join(dir, 'settings.json'), text); }, put = (sb, text) => writeFileSync(sb.at('codex/auth.json'), text);
  for (const [provider, what, conf, make, words] of [
    ['claude', 'missing', {}, (sb) => sb.uninstall('claude'), /Not installed/], ['codex', 'missing', {}, (sb) => sb.uninstall('codex'), /Not installed/], ['agy', 'missing', {}, (sb) => sb.uninstall('agy'), /Not installed/],
    ['claude', 'signed out', { claudeAuth: { loggedIn: false } }, null, /Not signed in/], ['claude', 'on a key', { claudeAuth: { loggedIn: true, authMethod: 'api_key', subscriptionType: 'max' } }, null, /Not signed in/], ['claude', 'no JSON', { claudeAuth: 'oops' }, null, /Not signed in/], ['claude', 'an old version', { lacks: '--safe-mode' }, null, /Update it/],
    ['codex', 'signed out', { codexAuth: 'Not logged in' }, null, /Not signed in/], ['codex', 'no JWT', {}, (sb) => put(sb, codexAuth({ tokens: { access_token: 'x.y.z' } })), /Not signed in/], ['codex', 'a header that is no object', {}, (sb) => put(sb, codexAuth({ tokens: { access_token: jwt('{"exp":9999999999}', '[]') } })), /Not signed in/], ['codex', 'about to run out', {}, (sb) => put(sb, codexAuth({}, 0.01)), /Not signed in/], ...(WINDOWS ? [] : [['codex', 'open to others', {}, (sb) => chmodSync(sb.at('codex/auth.json'), 0o644), /Not signed in/]]),
    ['agy', 'a plan it does not know', { tier: 'api-key-tier' }, null, /not to a plan/], ['agy', 'no plan', { tier: null }, null, /not to a plan/], ['agy', 'no limits to read', { usage: 'broken' }, null, /what is left/], ['agy', 'on a key', {}, (sb) => settings(sb, '{"modelProvider":"gemini"}'), /Not signed in/], ['agy', 'only models of others', { models: OTHER_MODELS }, null, /no model/], ['agy', 'an old version', { lacks: '--include-default-customizations' }, null, /Update it/],
  ]) {
    const log = [], sb = sandbox(t, conf); make?.(sb); const a = await serve(t, { sb, settings: G, log: (l) => log.push(l) }), c = link(await get(a), 'text', provider), name = `${provider}: ${what}`; assert.deepEqual([c.connected, c.enabled], [false, false], name); assert.match(c.message, words, name); assert.ok(log.length > 0, name); assert.ok(!c.message.includes('/'), name);
    const r = await save(a, { text_subscriptions: { [provider]: true } }); assert.deepEqual([r.status, r.body.code, a.db.allSettings()], [400, 'ai_choice', {}], name); assert.equal(sb.prompts().length, 0);
    // Also when .env turned it on: it can be neither picked nor run.
    const b = await serve(t, { sb, settings: { TEXT_PROVIDER: provider } }), s = await b.addSet(), x = await analyze(b, s); assert.equal(x.status, 400, name); const { text } = (await b.state()).ai; assert.deepEqual([text.state, text.sources, b.db.get('SELECT count(*) n FROM jobs').n], ['unavailable', [], 0], name); assert.equal(sb.prompts().length, 0);
  }
});
test('agy offers what it lists itself: all of its Gemini models, and none that are not', async (t) => {
  const sb = sandbox(t, FULL), a = await serve(t, { sb, settings: { TEXT_PROVIDER: 'agy', IMAGE_PROVIDER: 'agy' } }); assert.equal((await a.state()).ai.text.checking, true); const { ai } = await get(a); assert.equal(NAMES.length, 15);
  for (const [layer, first] of [[ai.text, ['Gemini Neon (Medium)']], [ai.image, ['Gemini Helium (Low)']]]) { const { models } = of(layer, 'agy'); assert.deepEqual([layer.checking, models.map((m) => m.id).sort(), models.slice(0, first.length).map((m) => m.id).sort()], [false, [...NAMES].sort(), first]); assert.deepEqual(models[0].efforts, []); assert.equal(models[0].source, 'live'); }
  const s = await a.addSet(); for (const m of ['Gemini Hydrogen (XHigh)', 'Gemini Carbon (Low)']) { await analyze(a, s, { text_model: m }); await a.addCut(s, { image_model: m }); await a.settle(); assert.deepEqual([lastRoute(a).model, (await a.state()).renders[0].status], [m, 'done']); } for (const m of ['Gemini Nothing', ...OTHER_MODELS.map((x) => x.name)]) assert.equal((await analyze(a, s, { text_model: m })).status, 400, m);
});

test('a switch wins over .env in both directions, also after a restart, and pictures and text do not follow each other', async (t) => {
  const dataDir = tempDir(t), sb = sandbox(t), at = (settings) => serve(t, { dataDir, sb, settings }), sees = async (settings) => { const s = await get(await at(settings)); return [enabled(s), link(s, 'image', 'agy').enabled]; };
  assert.deepEqual(await sees({}), [OFF, false]); for (const TEXT_PROVIDER of ['agy', 'claude', 'codex']) assert.deepEqual(await sees({ TEXT_PROVIDER }), [{ ...OFF, [TEXT_PROVIDER]: true }, false]); // nobody touched a switch: .env decides
  assert.deepEqual([await sees({ IMAGE_PROVIDER: 'agy' }), await sees({ AGY_IMAGE_ENABLED: '1' }), await sees({ AI_SUB_PROVIDERS: 'claude,codex' })], [[OFF, true], [OFF, true], [{ ...OFF, claude: true, codex: true }, false]]);
  const a = await at({ TEXT_PROVIDER: 'claude', IMAGE_PROVIDER: 'agy' }), r = await save(a, { text_subscriptions: { claude: false, codex: true }, image_subscriptions: { agy: false } }); assert.equal(r.status, 200); assert.deepEqual(Object.entries(a.db.allSettings()).filter(([k]) => k.includes('_sub_')), [['ai_image_sub_enabled:agy', '0'], ['ai_text_sub_enabled:claude', '0'], ['ai_text_sub_enabled:codex', '1']]);
  for (const settings of [{ TEXT_PROVIDER: 'claude', IMAGE_PROVIDER: 'agy' }, {}, { ...G, AGY_IMAGE_ENABLED: '1', TEXT_SUB_PROVIDERS: 'claude' }]) assert.deepEqual(await sees(settings), [{ ...OFF, codex: true }, false], JSON.stringify(settings));
  await save(await at({}), { image_subscriptions: { agy: true } }); assert.deepEqual(await sees({}), [{ ...OFF, codex: true }, true]); assert.deepEqual(await sees({ TEXT_PROVIDER: 'agy' }), [{ agy: true, claude: false, codex: true }, true]);
});
test('a switch works at once: on makes it the pick when there is none, off takes it away and nothing else steps in', async (t) => {
  const sb = sandbox(t), a = await serve(t, { sb, settings: {} }), s = await a.addSet(); assert.equal((await analyze(a, s)).status, 503); let r = await save(a, { text_subscriptions: { codex: true } }); assert.deepEqual(r.body.ai.text.current, { mode: 'subscription', provider: 'codex', model: 'gpt-6-astra', effort: 'medium' });
  assert.equal((await analyze(a, s)).status, 202); await a.settle(); assert.equal(lastRoute(a).provider, 'codex'); r = await save(a, { text_subscriptions: { claude: true } }); assert.deepEqual([r.body.ai.text.current.provider, r.body.ai.text.sources.map((x) => x.provider)], ['codex', ['claude', 'codex']]); // the pick stays
  r = await save(a, { text_subscriptions: { codex: false } }); assert.deepEqual([r.body.ai.text.current.provider, r.body.ai.text.sources.map((x) => x.provider)], ['codex', ['claude']]); const runs = sb.cli().length;
  for (const b of [{}, { text_provider: 'codex' }]) { const x = await analyze(a, s, b); assert.deepEqual([x.status, x.body.code], [400, 'ai_choice']); } assert.equal((await save(a, { text: { provider: 'codex' } })).status, 400); assert.equal(sb.cli().length, runs);
  await save(a, { text: { provider: 'claude', model: 'opus', effort: 'xhigh' } }); assert.equal((await analyze(a, s)).status, 400); assert.equal((await analyze(a, s, { text_provider: 'claude' })).status, 202); await a.settle(); // even now the analysis that ran on codex is not carried on by claude, unless it is asked for
  assert.deepEqual([lastRoute(a).provider, lastRoute(a).model, lastRoute(a).effort], ['claude', 'opus', 'xhigh']);
});
test('a subscription .env started with, turned off and later taken out of .env, never hands over to the key next to it', async (t) => {
  const BOTH = { ...G, TEXT_PROVIDER: 'claude', TEXT_API_PROVIDERS: 'gemini', IMAGE_PROVIDER: 'agy', AGY_IMAGE_ENABLED: '1' };
  for (const [kind, provider, env, left] of [['text', 'claude', BOTH, G], ['text', 'claude', { ...G, TEXT_PROVIDER: 'claude' }, G], ['text', 'codex', { ...G, TEXT_SUB_PROVIDER: 'codex', TEXT_MODE: 'subscription' }, G], ['image', 'agy', BOTH, G], ['image', 'agy', { ...G, IMAGE_PROVIDER: 'agy' }, G]]) for (const broken of [false, true]) {
    const dataDir = tempDir(t), sb = sandbox(t), name = `${kind} ${provider} ${broken}`, first = await serve(t, { dataDir, sb, settings: env }), s = await first.addSet(); assert.equal((await first.state()).ai[kind].current.provider, provider, name);
    if (broken) first.db.setSetting(`ai_${kind}_default`, 'oops'); // a row that cannot be read protects nobody
    assert.equal((await save(first, { [`${kind}_subscriptions`]: { [provider]: false } })).status, 200);
    const a = await serve(t, { dataDir, sb, settings: left }), { ai } = await a.state(); assert.deepEqual([ai[kind].current.provider, ai[kind].sources.map((x) => x.provider)], [provider, ['gemini']], name); assert.throws(() => a.ai.pick(kind), { status: 400, code: 'ai_choice' }, name);
    const r = kind === 'text' ? await analyze(a, s) : await a.call('POST', '/api/renders', { photo_set_id: s.id, mode: 'preset', style_key: 'ivy-league' }); await a.settle(); assert.deepEqual([r.status, r.body.code, a.fake.calls.length, a.db.get('SELECT count(*) n FROM jobs').n, a.db.get('SELECT count(*) n FROM spend_events').n], [400, 'ai_choice', 0, 0, 0], name);
    assert.equal((await save(a, { [kind]: { provider: 'gemini' } })).status, 200); a.ai.pick(kind); // the key, once somebody picks it
  }
  // Only the one in use is written down, and a pick somebody made stays theirs.
  const a = await serve(t, { sb: sandbox(t), settings: { ...G, TEXT_API_PROVIDERS: 'gemini', TEXT_SUB_PROVIDERS: 'claude,codex' } }); await save(a, { text_subscriptions: { claude: false } }); assert.equal(a.db.getSetting('ai_text_default'), null); const own = { mode: 'subscription', provider: 'codex', model: 'gpt-5.6-luna', effort: 'max' }; await save(a, { text: own }); await save(a, { text_subscriptions: { codex: false } }); assert.deepEqual(JSON.parse(a.db.getSetting('ai_text_default')), own);
  await save(a, { text_subscriptions: { codex: true } }); await save(a, { text_subscriptions: { codex: false }, text: { provider: 'gemini' } }); assert.equal(JSON.parse(a.db.getSetting('ai_text_default')).provider, 'gemini');
});
/** Asks for one job of a kind and says how that went: [status, code, calls to an API, jobs]. */
async function askOne(a, kind, s) {
  const r = kind === 'text' ? await analyze(a, s) : await a.call('POST', '/api/renders', { photo_set_id: s.id, mode: 'preset', style_key: 'ivy-league' }); await a.settle();
  return [r.status, r.body.code, a.fake.calls.length, a.db.get('SELECT count(*) n FROM jobs').n];
}
test('a subscription .env started with and that is taken out of .env, with Settings never opened, does not hand over to the key next to it', async (t) => {
  for (const [kind, provider, env] of [['text', 'claude', { TEXT_PROVIDER: 'claude' }], ['text', 'codex', { TEXT_SUB_PROVIDER: 'codex', TEXT_MODE: 'subscription' }], ['text', 'agy', { AI_SUB_PROVIDERS: 'agy', AI_MODE: 'subscription' }], ['image', 'agy', { IMAGE_PROVIDER: 'agy', AGY_IMAGE_ENABLED: '1' }], ['image', 'agy', { IMAGE_PROVIDER: 'agy' }]]) for (const broken of [null, 'oops', '[]']) {
    const dataDir = tempDir(t), sb = sandbox(t), at = (settings) => serve(t, { dataDir, sb, settings: { ...G, ...settings } }), key = `ai_${kind}_default`, name = `${kind} ${provider} ${broken}`;
    if (broken) (await at({})).db.setSetting(key, broken);
    const first = await at(env), s = await first.addSet(); assert.equal((await first.state()).ai[kind].current.provider, provider, name); assert.deepEqual(Object.keys(first.db.allSettings()), [key], name); // nobody touched anything
    for (let i = 0; i < 2; i++) { const a = await at({}), { ai } = await a.state(); assert.deepEqual([ai[kind].current.provider, 'env' in ai[kind].current], [provider, false], name); assert.throws(() => a.ai.pick(kind), { code: 'ai_choice' }, name); assert.deepEqual(await askOne(a, kind, s), [400, 'ai_choice', 0, 0], name); } // and again after one more restart
    const a = await at({}); assert.equal((await save(a, { [kind]: { provider: 'gemini' } })).status, 200); assert.deepEqual(await askOne(a, kind, s), [202, undefined, 1, 1], name); assert.equal((await (await at(env)).state()).ai[kind].current.provider, 'gemini', name); // picked by somebody: that one stays, whatever .env says
  }
  const a = await serve(t, { settings: { ...G, TEXT_SUB_PROVIDER: 'claude', AGY_IMAGE_ENABLED: '1' }, sb: sandbox(t) }); assert.deepEqual(a.db.allSettings(), {}); // .env starts with the key: nothing to protect
});
test('what .env started with keeps following .env from one subscription, model or effort to another', async (t) => {
  const dataDir = tempDir(t), sb = sandbox(t), current = async (settings) => { const { provider, model, effort } = (await (await serve(t, { dataDir, sb, settings: { ...G, ...settings } })).state()).ai.text.current; return [provider, model, effort].join('|'); };
  assert.equal(await current({ TEXT_PROVIDER: 'claude' }), 'claude|sonnet|high'); assert.equal(await current({ TEXT_PROVIDER: 'claude', TEXT_MODEL: 'opus', TEXT_EFFORT: 'max' }), 'claude|opus|max'); assert.equal(await current({ TEXT_PROVIDER: 'codex' }), 'codex|gpt-6-astra|medium'); assert.equal(await current({}), 'codex|gpt-6-astra|medium');
});
test('TEXT_MODE or IMAGE_MODE=subscription: the one turned on in Settings is used, and with none on nothing is', async (t) => {
  for (const [kind, provider, mode, named] of [['text', 'claude', 'TEXT_MODE', { TEXT_SUB_PROVIDER: 'claude' }], ['text', 'codex', 'AI_MODE', { AI_SUB_PROVIDERS: 'codex' }], ['image', 'agy', 'IMAGE_MODE', { AGY_IMAGE_ENABLED: '1' }]]) for (const keys of [{}, G, { ...G, OPENAI_API_KEY: 'o-key' }]) {
    const ask = { [mode]: 'subscription' }, name = JSON.stringify([kind, mode, Object.keys(keys)]);
    if (Object.keys(keys).length < 2) { // named in .env and turned on in Settings, then only the switch is left
      const dataDir = tempDir(t), sb = sandbox(t), at = (settings) => serve(t, { dataDir, sb, settings: { ...keys, ...settings } }), first = await at({ ...ask, ...named }), s = await first.addSet(); assert.equal((await save(first, { [`${kind}_subscriptions`]: { [provider]: true } })).status, 200);
      const a = await at(ask), { ai } = await a.state(); assert.deepEqual([ai[kind].state, ai[kind].error, ai[kind].current.provider], ['ready', null, provider], name); assert.deepEqual(await askOne(a, kind, s), [202, undefined, 0, 1], name); assert.equal(lastRoute(a).provider, provider, name);
      await save(a, { [`${kind}_subscriptions`]: { [provider]: false } }); assert.equal((await askOne(await at(ask), kind, s))[2], 0, name);
    }
    // Never named anywhere: nothing works, also not a key, until one is turned on.
    const dataDir = tempDir(t), sb = sandbox(t), at = (settings) => serve(t, { dataDir, sb, settings: { ...keys, ...settings } }), a = await at(ask), s = await a.addSet(), { ai } = await a.state(); assert.ok(['disabled', 'unavailable'].includes(ai[kind].state), name); assert.equal(ai[kind].current, null); assert.match(ai[kind].error, /no subscription CLI is turned on/); assert.deepEqual(await askOne(a, kind, s), [503, 'not_configured', 0, 0], name);
    const p = phone({ fetch: a.send }); await until(() => p.run('loaded && !asking')); assert.deepEqual([p.find('#setup').hidden, p.run(`works('${kind}')`)], [false, false], name); assert.match(p.find('#setupWhy').textContent, /set up yet|no subscription CLI/);
    const on = await save(a, { [`${kind}_subscriptions`]: { [provider]: true } }); assert.deepEqual([on.status, on.body.ai[kind].state, on.body.ai[kind].current.provider], [200, 'ready', provider], name); assert.deepEqual(await askOne(a, kind, s), [202, undefined, 0, 1], name);
    if (Object.keys(keys).length < 2) assert.equal((await (await at({})).state()).ai[kind].current.provider, provider, name); // and without the mode it is still that one
    // Only the switch is there, as from an older database.
    const old = await serve(t, { sb, settings: { ...keys, ...ask }, dataDir: tempDir(t) }); old.db.setSetting(`ai_${kind}_sub_enabled:${provider}`, '1'); assert.deepEqual([(await old.state()).ai[kind].state, (await old.state()).ai[kind].current.provider], ['ready', provider], name);
  }
});
test('general models and efforts in .env reach the CLI that is turned on in Settings, and leave the others whole', async (t) => {
  for (const x of ['TEXT', 'AI']) {
    const sb = sandbox(t), a = await serve(t, { sb, settings: { [`${x}_MODEL`]: 'opus', [`${x}_MODELS`]: 'custom-claude', [`${x}_EFFORT`]: 'max' } }), s = await a.addSet(), seen = await get(a); assert.deepEqual(seen.connections.text.map((c) => [c.provider, c.connected, c.message]), [['agy', true, null], ['claude', true, null], ['codex', true, null]]);
    const { body } = await save(a, { text_subscriptions: { claude: true } }), { text } = body.ai; assert.deepEqual(text.current, { mode: 'subscription', provider: 'claude', model: 'opus', effort: 'max' }); assert.deepEqual(of(text, 'claude').models.map((m) => m.id), ['opus', 'custom-claude', 'sonnet', 'haiku']);
    await analyze(a, s); await a.settle(); await analyze(a, s, { text_provider: 'claude', text_model: 'custom-claude' }); await a.settle(); assert.deepEqual(sb.cli().filter((r) => r.args[0] === '-p').map((r) => r.args.slice(r.args.indexOf('--model'))), [['--model', 'opus', '--effort', 'max'], ['--model', 'custom-claude']]);
    for (const provider of ['codex', 'agy']) { assert.equal((await save(a, { text_subscriptions: { [provider]: true } })).status, 200); assert.equal((await analyze(a, s, { text_provider: provider })).status, 202); await a.settle(); assert.equal((await a.firstSet()).analysis_status, 'done', provider); } assert.equal(lastRoute(a).model, 'Gemini Neon (Medium)');
  }
});
test('a cut that failed is tried again on the same source, or turned away once that is off', async (t) => {
  const sb = sandbox(t, { ...FULL, remaining: 0 }), a = await serve(t, { sb, settings: { ...G, AGY_IMAGE_ENABLED: '1' } }), s = await a.addSet(), c = await a.addCut(s, { image_provider: 'agy', image_model: 'Gemini Hydrogen (High)' }); await a.settle(); assert.equal((await a.cut(c.id)).status, 'failed');
  sb.setConf(FULL); await save(a, { image_subscriptions: { agy: false } }); let r = await a.call('POST', `/api/renders/${c.id}/retry`, {}); assert.deepEqual([r.status, r.body.code, (await a.cut(c.id)).status, a.fake.calls.length], [400, 'ai_choice', 'failed', 0]);
  await save(a, { image_subscriptions: { agy: true } }); r = await a.call('POST', `/api/renders/${c.id}/retry`, {}); assert.equal(r.status, 202); await a.settle(); assert.deepEqual([(await a.cut(c.id)).status, a.fake.calls.length, lastRoute(a)], ['done', 0, { mode: 'subscription', provider: 'agy', base_url: '', model: 'Gemini Hydrogen (High)', effort: '' }]);
});
test('a job that is still waiting when its subscription is turned off is not sent', async (t) => {
  const sb = sandbox(t), a = await serve(t, { sb, settings: { TEXT_PROVIDER: 'claude' } }), s = await a.addSet(); await a.ai.settings(); const route = a.ai.pick('text'); await save(a, { text_subscriptions: { claude: false } }); const runs = sb.cli().length; a.db.addJob('analyze', s.id, { route }); a.queue.pump(); await a.settle(); assert.match((await a.firstSet()).analysis_error, /nothing was sent/); assert.equal(sb.cli().length, runs);
});
test('several providers at once, switched without a restart, each with its own models', async (t) => {
  const sb = sandbox(t), a = await serve(t, { sb, settings: { ...G, OPENAI_API_KEY: 'o-key', TEXT_API_PROVIDERS: 'gemini,openai', TEXT_SUB_PROVIDERS: 'claude,codex' } }), s = await a.addSet(), ran = [];
  for (const [provider, model, effort] of [['claude', 'sonnet', 'low'], ['codex', 'gpt-5.6-luna', 'max'], ['gemini', 'gemini-3.5-flash-lite', 'minimal'], ['codex', 'gpt-6-astra', 'ultra']]) { const r = await save(a, { text: { provider, model, effort } }); assert.equal(r.status, 200, r.text); assert.deepEqual(r.body.ai.text.current, { mode: provider === 'gemini' ? 'api' : 'subscription', provider, model, effort }); await analyze(a, s, { text_provider: provider }); await a.settle(); const x = lastRoute(a); ran.push([x.provider, x.model, x.effort]); assert.equal((await a.firstSet()).analysis_status, 'done'); }
  assert.deepEqual(ran, [['claude', 'sonnet', 'low'], ['codex', 'gpt-5.6-luna', 'max'], ['gemini', 'gemini-3.5-flash-lite', 'minimal'], ['codex', 'gpt-6-astra', 'ultra']]); assert.deepEqual((await a.state()).ai.text.sources.map((x) => x.provider), ['gemini', 'openai', 'claude', 'codex']);
  assert.equal((await analyze(a, s, { text_mode: 'subscription' })).status, 202); await a.settle(); assert.equal(lastRoute(a).provider, 'codex'); await save(a, { text: { provider: 'gemini' } }); assert.equal((await analyze(a, s, { text_mode: 'subscription' })).status, 400); // two are on and neither is in use: not guessed
});
test('pictures: the pick is Standard, Pro or a model beside them, and is what a bare request gets', async (t) => {
  const a = await serve(t, { settings: { ...G, IMAGE_MODELS: 'extra-image' } }), s = await a.addSet(), current = async (image) => { const r = await save(a, { image: { provider: 'gemini', ...image } }); assert.equal(r.status, 200, r.text); return r.body.ai.image.current; }, draws = async (b = {}) => { const c = await a.addCut(s, b); await a.settle(); return [a.fake.calls.at(-1).model, (await a.cut(c.id)).options.quality]; };
  assert.deepEqual(await current({ model: MODELS.pro }), { mode: 'api', provider: 'gemini', model: '', quality: 'pro' }); assert.deepEqual(await draws(), [MODELS.pro, 'pro']); assert.deepEqual(await draws({ options: { quality: 'standard' } }), [MODELS.standard, 'standard']);
  assert.deepEqual(await current({ model: 'extra-image' }), { mode: 'api', provider: 'gemini', model: 'extra-image', quality: 'pro' }); assert.equal((await draws())[0], 'extra-image'); assert.deepEqual(await current({ model: '', quality: 'standard' }), { mode: 'api', provider: 'gemini', model: '', quality: 'standard' }); assert.deepEqual(await draws(), [MODELS.standard, 'standard']);
  for (const image of [{ provider: 'gemini', model: MODELS.text }, { provider: 'gemini', quality: 'best' }, { provider: 'openai' }, { provider: 'agy' }, { provider: 'claude' }]) assert.equal((await save(a, { image })).status, 400, JSON.stringify(image));
});
test('settings that make no sense are refused as a whole', async (t) => {
  const sb = sandbox(t), a = await serve(t, { sb, settings: { ...G, TEXT_SUB_PROVIDER: 'claude' } }); await get(a);
  for (const b of [{ text_subscriptions: { gemini: true } }, { text_subscriptions: { claude: '1' } }, { text_subscriptions: { constructor: true } }, { text_subscriptions: [] }, { text_subscriptions: null }, { image_subscriptions: { claude: true } }, { image_subscriptions: { codex: false } },
    { text: null }, { text: {} }, { text: { provider: 'nope' } }, { text: { provider: 'claude', model: 'gemini-3.8-flash' } }, { text: { provider: 'claude', model: 'opus', effort: 'ultra' } }, { text: { provider: 'claude', model: 'haiku', effort: 'low' } }, { text: { mode: 'api', provider: 'claude' } },
    { text_subscriptions: { claude: false }, text: { provider: 'claude' } }, { text_subscriptions: { codex: true }, image: { provider: 'nope' } }]) { const r = await save(a, b); assert.equal(r.status, 400, JSON.stringify(b)); assert.deepEqual(a.db.allSettings(), {}, JSON.stringify(b)); }
  const odd = await a.send(URL_, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '[]' }); assert.equal(odd.status, 400); a.db.setSetting('ai_text_default', 'oops'); assert.equal((await a.state()).ai.text.current.provider, 'gemini'); // a broken row is as good as none
});
test('changes made at the same moment all count', async (t) => {
  const sb = sandbox(t), a = await serve(t, { sb, settings: G }), all = await Promise.all([save(a, { text_subscriptions: { claude: true } }), save(a, { text_subscriptions: { codex: true } }), save(a, { text_subscriptions: { agy: true } }), save(a, { image_subscriptions: { agy: true } }), save(a, { image: { provider: 'gemini', quality: 'pro' } }), save(a, { text: { provider: 'gemini', model: 'gemini-3.8-flash', effort: 'low' } })]);
  assert.deepEqual(all.map((r) => r.status), Array(6).fill(200)); const s = await get(a); assert.deepEqual([enabled(s), link(s, 'image', 'agy').enabled, s.ai.text.current, s.ai.image.current.quality], [{ agy: true, claude: true, codex: true }, true, { mode: 'api', provider: 'gemini', model: 'gemini-3.8-flash', effort: 'low' }, 'pro']);
  const levels = ['low', 'high', 'default', 'medium']; await Promise.all(levels.map((effort) => save(a, { text: { provider: 'gemini', model: 'gemini-3.8-flash', effort } }))); assert.ok(levels.includes((await a.state()).ai.text.current.effort));
});
test('requests from another site or for another name change and start nothing', async (t) => {
  const sb = sandbox(t), a = await serve(t, { sb, settings: G });
  for (const [method, url] of [['POST', URL_], ['POST', '/api/ai/connections/refresh']]) for (const headers of [{ Origin: 'https://evil.example' }, { 'Sec-Fetch-Site': 'cross-site' }]) assert.equal((await a.call(method, url, { text_subscriptions: { claude: true } }, headers)).status, 403);
  assert.deepEqual([sb.cli(), sb.starts(), a.db.allSettings()], [[], [], {}]); assert.equal((await a.call('POST', '/api/ai/connections/refresh', undefined)).status, 200); assert.equal((await a.call('PUT', URL_, {})).status, 405);
});

// ---- the phone ----
const idle = (p) => until(() => p.run('loaded && !asking && !unsaved && !ui.looking && !ui.sending.size'));
test('phone: Settings shows what is connected, turns it on, and the menus on the page follow', async (t) => {
  const sb = sandbox(t, { ...FULL, codexAuth: 'Not logged in' }), a = await serve(t, { sb, settings: G }); await a.addSet({ side: SIDE }); const p = phone({ fetch: a.send }); await idle(p); const isOn = (x) => p.find(`#sub-${x}`).attrs['aria-checked'] === 'true';
  const going = p.run('actions.settings()'); assert.deepEqual([p.find('#settings').open, p.find('#tag-all').textContent, p.find('#tag-text-claude').textContent, p.find('#recheck').attrs['aria-busy'], p.find('#sub-text-claude').disabled], [true, 'Checking...', 'Checking...', 'true', true]); await going; await idle(p);
  assert.deepEqual(['text-agy', 'text-claude', 'text-codex', 'image-agy'].map((x) => row(p, x)), [['Off', false, 'Connected', ''], ['Off', false, 'Connected', ''], ['Off', true, 'Not connected', 'Not signed in to a subscription on the server.'], ['Off', false, 'Connected', '']]); assert.equal(p.find('#recheck').attrs['aria-busy'], 'false');
  assert.equal(p.find('#textProviderRow').hidden, true); await flip(p, 'text', 'agy'); assert.deepEqual([isOn('text-agy'), isOn('image-agy'), p.find('#textProviderRow').hidden, p.find('#settingsNote').textContent], [true, false, false, 'Saved.']);
  for (const at of ['', 's-']) assert.match(p.find(`#${at}textProvider`).innerHTML, /value="subscription:agy">Antigravity CLI<.*disabled>Claude CLI \(off\)<.*disabled>Codex CLI \(not connected\)<.*value="api:gemini">Gemini API</); await p.fire('change', { value: 'subscription:agy', dataset: { kind: 'text', choose: 'provider' } }); await idle(p);
  for (const at of ['', 's-']) assert.deepEqual([p.find(`#${at}textModel`).innerHTML.match(/<option/g).length, p.find(`#${at}textModel`).value, p.find(`#${at}textEffortRow`).hidden], [15, 'Gemini Neon (Medium)', true]);
  await flip(p, 'text', 'agy'); assert.match(p.find('#textHint').textContent, /turned off/); assert.equal(p.find('#textProvider').value, ''); assert.deepEqual([p.find('#tag-text').textContent, p.find('#tag-all').textContent, p.find('#problem-text').hidden], ['Pick a provider', 'Pick a provider', false]); sb.setConf({ claudeAuth: { loggedIn: false } }); await p.run('actions.recheck()'); await idle(p); assert.equal(p.find('#sub-text-claude').disabled, true);
  await flip(p, 'text', 'claude'); assert.match(p.find('#settingsNote').textContent, /Not signed in/); assert.match(p.find('#settingsNote').className, /problem/); assert.equal(isOn('text-claude'), false); // said where it can be seen
});

// ---- the AI provider card: every provider is always there, and says how it stands ----
const O = { OPENAI_API_KEY: 'o-key' }, A = { ANTHROPIC_API_KEY: 'a-key' }, L = { AI_BASE_URL: 'http://127.0.0.1:9/private/v1' };
/** What a switch row shows: [On or Off, cannot be tapped, pill, note]. */
const row = (p, x) => [p.find(`#on-${x}`).textContent, p.find(`#sub-${x}`).disabled, p.find(`#tag-${x}`).textContent, p.find(`#why-${x}`).textContent], flip = async (p, sub, provider) => { await p.run(`actions.sub(${JSON.stringify({ sub, provider })})`); await idle(p); };
/** A menu as { 'mode:provider': why it cannot be picked, or '' }. */
const menu = (p, id) => Object.fromEntries([...p.find(id).innerHTML.matchAll(/<option value="([^"]+)"( disabled)?>([^<]+)</g)].map(([, value, off, label]) => { const why = /\(([^)]+)\)$/.exec(label)?.[1] ?? ''; assert.equal(!!off, !!why, label); return [value, why]; }));
const opened = async (a) => { const p = phone({ fetch: a.send }); await idle(p); await p.run('actions.settings()'); await idle(p); return p; };
const statuses = (s, kind) => Object.fromEntries(s.api_providers[kind].map((x) => [x.provider, x.status])), NOT = 'not_set', YES = 'configured', LEFT = 'excluded', UNSET = { anthropic: NOT, openai: NOT, gemini: NOT, 'openai-compatible': NOT };
test('every API is listed with what .env makes of it, and never with what is in it', async (t) => {
  for (const [settings, text, image, words] of [
    [{}, UNSET, NOT], [G, { ...UNSET, gemini: YES }, YES], [{ ...A, ...O, TEXT_API_PROVIDERS: 'anthropic,openai' }, { ...UNSET, anthropic: YES, openai: YES }, NOT], [{ ...L, TEXT_MODEL: 'm' }, { ...UNSET, 'openai-compatible': YES }, NOT],
    [{ ...G, ...O, TEXT_PROVIDER: 'openai' }, { ...UNSET, openai: YES, gemini: LEFT }, YES, /left out by TEXT_PROVIDER\. Add gemini to TEXT_API_PROVIDERS/], [{ ...G, ...O, ...A, AI_API_PROVIDERS: 'openai' }, { ...UNSET, openai: YES, gemini: LEFT, anthropic: LEFT }, YES, /left out by AI_API_PROVIDERS\./], [{ ...G, ...L, AI_PROVIDER: 'claude' }, { ...UNSET, gemini: LEFT, 'openai-compatible': LEFT }, YES, /left out by AI_PROVIDER\./],
    [{ ...G, ...O, TEXT_MODE: 'subscription' }, { ...UNSET, gemini: LEFT, openai: LEFT }, YES, /left out by TEXT_MODE\./], [{ ...G, ...O }, { ...UNSET, gemini: LEFT, openai: LEFT }, YES, /not used until the problem there is fixed/], // two keys and nothing that says which
    [{ ...G, IMAGE_PROVIDER: 'agy' }, { ...UNSET, gemini: YES }, LEFT], [{ ...G, IMAGE_PROVIDER: 'agy', AGY_IMAGE_ENABLED: '1' }, { ...UNSET, gemini: YES }, YES], [{ ...G, IMAGE_MODELS: 'no-picture-model' }, { ...UNSET, gemini: YES }, LEFT],
  ]) {
    const name = JSON.stringify(settings), a = await serve(t, { sb: sandbox(t), settings }), r = await a.call('GET', URL_), s = r.body; assert.deepEqual([statuses(s, 'text'), statuses(s, 'image')], [text, { gemini: image }], name); for (const x of [KEY, 'o-key', 'a-key', '127.0.0.1:9', 'private']) assert.ok(!r.text.includes(x), name);
    for (const x of [...s.api_providers.text, ...s.api_providers.image]) { assert.deepEqual(Object.keys(x), ['provider', 'label', 'status', 'hint']); if (x.status === LEFT && words && s.api_providers.text.includes(x)) assert.match(x.hint, words, name); }
    // What cannot be picked is refused, whatever a request says, and nothing is kept.
    const before = a.db.allSettings(); for (const kind of ['text', 'image']) for (const x of s.ai[kind].options) { assert.equal(x.why === null, s.ai[kind].sources.some((y) => y.mode === x.mode && y.provider === x.provider), name); if (x.why !== null) { const no = await save(a, { [kind]: { mode: x.mode, provider: x.provider } }); assert.ok([400, 503].includes(no.status) && no.body.error, `${name} ${x.provider}`); } } assert.deepEqual(a.db.allSettings(), before, name);
  }
  const { api_providers: { text, image } } = await get(await serve(t, { sb: sandbox(t), settings: {} })); assert.deepEqual([...text, ...image].map((x) => [x.label, x.hint]), [['Anthropic API', 'Set ANTHROPIC_API_KEY in .env'], ['OpenAI API', 'Set OPENAI_API_KEY in .env'], ['Gemini API', 'Set GEMINI_API_KEY in .env'], ['OpenAI-compatible / local server', 'Set AI_BASE_URL and AI_MODEL in .env'], ['Gemini API', 'Set GEMINI_API_KEY in .env']]);
  assert.match((await get(await serve(t, { sb: sandbox(t), settings: { ...G, IMAGE_PROVIDER: 'agy' } }))).api_providers.image[0].hint, /left out by IMAGE_PROVIDER\. Set AGY_IMAGE_ENABLED=1/);
});
test('a request for a provider the kind of work cannot use, or that is off, out or gone, is refused and changes nothing', async (t) => {
  const sb = sandbox(t, { codexAuth: 'Not logged in' }), a = await serve(t, { sb, settings: { ...G, ...O, TEXT_PROVIDER: 'gemini', TEXT_SUB_PROVIDER: 'codex' } }), s = await a.addSet(); await get(a); const pick = { mode: 'api', provider: 'gemini' }, now = async () => { const { ai } = await a.state(); return [ai.text.current, ai.image.current].map(({ mode, provider }) => ({ mode, provider })); };
  for (const [provider, mode] of [['claude', 'subscription'], ['codex', 'subscription'], ['agy', 'subscription'], ['openai', 'api'], ['anthropic', 'api'], ['openai-compatible', 'api']]) for (const named of [{ provider }, { mode, provider }]) {
    for (const kind of ['text', 'image']) { const r = await save(a, { [kind]: named }); assert.deepEqual([r.status, r.body.code], [400, 'ai_choice'], `${kind} ${provider}`); } // off, not connected, excluded, not set, and for pictures also the wrong kind
    assert.equal((await analyze(a, s, { text_provider: provider })).status, 400, provider); assert.equal((await a.call('POST', '/api/renders', { photo_set_id: s.id, mode: 'preset', style_key: 'ivy-league', image_provider: provider })).status, 400, provider);
  }
  assert.deepEqual([await now(), a.db.allSettings(), a.db.get('SELECT count(*) n FROM jobs').n, a.fake.calls.length, sb.prompts().length], [[pick, pick], {}, 0, 0, 0]);
});
test('phone: the card lists every provider in both parts, with pills, switches and reasons', async (t) => {
  const sb = sandbox(t, { codexAuth: 'Not logged in' }), a = await serve(t, { sb, settings: { ...G, ...O, TEXT_PROVIDER: 'gemini' } }), p = await opened(a), tags = () => ['all', 'text', 'image'].map((x) => p.find(`#tag-${x}`).textContent);
  assert.deepEqual(menu(p, '#s-textProvider'), { 'subscription:agy': 'off', 'subscription:claude': 'off', 'subscription:codex': 'not connected', 'api:anthropic': 'not set in .env', 'api:openai': 'excluded by .env', 'api:gemini': '', 'api:openai-compatible': 'not set in .env' }); assert.deepEqual(menu(p, '#s-imageProvider'), { 'subscription:agy': 'off', 'api:gemini': '' }); assert.match(p.find('#s-imageProvider').innerHTML, /label="Subscription".*label="API key"/);
  const cells = (id) => [...p.find(id).innerHTML.matchAll(/<b>([^<]+)<\/b><span class="tag ?(\w*) ?">([^<]+)</g)].map(([, label, tone, pill]) => [label, pill, tone]); assert.deepEqual(cells('#apis-text'), [['Anthropic API', 'Not set', ''], ['OpenAI API', 'Excluded', ''], ['Gemini API', 'Configured', 'good'], ['OpenAI-compatible / local server', 'Not set', '']]); assert.deepEqual(cells('#apis-image'), [['Gemini API', 'Configured', 'good']]); assert.match(p.find('#apis-text').innerHTML, /Set <code>AI_BASE_URL<\/code> and <code>AI_MODEL<\/code> in <code>\.env<\/code>/);
  assert.deepEqual([tags(), p.find('#problem-text').hidden, p.find('#s-imageModelRow').hidden, p.find('#quality').hidden], [['Configured', 'Configured', 'Configured'], true, false, false]); await flip(p, 'image', 'agy'); assert.deepEqual([row(p, 'image-agy'), row(p, 'text-agy'), menu(p, '#s-imageProvider')['subscription:agy'], menu(p, '#s-textProvider')['subscription:agy']], [['On', false, 'Connected', ''], ['Off', false, 'Connected', ''], '', 'off']);
  await p.fire('change', { value: 'subscription:agy', dataset: { kind: 'image', choose: 'provider' } }); await idle(p); assert.deepEqual(['#s-imageModelRow', '#imageModelRow', '#quality'].map((x) => p.find(x).hidden), [true, true, true]); assert.match(p.find('#s-imageHint').textContent, /subscription signed in to Antigravity CLI/); assert.equal(p.find('#settingsNote').textContent, 'Saved.');
  await p.fire('change', { value: 'api:openai', dataset: { kind: 'text', choose: 'provider' } }); await idle(p); assert.equal(p.find('#s-textProvider').value, 'api:gemini'); // a greyed one cannot be picked around the menu either
  await flip(p, 'text', 'claude'); await p.fire('change', { value: 'subscription:claude', dataset: { kind: 'text', choose: 'provider' } }); await idle(p); sb.setConf({ claudeAuth: { loggedIn: false }, codexAuth: 'Not logged in' }); await p.run('actions.recheck()'); await idle(p);
  assert.deepEqual([row(p, 'text-claude'), menu(p, '#s-textProvider')['subscription:claude'], p.find('#tag-text-claude').className, tags()], [['On', false, 'Not connected', 'Not signed in to a subscription on the server.'], 'not connected', 'tag warn', ['Pick a provider', 'Pick a provider', 'Configured']]); assert.deepEqual(['#s-textModelRow', '#s-imageModelRow'].map((x) => p.find(x).hidden), [true, true]); assert.match(p.find('#problem-text').innerHTML, /Claude CLI: Not signed in/);
  await flip(p, 'text', 'claude'); assert.deepEqual([row(p, 'text-claude').slice(0, 2), p.find('#tag-text').textContent, (await a.state()).ai.text.current.provider], [['Off', true], 'Pick a provider', 'claude']); assert.equal((await analyze(a, await a.addSet())).status, 400); assert.equal(a.fake.calls.length, 0); // off works, stays paused, and the key next to it does not step in
});
test('phone: nothing set up is optional, and a mistake in .env says so while every row stays, and can be turned off', async (t) => {
  const none = await opened(await serve(t, { sb: sandbox(t), settings: {} })); assert.deepEqual(['all', 'text', 'image'].map((x) => none.find(`#tag-${x}`).textContent), Array(3).fill('Off (optional)')); assert.equal(Object.values(menu(none, '#s-textProvider')).filter(Boolean).length, 7); assert.equal(none.find('#s-textProvider').value, '');
  const a = await serve(t, { sb: sandbox(t), settings: { ...G, ...O } }); a.db.setSetting('ai_text_sub_enabled:claude', '1'); const p = await opened(a); assert.deepEqual(['all', 'text', 'image'].map((x) => p.find(`#tag-${x}`).textContent), ['Needs a fix', 'Needs a fix', 'Configured']); assert.match(p.find('#problem-text').innerHTML, /More than one AI provider.*<code>TEXT_PROVIDER<\/code>/);
  assert.deepEqual(menu(p, '#s-textProvider'), { 'subscription:agy': '.env needs a fix', 'subscription:claude': '.env needs a fix', 'subscription:codex': '.env needs a fix', 'api:anthropic': 'not set in .env', 'api:openai': '.env needs a fix', 'api:gemini': '.env needs a fix', 'api:openai-compatible': 'not set in .env' });
  assert.deepEqual([row(p, 'text-claude').slice(0, 3), row(p, 'text-codex').slice(0, 3), row(p, 'image-agy').slice(0, 3)], [['On', false, 'Not connected'], ['Off', true, 'Not connected'], ['Off', false, 'Connected']]); const on = await save(a, { text_subscriptions: { codex: true } }); assert.deepEqual([on.status, on.body.code], [503, 'not_configured']);
  await flip(p, 'text', 'claude'); assert.deepEqual([row(p, 'text-claude').slice(0, 2), a.db.getSetting('ai_text_sub_enabled:claude'), p.find('#settingsNote').textContent], [['Off', true], '0', 'Saved.']);
});
test('phone: a server that was not restarted yet says so where the API keys would be', async (t) => {
  const a = await serve(t, { sb: sandbox(t), settings: G }), p = phone({ fetch: async (u, o) => { const r = await a.send(u, o); if (!['/api/state', URL_].includes(u)) return r; const { api_providers: gone, ...b } = await r.json(); for (const kind of ['text', 'image']) delete b.ai[kind].options; return Response.json(b); } }); await idle(p); await p.run('actions.settings()'); await idle(p);
  for (const kind of ['text', 'image']) assert.match(p.find(`#apis-${kind}`).innerHTML, /Restart Hair Studio/); assert.deepEqual([menu(p, '#s-textProvider'), p.find('#s-textProvider').value, row(p, 'text-claude')], [{ 'api:gemini': '' }, 'api:gemini', ['Off', false, 'Connected', '']]);
});

// ---- models added by their ID: to an API for the text, and nowhere else ----
const ROW = (provider) => `ai_text_api_models:${provider}`, NEW = 'gemini-2.5-pro', addUse = (provider, id, more = {}) => ({ text_api_models: { [provider]: { add: id } }, text: { mode: 'api', provider, model: id, ...more } });
const change = (a, provider, c, more = {}) => save(a, { text_api_models: { [provider]: c }, ...more }), model = (s, provider, id) => of(s.ai.text, provider).models.find((m) => m.id === id), added = (s, provider) => of(s.ai.text, provider).models.filter((m) => m.source === 'settings').map((m) => m.id);
test('a model added in Settings is there after a restart, writes the analysis and the notes, and is not there for pictures', async (t) => {
  const dataDir = tempDir(t), first = await serve(t, { dataDir, settings: G }), image = JSON.stringify((await first.state()).ai.image), set = await first.addSet(); assert.equal((await analyze(first, set, { text_model: NEW })).status, 400);
  let r = await save(first, addUse('gemini', NEW)); assert.equal(r.status, 200, r.text); assert.deepEqual(r.body.ai.text.current, { mode: 'api', provider: 'gemini', model: NEW, effort: 'default' }); assert.deepEqual(model(r.body, 'gemini', NEW), { id: NEW, label: NEW, efforts: ['default'], defaultEffort: 'default', source: 'settings' });
  assert.deepEqual(first.db.allSettings(), { [ROW('gemini')]: JSON.stringify([NEW]), ai_text_default: JSON.stringify({ mode: 'api', provider: 'gemini', model: NEW, effort: 'default' }) });
  const a = await serve(t, { dataDir, settings: G }), c = await a.addCut(set); await a.settle(); assert.equal((await analyze(a, set)).status, 202); await a.settle(); assert.equal((await a.call('POST', `/api/renders/${c.id}/barber`, {})).status, 202); await a.settle();
  const s = await a.state(); assert.deepEqual([s.photo_sets[0].analysis_status, s.renders[0].barber_status, a.fake.calls.map((x) => [x.kind, x.model])], ['done', 'done', [['image', MODELS.standard], ['text', NEW], ['text', NEW]]]); assert.equal(new URL(a.fake.calls[1].url).pathname, `/v1beta/models/${NEW}:generateContent`);
  assert.equal(JSON.stringify(s.ai.image), image); for (const b of [{ image: { provider: 'gemini', model: NEW } }, { text_api_models: { image: { add: NEW } } }]) assert.equal((await save(a, b)).status, 400); assert.equal((await a.call('POST', '/api/renders', { photo_set_id: set.id, mode: 'preset', style_key: 'ivy-league', image_model: NEW })).status, 400);
  r = await save(a, { image_api_models: { gemini: { add: 'x-image' } } }); assert.equal(JSON.stringify(r.body.ai.image), image); // there is no such thing
});
test('levels of an added model: only what .env says it has, and the usual ones on your own server', async (t) => {
  const MIX = { ...G, ...O, ...A, ...L, AI_MODEL: 'm', TEXT_API_PROVIDERS: 'openai,gemini,anthropic,openai-compatible', TEXT_COMPATIBLE_MODEL: 'm', TEXT_OPENAI_MODEL: 'gpt-6-luna' }, ALL = { openai: 'x', gemini: 'x', anthropic: 'x', 'openai-compatible': 'x' };
  for (const [more, want] of [[{}, { openai: 'default', gemini: 'default', anthropic: 'default', 'openai-compatible': 'default low medium high xhigh' }], [{ TEXT_CUSTOM_EFFORTS: 'high,low', TEXT_GEMINI_CUSTOM_EFFORTS: 'minimal' }, { openai: 'default low high', gemini: 'default minimal', anthropic: 'default low high', 'openai-compatible': 'default low high' }]]) {
    const a = await serve(t, { settings: { ...MIX, ...more } }), r = await save(a, { text_api_models: Object.fromEntries(Object.keys(ALL).map((p) => [p, { add: 'new-one' }])) }); assert.equal(r.status, 200, r.text);
    assert.deepEqual(Object.fromEntries(Object.keys(ALL).map((p) => [p, model(r.body, p, 'new-one').efforts.join(' ')])), want); for (const p of Object.keys(ALL)) assert.equal(model(r.body, p, 'new-one').defaultEffort, 'default');
  }
});
test('fifty models is the most: one that is there already is fine, the next one is not, and the app and .env come first', async (t) => {
  const dataDir = tempDir(t), at = (TEXT_MODELS = '') => serve(t, { dataDir, settings: { ...G, TEXT_MODELS } }), a = await at('from-env'), own = of((await a.state()).ai.text, 'gemini').models.length; let r;
  for (let i = own; i < 50; i++) { r = await change(a, 'gemini', { add: `m-${i}` }); assert.equal(r.status, 200, r.text); } const row = a.db.getSetting(ROW('gemini')); assert.equal(of(r.body.ai.text, 'gemini').models.length, 50);
  for (const id of ['m-49', 'from-env', MODELS.text]) { r = await change(a, 'gemini', { add: id }); assert.equal(r.status, 200, id); assert.equal(a.db.getSetting(ROW('gemini')), row, id); } assert.deepEqual([model(r.body, 'gemini', 'from-env').source, model(r.body, 'gemini', MODELS.text).source], ['env', 'builtin']);
  r = await change(a, 'gemini', { add: 'one-more' }); assert.equal(r.status, 400); assert.match(r.body.error, /50 models/); assert.equal(a.db.getSetting(ROW('gemini')), row); assert.equal((await save(a, addUse('gemini', 'm-49'))).status, 200);
  const b = await at('from-env,m-10,late-1,late-2'), s = await get(b), { models } = of(s.ai.text, 'gemini'); assert.deepEqual([models.length, model(s, 'gemini', 'm-10').source, model(s, 'gemini', 'late-2').source, model(s, 'gemini', 'm-47')?.source, model(s, 'gemini', 'm-49'), s.ai.text.state], [50, 'env', 'env', 'settings', undefined, 'unavailable']); // what was pushed out is not run either
  assert.equal((await change(b, 'gemini', { remove: 'm-10' })).status, 400); assert.equal((await change(b, 'gemini', { remove: 'm-11', add: 'swapped' })).status, 400); assert.ok((await change(b, 'gemini', { remove: 'm-49' })).body.ai); assert.equal((await get(await at())).ai.text.sources[0].models.length, 49 - 1); // .env shorter again: all but from-env and the one removed
});
test('a change of models that makes no sense, or comes with a pick that does not work, saves nothing at all', async (t) => {
  const sb = sandbox(t), a = await serve(t, { sb, settings: { ...G, ...O, TEXT_API_PROVIDERS: 'gemini', TEXT_SUB_PROVIDER: 'claude', TEXT_MODELS: 'from-env' } }); await get(a); await change(a, 'gemini', { add: 'mine' }); const before = a.db.allSettings();
  const refused = async (b) => { const r = await save(a, b); assert.equal(r.status, 400, JSON.stringify(b)); assert.deepEqual(a.db.allSettings(), before, JSON.stringify(b)); return r; };
  for (const x of [null, [], 'x', 5, { gemini: null }, { gemini: [] }, { gemini: 'x' }, { gemini: {} }, { gemini: { add: 5 } }, { gemini: { add: null } }, { gemini: { add: ['x'] } }, { gemini: { remove: {} } }, { gemini: { add: 'x', more: 'y' } }, { gemini: { use: 'x' } }, { gemini: { add: 'x' }, openai: { add: 'x' } }]) await refused({ text_api_models: x });
  for (const p of ['agy', 'claude', 'codex', 'image', 'text', 'nope', 'constructor', 'openai', 'anthropic', 'openai-compatible']) for (const c of [{ add: 'x' }, { remove: 'mine' }]) await refused({ text_api_models: { [p]: c } }); // a CLI, no provider, left out by .env, and not set up
  assert.equal((await a.call('POST', URL_, JSON.parse('{"text_api_models":{"__proto__":{"add":"x"}}}'))).status, 400);
  for (const id of ['', ' ', 'a b', 'a/b', 'a:b', 'a\\b', 'a%2Fb', 'a%3Ab', '..', '.', '-x', 'x?key=y', 'x'.repeat(121), '<b>secret</b>']) { const r = await refused({ text_api_models: { gemini: { add: id } } }); if (id.length > 3) assert.ok(!r.text.includes(id), id); } // never repeated back
  for (const id of [MODELS.text, 'from-env', 'never-added', '']) await refused({ text_api_models: { gemini: { remove: id } } });
  for (const text of [{ provider: 'gemini', model: NEW, effort: 'high' }, { provider: 'gemini', model: 'other' }, { provider: 'openai', model: NEW }, { provider: 'claude', model: NEW }, { mode: 'subscription', provider: 'gemini', model: NEW }, {}, null]) await refused({ text_api_models: { gemini: { add: NEW } }, text });
  await refused({ ...addUse('gemini', NEW), image: { provider: 'nope' } }); await refused({ ...addUse('gemini', NEW), text_subscriptions: { codex: 'x' } }); await refused({ text_api_models: { gemini: { remove: 'mine' } }, text: { provider: 'gemini', model: 'mine' } }); await refused({ text_api_models: { gemini: { remove: 'mine', add: 'a b' } } });
  assert.equal(a.fake.calls.length, 0);
  for (const settings of [{ ...G, ...O }, { ...G, TEXT_EFFORT: 'nope' }, L]) { const b = await serve(t, { settings }); assert.equal((await change(b, 'gemini', { add: NEW })).status, 400); assert.deepEqual(b.db.allSettings(), {}); } // a mistake in .env
  a.db.setSetting(ROW('claude'), '["x"]'); assert.deepEqual(of((await a.state()).ai.text, 'claude').models.map((m) => m.id), ['sonnet', 'opus', 'haiku']);
});
test('a row of added models that cannot be read counts as none, and bad names in it are left out', async (t) => {
  const a = await serve(t, { settings: G }), plain = JSON.stringify((await a.state()).ai); for (const x of ['oops', '', 'null', '5', '{"a":1}', '"abc"', '[]', '[null,5,{},"a b","a/b","..",["x"]]']) { a.db.setSetting(ROW('gemini'), x); assert.equal(JSON.stringify((await a.state()).ai), plain, x); }
  a.db.setSetting(ROW('gemini'), JSON.stringify(['x', 'x', '../y', MODELS.text, 'z'])); assert.deepEqual(added(await get(a), 'gemini'), ['x', 'z']); a.db.setSetting(ROW('gemini'), 'oops'); assert.deepEqual(added((await change(a, 'gemini', { add: NEW })).body, 'gemini'), [NEW]);
});
test('an added model that is taken out while in use pauses the text: nothing else steps in, and a waiting job is not sent', async (t) => {
  const dataDir = tempDir(t), a = await serve(t, { dataDir, settings: G }), s = await a.addSet(), c = await a.addCut(s); await a.settle(); await save(a, addUse('gemini', NEW)); const pick = a.db.getSetting('ai_text_default'), route = a.ai.pick('text'), calls = a.fake.calls.length;
  let r = await change(a, 'gemini', { remove: NEW }); assert.equal(r.status, 200, r.text); assert.deepEqual([r.body.ai.text.state, r.body.ai.text.current.model, a.db.getSetting('ai_text_default'), added(r.body, 'gemini')], ['unavailable', NEW, pick, []]); assert.match(r.body.ai.text.error, /does not offer the model.*paused/);
  for (const b of [{}, { text_provider: 'gemini' }, { text_model: NEW }, { text_model: 'something-else' }]) for (const url of [`/api/photo-sets/${s.id}/analyze`, `/api/renders/${c.id}/barber`]) { const x = await a.call('POST', url, b); assert.deepEqual([x.status, x.body.code], [400, 'ai_choice'], url + JSON.stringify(b)); }
  a.db.addJob('analyze', s.id, { route }); a.queue.pump(); await a.settle(); assert.match((await a.firstSet()).analysis_error, /nothing was sent/); await assert.rejects(a.ai.askJson({ route, prompt: 'x', images: [], schema: {} }), { code: 'provider_changed' }); assert.equal(a.fake.calls.length, calls);
  assert.equal((await (await serve(t, { dataDir, settings: G })).state()).ai.text.state, 'unavailable'); assert.equal((await a.state()).ai.image.state, 'ready');
  r = await save(a, { text: { provider: 'gemini', model: MODELS.text } }); assert.equal(r.body.ai.text.state, 'ready'); assert.equal((await analyze(a, s, { text_provider: 'gemini' })).status, 202); await a.settle(); assert.equal(a.fake.calls.at(-1).model, MODELS.text);
  // One in, one out and another pick in a single step, and one that is not in use goes without a trace.
  await save(a, addUse('gemini', NEW)); r = await change(a, 'gemini', { remove: NEW, add: 'next-one' }, { text: { provider: 'gemini', model: 'next-one' } }); assert.deepEqual([r.status, r.body.ai.text.state, r.body.ai.text.current.model, added(r.body, 'gemini')], [200, 'ready', 'next-one', ['next-one']]);
  r = await change(a, 'gemini', { remove: 'next-one', add: 'next-one' }); assert.deepEqual([r.status, added(r.body, 'gemini')], [200, ['next-one']]); await change(a, 'gemini', { add: 'spare' }); r = await change(a, 'gemini', { remove: 'spare' }); assert.equal(r.body.ai.text.state, 'ready');
});
test('phone: a model is added and used by its ID, and taken out again, for an API only', async (t) => {
  const a = await serve(t, { sb: sandbox(t), settings: { ...G, ...L, TEXT_API_PROVIDERS: 'gemini,openai-compatible', TEXT_COMPATIBLE_MODEL: 'm', TEXT_SUB_PROVIDER: 'claude', AGY_IMAGE_ENABLED: '1' } }), p = await opened(a), el = (x) => p.find(`#${x}`), enter = async (id) => { el('addModelId').value = id; await el('addModel').on.submit({ preventDefault() {} }); await idle(p); };
  const look = () => [el('addModel').hidden, el('addModelId').disabled, el('addModelGo').disabled, el('removeModel').hidden], posts = () => a.db.getSetting(ROW('gemini')), provider = async (value, kind = 'text') => { await p.fire('change', { value, dataset: { kind, choose: 'provider' } }); await idle(p); };
  assert.deepEqual([...look(), el('addModelId').placeholder], [false, false, false, true, NEW]); await enter('   '); assert.equal(posts(), null); await enter('a/b'); assert.deepEqual([posts(), el('addModelId').value], [null, 'a/b']); assert.match(el('settingsNote').textContent, /not a model ID/); // what was typed stays, to be put right
  const both = [enter(` ${NEW} `), enter(` ${NEW} `)]; await Promise.all(both); await idle(p); assert.deepEqual([posts(), el('addModelId').value, el('s-textModel').value, el('textModel').value, look()[3], el('settingsNote').textContent], [JSON.stringify([NEW]), '', NEW, NEW, false, 'Saved.']); assert.ok(!el('s-imageModel').innerHTML.includes(NEW));
  await provider('subscription:claude'); assert.deepEqual(look(), [true, true, true, true]); await enter('opus-9'); assert.equal(a.db.getSetting(ROW('claude')), null); await provider('subscription:agy', 'image'); assert.deepEqual(look(), [true, true, true, true]);
  await provider('api:openai-compatible'); assert.deepEqual([...look(), el('addModelId').placeholder], [false, false, false, true, 'llama3.2-vision:11b']); await enter('maker/vision:1'); assert.equal(el('s-textModel').value, 'maker/vision:1'); assert.equal(el('s-textEffortRow').hidden, false);
  await p.run('actions["remove-model"]()'); await idle(p); assert.deepEqual([a.db.getSetting(ROW('openai-compatible')), p.run("works('text')"), p.run("pickOf('text').model"), look()], ['[]', false, 'maker/vision:1', [false, false, false, true]]); assert.match(el('s-textModel').innerHTML, /not offered any more/); assert.match(el('problem-text').textContent + el('problem-text').innerHTML, /paused/); assert.throws(() => p.run("choice('text')"), /paused/);
  await p.fire('change', { value: 'm', dataset: { kind: 'text', choose: 'model' } }); await idle(p); assert.equal(p.run("works('text')"), true); await p.run('actions["remove-model"]()'); assert.equal(posts(), JSON.stringify([NEW])); // one that was not added here stays
});
test('phone, coming from 1.1: taking a model out leaves what this browser had picked, paused', async (t) => {
  const a = await serve(t, { settings: G }); await change(a, 'gemini', { add: NEW }); const saved = { 'textMode': 'api', 'textModel:api:gemini': NEW }, p = phone({ fetch: a.send, saved }); await idle(p); assert.deepEqual([p.run("pickOf('text').model"), p.find('#removeModel').hidden], [NEW, false]);
  await p.run('actions["remove-model"]()'); await idle(p); assert.deepEqual([p.store.get('textMode'), p.store.get('textModel:api:gemini'), p.run("works('text')"), a.db.getSetting('ai_text_default')], ['api', NEW, false, null]);
});
test('phone: a model that was taken out is gone at once, also when the state cannot be read after that', async (t) => {
  const a = await serve(t, { settings: G }); let down = false, seen = [];
  const fetch = (url, o) => { if (down && url === '/api/state') { seen.push(p.run("works('text')")); return Promise.reject(new Error('down')); } return a.send(url, o); }, p = phone({ fetch });
  const use = async () => { down = false; await save(a, addUse('gemini', NEW)); await p.run('refresh()'); await idle(p); assert.deepEqual([p.run("works('text')"), p.find('#removeModel').hidden], [true, false]); down = true; seen = []; };
  const paused = () => { assert.deepEqual(seen, [false]); assert.equal(p.run('offline'), true); for (const at of ['', 's-']) assert.match(p.find(`#${at}textModel`).innerHTML, /not offered any more/); assert.deepEqual([p.find('#removeModel').hidden, p.find('#setup').hidden, p.find('#tag-text').textContent], [true, false, 'Pick a provider']); assert.throws(() => p.run("choice('text')"), /paused/); };
  await idle(p); await use(); await p.run('actions["remove-model"]()'); await idle(p); paused();
  await use(); await p.run('Promise.all([actions["remove-model"](), send({ text: { provider: "gemini", model: "nope" } })])'); await idle(p); paused(); // a newer change that is refused does not hide it
  await use(); await p.run(`Promise.all([actions["remove-model"](), choose('text', 'model', '${MODELS.text}')])`); await idle(p); assert.deepEqual([p.run("works('text')"), p.run("pickOf('text').model"), p.find('#textModel').innerHTML.includes(NEW)], [true, MODELS.text, false]); // and a newer pick stays
});
test('codex: the models and levels it lists itself are on offer, can be picked and are checked', async (t) => {
  const sb = sandbox(t), write = (...m) => writeFileSync(sb.at('codex/models_cache.json'), JSON.stringify({ models: m })), levels = (r) => Object.fromEntries(of(r.ai.text, 'codex').models.map((m) => [m.id, `${m.efforts}>${m.defaultEffort}`]));
  write(codexModel('new-one'), codexModel('gpt-6-astra', { supported_reasoning_levels: [{ effort: 'medium' }, { effort: 'high' }], default_reasoning_level: 'high' }), codexModel('hidden', { visibility: 'hide' }));
  const a = await serve(t, { sb, settings: { TEXT_PROVIDER: 'codex', TEXT_MODELS: 'my-own' } }), s = await a.addSet(), pick = (model, effort) => save(a, { text: { mode: 'subscription', provider: 'codex', model, effort } });
  assert.deepEqual(levels(await get(a)), { 'gpt-6-astra': 'default,medium,high>high', 'new-one': 'default,low,max>low', 'my-own': 'default>default' }); // gpt-5.6-luna is not in the list, and .env did not ask for it
  assert.deepEqual((await pick('new-one', 'max')).body.ai.text.current, { mode: 'subscription', provider: 'codex', model: 'new-one', effort: 'max' });
  for (const [model, effort] of [['new-one', 'ultra'], ['gpt-6-astra', 'low'], ['hidden', 'low'], ['gpt-5.6-luna', 'low']]) { const r = await pick(model, effort); assert.deepEqual([r.status, r.body.code], [400, 'ai_choice'], model); }
  assert.equal((await analyze(a, s)).status, 202); await a.settle(); assert.deepEqual([lastRoute(a).model, lastRoute(a).effort, (await a.firstSet()).analysis_status], ['new-one', 'max', 'done']);
  const b = await serve(t, { sb, settings: { TEXT_PROVIDER: 'codex' }, dataDir: a.dataDir }); assert.equal((await b.state()).ai.text.state, 'ready'); assert.equal((await get(b)).ai.text.state, 'ready'); // after a restart, before and after the first look
  write(codexModel('gpt-6-astra')); const gone = (await again(b)).ai.text; assert.deepEqual([gone.state, gone.current.model], ['unavailable', 'new-one']); assert.equal((await analyze(b, s)).status, 400); // paused, and nothing steps in
  writeFileSync(sb.at('codex/models_cache.json'), 'broken'); assert.deepEqual(Object.keys(levels(await again(b))), ['gpt-6-astra', 'gpt-5.6-luna']); // the ones that came with the app
});
test('codex: a model that .env names stays the default when it is not listed, and without one the first that is listed is it', async (t) => {
  for (const [settings, want] of [[{ TEXT_MODEL: 'gpt-5.6-luna' }, ['gpt-5.6-luna', 'medium']], [{ TEXT_MODEL: 'my-own' }, ['my-own', 'default']], [{}, ['new-one', 'low']]]) {
    const sb = sandbox(t); writeFileSync(sb.at('codex/models_cache.json'), JSON.stringify({ models: [codexModel('new-one'), codexModel('other')] })); const a = await serve(t, { sb, settings: { TEXT_PROVIDER: 'codex', ...settings } });
    const { current, state } = (await get(a)).ai.text; assert.deepEqual([current.model, current.effort, state], [...want, 'ready']);
  }
});
/** A server whose codex lists these models, and the .env it is started with. */
async function withCodex(t, models, settings, more = {}) {
  const sb = more.sb ?? sandbox(t), write = (...m) => writeFileSync(sb.at('codex/models_cache.json'), JSON.stringify({ models: m })); write(...models);
  return { sb, write, a: await serve(t, { sb, settings, ...more }) };
}
const level = (...l) => ({ supported_reasoning_levels: l.map((effort) => ({ effort })), default_reasoning_level: l[0] }), CODEX = { TEXT_PROVIDER: 'codex' }, now = ({ state, current }) => [state, current?.model, current?.effort];
test('codex: a list without a model for this app pauses what was picked, and the ones that came with the app do not come back', async (t) => {
  for (const picks of [false, true]) {
    const { write, a } = await withCodex(t, [codexModel('gpt-6-astra', level('medium')), codexModel('gpt-5.6-luna', level('high'))], CODEX), s = await a.addSet(); let want = now((await get(a)).ai.text);
    if (picks) want = now((await save(a, { text: { mode: 'subscription', provider: 'codex', model: 'gpt-5.6-luna', effort: 'high' } })).body.ai.text); assert.equal(want[0], 'ready');
    write(codexModel('gpt-6-astra', { visibility: 'hide' })); const { text } = (await again(a)).ai; assert.deepEqual([of(text, 'codex').models, now(text)], [[], ['unavailable', ...want.slice(1)]]);
    assert.equal((await analyze(a, s)).status, 400); assert.equal(a.sb.cli().filter((r) => r.args[0] === 'exec').length, 0);
  }
});
test('codex: a level that .env asks for is never swapped for another one: without it the text is paused', async (t) => {
  for (const [settings, models, want] of [
    [{ ...CODEX, TEXT_MODEL: 'gpt-6-astra', TEXT_EFFORT: 'ultra' }, [codexModel('gpt-6-astra', level('low'))], ['unavailable', 'gpt-6-astra', 'ultra']], [{ ...CODEX, TEXT_EFFORT: 'ultra' }, [codexModel('new-one', level('low'))], ['unavailable', 'new-one', 'ultra']],
    [{ ...CODEX, TEXT_MODEL: 'gpt-6-astra' }, [codexModel('gpt-6-astra', level('low'))], ['ready', 'gpt-6-astra', 'low']], [{ ...CODEX, TEXT_MODEL: 'gpt-6-astra', TEXT_EFFORT: 'default' }, [codexModel('gpt-6-astra', level('low'))], ['ready', 'gpt-6-astra', 'default']],
  ]) {
    const { a } = await withCodex(t, models, settings), s = await a.addSet(); assert.deepEqual(now((await get(a)).ai.text), want); assert.equal((await analyze(a, s)).status, want[0] === 'ready' ? 202 : 400); await a.settle();
  }
  // Turned on in Settings it is the same: on, paused, and free to pick another one.
  const { a } = await withCodex(t, [codexModel('gpt-6-astra', level('low'))], { TEXT_MODEL: 'gpt-6-astra', TEXT_EFFORT: 'ultra' }), r = await save(a, { text_subscriptions: { codex: true } }); assert.deepEqual([r.status, ...now(r.body.ai.text)], [200, 'unavailable', 'gpt-6-astra', 'ultra']);
  assert.deepEqual(now((await save(a, { text: { mode: 'subscription', provider: 'codex', model: 'gpt-6-astra', effort: 'low' } })).body.ai.text), ['ready', 'gpt-6-astra', 'low']);
});
test('codex: a model only its own list has can be the one in .env, with a level of its own and nothing else to set', async (t) => {
  for (const settings of [{ ...CODEX, TEXT_MODEL: 'new-one', TEXT_EFFORT: 'max' }, { ...G, TEXT_SUB_PROVIDER: 'codex', TEXT_MODE: 'subscription', TEXT_CODEX_MODEL: 'new-one', TEXT_CODEX_EFFORT: 'max' }]) {
    const { write, a } = await withCodex(t, [codexModel('new-one')], settings), s = await a.addSet(); assert.deepEqual(now((await get(a)).ai.text), ['ready', 'new-one', 'max']); assert.equal((await analyze(a, s)).status, 202); await a.settle(); assert.deepEqual([lastRoute(a).model, lastRoute(a).effort, (await a.firstSet()).analysis_status], ['new-one', 'max', 'done']);
    assert.ok(a.sb.cli().at(-1).args.includes('model_reasoning_effort="max"')); write(codexModel('new-one', level('low'))); assert.deepEqual(now((await again(a)).ai.text), ['unavailable', 'new-one', 'max']);
    rmSync(a.sb.at('codex/models_cache.json')); assert.deepEqual(now((await again(a)).ai.text), ['unavailable', 'new-one', 'max']); // without a list nobody says that it has that level
  }
});
test('phone: switching to codex takes a model and a level it has, when those in .env are not there', async (t) => {
  for (const [models, want] of [[[codexModel('gpt-6-astra', level('low'))], ['gpt-6-astra', 'low']], [[codexModel('gpt-6-astra', level('ultra'))], ['gpt-6-astra', 'ultra']]]) {
    const { a } = await withCodex(t, models, { ...G, TEXT_PROVIDER: 'gemini', TEXT_SUB_PROVIDER: 'codex', TEXT_CODEX_EFFORT: 'ultra' }); await a.addSet(); await a.ai.warm(); const p = phone({ fetch: a.send }); await until(() => p.run('loaded && !asking'));
    await p.run("choose('text', 'provider', 'subscription:codex')"); const { current, state } = (await a.state()).ai.text; assert.deepEqual([state, current.provider, current.model, current.effort], ['ready', 'codex', ...want]);
  }
});
test('codex: when there are more than fifty models, the ones .env names and the default stay, with what codex says they can do', async (t) => {
  const many = (n, name) => Array.from({ length: n }, (_, i) => `${name}-${i}`), seen = (a) => get(a).then((r) => of(r.ai.text, 'codex')), levels = (s, id) => s.models.find((m) => m.id === id)?.efforts.join();
  const full = await withCodex(t, [codexModel('new-one'), codexModel('new-two'), codexModel('gpt-6-astra', level('high'))], { ...CODEX, TEXT_MODEL: 'gpt-6-astra', TEXT_MODELS: many(48, 'mine').join() }), s = await seen(full.a), ids = s.models.map((m) => m.id);
  assert.deepEqual([s.model, s.effort, ids.length, ids[0], levels(s, 'gpt-6-astra'), many(48, 'mine').every((id) => ids.includes(id)), ids.at(-1)], ['gpt-6-astra', 'high', 50, 'gpt-6-astra', 'default,high', true, 'new-one']); // room for one more, and no second
  for (const settings of [{ ...CODEX, TEXT_MODELS: 'far-58' }, { ...CODEX, TEXT_MODEL: 'far-58' }]) { // at the end of a long list, where the default is too
    const { a } = await withCodex(t, [...many(60, 'far').map((id) => codexModel(id)), codexModel('gpt-6-astra', level('high'))], settings), r = await seen(a); assert.deepEqual([r.model, r.models.length, levels(r, 'far-58')], [settings.TEXT_MODEL ?? 'gpt-6-astra', 50, 'default,low,max']);
  }
});
test('codex: a level in the general settings waits for what codex lists, also when no CLI is named in .env', async (t) => {
  for (const key of ['TEXT_EFFORT', 'AI_EFFORT', 'TEXT_SUB_EFFORT', 'AI_SUB_EFFORT']) for (const [model, state] of [[codexModel('gpt-6-astra', level('low', 'minimal')), 'ready'], [codexModel('new-one', level('low', 'minimal')), 'ready'], [codexModel('gpt-6-astra', level('low')), 'unavailable']]) {
    const { a } = await withCodex(t, [model], { [key]: 'minimal' }), s = await a.addSet(), r = await save(a, { text_subscriptions: { codex: true } }); assert.deepEqual([r.status, ...now(r.body.ai.text)], [200, state, model.slug, 'minimal'], key);
    assert.equal((await analyze(a, s)).status, state === 'ready' ? 202 : 400); await a.settle(); assert.deepEqual(a.sb.cli().filter((x) => x.args[0] === 'exec').map((x) => x.args.includes('model_reasoning_effort="minimal"')), state === 'ready' ? [true] : []);
  }
});
