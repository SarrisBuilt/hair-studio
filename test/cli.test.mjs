// agy, claude and codex, all of them stand-ins (support/). What matters here: nothing is sent off a subscription, no key gets
// through, and no tool runs that is not on the list.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { findImage } from '../src/agy.mjs';
import { codexModels } from '../src/cli-text.mjs';
import { childEnv, classify, cleanDeadJobDirs, forgetFlags, noteBox, noteOwner } from '../src/cli-exec.mjs';
import { decodeUpload } from '../src/files.mjs';
import { ANALYSIS_SCHEMA, readAnalysis } from '../src/prompts.mjs';
import { AGY_MODELS, FRONT, LEAKS, LINKS, OTHER_MODELS, SLOW, WINDOWS, alive, build, codexAuth, codexModel, jpeg, jwt, sandbox, startOf, until } from '../support/helpers.mjs';

const PRIVATE = WINDOWS ? 0o666 : 0o600; // Windows has no such bits, and always says this
const PHOTOS = [jpeg(900), jpeg(1000)].map((b) => ({ mimeType: 'image/jpeg', data: b.toString('base64') }));
const failure = async (promise) => { try { await promise; } catch (e) { return e; } throw new Error('it should have failed'); };
const code = async (promise) => (await failure(promise)).code;
/** One CLI as the only source, in a sandbox. */
function client(t, provider, conf = {}, settings = {}, more = {}) {
  const sb = sandbox(t, conf), p = build(t, { sb, settings: { TEXT_PROVIDER: provider, IMAGE_PROVIDER: 'agy', ...settings }, ...more }); t.after(() => p.db.close());
  const routes = new Map(), routeOf = ({ model, effort }) => { const k = JSON.stringify([model, effort]); if (!routes.has(k)) routes.set(k, p.ai.pick('text', { model, effort })); return routes.get(k); }; // picked once and kept, as a waiting job does
  const say = (prompt = 'look', o = {}) => p.ai.askJson({ route: routeOf(o), prompt, images: PHOTOS, schema: ANALYSIS_SCHEMA, signal: o.signal });
  const draw = (prompt = 'a crop', o = {}) => p.ai.renderImage({ route: p.ai.pick('image', o), prompt, images: PHOTOS, aspectRatio: '3:4', signal: o.signal });
  return { ...p, sb, say, draw, jobs: () => { try { return readdirSync(path.join(p.dataDir, 'tmp')); } catch { return []; } }, free: () => assert.deepEqual([p.fake.calls.length, p.db.get('SELECT count(*) n FROM spend_events').n], [0, 0]) };
}
const noKeys = (env) => { const s = JSON.stringify(env); for (const v of Object.values(LEAKS).filter(Boolean)) assert.ok(!s.includes(v), v); assert.deepEqual(Object.keys(env).filter((k) => /KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|NODE_OPTIONS/.test(k)), []); };

test('the environment of a CLI is a list of what stays', () => {
  const base = { ...LEAKS, HOME: 'h', PATH: 'p', USER: 'u', XDG_CONFIG_HOME: 'c', XDG_SECRET: 's', CODEX_HOME: 'x', LANG: 'l' };
  assert.deepEqual(childEnv(base, {}, 'linux'), { HOME: 'h', PATH: 'p', USER: 'u', XDG_CONFIG_HOME: 'c', LANG: 'l' }); assert.equal(childEnv(base, { CODEX_HOME: 'own' }).CODEX_HOME, 'own');
});
test('a program without one of the switches that shut it in is not used, and one that has them all is asked only once', async (t) => {
  for (const [provider, flags] of [['claude', ['--tools', '--setting-sources', '--safe-mode', '--strict-mcp-config', '--mcp-config', '--permission-mode', '--permission-prompts', '--json-schema', '--no-session-persistence', '--disable-slash-commands', '--effort']], ['codex', ['--ephemeral', '--ignore-user-config', '--ignore-rules', '--disable', '--sandbox', '--output-schema', '--skip-git-repo-check', '--json']], ['agy', ['--include-default-customizations']]]) {
    const c = client(t, provider), runs = () => c.sb.cli().length + c.sb.starts().length + c.sb.lines('usage.log').length;
    for (const lacks of flags) { c.sb.setConf({ lacks }); const e = await failure(c.say()); assert.equal(e.code, 'flags', lacks); assert.match(e.message, /nothing was sent/); assert.ok(e.detail.endsWith(`missing ${lacks}`), e.detail); } assert.equal(runs(), 0); // not even its sign-in was asked for
    if (provider === 'agy') assert.equal(await code(c.draw()), 'flags'); else { c.sb.setConf({ helpExit: 1 }); assert.equal(await code(c.say()), 'flags'); }
    c.sb.setConf({}); const before = c.sb.helps().length; await c.say(); await c.say(); assert.equal(c.sb.helps().length, before + 1); noKeys(c.sb.helps().at(-1).env); forgetFlags(); await c.say(); assert.equal(c.sb.helps().length, before + 2); assert.deepEqual(c.jobs(), []); c.free();
  }
});
test('a switch counts only where the help lists it, not where it is talked about, and only in the help itself', async (t) => {
  for (const [provider, flag] of [['claude', '--safe-mode'], ['claude', '--permission-prompts'], ['codex', '--sandbox'], ['codex', '--json'], ['agy', '--include-default-customizations']]) {
    const c = client(t, provider), refused = async (conf, what) => { c.sb.setConf({ lacks: flag, ...conf }); const e = await failure(c.say()); assert.equal(e.code, 'flags', `${provider}: ${what}`); assert.ok(e.detail.endsWith(`missing ${flag}`), e.detail); };
    for (const says of [`WARNING: ${flag} is not supported; isolation is unavailable.`, `${flag} is not supported here`, `  ${flag} was removed`, `                      see also ${flag}`, `                      ${flag}   in the text of another one`, `  ${flag}-old   something else`, `  --no${flag.slice(1)}   the opposite`, `  --other, or ${flag} <x>`]) { await refused({ helpNote: says }, `stdout ${says}`); await refused({ helpWarns: says }, `stderr ${says}`); }
    if (provider !== 'agy') { await refused({ helpWarns: `  ${flag}   listed, but on stderr` }, 'stderr only'); c.sb.setConf({ helpOnStderr: true }); assert.equal(await code(c.say()), 'flags'); }
    else { c.sb.setConf({ helpNote: 'something else' }); assert.equal(await code(c.say()), 'flags'); } // what is on stdout is the help then, and the two are never put together
    assert.deepEqual([c.sb.cli(), c.sb.starts()], [[], []]); for (const line of [`  ${flag}`, `  -x, ${flag} <value>`, `${flag}=<value>`, `  -x, --long, ${flag}, --alias   what it does`]) if (provider !== 'agy') { forgetFlags(); c.sb.setConf({ lacks: flag, helpNote: line }); await c.say(); } c.sb.setConf({}); forgetFlags(); await c.say(); // and nothing of a refusal was remembered
  }
});

// ---- claude ----
test('claude: signed in is checked first, then one question with the photos inside it and every tool off', async (t) => {
  const { sb, say, jobs, free } = client(t, 'claude'); assert.equal(readAnalysis(await say('look at this', { model: 'opus' })).face_shape, 'Oval');
  const [who, run] = sb.cli(); assert.deepEqual(who.args, ['auth', 'status', '--json']); const { args } = run, after = (flag) => args[args.indexOf(flag) + 1];
  assert.deepEqual([after('--tools'), after('--setting-sources'), after('--mcp-config'), after('--permission-mode'), after('--permission-prompts'), after('--model')], ['', '', '{"mcpServers":{}}', 'dontAsk', 'none', 'opus']); for (const f of ['-p', '--safe-mode', '--strict-mcp-config', '--no-session-persistence', '--disable-slash-commands']) assert.ok(args.includes(f), f); assert.deepEqual(JSON.parse(after('--json-schema')), ANALYSIS_SCHEMA.schema);
  assert.deepEqual(JSON.parse(run.stdin).message.content, [{ type: 'text', text: 'Image 1:' }, { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: PHOTOS[0].data } }, { type: 'text', text: 'Image 2:' }, { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: PHOTOS[1].data } }, { type: 'text', text: 'look at this' }]);
  for (const r of [who, run]) { noKeys(r.env); assert.equal(r.env.CODEX_HOME, undefined); } assert.deepEqual(jobs(), []); free();
});
test('claude: signed out, on a key, or unclear means nothing is sent', async (t) => {
  for (const claudeAuth of [{ loggedIn: false }, { loggedIn: true, authMethod: 'api_key', subscriptionType: 'max' }, { loggedIn: true, authMethod: 'claude.ai' }, { loggedIn: 'true', authMethod: 'claude.ai', subscriptionType: 'max' }, 'not json', '']) { const c = client(t, 'claude', { claudeAuth }), e = await failure(c.say()); assert.equal(e.code, 'auth', JSON.stringify(claudeAuth)); assert.match(e.message, /nothing was sent/); assert.equal(c.sb.cli().length, 1); c.free(); }
});
test('claude: a sign-in check that fails counts as no, whatever it printed', async (t) => {
  const c = client(t, 'claude', { claudeAuthExit: 7 }), e = await failure(c.say()); assert.equal(e.code, 'auth'); assert.match(e.detail, /exit 7/); assert.equal(c.sb.cli().length, 1); assert.equal((await c.ai.settings()).connections.text.find((x) => x.provider === 'claude').connected, false); c.free();
  c.sb.setConf({}); await c.ai.settings({ fresh: true }); await c.say(); // the same words with exit 0 are fine
});
test('claude: a tool that starts ends the run, and other failures are plain', async (t) => {
  const use = (name, type = 'tool_use') => ({ type: 'assistant', message: { content: [{ type, name, input: {} }] } }), c = client(t, 'claude', { lines: [use('Bash')], stay: true }), began = Date.now();
  assert.equal(await code(c.say()), 'policy'); assert.ok(Date.now() - began < 5000 * SLOW); c.sb.setConf({ lines: [use('web_search', 'server_tool_use')], stay: true }); assert.equal(await code(c.say()), 'policy');
  for (const [conf, want] of [[{ lines: [{ type: 'result', is_error: true, result: "You've hit your session limit" }], exit: 1 }, 'quota'], [{ lines: [], exit: 1, stderr: 'panic /srv/secret' }, 'crashed'], [{ lines: [] }, 'crashed'], [{ lines: [{ type: 'result', result: ' ' }] }, 'no_answer'], [{ lines: ['x'.repeat(3 * 1024 * 1024)] }, 'too_large']]) { c.sb.setConf(conf); const e = await failure(c.say()); assert.equal(e.code, want); assert.doesNotMatch(e.message, /secret/); }
  assert.deepEqual(c.jobs(), []); c.free();
});

// ---- codex ----
test('codex: signed in with ChatGPT is checked first, then the photos as files and every tool off', async (t) => {
  const { sb, say, jobs, free } = client(t, 'codex'); assert.equal(readAnalysis(await say('look at this')).face_shape, 'Oval');
  const [look, who, run] = sb.cli(); assert.deepEqual(look.args, ['login', 'status']); assert.deepEqual(who.args, ['login', 'status']); const { args } = run;
  for (const f of ['--ephemeral', '--skip-git-repo-check', '--ignore-user-config', '--ignore-rules']) assert.ok(args.includes(f), f); assert.deepEqual(args.flatMap((a, i) => (a === '--disable' ? [args[i + 1]] : [])), ['shell_tool', 'unified_exec', 'apps', 'browser_use', 'computer_use', 'image_generation', 'multi_agent']);
  assert.deepEqual(args.flatMap((a, i) => (a === '-c' ? [args[i + 1]] : [])), ['web_search="disabled"', 'mcp_servers={}', 'project_doc_max_bytes=0', 'model_reasoning_effort="medium"']); assert.equal(args[args.indexOf('--sandbox') + 1], 'read-only'); assert.equal(args[args.indexOf('-m') + 1], 'gpt-6-astra');
  assert.deepEqual(args.flatMap((a, i) => (a === '-i' ? [path.basename(args[i + 1])] : [])), ['image-1.jpg', 'image-2.jpg']); assert.deepEqual(['image-1.jpg', 'image-2.jpg'].map((f) => Buffer.from(run.files[f], 'latin1').toString('base64')), PHOTOS.map((p) => p.data)); assert.deepEqual(JSON.parse(run.files['schema.json']), ANALYSIS_SCHEMA.schema);
  assert.match(run.stdin, /^Use no tools.*look at this$/s); for (const r of [look, who, run]) noKeys(r.env); assert.deepEqual(jobs(), []); free();
});
test('codex: works from a private copy of the sign-in, the same one from the first check to the answer', async (t) => {
  const { ai, sb, say, jobs } = client(t, 'codex'), original = readFileSync(sb.at('codex/auth.json'), 'latin1'); await ai.warm(); forgetFlags(); const before = [sb.helps().length, sb.cli().length]; sb.setConf({ swapAuth: codexAuth({ auth_mode: 'apikey', OPENAI_API_KEY: 'sk-swapped' }) }); await say(); // the original is swapped while the sign-in is being checked
  const steps = [...sb.helps().slice(before[0]), ...sb.cli().slice(before[1])].filter((r) => r.name === 'codex'); assert.deepEqual(steps.map((r) => r.args[0]), ['exec', 'login', 'exec']); assert.equal(new Set(steps.map((r) => r.cwd)).size, 1);
  for (const r of steps) { assert.equal(r.env.CODEX_HOME, path.join(r.cwd, 'codex-home')); assert.deepEqual(r.codexHome, { files: { 'auth.json': original }, mode: PRIVATE }); } // no AGENTS.md, no settings, and nothing of the swap
  assert.match(readFileSync(sb.at('codex/auth.json'), 'utf8'), /sk-swapped/); assert.deepEqual(jobs(), []); assert.equal(await code(say()), 'auth'); // the next job does see it
});
test('codex: a sign-in file that is not a private ChatGPT one of our own is not used', async (t) => {
  const c = client(t, 'codex'), file = c.sb.at('codex/auth.json'), away = c.sb.at('elsewhere.json'), put = (text, mode = 0o600) => { rmSync(file, { recursive: true, force: true }); writeFileSync(file, text); chmodSync(file, mode); };
  for (const [what, make] of [
    ...(LINKS ? [['a link', () => { writeFileSync(away, codexAuth(), { mode: 0o600 }); rmSync(file); symlinkSync(away, file); }]] : []), ...(WINDOWS ? [] : [['readable by all', () => put(codexAuth(), 0o644)], ['readable by the group', () => put(codexAuth(), 0o640)]]), ['missing', () => rmSync(file)], ['a folder', () => mkdirSync(file)],
    ['an API key', () => put(codexAuth({ auth_mode: 'apikey' }))], ['a key next to the sign-in', () => put(codexAuth({ OPENAI_API_KEY: 'sk-x' }))], ['no mode', () => put(codexAuth({ auth_mode: undefined }))], ['not JSON', () => put('oops')], ['null', () => put('null')], ['run out', () => put(codexAuth({}, -1))],
  ]) { make(); const e = await failure(c.say()); assert.equal(e.code, 'auth', what); assert.match(e.message, /nothing was sent/); }
  assert.deepEqual([c.sb.cli(), c.sb.helps(), c.jobs()], [[], [], []]); put(codexAuth({ OPENAI_API_KEY: '' })); await c.say(); c.free(); assert.equal(statSync(file).mode & 0o777, PRIVATE);
  const { CODEX_HOME, ...env } = c.sb.env, d = client(t, 'codex'); delete d.sb.env.CODEX_HOME; assert.equal(await code(d.say()), 'auth'); mkdirSync(d.sb.at('.codex')); writeFileSync(d.sb.at('.codex/auth.json'), codexAuth(), { mode: 0o600 }); await d.say(); // the usual place, when none is named
});
test('codex: a sign-in that could end during the job, or does not say when it ends, is not used', async (t) => {
  const c = client(t, 'codex'), put = (sb, text) => writeFileSync(sb.at('codex/auth.json'), text), token = (access_token) => codexAuth({ tokens: { access_token } }), claims = jwt, soon = Math.floor(Date.now() / 1000) + 48 * 3600, good = claims(`{"exp":${soon}}`), [h, p, s] = good.split('.');
  for (const [what, text] of [
    ['no tokens', codexAuth({ tokens: undefined })], ['tokens null', codexAuth({ tokens: null })], ['no access token', codexAuth({ tokens: { refresh_token: 'r' } })], ...[null, '', 5, {}, 'x', 'x.y', `${h}..${s}`, `.${p}.${s}`, `${h}.${p}`, `${h}.${p}.`, `${good}.${s}`, `${h}.${p}=.${s}`, `${h}.${p.slice(0, 5)}!${p.slice(5)}.${s}`, ` ${good}`, `${good}\n`, `${h}.${p}.x`, // the last one is no whole byte
      ...['not json', '', 'null', '[]', '"RS256"', '1'].map((x) => claims(`{"exp":${soon}}`, x)), claims('not json'), claims(''), claims('null'), claims('[]'), claims('{}')].map((x) => [`token ${JSON.stringify(x)}`, token(x)]),
    ...[`"${soon}"`, 'true', 'null', '[]', '{}', 'NaN', 'Infinity', '1e999', '1e306', '-1', '0'].map((exp) => [`exp ${exp}`, token(claims(`{"exp":${exp}}`))]),
  ]) { put(c.sb, text); const e = await failure(c.say()); assert.equal(e.code, 'auth', what); assert.match(e.message, /nothing was sent/); }
  assert.deepEqual([c.sb.cli(), c.sb.helps(), c.jobs()], [[], [], []]); put(c.sb, token(good)); await c.say(); // the same one, whole
  // The question may take timeoutMs, the two checks before it 15 seconds each, and 5 minutes stay on the clock.
  for (const [timeoutMs, short, enough] of [[20_000, 340, 380], [600_000, 920, 960]]) { const d = client(t, 'codex', {}, {}, { timeoutMs }); put(d.sb, codexAuth({}, short / 3600)); assert.equal(await code(d.say()), 'auth', `${short} s left of ${timeoutMs}`); assert.deepEqual(d.sb.cli(), []); put(d.sb, codexAuth({}, enough / 3600)); await d.say(); d.free(); }
});
test('codex: on an API key or signed out means nothing is sent; tools and unfinished turns are failures', async (t) => {
  for (const codexAuth of ['Logged in using an API key - sk-***', 'Not logged in', '']) { const c = client(t, 'codex', { codexAuth }); assert.equal(await code(c.say()), 'auth', codexAuth); assert.equal(c.sb.cli().length, 1); c.free(); }
  const item = (type, more = {}) => ({ type: 'item.started', item: { type, ...more } }), text = { type: 'item.completed', item: { type: 'agent_message', text: '{}' } }, c = client(t, 'codex');
  for (const [conf, want] of [[{ lines: [item('command_execution')], stay: true }, 'policy'], [{ lines: [item('mcp_tool_call')], stay: true }, 'policy'], [{ lines: [item('web_search')], stay: true }, 'policy'], [{ lines: [text] }, 'crashed'], [{ lines: [text, { type: 'turn.failed', error: { message: 'usage limit reached' } }] }, 'quota'], [{ lines: [text, { type: 'turn.completed' }], exit: 3 }, 'crashed']]) { c.sb.setConf(conf); assert.equal(await code(c.say()), want, JSON.stringify(conf)); }
});
test('effort: every level reaches claude and codex as it is, and a model without levels gets none', async (t) => {
  const last = (sb) => sb.cli().at(-1).args, levels = ['low', 'medium', 'high', 'xhigh', 'max'];
  const c = client(t, 'claude', {}, { TEXT_MODELS: 'my-model' }), flag = () => { const a = last(c.sb), i = a.indexOf('--effort'); return i < 0 ? null : a[i + 1]; };
  for (const model of ['sonnet', 'opus']) { for (const effort of levels) { await c.say('x', { model, effort }); assert.equal(flag(), effort); } await c.say('x', { model }); assert.equal(flag(), 'high'); }
  for (const [model, effort] of [['sonnet', 'default'], ['opus', 'default'], ['haiku', ''], ['haiku', undefined], ['my-model', 'default'], ['my-model', undefined]]) { await c.say('x', { model, effort }); assert.equal(flag(), null, model); }
  const d = client(t, 'codex', {}, { TEXT_MODELS: 'my-model' }), setting = () => last(d.sb).filter((a) => a.startsWith('model_reasoning_effort'));
  for (const [model, own] of [['gpt-6-astra', [...levels, 'ultra']], ['gpt-5.6-luna', levels]]) { for (const effort of own) { await d.say('x', { model, effort }); assert.deepEqual(setting(), [`model_reasoning_effort="${effort}"`]); } await d.say('x', { model }); assert.deepEqual(setting(), ['model_reasoning_effort="medium"']); }
  for (const [model, effort] of [['gpt-6-astra', 'default'], ['gpt-5.6-luna', 'default'], ['my-model', 'default'], ['my-model', undefined]]) { await d.say('x', { model, effort }); assert.deepEqual(setting(), [], model); }
  // The same from .env, for the models that come with a level of their own.
  for (const provider of ['claude', 'codex']) for (const k of ['TEXT_EFFORT', 'AI_EFFORT', `TEXT_${provider.toUpperCase()}_EFFORT`]) { const e = client(t, provider, {}, { [k]: 'default' }); await e.say(); assert.doesNotMatch(last(e.sb).join(' '), /--effort|model_reasoning_effort|(?:^| )default(?: |$)/, `${provider} ${k}`); }
  for (const [x, o] of [[c, { model: 'my-model', effort: 'high' }], [d, { model: 'my-model', effort: 'low' }], [c, { model: 'opus', effort: 'ultra' }], [c, { model: 'haiku', effort: 'low' }], [d, { model: 'gpt-5.6-luna', effort: 'ultra' }], [d, { model: 'gpt-6-astra', effort: 'low" -c x="' }]]) assert.throws(() => x.ai.pick('text', o), { status: 400 }, JSON.stringify(o));
});

test('codex: its own list of models counts when it is sound, else there is none', (t) => {
  const sb = sandbox(t), file = sb.at('codex/models_cache.json'), read = (x) => { writeFileSync(file, typeof x === 'string' ? x : JSON.stringify(x)); return codexModels(sb.env); }; assert.equal(codexModels(sb.env), null);
  const good = { models: [codexModel('new-one'), codexModel('hidden', { visibility: 'hide' }), codexModel('blind', { input_modalities: ['text'] }), codexModel('--flag'), codexModel('x'.repeat(121)), codexModel('a\nb'), codexModel('odd-default', { default_reasoning_level: 'odd' }), codexModel('no-level', { supported_reasoning_levels: [] })] };
  assert.deepEqual(read(good), [['new-one', ['default', 'low', 'max'], 'low'], ['odd-default', ['default', 'low', 'max'], 'default'], ['no-level', [], '']].map(([id, efforts, defaultEffort]) => ({ id, label: id, efforts, defaultEffort, source: 'live' })));
  for (const none of [{ models: [] }, { models: [codexModel('hidden', { visibility: 'hide' }), codexModel('blind', { input_modalities: ['text'] })] }]) assert.deepEqual(read(none), []); // it does say that there is none
  for (const bad of ['', 'not json', 'null', '{}', { models: {} }, { models: [null] }, { models: [codexModel('a', { supported_reasoning_levels: undefined })] }, { models: [codexModel('a'), codexModel('a')] }]) assert.equal(read(bad), null, JSON.stringify(bad));
  if (LINKS) { read(good); rmSync(file); writeFileSync(`${file}.real`, JSON.stringify(good)); symlinkSync(`${file}.real`, file); assert.equal(codexModels(sb.env), null); }
});
test('codex: a model only its own list has is asked with its level, also right after a restart, and not while signed out', async (t) => {
  const c = client(t, 'codex'), write = (...m) => writeFileSync(c.sb.at('codex/models_cache.json'), JSON.stringify({ models: m })), route = { mode: 'subscription', provider: 'codex', base_url: '', model: 'new-one', effort: 'max' }, asks = (r) => c.ai.askJson({ route: r, prompt: 'look', images: PHOTOS, schema: ANALYSIS_SCHEMA });
  write(codexModel('new-one')); await asks(route); const { args } = c.sb.cli().at(-1); assert.equal(args[args.indexOf('-m') + 1], 'new-one'); assert.ok(args.includes('model_reasoning_effort="max"')); // nobody had looked before this
  const runs = c.sb.cli().length; for (const r of [{ ...route, model: 'gone' }, { ...route, effort: 'ultra' }]) assert.equal(await code(asks(r)), 'provider_changed'); assert.equal(c.sb.cli().length, runs);
  c.sb.setConf({ codexAuth: 'Not logged in' }); await c.ai.settings({ fresh: true }); const e = await failure(asks(route)); assert.equal(e.code, 'auth'); assert.match(e.message, /nothing was sent/); assert.ok(!c.sb.cli().slice(runs).some((r) => r.args[0] === 'exec')); c.free();
});
test('codex: a job that waited through a restart is not sent when its model or its level is gone by then, whichever it is', async (t) => {
  const level = (...l) => ({ supported_reasoning_levels: l.map((effort) => ({ effort })) }), route = { mode: 'subscription', provider: 'codex', base_url: '', model: 'gpt-6-astra', effort: 'high' };
  for (const [what, models, sent] of [['the model', [codexModel('new-one')], false], ['the level', [codexModel('gpt-6-astra', level('low'))], false], ['all of them', [], false], ['nothing', [codexModel('gpt-6-astra', level('low', 'high'))], true]]) {
    const c = client(t, 'codex'), id = randomUUID(); writeFileSync(c.sb.at('codex/models_cache.json'), JSON.stringify({ models }));
    c.db.addPhotoSet({ id, label: 'x', style_group: 'auto', front_path: c.files.savePhoto('photos', `${id}-front`, decodeUpload(FRONT)), side_path: null }); c.db.setPhotoSet(id, { analysis_status: 'queued' }); c.db.addJob('analyze', id, { route });
    c.ai.warm(); c.queue.open(); await until(() => !c.db.get("SELECT count(*) n FROM jobs WHERE status IN ('queued','running')").n); await c.queue.close(); // like server.mjs: nobody waits for the look
    const s = c.db.get('SELECT * FROM photo_sets WHERE id = ?', id); assert.equal(s.analysis_status, sent ? 'done' : 'failed', what); if (!sent) assert.match(s.analysis_error, /nothing was sent/); assert.equal(c.sb.cli().filter((r) => r.args[0] === 'exec').length, sent ? 1 : 0, what); c.free();
  }
});
// ---- agy, text ----
test('agy: a level is part of the model, and exactly the one that was picked is set', async (t) => {
  const c = client(t, 'agy', { models: [...OTHER_MODELS, ...AGY_MODELS] }); await c.ai.settings(); assert.deepEqual((await c.ai.settings()).ai.text.sources[0].models.map((m) => m.id).sort(), AGY_MODELS.map((m) => m.name).sort());
  for (const { name, modelId } of [AGY_MODELS[3], AGY_MODELS[14]]) { await c.say('x', { model: name }); assert.equal(c.sb.lines('set.log').at(-1), modelId); await c.draw('x', { model: name }); assert.equal(c.sb.lines('set.log').at(-1), modelId); }
  for (const { name } of OTHER_MODELS) assert.throws(() => c.ai.pick('text', { model: name }), { status: 400 });
});
test('agy, a question: photos inline, no keys, the right command line, no files and no tools', async (t) => {
  const { sb, say, jobs, free } = client(t, 'agy'); assert.equal(readAnalysis(await say()).face_shape, 'Oval');
  const [s] = sb.starts(); assert.deepEqual(s.args, ['acp', '--include-default-customizations=false']); assert.match(s.cwd, /tmp[\\/]run-\d+-[\w-]+$/); noKeys(s.env); assert.deepEqual([sb.prompts()[0].images, sb.prompts()[0].files], [PHOTOS.map((p) => p.data), {}]);
  assert.deepEqual(jobs(), []); assert.equal(alive(s.pid), false); assert.equal(await code(say('FAKE-TOOL look')), 'policy'); free();
});
test('agy: nothing is sent near the limit, when it cannot be read, or off a subscription', async (t) => {
  const c = client(t, 'agy', { remaining: 0.02 }); for (const run of [c.say, c.draw]) assert.equal(await code(run()), 'quota'); c.sb.setConf({ usage: 'broken' }); assert.equal(await code(c.say()), 'quota_unknown'); assert.equal(c.sb.starts().length, 0);
  for (const tier of [null, '', 'api-key-tier', 'gemini_api', 'vertex-standard', 'byok', 'brand-new-tier', 'pro-api', 'x-ws-gemini-teams-premium-tier']) { c.sb.setConf({ tier }); for (const run of [c.say, c.draw]) assert.equal(await code(run()), 'tier', String(tier)); } assert.equal(c.sb.prompts().length, 0); c.free();
  const strict = client(t, 'agy', { tier: 'free-tier' }, { AGY_REQUIRE_TIER: 'Premium' }); assert.equal(await code(strict.say()), 'tier'); strict.sb.setConf({}); await strict.say(); assert.equal(strict.sb.prompts().length, 1);
  for (const tier of ['ws-gemini-teams-premium-tier', 'gemini-team-standard-tier', 'google-ai-pro', 'g1-ultra-tier', 'free-tier', 'Teams-Premium']) { c.sb.setConf({ tier }); await c.say(); } assert.equal(c.sb.prompts().length, 6);
});
test('agy: without a reserve the last bit may be used, but there must still be a subscription to read', async (t) => {
  const c = client(t, 'agy', { remaining: 0.001 }, { AGY_QUOTA_RESERVE: '0' }); await c.say(); await c.draw(); assert.equal(c.sb.prompts().length, 2); const buckets = (name, list) => ({ command: { data: { groups: [{ name, buckets: list }] } } });
  for (const usage of ['broken', buckets('API usage', [{ window: '5h', remaining_fraction: 1 }]), buckets('Gemini Models', []), buckets('Gemini Models', [{ window: '5h' }]), buckets('Gemini Models', [{ window: '5h', remaining_fraction: 1.5 }])]) { c.sb.setConf({ usage }); for (const run of [c.say, c.draw]) assert.equal(await code(run()), 'quota_unknown', JSON.stringify(usage)); } assert.equal(c.sb.prompts().length, 2); c.free();
});
test('agy: settings that point it at an API key, or that cannot be read, mean it is not even started', async (t) => {
  const c = client(t, 'agy'), dir = c.sb.at('.gemini/antigravity-cli'), file = path.join(dir, 'settings.json'); mkdirSync(dir, { recursive: true });
  for (const make of [() => writeFileSync(file, '{"modelProvider":"gemini"}'), () => writeFileSync(file, '{"modelProvider":{"type":"vertex"}}'), () => writeFileSync(file, '{ oops'), () => writeFileSync(file, '[]'), () => writeFileSync(file, 'null'), () => { rmSync(file); mkdirSync(file); }, ...(LINKS ? [() => { rmSync(file, { recursive: true }); writeFileSync(c.sb.at('fine.json'), '{}'); symlinkSync(c.sb.at('fine.json'), file); }] : [])]) { make(); for (const run of [c.say, c.draw]) assert.equal(await code(run()), 'auth', String(make)); }
  assert.deepEqual([c.sb.helps(), c.sb.lines('usage.log'), c.sb.starts()], [[], [], []]); for (const fine of ['{}', '{"modelProvider":""}', '{"permissions":{"allow":[]}}']) { rmSync(file, { recursive: true }); writeFileSync(file, fine); await c.say(); } c.free();
});
test('agy: only Gemini models that are one model', async (t) => {
  const c = client(t, 'agy', {}, { TEXT_MODELS: 'Gemini Nothing, Other maker, claude-x, Many hands', AGY_IMAGE_MODEL: 'Other maker' }); for (const model of ['Gemini Nothing', 'Other maker', 'claude-x', 'Many hands']) { const e = await failure(c.say('x', { model })); assert.equal(e.code, 'model'); assert.ok(e.message.includes(model)); } assert.equal(await code(c.draw('x', { model: 'Other maker' })), 'model'); assert.equal(c.sb.prompts().length, 0);
});
test('agy: one admission at a time over both kinds of work, and every place is given back', async (t) => {
  const c = client(t, 'agy', { remaining: 0.045, slowUsage: 80, delay: 400 * SLOW }), got = await Promise.allSettled([c.say(), c.draw(), c.say()]); assert.deepEqual(got.map((x) => x.reason?.code), [undefined, undefined, 'quota']); // 4.5% left: room for two, not for a third
  assert.deepEqual(c.sb.lines('usage.log'), ['in', 'out', 'in', 'out', 'in', 'out']); c.sb.setConf({ remaining: 0.035 }); for (let i = 0; i < 2; i++) { await c.say(); assert.equal(await code(c.say('FAKE-CRASH')), 'crashed'); }
});

// ---- agy, pictures ----
test('agy, a picture: from copies of the photos in a folder of its own, asked for one yes at a time', async (t) => {
  const { sb, draw, jobs, free } = client(t, 'agy'), made = await draw('THE BRIEF'); assert.deepEqual([made.bytes.length, made.mime, made.ext], [9000, 'image/jpeg', 'jpg']);
  const [p] = sb.prompts(), [s] = sb.starts(); assert.deepEqual([p.images, p.files], [[], { 'image-1.jpg': 8000, 'image-2.jpg': 8000 }]); assert.ok(p.text.includes(JSON.stringify([path.join(s.cwd, 'image-1.jpg'), path.join(s.cwd, 'image-2.jpg')]))); assert.match(p.text, /AspectRatio: "3:4"[^]*Image 1 \(image-1\.jpg\), Image 2 \(image-2\.jpg\)[^]*THE BRIEF\nBRIEF END$/);
  assert.deepEqual(sb.lines('answers.log'), [{ outcome: 'selected', optionId: 'yes-1' }, { outcome: 'selected', optionId: 'yes-1' }]); noKeys(s.env); assert.deepEqual(jobs(), []); assert.equal((await draw('FAKE-NOPATH')).bytes.length, 9000); free(); // found also when its path is not named
});
test('agy, a picture: a yes that was not offered is not made up', async (t) => {
  const c = client(t, 'agy', { options: [{ optionId: 'a', kind: 'allow_always' }, { optionId: 'r', kind: 'reject_once' }] }); assert.equal(await code(c.draw()), 'no_image'); assert.deepEqual(c.sb.lines('answers.log'), [{ outcome: 'cancelled' }]);
});
test('agy, a picture: two drawings and no more, and a tool off the list ends it at once', async (t) => {
  const c = client(t, 'agy'); await c.draw('FAKE-LOOP'); assert.deepEqual(c.sb.json('more.json'), [true, false, false, false]); const began = Date.now();
  assert.equal(await code(c.draw('FAKE-START')), 'policy'); assert.ok(Date.now() - began < 1500 * SLOW); assert.equal(alive(c.sb.json('hang.json')[0]), false); await new Promise((r) => { setTimeout(r, 1100); }); assert.equal(existsSync(c.sb.at('damage')), false); // it ignores SIGTERM, so this was the hard kill
  assert.equal(await code(c.draw('FAKE-ROGUE')), 'policy'); assert.equal(await code(c.draw('FAKE-QUOTA')), 'quota'); assert.equal(await code(c.draw('FAKE-FLOOD')), 'too_large'); const e = await failure(c.draw('FAKE-CRASH')); assert.equal(e.code, 'crashed'); assert.doesNotMatch(e.message, /secret/); assert.equal(e.detail, 'exit 3'); c.free();
});
test('agy: a timeout or a stop ends the whole process group, and nothing stays behind', async (t) => {
  let c = client(t, 'agy', {}, {}, { timeoutMs: 1500 * SLOW }); assert.equal(await code(c.draw('FAKE-HANG')), 'timeout'); for (const pid of c.sb.json('hang.json')) assert.equal(alive(pid), false); assert.deepEqual(c.jobs(), []);
  c = client(t, 'agy'); const stop = new AbortController(), waiting = code(c.say('FAKE-HANG', { signal: stop.signal })); await until(() => existsSync(c.sb.at('hang.json'))); stop.abort(); assert.equal(await waiting, 'stopped'); for (const pid of c.sb.json('hang.json')) assert.equal(alive(pid), false); assert.deepEqual(c.jobs(), []);
});
test('agy: stopped before the question, it does not get it any more, also when it answers late', async (t) => {
  const c = client(t, 'agy', { slowNew: 500 }), stop = new AbortController(), waiting = code(c.say('look', { signal: stop.signal })); await until(() => existsSync(c.sb.at('hang.json'))); stop.abort(); // it goes on until it is forced to end
  assert.equal(await waiting, 'stopped'); assert.deepEqual([existsSync(c.sb.at('set.log')), existsSync(c.sb.at('prompts.log')), alive(c.sb.json('hang.json')[0]), c.jobs()], [false, false, false, []]);
});
test('agy: a picture that is no picture is refused', async (t) => { const c = client(t, 'agy'); writeFileSync(c.sb.at('made.jpg'), Buffer.alloc(9000)); assert.equal(await code(c.draw()), 'bad_image'); });
test('agy, a picture: when agy goes on without asking the gate, the job ends at once and its picture is not used', async (t) => {
  const c = client(t, 'agy', { hookFails: true }), e = await failure(c.draw()); assert.deepEqual([e.code, e.detail, c.sb.lines('answers.log')], ['gate', 'agy went on without asking the tool gate', []]); assert.match(e.message, /tool safety check failed/); assert.deepEqual(c.jobs(), []); c.free();
});
test('agy, a picture: a yes counts for the call it was given to and nothing else', async (t) => {
  const RUN = ['run_command', { CommandLine: 'id' }], START = ['invoke_subagent', { TypeName: 'image-generator' }], READ = ['read_file', { Path: 'image-1.jpg' }], DRAW = ['generate_image', { ImagePaths: ['image-1.jpg'] }], NO_GATE = 'agy went on without asking the tool gate', hang = ['hang'];
  const play = async (replay, more) => { const c = client(t, 'agy', { replay, ...more }, {}, { timeoutMs: 20_000 * SLOW }), e = await failure(c.draw()); assert.deepEqual(c.jobs(), []); c.free(); return [e.code, e.detail, ...c.sb.lines('answers.log').map((a) => a.optionId ?? a.outcome)]; };
  const asIs = (call, id) => [['in_progress', ...call, id], ['pending', ...call, id], ['ask', ...call, id], ['in_progress', ...call, id], ['completed', ...call, id]], begun = asIs(START, '1'), drawn = (id) => [['in_progress', ...DRAW, id], ['completed', ...DRAW, id], ['completed', ...DRAW, id]]; // the order in which the real one reports a call
  for (const [name, want, steps, more] of [
    ['a refused command, then a drawing', ['no-1'], [['ask', ...RUN, '1'], ['in_progress', ...DRAW, '2']]],
    ['a refused command, then a finished drawing', ['no-1'], [['ask', ...RUN, '1'], ['completed', ...DRAW, '2']]],
    ['a read, then a drawing', ['yes-1'], [['ask', ...READ, '1'], ['in_progress', ...DRAW, '2']]],
    ['a read, then an answer from the subagent', ['yes-1'], [...asIs(READ, '1'), ['in_progress', 'send_message', { Recipient: '<session>' }, '2']]],
    ['a read, then the subagent', ['yes-1'], [['ask', ...READ, '1'], ['completed', ...START, '2']]],
    ['one read, then another', ['yes-1'], [...asIs(READ, '1'), ['completed', ...READ, '2']]],
    ['a yes to a read used for the subagent', ['yes-1'], [['ask', ...READ, '1'], ['completed', ...START, '1']]],
    ['the subagent, then a read nobody asked for', ['yes-1'], [...begun, ['completed', ...READ, '2']]],
    ['the subagent twice', ['yes-1'], [...begun, ['completed', ...START, '2']]],
    ['a yes that was not there to give', ['cancelled'], [['ask', ...START, '1'], ['in_progress', ...DRAW, '2']], { options: [{ optionId: 'a', kind: 'allow_always' }] }],
    ['without numbers: two reads on one yes', ['yes-1'], [['ask', ...READ], ['completed', ...READ], ['completed', ...READ]]],
  ]) assert.deepEqual(await play([...steps, hang], more), ['gate', NO_GATE, ...want], name);
  const TWO = [...begun, ...asIs(READ, 's:1'), ...drawn('s:2'), ['in_progress', ...DRAW, 's:3'], ['failed', ...DRAW, 's:3'], ...drawn('s:4')], yes = ['yes-1', 'yes-1'];
  assert.deepEqual(await play([...TWO, ['in_progress', ...DRAW, 's:5'], ['failed', ...DRAW, 's:5']]), ['no_image', 'finished with 0 messages and no picture', ...yes]); // all in order: nothing is ended early
  assert.deepEqual(await play([...asIs(READ, '0'), ...begun]), ['no_image', 'finished with 0 messages and no picture', ...yes]);
  for (const id of ['s:5', undefined]) assert.deepEqual(await play([...TWO, ['completed', ...DRAW, id], hang]), ['gate', 'agy made more pictures than the tool gate allows', ...yes]);
});
test('findImage never returns our own photos or anything outside the session', (t) => {
  const sb = sandbox(t), jobDir = sb.at('job'); mkdirSync(jobDir); const given = [path.join(jobDir, 'image-1.jpg')], o = { sessionId: 's', jobDir, brainDir: sb.at('brain'), given }; for (const f of [given[0], sb.at('other.jpg')]) writeFileSync(f, 'x');
  assert.equal(findImage([`${given[0]} and ${sb.at('other.jpg')} /etc/x.jpg`], o), null); writeFileSync(path.join(jobDir, 'out.png'), 'x'); assert.equal(findImage([`[pic](${path.join(jobDir, 'out.png')}).`], o), path.join(jobDir, 'out.png'));
});
test('classify', () => { for (const [s, c] of [['429 Too Many Requests', 'quota'], ['Out of prepaid AI credits', 'quota'], ['UNAUTHENTICATED', 'auth'], ['please sign in', 'auth'], ['model x does not exist: not found', 'model'], ['boom', 'crashed']]) assert.equal(classify(s), c, s); });

test('job folders of a server that is gone are cleared, with what it left running; those of a living one are not', async (t) => {
  const { dataDir, sb } = client(t, 'agy'), tmp = path.join(dataDir, 'tmp'), dead = await new Promise((r) => { const c = spawn(process.execPath, ['-e', '']); c.on('exit', () => r(c.pid)); });
  const folder = (pid, name) => { const d = path.join(tmp, `run-${pid}-${name}`); mkdirSync(d, { recursive: true }); return d; }, old = folder(dead, 'old'), mine = folder(process.pid, 'mine'), other = path.join(tmp, 'notes'); mkdirSync(other);
  const left = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1e3)'], { cwd: old, detached: true, windowsHide: true, stdio: 'ignore' }); t.after(() => { try { process.kill(left.pid, 'SIGKILL'); } catch { /* gone */ } });
  // On Windows its job object and its helper are gone already, and only the program itself is left.
  if (WINDOWS) noteBox(old, { jobName: `Local\\hair-studio-job-${randomUUID()}`, helperPid: dead, helperStart: '1', bin: process.execPath, childPid: left.pid, childStart: startOf(left.pid) }); else noteOwner(old, left.pid, process.execPath);
  await cleanDeadJobDirs(dataDir); assert.deepEqual([existsSync(old), existsSync(mine), existsSync(other), alive(left.pid)], [false, true, true, false]); assert.deepEqual(readdirSync(tmp).sort(), ['notes', path.basename(mine)]); await cleanDeadJobDirs(sb.at('nowhere'));
});
