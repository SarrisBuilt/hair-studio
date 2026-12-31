// Everything the tests share. No test ever reaches a provider: fetch and the three CLIs are always the stand-ins below.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createAi } from '../src/ai.mjs';
import { readAi } from '../src/ai-config.mjs';
import { createApp } from '../src/app.mjs';
import { createAuth } from '../src/auth.mjs';
import { forgetFlags } from '../src/cli-exec.mjs';
import { openDb } from '../src/db.mjs';
import { createFiles, sniff } from '../src/files.mjs';
import { createQueue } from '../src/queue.mjs';
import { createHandlers } from '../src/worker.mjs';

export const KEY = 'test-key-not-real-0123456789';
export const MODELS = { text: 'gemini-3.5-flash-lite', standard: 'gemini-3.1-flash-image', pro: 'gemini-3-pro-image' };

/** A JPEG header of the given size with padding: enough for every check that reads bytes. */
export function jpeg(width = 900, height = 1200, bytes = 8000) {
  const b = Buffer.alloc(bytes, 7);
  Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, ...Buffer.from('JFIF\0'), 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 255, width >> 8, width & 255]).copy(b);
  return b;
}
export const dataUrl = (buf, mime = 'image/jpeg') => `data:${mime};base64,${buf.toString('base64')}`;
/** Pictures told apart by their width, so a test can see which ones were sent, and in which order. */
export const WIDTH = { front: 900, side: 1000, ref: 700, made: 864 };
export const FRONT = dataUrl(jpeg(WIDTH.front)), SIDE = dataUrl(jpeg(WIDTH.side)), REF = dataUrl(jpeg(WIDTH.ref));

export const ANALYSIS = {
  style_group: 'mens', face_shape: 'oval',
  hair_profile: { color: 'brown', texture: 'wavy', density: 'medium', hairline: 'slightly high', current_length: '8 cm', summary: 'Good hair.' },
  recommendations: [0, 1, 2, 3, 4, 5].map((i) => ({ id: 'dup', name: `Cut ${i}`, category: i < 4 ? 'recommended' : 'Wildcard', length_group: i === 5 ? 'Long' : 'short', pitch: 'nice', why_it_fits: 'suits you', prompt: `prompt ${i}` })),
};
/** The eight lines every card has, and all that cards from before the color notes hold. */
export const BARBER = { summary: 's', sides_and_back: '2 to 3', fade_or_taper: 'mid', top_length_and_texture: '5 cm', hairline_and_neck: 'natural', styling_product: 'clay', daily_routine: ['dry', 'style'], barber_script: 'Mid fade please.' };
export const COLOR = { color_formula: 'Balayage from the cheekbones, level 8 gold, soft root.', color_swatches: [{ label: 'Base / Root', salon_code: '5N / 5.0 Natural Brown', hex: '#5A3E2B' }, { label: 'Highlights', salon_code: '8G / 8.3 Warm Honey Blonde', hex: '#c89d66' }] };

export const USAGE = { promptTokenCount: 1000, candidatesTokenCount: 500, thoughtsTokenCount: 100 };
export const textAnswer = (text, more = {}) => Response.json({ candidates: [{ content: { parts: [{ text: 'thinking about it', thought: true }, { text }] }, finishReason: 'STOP' }], usageMetadata: USAGE, ...more });
export const imageAnswer = (bytes = jpeg(WIDTH.made, 1152, 9000)) => Response.json({ candidates: [{ content: { parts: [{ text: 'Here it is' }, { inlineData: { mimeType: 'image/png', data: bytes.toString('base64') } }] }, finishReason: 'STOP' }], usageMetadata: USAGE });
export const errorAnswer = (status, message, more = {}) => Response.json({ error: { code: status, message, ...more } }, { status });
/** A fetch that never answers and ends only when it is told to stop, like the real one. */
export const hang = (url, { signal }) => new Promise((_, reject) => { signal.addEventListener('abort', () => reject(signal.reason)); });

/** Gemini without Gemini. Set `answer` to a function to decide what the next calls get; it may return undefined for the normal answer. */
export function fakeGemini() {
  const fake = { calls: [], answer: null, fetch: null };
  fake.fetch = async (url, init) => {
    const body = JSON.parse(init.body), parts = body.contents[0].parts, pictures = parts.filter((p) => p.inlineData);
    const call = { url, init, body, text: parts.at(-1).text, kind: body.generationConfig.responseModalities ? 'image' : 'text', model: /models\/(.+):generateContent$/.exec(url)[1], widths: pictures.map((p) => sniff(Buffer.from(p.inlineData.data, 'base64')).width) };
    fake.calls.push(call);
    const own = await Promise.race([fake.answer?.(call, init), hang(url, init)]); if (own) return own; // a held answer still ends when the call is stopped
    if (call.kind === 'image') return imageAnswer();
    return textAnswer(JSON.stringify(call.text.includes('barber_script') ? BARBER : ANALYSIS));
  };
  fake.texts = () => fake.calls.map((c) => c.text);
  return fake;
}

export function tempDir(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'hair-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  return dir;
}
/** Keys of every kind in the server's own environment. None of them may ever reach a CLI. */
export const LEAKS = { GEMINI_API_KEY: 'leak-1-gemini', GOOGLE_API_KEY: 'leak-2-google', OPENAI_API_KEY: 'leak-3-openai', ANTHROPIC_API_KEY: 'leak-4-anthropic', AI_API_KEY: 'leak-5-any', GOOGLE_APPLICATION_CREDENTIALS: 'leak-6', ANTHROPIC_AUTH_TOKEN: 'leak-7', CODEX_API_KEY: 'leak-8', APP_PASSWORD: 'leak-9', NODE_OPTIONS: '' };
/** A sign-in token as text: header and claims are JSON text, whatever is in them. */
export const jwt = (claims, header = '{"alg":"RS256","typ":"JWT"}') => [header, claims, 'signature'].map((s) => Buffer.from(s).toString('base64url')).join('.');
/** What codex keeps for a ChatGPT sign-in, with a token that lasts for `hours`. */
export const codexAuth = (more = {}, hours = 48) => JSON.stringify({ auth_mode: 'chatgpt', OPENAI_API_KEY: null, tokens: { access_token: jwt(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + hours * 3600 })), refresh_token: 'r' }, ...more });
/** The 15 Gemini models agy lists on a Team plan, next to two it may not use here. */
export const AGY_MODELS = [...['Neon', 'Helium', 'Hydrogen'].flatMap((m) => ['Low', 'Medium', 'High', 'XHigh'].map((e) => [m, e])), ...['Low', 'Medium', 'High'].map((e) => ['Carbon', e])].map(([m, e]) => ({ modelId: `gemini-${m}-${e}`.toLowerCase(), name: `Gemini ${m} (${e})` }));
export const OTHER_MODELS = [{ modelId: 'claude-x', name: 'Other maker' }, { modelId: 'gemini-neon-orchestrator', name: 'Gemini Neon Orchestrator' }];
/** A home folder with agy, claude and codex in its PATH, all of them stand-ins and signed in. conf steers what they do. */
export function sandbox(t, conf = {}) {
  forgetFlags(); // they go by the same names in every sandbox
  const home = tempDir(t), bin = path.join(home, 'bin'), at = (f) => path.join(home, f); mkdirSync(bin);
  for (const [name, file] of [['agy', 'fake-agy.mjs'], ['claude', 'fake-cli.mjs'], ['codex', 'fake-cli.mjs']]) { writeFileSync(path.join(bin, name), `#!${process.execPath}\nimport(${JSON.stringify(new URL(file, import.meta.url).href)});\n`); chmodSync(path.join(bin, name), 0o755); }
  const setConf = (c) => writeFileSync(at('fake.json'), JSON.stringify(c)); setConf(conf);
  writeFileSync(at('made.jpg'), jpeg(WIDTH.made, 1152, 9000)); writeFileSync(at('analysis.json'), JSON.stringify(ANALYSIS)); writeFileSync(at('barber.json'), JSON.stringify(BARBER));
  mkdirSync(at('codex')); writeFileSync(at('codex/auth.json'), codexAuth(), { mode: 0o600 }); writeFileSync(at('codex/AGENTS.md'), 'personal rules');
  const lines = (f) => (existsSync(at(f)) ? readFileSync(at(f), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
  return { home, at, setConf, lines, starts: () => lines('starts.log'), prompts: () => lines('prompts.log'), cli: () => lines('cli.log'), helps: () => lines('help.log'), json: (f) => JSON.parse(readFileSync(at(f), 'utf8')),
    env: { ...LEAKS, HOME: home, PATH: `${bin}:${path.dirname(process.execPath)}:/usr/bin:/bin`, USER: 'test', LANG: 'C', CODEX_HOME: at('codex'), XDG_CONFIG_HOME: at('config') } };
}
export const alive = (pid) => { try { process.kill(pid, 0); return !/^State:\s+Z/m.test(readFileSync(`/proc/${pid}/status`, 'utf8')); } catch { return false; } };

/** settings: the AI part of .env. sb: a sandbox, for the CLIs. */
export function build(t, { dataDir = tempDir(t), fake = fakeGemini(), apiKey = KEY, settings = { GEMINI_API_KEY: apiKey }, sb, monthlyBudgetUsd = 100, handlers, log = () => {}, timeoutMs = 20_000 } = {}) {
  const files = createFiles(dataDir), db = openDb(path.join(dataDir, 'hair.db'));
  const ai = createAi({ config: readAi(settings), db, monthlyBudgetUsd, fetchImpl: fake.fetch, dataDir: files.root, env: sb?.env ?? {}, timeoutMs, log });
  const queue = createQueue({ db, handlers: handlers ?? createHandlers({ db, files, ai }), log });
  return { files, db, ai, queue, fake, sb, dataDir };
}
/** The whole app on a loopback port, with a small client that behaves like the phone's browser, cookies included. */
export async function serve(t, { password, trustProxy, moreHosts = [], log = () => {}, ...opts } = {}) {
  const parts = build(t, { ...opts, log }), hosts = new Set(moreHosts), auth = createAuth({ password });
  const app = createApp({ ...parts, auth, hosts, trustProxy, log });
  await new Promise((r) => app.listen(0, '127.0.0.1', r));
  const { port } = app.address(), origin = `http://127.0.0.1:${port}`; hosts.add(`127.0.0.1:${port}`);
  parts.queue.open();
  t.after(async () => { app.closeAllConnections(); app.close(); await parts.queue.close(); parts.db.close(); });
  const jar = { cookie: '' };
  const send = async (url, o = {}) => {
    const res = await fetch(origin + url, { ...o, headers: { Origin: origin, ...(jar.cookie ? { Cookie: jar.cookie } : {}), ...o.headers } });
    const set = res.headers.get('set-cookie'); if (set) jar.cookie = set.split(';')[0];
    return res;
  };
  const call = async (method, url, body, headers = {}) => {
    const res = await send(url, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text(); let json = null; try { json = JSON.parse(text); } catch { /* a file */ }
    return { status: res.status, body: json, text, headers: res.headers };
  };
  const settle = () => until(() => parts.db.get("SELECT count(*) n FROM jobs WHERE status IN ('queued','running')").n === 0);
  const cut = async (id) => (await call('GET', '/api/state')).body.renders.find((r) => r.id === id);
  const firstSet = async () => (await call('GET', '/api/state')).body.photo_sets[0];
  const state = async () => (await call('GET', '/api/state')).body;
  const addSet = async (b = {}) => (await call('POST', '/api/photo-sets', { front: FRONT, ...b })).body;
  const addCut = async (s, b = {}) => (await call('POST', '/api/renders', { photo_set_id: s.id, mode: 'preset', style_key: 'buzz-mid-fade', ...b })).body;
  return { ...parts, app, port, origin, jar, send, call, settle, state, cut, firstSet, addSet, addCut };
}
export async function until(fn, ms = 10_000) { for (const end = Date.now() + ms; Date.now() < end;) { if (await fn()) return; await new Promise((r) => setTimeout(r, 10)); } throw new Error('waited too long'); }
