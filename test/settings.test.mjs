// The Settings page: which subscriptions are there, which of them this app may use, and what it uses unless told otherwise.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { redact } from '../src/errors.mjs';
import { AGY_MODELS, KEY, LEAKS, MODELS, OTHER_MODELS, SIDE, WINDOWS, codexAuth, jwt, sandbox, serve, tempDir, until } from '../support/helpers.mjs';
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
  for (const x of [...Object.values(LEAKS).filter(Boolean), KEY, 'somebody', 'Private Org', sb.home, a.dataDir, 'auth.json', 'tier', 'eyJ']) assert.ok(!r.text.includes(x), x); assert.deepEqual([s.gemini_api_key, log], ['on', []]);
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
  const sb = sandbox(t, FULL), a = await serve(t, { sb, settings: { TEXT_PROVIDER: 'agy', IMAGE_PROVIDER: 'agy', AGY_IMAGE_MODELS: 'Gemini Nothing' } }); assert.equal((await a.state()).ai.text.checking, true); const { ai } = await get(a); assert.equal(NAMES.length, 15);
  for (const [layer, first] of [[ai.text, ['Gemini Neon (Medium)']], [ai.image, ['Gemini Helium (Low)', 'Gemini Neon (Medium)']]]) { const { models } = of(layer, 'agy'); assert.deepEqual([layer.checking, models.map((m) => m.id).sort(), models.slice(0, first.length).map((m) => m.id).sort()], [false, [...NAMES].sort(), first]); assert.deepEqual(models[0].efforts, []); assert.equal(models[0].source, 'live'); }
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
  const sb = sandbox(t, { ...FULL, codexAuth: 'Not logged in' }), a = await serve(t, { sb, settings: G }); await a.addSet({ side: SIDE }); const p = phone({ fetch: a.send }); await idle(p); const box = (x) => p.find(`#sub-${x}`), flip = async (kind, provider, checked) => { box(`${kind}-${provider}`).checked = checked; await p.fire('change', { checked, dataset: { sub: kind, provider } }); await idle(p); };
  const going = p.run('actions.settings()'); assert.deepEqual([p.find('#settings').open, p.find('#why-text-claude').textContent, p.find('#recheck').disabled, box('text-claude').disabled], [true, 'Checking...', true, true]); await going; await idle(p);
  assert.deepEqual(['text-agy', 'text-claude', 'text-codex', 'image-agy'].map((x) => [box(x).checked, box(x).disabled, p.find(`#why-${x}`).textContent]), [[false, false, 'Connected'], [false, false, 'Connected'], [false, true, 'Not signed in to a subscription on the server.'], [false, false, 'Connected']]); assert.match(p.find('#keyStatus').textContent, /ready to use/);
  assert.equal(p.find('#textProviderRow').hidden, true); await flip('text', 'agy', true); assert.deepEqual([box('text-agy').checked, box('image-agy').checked, p.find('#textProviderRow').hidden, p.find('#settingsNote').textContent], [true, false, false, 'Saved.']);
  for (const at of ['', 's-']) assert.match(p.find(`#${at}textProvider`).innerHTML, /Google Gemini \(API key\).*Antigravity CLI \(subscription\)/); await p.fire('change', { value: 'subscription:agy', dataset: { kind: 'text', choose: 'provider' } }); await idle(p);
  for (const at of ['', 's-']) assert.deepEqual([p.find(`#${at}textModel`).innerHTML.match(/<option/g).length, p.find(`#${at}textModel`).value, p.find(`#${at}textEffortRow`).hidden], [15, 'Gemini Neon (Medium)', true]);
  await flip('text', 'agy', false); assert.match(p.find('#textHint').textContent, /turned off/); assert.equal(p.find('#textProvider').value, ''); sb.setConf({ claudeAuth: { loggedIn: false } }); await p.run('actions.recheck()'); await idle(p); assert.equal(box('text-claude').disabled, true);
  await p.fire('change', { checked: true, dataset: { sub: 'text', provider: 'claude' } }); await idle(p); assert.match(p.find('#settingsNote').textContent, /Not signed in/); assert.equal(box('text-claude').checked, false); // said where it can be seen
});
