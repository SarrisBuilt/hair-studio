import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { clientIp, isHttps, refuse } from '../src/app.mjs';
import { createAuth } from '../src/auth.mjs';
import { allowedHosts, readConfig } from '../src/config.mjs';
import { FRONT, WINDOWS, sandbox, serve, tempDir, until } from '../support/helpers.mjs';

const PASSWORD = 'correct horse', LAN = '192.168.1.50';
const refused = (env, words) => assert.throws(() => readConfig(env), (e) => { assert.match(e.message, words); return true; }, JSON.stringify(env));

test('settings: the defaults are this computer only, without a password', () => {
  const c = readConfig({}); assert.deepEqual([c.host, c.port, c.password, c.trustProxy, c.monthlyBudgetUsd], ['127.0.0.1', 3032, '', false, 10]);
  assert.deepEqual([...c.hosts], ['127.0.0.1:3032', 'localhost:3032', '[::1]:3032']); assert.deepEqual([c.ai.text.state, c.ai.image.state], ['disabled', 'disabled']);
  for (const HOST of ['localhost', '::1', '[::1]', ' 127.0.0.1 ', '']) assert.equal(readConfig({ HOST }).hosts.size, 3, HOST);
});
test('settings: nothing opens to a network without a password and a list of names', () => {
  for (const HOST of ['0.0.0.0', '::', '[::]', LAN, 'mybox.local', '127.0.0.1.evil.com', '0', '*']) refused({ HOST, ALLOWED_HOSTS: 'x' }, /APP_PASSWORD[\s\S]*ALLOWED_HOSTS/);
  refused({ HOST: LAN, APP_PASSWORD: 'short' }, /at least 8/); refused({ APP_PASSWORD: 'short' }, /at least 8/);
  for (const HOST of ['0.0.0.0', '::']) { refused({ HOST, APP_PASSWORD: PASSWORD }, /ALLOWED_HOSTS must say/); refused({ HOST, ALLOW_UNAUTHENTICATED_LAN: '1' }, /ALLOWED_HOSTS must say/); }
  refused({ TRUST_PROXY: '1' }, /password/); refused({ ALLOWED_HOSTS: 'hair.example.com' }, /password/); // loopback, but a proxy brings the outside in
  assert.ok(readConfig({ ALLOWED_HOSTS: 'localhost:8080' })); assert.ok(readConfig({ HOST: LAN, ALLOW_UNAUTHENTICATED_LAN: '1' })); refused({ HOST: LAN, ALLOW_UNAUTHENTICATED_LAN: '0' }, /password/);
  assert.deepEqual([...readConfig({ HOST: LAN, APP_PASSWORD: PASSWORD }).hosts], [`${LAN}:3032`]);
  assert.deepEqual([...readConfig({ HOST: '0.0.0.0', APP_PASSWORD: PASSWORD, ALLOWED_HOSTS: ` ${LAN}:3032, Hair.Example.com ` }).hosts], [`${LAN}:3032`, 'hair.example.com', 'hair.example.com:3032']);
  assert.deepEqual([...allowedHosts('fd00::1', 80, ['[fd00::2]'])], ['[fd00::1]:80', '[fd00::2]', '[fd00::2]:80']);
});
test('settings: what cannot be read is refused, not guessed', () => {
  for (const e of ['*', 'http://x', '*.example.com', 'a b', 'x:port', 'x/y']) refused({ APP_PASSWORD: PASSWORD, ALLOWED_HOSTS: e }, /not a host name/);
  for (const PORT of ['x', '0', '70000', '1.5']) refused({ PORT }, /PORT/); for (const MONTHLY_BUDGET_USD of ['ten', '-1', 'Infinity']) refused({ MONTHLY_BUDGET_USD }, /MONTHLY_BUDGET_USD/); assert.equal(readConfig({ MONTHLY_BUDGET_USD: '0' }).monthlyBudgetUsd, 0);
});

const SERVER = fileURLToPath(new URL('../src/server.mjs', import.meta.url));
/** The real server in its own process, with only the settings given here. Empty ones shadow a developer's own .env. */
function start(t, env) {
  const blank = Object.fromEntries(['GEMINI_API_KEY', 'HOST', 'PORT', 'ALLOWED_HOSTS', 'APP_PASSWORD', 'TRUST_PROXY', 'ALLOW_UNAUTHENTICATED_LAN', 'MONTHLY_BUDGET_USD'].map((k) => [k, '']));
  const child = spawn(process.execPath, [SERVER], { env: { PATH: process.env.PATH, ...blank, DATA_DIR: tempDir(t), ...env } }), run = { child, out: '', err: '' };
  child.stdout.on('data', (d) => { run.out += d; }); child.stderr.on('data', (d) => { run.err += d; });
  run.exit = new Promise((r) => { child.on('exit', r); }); t.after(() => child.kill('SIGKILL'));
  return run;
}
const freePort = async () => { const s = http.createServer(); await new Promise((r) => s.listen(0, '127.0.0.1', r)); const { port } = s.address(); await new Promise((r) => s.close(r)); return port; };
test('the server itself refuses to start open to the network, and says why', async (t) => {
  for (const env of [{ HOST: '0.0.0.0' }, { HOST: '0.0.0.0', APP_PASSWORD: PASSWORD }]) { const run = start(t, env); assert.equal(await run.exit, 1); assert.match(run.err, /did not start/); assert.match(run.err, /ALLOWED_HOSTS/); assert.ok(!run.err.includes(PASSWORD)); assert.equal(run.out, ''); }
});
test('the server starts, answers, says that the key is missing, and stops cleanly', async (t) => {
  const PORT = String(await freePort()), run = start(t, { PORT }); await until(() => run.out.includes('GEMINI_API_KEY')); assert.match(run.out, new RegExp(`http://127\\.0\\.0\\.1:${PORT}/`));
  const state = await (await fetch(`http://127.0.0.1:${PORT}/api/state`)).json(); assert.deepEqual([state.configured, state.budget.limit_usd], [false, 10]);
  run.child.kill('SIGTERM'); assert.equal(await run.exit, WINDOWS ? null : 0); // Windows cannot ask another program to stop, only end it
  assert.equal(run.err.replace(/.*(ExperimentalWarning|--trace-warnings).*\n/g, ''), '');
});

const req = (method, headers, remoteAddress = '127.0.0.1') => ({ method, headers, socket: { remoteAddress } });
test('who may call: exact names, and changes only from our own pages', () => {
  const me = `${LAN}:3032`, hosts = new Set([me]), ask = (method, headers, ...more) => refuse(req(method, headers), hosts, ...more);
  assert.equal(ask('GET', { host: me }), null); for (const host of [undefined, '', LAN, 'evil.com', 'evil.com:3032', `${me}.evil.com`, '127.0.0.1:3032']) assert.ok(ask('GET', { host }), String(host));
  for (const m of ['POST', 'PATCH', 'DELETE', 'PUT']) { assert.equal(ask(m, { host: me, origin: `http://${me}` }), null); assert.ok(ask(m, { host: me })); }
  for (const x of [{ origin: 'http://evil.com' }, { origin: 'null' }, { origin: `https://${me}` }, { origin: `http://${LAN}:3000` }, { origin: `http://${me}`, 'sec-fetch-site': 'cross-site' }, { origin: `http://${me}`, 'sec-fetch-site': 'same-site' }, { 'sec-fetch-site': 'none' }]) assert.ok(ask('POST', { host: me, ...x }), JSON.stringify(x));
  assert.equal(ask('POST', { host: me, 'sec-fetch-site': 'same-origin' }), null);
});
test('a proxy is believed only when it is ours and on this machine', () => {
  const host = 'hair.example.com', hosts = new Set([host]), h = { host, origin: `https://${host}`, 'x-forwarded-proto': 'https', 'x-forwarded-for': '6.6.6.6, 203.0.113.9' };
  for (const local of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) { assert.equal(refuse(req('POST', h, local), hosts, true), null); assert.equal(isHttps(req('GET', h, local), true), true); assert.equal(clientIp(req('GET', h, local), true), '203.0.113.9'); }
  for (const [r, trust] of [[req('POST', h, '192.168.1.9'), true], [req('POST', h), false], [req('POST', h), undefined], [req('POST', h, '172.17.0.1'), true]]) { assert.match(refuse(r, hosts, trust), /TRUST_PROXY/); assert.equal(isHttps(r, trust), false); assert.equal(clientIp(r, trust), r.socket.remoteAddress); }
  assert.ok(refuse(req('POST', { ...h, origin: `http://${host}` }), hosts, true)); assert.ok(refuse(req('POST', { ...h, host: 'evil.com', 'x-forwarded-host': host }), hosts, true)); assert.ok(refuse(req('POST', { ...h, 'x-forwarded-proto': 'http' }), hosts, true));
  assert.equal(clientIp(req('GET', { 'x-forwarded-for': 'nonsense' }), true), '127.0.0.1');
});

test('password: right and wrong, a cookie that cannot be made up, and an end after 30 days', () => {
  let t = 1e12; const auth = createAuth({ password: PASSWORD, now: () => t }), withCookie = (c) => ({ headers: { cookie: c } });
  for (const x of ['', 'wrong', `${PASSWORD} `, undefined, null, 5, [PASSWORD]]) assert.throws(() => auth.login(x, String(x)), { status: 401 });
  const set = auth.login(PASSWORD, 'a', true), pair = set.split(';')[0], [name, token] = pair.split('=');
  assert.match(set, /; HttpOnly; SameSite=Strict; Secure$/); assert.match(set, /Max-Age=2592000/); assert.doesNotMatch(auth.login(PASSWORD, 'a', false), /Secure/); assert.ok(!set.includes(PASSWORD));
  assert.equal(auth.signedIn(withCookie(`x=1; ${pair}; y=2`)), true);
  const [id, sig] = token.split('.'); for (const c of [undefined, '', `${name}=`, `${name}=${id}`, `${name}=${id}.${'A'.repeat(sig.length)}`, `${name}=${id}x.${sig}`, `${name}=${id}.${sig}x`, `other=${token}`, `x${pair}`]) assert.equal(auth.signedIn(withCookie(c)), false, String(c));
  assert.equal(createAuth({ password: PASSWORD, now: () => t }).signedIn(withCookie(pair)), false); // another run has another key
  t += 30 * 24 * 3600e3; assert.equal(auth.signedIn(withCookie(pair)), false);
  const again = auth.login(PASSWORD, 'a').split(';')[0]; assert.match(auth.logout(withCookie(again)), /Max-Age=0/); assert.equal(auth.signedIn(withCookie(again)), false);
});
test('password: 8 wrong tries from one address in 15 minutes, 60 from everywhere in an hour', () => {
  let t = 1e12; const auth = createAuth({ password: PASSWORD, now: () => t }), wrong = (ip) => { try { auth.login('nope', ip); } catch (e) { return e.status; } };
  for (let i = 0; i < 8; i++) assert.equal(wrong('a'), 401); assert.equal(wrong('a'), 429); assert.throws(() => auth.login(PASSWORD, 'a'), { status: 429 }); assert.ok(auth.login(PASSWORD, 'b')); // the others are not locked out
  t += 15 * 60e3; assert.ok(auth.login(PASSWORD, 'a')); for (let i = 0; i < 7; i++) wrong('c'); auth.login(PASSWORD, 'c'); assert.equal(wrong('c'), 401); // getting in clears the count
  t += 3600e3; for (let i = 0; i < 60; i++) assert.equal(wrong(`ip${i}`), 401); assert.equal(wrong('fresh'), 429); t += 3600e3; assert.equal(wrong('fresh'), 401);
});

test('signed out: the page loads, nothing else does; signing in and out over HTTP', async (t) => {
  const a = await serve(t, { password: PASSWORD }), get = (u) => a.call('GET', u);
  assert.deepEqual((await get('/api/auth/status')).body, { auth_required: true, authenticated: false });
  for (const u of ['/', '/app.js', '/styles.css', '/healthz']) assert.equal((await get(u)).status, 200, u);
  for (const [m, u] of [['GET', '/api/state'], ['GET', '/api/styles'], ['GET', '/media/photo/x/front'], ['POST', '/api/photo-sets'], ['POST', '/api/renders'], ['DELETE', '/api/photo-sets/x'], ['PATCH', '/api/renders/x'], ['GET', '/api/ai/settings'], ['POST', '/api/ai/settings'], ['POST', '/api/ai/connections/refresh']]) { const r = await a.call(m, u, m === 'POST' ? { front: FRONT } : null); assert.deepEqual([r.status, r.body.code], [401, 'auth'], u); }
  const no = await a.call('POST', '/api/auth/login', { password: 'nope' }); assert.deepEqual([no.status, no.headers.get('set-cookie')], [401, null]);
  assert.equal((await a.call('POST', '/api/auth/login', { password: PASSWORD }, { Origin: 'http://evil.com' })).status, 403); assert.equal((await a.call('POST', '/api/auth/login', { password: 'x'.repeat(5000) })).status, 413);
  assert.equal((await a.call('POST', '/api/auth/login', { password: PASSWORD })).status, 200); assert.equal((await get('/api/state')).status, 200); assert.equal((await get('/api/auth/status')).body.authenticated, true);
  const s = await a.addSet(); assert.equal((await get(s.front)).status, 200); const old = a.jar.cookie;
  await a.call('POST', '/api/auth/logout'); a.jar.cookie = old; assert.equal((await get('/api/state')).status, 401); assert.equal((await get(s.front)).status, 401);
  for (let i = 0; i < 9; i++) await a.call('POST', '/api/auth/login', { password: 'nope' }); assert.equal((await a.call('POST', '/api/auth/login', { password: PASSWORD })).status, 429);
});
test('signed out: the settings neither look at a sign-in nor change; signed in they do, from our own page only', async (t) => {
  const sb = sandbox(t), a = await serve(t, { sb, password: PASSWORD }), ask = (headers) => [a.call('GET', '/api/ai/settings', null, headers), a.call('POST', '/api/ai/connections/refresh', null, headers), a.call('POST', '/api/ai/settings', { text_subscriptions: { claude: true } }, headers)];
  assert.deepEqual((await Promise.all(ask())).map((r) => r.status), [401, 401, 401]); assert.deepEqual([sb.cli(), sb.starts(), a.db.allSettings()], [[], [], {}]); await a.call('POST', '/api/auth/login', { password: PASSWORD });
  assert.deepEqual((await Promise.all(ask({ Origin: 'http://evil.com' }).slice(1))).map((r) => r.status), [403, 403]); assert.deepEqual([sb.cli(), a.db.allSettings()], [[], {}]); assert.deepEqual((await Promise.all(ask())).map((r) => r.status), [200, 200, 200]); assert.equal(a.db.getSetting('ai_text_sub_enabled:claude'), '1');
});
test('without a password the app opens straight away', async (t) => { const a = await serve(t); assert.deepEqual((await a.call('GET', '/api/auth/status')).body, { auth_required: false, authenticated: true }); assert.equal((await a.call('GET', '/api/state')).status, 200); assert.equal((await a.call('POST', '/api/auth/login', { password: 'x' })).headers.get('set-cookie'), null); });

/** fetch will not send another Host, so these go out by hand. */
const raw = (a, headers, { method = 'GET', path = '/api/state', body } = {}) => new Promise((resolve, reject) => { const r = http.request({ host: '127.0.0.1', port: a.port, method, path, headers }, (res) => { res.resume(); resolve({ status: res.statusCode, cookie: res.headers['set-cookie']?.[0] }); }); r.on('error', reject); r.end(body); });
test('the running server: a rebound name is turned away, HTTPS counts only through a trusted proxy', async (t) => {
  const host = 'hair.example.com', body = JSON.stringify({ password: PASSWORD }), h = { Host: host, Origin: `https://${host}`, 'X-Forwarded-Proto': 'https', 'Content-Type': 'application/json' }, login = { method: 'POST', path: '/api/auth/login', body };
  const a = await serve(t, { password: PASSWORD, trustProxy: true, moreHosts: [host] }); assert.equal((await raw(a, { Host: 'evil.com' })).status, 403); assert.equal((await raw(a, { Host: 'evil.com' }, { path: '/' })).status, 403);
  const yes = await raw(a, h, login); assert.equal(yes.status, 200); assert.match(yes.cookie, /; Secure$/);
  const b = await serve(t, { password: PASSWORD, moreHosts: [host] }); assert.equal((await raw(b, h, login)).status, 403);
});
