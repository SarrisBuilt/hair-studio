// agy, claude and codex, all of them stand-ins (support/). What matters here: nothing is sent off a subscription, no key gets
// through, and no tool runs that is not on the list.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { checkGate, findImage } from '../src/agy.mjs';
import { childEnv, classify, cleanDeadJobDirs, forgetFlags } from '../src/cli-exec.mjs';
import { ANALYSIS_SCHEMA, readAnalysis } from '../src/prompts.mjs';
import { LEAKS, alive, build, codexAuth, jpeg, sandbox, until } from '../support/helpers.mjs';

const PHOTOS = [jpeg(900), jpeg(1000)].map((b) => ({ mimeType: 'image/jpeg', data: b.toString('base64') }));
const failure = async (promise) => { try { await promise; } catch (e) { return e; } throw new Error('it should have failed'); };
const code = async (promise) => (await failure(promise)).code;
/** One CLI as the only source, in a sandbox. */
function client(t, provider, conf = {}, settings = {}, more = {}) {
  const sb = sandbox(t, conf), p = build(t, { sb, settings: { TEXT_PROVIDER: provider, IMAGE_PROVIDER: 'agy', ...settings }, ...more }); t.after(() => p.db.close());
  const say = (prompt = 'look', o = {}) => p.ai.askJson({ route: p.ai.pick('text', { model: o.model }), prompt, images: PHOTOS, schema: ANALYSIS_SCHEMA, signal: o.signal });
  const draw = (prompt = 'a crop', o = {}) => p.ai.renderImage({ route: p.ai.pick('image', o), prompt, images: PHOTOS, aspectRatio: '3:4', signal: o.signal });
  return { ...p, sb, say, draw, jobs: () => { try { return readdirSync(path.join(p.dataDir, 'tmp')); } catch { return []; } }, free: () => assert.deepEqual([p.fake.calls.length, p.db.get('SELECT count(*) n FROM spend_events').n], [0, 0]) };
}
const noKeys = (env) => { const s = JSON.stringify(env); for (const v of Object.values(LEAKS).filter(Boolean)) assert.ok(!s.includes(v), v); assert.deepEqual(Object.keys(env).filter((k) => /KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|NODE_OPTIONS/.test(k)), []); };

test('the environment of a CLI is a list of what stays', () => {
  const base = { ...LEAKS, HOME: 'h', PATH: 'p', USER: 'u', XDG_CONFIG_HOME: 'c', XDG_SECRET: 's', CODEX_HOME: 'x', LANG: 'l' };
  assert.deepEqual(childEnv(base), { HOME: 'h', PATH: 'p', USER: 'u', XDG_CONFIG_HOME: 'c', LANG: 'l' }); assert.equal(childEnv(base, { CODEX_HOME: 'own' }).CODEX_HOME, 'own');
});
test('a program without one of the switches that shut it in is not used, and one that has them all is asked only once', async (t) => {
  for (const [provider, flags] of [['claude', ['--tools', '--setting-sources', '--safe-mode', '--strict-mcp-config', '--mcp-config', '--permission-mode', '--json-schema']], ['codex', ['--ephemeral', '--ignore-user-config', '--ignore-rules', '--disable', '--sandbox', '--output-schema']], ['agy', ['--include-default-customizations']]]) {
    const c = client(t, provider), runs = () => c.sb.cli().length + c.sb.starts().length + c.sb.lines('usage.log').length;
    for (const lacks of flags) { c.sb.setConf({ lacks }); const e = await failure(c.say()); assert.equal(e.code, 'flags', lacks); assert.match(e.message, /nothing was sent/); assert.ok(e.detail.endsWith(`missing ${lacks}`), e.detail); } assert.equal(runs(), 0); // not even its sign-in was asked for
    if (provider === 'agy') assert.equal(await code(c.draw()), 'flags'); else { c.sb.setConf({ helpExit: 1 }); assert.equal(await code(c.say()), 'flags'); }
    c.sb.setConf({}); const before = c.sb.helps().length; await c.say(); await c.say(); assert.equal(c.sb.helps().length, before + 1); noKeys(c.sb.helps().at(-1).env); forgetFlags(); await c.say(); assert.equal(c.sb.helps().length, before + 2); assert.deepEqual(c.jobs(), []); c.free();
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
test('claude: a tool that starts ends the run, and other failures are plain', async (t) => {
  const use = (name, type = 'tool_use') => ({ type: 'assistant', message: { content: [{ type, name, input: {} }] } }), c = client(t, 'claude', { lines: [use('Bash')], stay: true }), began = Date.now();
  assert.equal(await code(c.say()), 'policy'); assert.ok(Date.now() - began < 5000); c.sb.setConf({ lines: [use('web_search', 'server_tool_use')], stay: true }); assert.equal(await code(c.say()), 'policy');
  for (const [conf, want] of [[{ lines: [{ type: 'result', is_error: true, result: "You've hit your session limit" }], exit: 1 }, 'quota'], [{ lines: [], exit: 1, stderr: 'panic /srv/secret' }, 'crashed'], [{ lines: [] }, 'crashed'], [{ lines: [{ type: 'result', result: ' ' }] }, 'no_answer'], [{ lines: ['x'.repeat(3 * 1024 * 1024)] }, 'too_large']]) { c.sb.setConf(conf); const e = await failure(c.say()); assert.equal(e.code, want); assert.doesNotMatch(e.message, /secret/); }
  assert.deepEqual(c.jobs(), []); c.free();
});

// ---- codex ----
test('codex: signed in with ChatGPT is checked first, then the photos as files and every tool off', async (t) => {
  const { sb, say, jobs, free } = client(t, 'codex'); assert.equal(readAnalysis(await say('look at this')).face_shape, 'Oval');
  const [who, run] = sb.cli(); assert.deepEqual(who.args, ['login', 'status']); const { args } = run;
  for (const f of ['--ephemeral', '--skip-git-repo-check', '--ignore-user-config', '--ignore-rules']) assert.ok(args.includes(f), f); assert.deepEqual(args.flatMap((a, i) => (a === '--disable' ? [args[i + 1]] : [])), ['shell_tool', 'unified_exec', 'apps', 'browser_use', 'computer_use', 'image_generation', 'multi_agent']);
  assert.deepEqual(args.flatMap((a, i) => (a === '-c' ? [args[i + 1]] : [])), ['web_search="disabled"', 'mcp_servers={}', 'project_doc_max_bytes=0']); assert.equal(args[args.indexOf('--sandbox') + 1], 'read-only'); assert.equal(args[args.indexOf('-m') + 1], 'gpt-6-astra');
  assert.deepEqual(args.flatMap((a, i) => (a === '-i' ? [path.basename(args[i + 1])] : [])), ['image-1.jpg', 'image-2.jpg']); assert.deepEqual(['image-1.jpg', 'image-2.jpg'].map((f) => Buffer.from(run.files[f], 'latin1').toString('base64')), PHOTOS.map((p) => p.data)); assert.deepEqual(JSON.parse(run.files['schema.json']), ANALYSIS_SCHEMA.schema);
  assert.match(run.stdin, /^Use no tools.*look at this$/s); for (const r of [who, run]) noKeys(r.env); assert.deepEqual(jobs(), []); free();
});
test('codex: works from a private copy of the sign-in, the same one from the first check to the answer', async (t) => {
  const { sb, say, jobs } = client(t, 'codex', { swapAuth: codexAuth({ auth_mode: 'apikey', OPENAI_API_KEY: 'sk-swapped' }) }), original = readFileSync(sb.at('codex/auth.json'), 'latin1'); await say(); // the original is swapped while the sign-in is being checked
  const steps = [...sb.helps(), ...sb.cli()]; assert.deepEqual(steps.map((r) => r.args[0]), ['exec', 'login', 'exec']); assert.equal(new Set(steps.map((r) => r.cwd)).size, 1);
  for (const r of steps) { assert.equal(r.env.CODEX_HOME, path.join(r.cwd, 'codex-home')); assert.deepEqual(r.codexHome, { files: { 'auth.json': original }, mode: 0o600 }); } // no AGENTS.md, no settings, and nothing of the swap
  assert.match(readFileSync(sb.at('codex/auth.json'), 'utf8'), /sk-swapped/); assert.deepEqual(jobs(), []); assert.equal(await code(say()), 'auth'); // the next job does see it
});
test('codex: a sign-in file that is not a private ChatGPT one of our own is not used', async (t) => {
  const c = client(t, 'codex'), file = c.sb.at('codex/auth.json'), away = c.sb.at('elsewhere.json'), put = (text, mode = 0o600) => { rmSync(file, { recursive: true, force: true }); writeFileSync(file, text); chmodSync(file, mode); };
  for (const [what, make] of [
    ['a link', () => { writeFileSync(away, codexAuth(), { mode: 0o600 }); rmSync(file); symlinkSync(away, file); }], ['readable by all', () => put(codexAuth(), 0o644)], ['readable by the group', () => put(codexAuth(), 0o640)], ['missing', () => rmSync(file)], ['a folder', () => mkdirSync(file)],
    ['an API key', () => put(codexAuth({ auth_mode: 'apikey' }))], ['a key next to the sign-in', () => put(codexAuth({ OPENAI_API_KEY: 'sk-x' }))], ['no mode', () => put(codexAuth({ auth_mode: undefined }))], ['not JSON', () => put('oops')], ['null', () => put('null')], ['run out', () => put(codexAuth({}, -1))],
  ]) { make(); const e = await failure(c.say()); assert.equal(e.code, 'auth', what); assert.match(e.message, /nothing was sent/); }
  assert.deepEqual([c.sb.cli(), c.sb.helps(), c.jobs()], [[], [], []]); put(codexAuth({ OPENAI_API_KEY: '' })); await c.say(); c.free(); assert.equal(statSync(file).mode & 0o777, 0o600);
  const { CODEX_HOME, ...env } = c.sb.env, d = client(t, 'codex'); delete d.sb.env.CODEX_HOME; assert.equal(await code(d.say()), 'auth'); mkdirSync(d.sb.at('.codex')); writeFileSync(d.sb.at('.codex/auth.json'), codexAuth(), { mode: 0o600 }); await d.say(); // the usual place, when none is named
});
test('codex: a sign-in that could end during the job, or does not say when it ends, is not used', async (t) => {
  const c = client(t, 'codex'), put = (sb, text) => writeFileSync(sb.at('codex/auth.json'), text), token = (access_token) => codexAuth({ tokens: { access_token } }), claims = (text) => `x.${Buffer.from(text).toString('base64url')}.x`, soon = Math.floor(Date.now() / 1000) + 48 * 3600;
  for (const [what, text] of [
    ['no tokens', codexAuth({ tokens: undefined })], ['tokens null', codexAuth({ tokens: null })], ['no access token', codexAuth({ tokens: { refresh_token: 'r' } })], ...[null, '', 5, {}, 'x', 'x.y', `x..x`, `${claims(`{"exp":${soon}}`)}.x`, claims(`{"exp":${soon}}`).slice(0, -2), 'x.!!!.x', claims('not json'), claims(''), claims('null'), claims('[]'), claims('{}')].map((x) => [`token ${JSON.stringify(x)}`, token(x)]),
    ...[`"${soon}"`, 'true', 'null', '[]', '{}', 'NaN', 'Infinity', '1e999', '1e306', '-1', '0'].map((exp) => [`exp ${exp}`, token(claims(`{"exp":${exp}}`))]),
  ]) { put(c.sb, text); const e = await failure(c.say()); assert.equal(e.code, 'auth', what); assert.match(e.message, /nothing was sent/); }
  assert.deepEqual([c.sb.cli(), c.sb.helps(), c.jobs()], [[], [], []]);
  // The question may take timeoutMs, the two checks before it 15 seconds each, and 5 minutes stay on the clock.
  for (const [timeoutMs, short, enough] of [[20_000, 340, 380], [600_000, 920, 960]]) { const d = client(t, 'codex', {}, {}, { timeoutMs }); put(d.sb, codexAuth({}, short / 3600)); assert.equal(await code(d.say()), 'auth', `${short} s left of ${timeoutMs}`); assert.deepEqual(d.sb.cli(), []); put(d.sb, codexAuth({}, enough / 3600)); await d.say(); d.free(); }
});
test('codex: on an API key or signed out means nothing is sent; tools and unfinished turns are failures', async (t) => {
  for (const codexAuth of ['Logged in using an API key - sk-***', 'Not logged in', '']) { const c = client(t, 'codex', { codexAuth }); assert.equal(await code(c.say()), 'auth', codexAuth); assert.equal(c.sb.cli().length, 1); c.free(); }
  const item = (type, more = {}) => ({ type: 'item.started', item: { type, ...more } }), text = { type: 'item.completed', item: { type: 'agent_message', text: '{}' } }, c = client(t, 'codex');
  for (const [conf, want] of [[{ lines: [item('command_execution')], stay: true }, 'policy'], [{ lines: [item('mcp_tool_call')], stay: true }, 'policy'], [{ lines: [item('web_search')], stay: true }, 'policy'], [{ lines: [text] }, 'crashed'], [{ lines: [text, { type: 'turn.failed', error: { message: 'usage limit reached' } }] }, 'quota'], [{ lines: [text, { type: 'turn.completed' }], exit: 3 }, 'crashed']]) { c.sb.setConf(conf); assert.equal(await code(c.say()), want, JSON.stringify(conf)); }
});

// ---- agy, text ----
test('agy, a question: photos inline, no keys, the right command line, no files and no tools', async (t) => {
  const { sb, say, jobs, free } = client(t, 'agy'); assert.equal(readAnalysis(await say()).face_shape, 'Oval');
  const [s] = sb.starts(); assert.deepEqual(s.args, ['acp', '--include-default-customizations=false']); assert.match(s.cwd, /tmp\/run-\d+-[\w-]+$/); noKeys(s.env); assert.deepEqual([sb.prompts()[0].images, sb.prompts()[0].files], [PHOTOS.map((p) => p.data), {}]);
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
  for (const make of [() => writeFileSync(file, '{"modelProvider":"gemini"}'), () => writeFileSync(file, '{"modelProvider":{"type":"vertex"}}'), () => writeFileSync(file, '{ oops'), () => writeFileSync(file, '[]'), () => writeFileSync(file, 'null'), () => { rmSync(file); mkdirSync(file); }, () => { rmSync(file, { recursive: true }); writeFileSync(c.sb.at('fine.json'), '{}'); symlinkSync(c.sb.at('fine.json'), file); }]) { make(); for (const run of [c.say, c.draw]) assert.equal(await code(run()), 'auth', String(make)); }
  assert.deepEqual([c.sb.helps(), c.sb.lines('usage.log'), c.sb.starts()], [[], [], []]); for (const fine of ['{}', '{"modelProvider":""}', '{"permissions":{"allow":[]}}']) { rmSync(file); writeFileSync(file, fine); await c.say(); } c.free();
});
test('agy: only Gemini models that are one model', async (t) => {
  const c = client(t, 'agy', {}, { TEXT_MODELS: 'Gemini Nothing, Other maker, claude-x, Many hands', AGY_IMAGE_MODELS: 'Other maker' }); for (const model of ['Gemini Nothing', 'Other maker', 'claude-x', 'Many hands']) { const e = await failure(c.say('x', { model })); assert.equal(e.code, 'model'); assert.ok(e.message.includes(model)); } assert.equal(await code(c.draw('x', { model: 'Other maker' })), 'model'); assert.equal(c.sb.prompts().length, 0);
});
test('agy: one admission at a time over both kinds of work, and every place is given back', async (t) => {
  const c = client(t, 'agy', { remaining: 0.045, slowUsage: 80, delay: 400 }), got = await Promise.allSettled([c.say(), c.draw(), c.say()]); assert.deepEqual(got.map((x) => x.reason?.code), [undefined, undefined, 'quota']); // 4.5% left: room for two, not for a third
  assert.deepEqual(c.sb.lines('usage.log'), ['in', 'out', 'in', 'out', 'in', 'out']); c.sb.setConf({ remaining: 0.035 }); for (let i = 0; i < 2; i++) { await c.say(); assert.equal(await code(c.say('FAKE-CRASH')), 'crashed'); }
});

// ---- agy, pictures ----
test('agy, a picture: from copies of the photos in a folder of its own, asked for one yes at a time', async (t) => {
  const { sb, draw, jobs, free } = client(t, 'agy'), made = await draw('THE BRIEF'); assert.deepEqual([made.bytes.length, made.mime, made.ext], [9000, 'image/jpeg', 'jpg']);
  const [p] = sb.prompts(), [s] = sb.starts(); assert.deepEqual([p.images, p.files], [[], { 'image-1.jpg': 8000, 'image-2.jpg': 8000 }]); assert.ok(p.text.includes(JSON.stringify([`${s.cwd}/image-1.jpg`, `${s.cwd}/image-2.jpg`]))); assert.match(p.text, /AspectRatio: "3:4"[^]*Image 1 \(image-1\.jpg\), Image 2 \(image-2\.jpg\)[^]*THE BRIEF\nBRIEF END$/);
  assert.deepEqual(sb.lines('answers.log'), [{ outcome: 'selected', optionId: 'yes-1' }, { outcome: 'selected', optionId: 'yes-1' }]); noKeys(s.env); assert.deepEqual(jobs(), []); assert.equal((await draw('FAKE-NOPATH')).bytes.length, 9000); free(); // found also when its path is not named
});
test('agy, a picture: a yes that was not offered is not made up', async (t) => {
  const c = client(t, 'agy', { options: [{ optionId: 'a', kind: 'allow_always' }, { optionId: 'r', kind: 'reject_once' }] }); assert.equal(await code(c.draw()), 'no_image'); assert.deepEqual(c.sb.lines('answers.log'), [{ outcome: 'cancelled' }]);
});
test('agy, a picture: two drawings and no more, and a tool off the list ends it at once', async (t) => {
  const c = client(t, 'agy'); await c.draw('FAKE-LOOP'); assert.deepEqual(c.sb.json('more.json'), [true, false, false, false]); const began = Date.now();
  assert.equal(await code(c.draw('FAKE-START')), 'policy'); assert.ok(Date.now() - began < 1500); assert.equal(alive(c.sb.json('hang.json')[0]), false); await new Promise((r) => { setTimeout(r, 1100); }); assert.equal(existsSync(c.sb.at('damage')), false); // it ignores SIGTERM, so this was the hard kill
  assert.equal(await code(c.draw('FAKE-ROGUE')), 'policy'); assert.equal(await code(c.draw('FAKE-QUOTA')), 'quota'); assert.equal(await code(c.draw('FAKE-FLOOD')), 'too_large'); const e = await failure(c.draw('FAKE-CRASH')); assert.equal(e.code, 'crashed'); assert.ok(!/secret/.test(e.message) && /secret/.test(e.detail)); c.free();
});
test('agy: a timeout or a stop ends the whole process group, and nothing stays behind', async (t) => {
  let c = client(t, 'agy', {}, {}, { timeoutMs: 1500 }); assert.equal(await code(c.draw('FAKE-HANG')), 'timeout'); for (const pid of c.sb.json('hang.json')) assert.equal(alive(pid), false); assert.deepEqual(c.jobs(), []);
  c = client(t, 'agy'); const stop = new AbortController(), waiting = code(c.say('FAKE-HANG', { signal: stop.signal })); await until(() => existsSync(c.sb.at('hang.json'))); stop.abort(); assert.equal(await waiting, 'stopped'); for (const pid of c.sb.json('hang.json')) assert.equal(alive(pid), false); assert.deepEqual(c.jobs(), []);
});
test('agy: a picture that is no picture is refused', async (t) => { const c = client(t, 'agy'); writeFileSync(c.sb.at('made.jpg'), Buffer.alloc(9000)); assert.equal(await code(c.draw()), 'bad_image'); });
test('the gate proves itself before it is relied on', () => { checkGate(); });
test('findImage never returns our own photos or anything outside the session', (t) => {
  const sb = sandbox(t), jobDir = sb.at('job'); mkdirSync(jobDir); const given = [path.join(jobDir, 'image-1.jpg')], o = { sessionId: 's', jobDir, brainDir: sb.at('brain'), given }; for (const f of [given[0], sb.at('other.jpg')]) writeFileSync(f, 'x');
  assert.equal(findImage([`${given[0]} and ${sb.at('other.jpg')} /etc/x.jpg`], o), null); writeFileSync(path.join(jobDir, 'out.png'), 'x'); assert.equal(findImage([`[pic](${jobDir}/out.png).`], o), path.join(jobDir, 'out.png'));
});
test('classify', () => { for (const [s, c] of [['429 Too Many Requests', 'quota'], ['Out of prepaid AI credits', 'quota'], ['UNAUTHENTICATED', 'auth'], ['please sign in', 'auth'], ['model x does not exist: not found', 'model'], ['boom', 'crashed']]) assert.equal(classify(s), c, s); });

test('job folders of a server that is gone are cleared, with what it left running; those of a living one are not', async (t) => {
  const { dataDir, sb } = client(t, 'agy'), tmp = path.join(dataDir, 'tmp'), dead = await new Promise((r) => { const c = spawn(process.execPath, ['-e', '']); c.on('exit', () => r(c.pid)); });
  const folder = (pid, name) => { const d = path.join(tmp, `run-${pid}-${name}`); mkdirSync(d, { recursive: true }); return d; }, old = folder(dead, 'old'), mine = folder(process.pid, 'mine'), other = path.join(tmp, 'notes'); mkdirSync(other);
  const left = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1e3)'], { cwd: old, detached: true, stdio: 'ignore' }); t.after(() => { try { process.kill(left.pid, 'SIGKILL'); } catch { /* gone */ } });
  if (existsSync('/proc/self/stat')) { const stat = readFileSync(`/proc/${left.pid}/stat`, 'utf8'); writeFileSync(path.join(old, '.owner.json'), JSON.stringify({ serverPid: dead, childPid: left.pid, bin: process.execPath, childStart: stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19] })); }
  await cleanDeadJobDirs(dataDir); assert.deepEqual([existsSync(old), existsSync(mine), existsSync(other)], [false, true, true]); if (existsSync('/proc/self/stat')) assert.equal(alive(left.pid), false); await cleanDeadJobDirs(sb.at('nowhere'));
});
