// The web side: who may call, what they may ask for, and what they get to see.
import http from 'node:http';
import { createReadStream, readFileSync, statSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AppError, publicMessage } from './errors.mjs';
import { decodeUpload, MIME } from './files.mjs';
import { BARBER_FIELDS, CHIPS_MENS, CHIPS_WOMENS } from './prompts.mjs';
import { STYLES, groupOf, groupOfRender, styleByKey } from './styles.mjs';

const PUBLIC = fileURLToPath(new URL('../public/', import.meta.url));
const STATIC = { '/': ['index.html', 'text/html; charset=utf-8'], '/app.js': ['app.js', 'text/javascript; charset=utf-8'], '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
  '/icon.svg': ['icon.svg', 'image/svg+xml'], '/manifest.webmanifest': ['manifest.webmanifest', 'application/manifest+json'] };
const HEADERS = {
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:; connect-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cross-Origin-Resource-Policy': 'same-origin', 'X-Frame-Options': 'DENY',
};
const MAX_BODY = 36 * 1024 * 1024; // two photos at their limit, as base64
const BEARDS = ['keep', 'stubble', 'full', 'clean'];
const GROUPS = ['auto', 'mens', 'womens'];
const QUALITIES = ['standard', 'pro'];

/** Only a proxy on this same machine is believed, and only when TRUST_PROXY says there is one. */
const viaProxy = (req, trustProxy) => trustProxy === true && ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket?.remoteAddress);
export const isHttps = (req, trustProxy) => viaProxy(req, trustProxy) && req.headers['x-forwarded-proto'] === 'https';
/** Who is asking, for counting wrong passwords. The last address in the list is the one our own proxy added. */
export function clientIp(req, trustProxy) {
  const last = viaProxy(req, trustProxy) ? String(req.headers['x-forwarded-for'] ?? '').split(',').at(-1).trim() : '';
  return isIP(last) ? last : req.socket?.remoteAddress ?? '';
}
/** null when the request may go on, else why not. */
export function refuse(req, hosts, trustProxy = false) {
  const { host, origin } = req.headers, site = req.headers['sec-fetch-site'];
  if (!hosts.has(host)) return 'This address is not served here. If it is yours, add it to ALLOWED_HOSTS in .env and restart.';
  if (req.method === 'GET' || req.method === 'HEAD') return null;
  const other = 'Requests from other sites are not allowed.';
  if (site !== undefined && site !== 'same-origin') return other;
  if (origin === undefined) return site === 'same-origin' ? null : other; // a browser always sends at least one of the two
  if (origin === `${isHttps(req, trustProxy) ? 'https' : 'http'}://${host}`) return null;
  return origin === `https://${host}` ? 'This page came over HTTPS through a proxy that is not trusted yet. See TRUST_PROXY in the README.' : other;
}

async function readJson(req, max = MAX_BODY) {
  if (!/^application\/json\b/i.test(req.headers['content-type'] ?? '')) throw new AppError(415, 'Send JSON.');
  if (Number(req.headers['content-length']) > max) throw new AppError(413, 'That is too large to upload.');
  const parts = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > max) throw new AppError(413, 'That is too large to upload.'); parts.push(c); }
  let body; try { body = JSON.parse(Buffer.concat(parts).toString('utf8') || '{}'); } catch { throw new AppError(400, 'That request could not be read.'); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new AppError(400, 'That request could not be read.');
  return body;
}
function text(v, what, max, { required = true } = {}) {
  const s = typeof v === 'string' ? v.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim() : '';
  if (!s && required) throw new AppError(400, `Add ${what} first.`);
  if (s.length > max) throw new AppError(400, `Keep ${what} under ${max} characters.`);
  return s;
}
function readGroup(v) { if (!GROUPS.includes(v)) throw new AppError(400, "Pick men's or women's cuts."); return v; }

/** hosts: every Host header that is answered. */
export function createApp({ db, files, queue, ai, auth, hosts, trustProxy = false, log = console.error }) {
  const need = (row) => { if (!row) throw new AppError(404, 'That is not here any more.'); return row; };
  const set = (id) => need(db.photoSet(id)), render = (id) => need(db.render(id));
  const jsonOf = (s) => (s ? JSON.parse(s) : null);

  // ---- what the phone sees: never a file path ----
  const stamp = (rel) => (rel ? Math.round(statSync(files.abs(rel), { throwIfNoEntry: false })?.mtimeMs ?? 0) : 0);
  const media = (kind, id, angle, rel) => (rel ? `/media/${kind}/${id}/${angle}?v=${stamp(rel)}` : null);
  const showSet = (s) => ({ id: s.id, label: s.label, style_group: s.style_group || 'auto', front: media('photo', s.id, 'front', s.front_path), side: media('photo', s.id, 'side', s.side_path), analysis: jsonOf(s.analysis_json), analysis_status: s.analysis_status, analysis_error: s.analysis_error, created_at: s.created_at });
  function showRender(r) {
    const options = JSON.parse(r.options_json);
    return { id: r.id, photo_set_id: r.photo_set_id, parent_render_id: r.parent_render_id, mode: r.mode, style_key: r.style_key, style_name: r.style_name, style_group: groupOfRender(r), tweak: options.tweak ?? null, request: r.mode === 'custom' ? r.prompt : null, options,
      front: media('render', r.id, 'front', r.front_out_path), side: media('render', r.id, 'side', r.side_out_path), ref: media('render', r.id, 'ref', r.ref_image_path),
      status: r.status, error: r.error, is_favorite: !!r.is_favorite, barber_notes: jsonOf(r.barber_notes_json), barber_status: r.barber_status,
      barber_error: r.barber_status === 'failed' ? db.get("SELECT error FROM jobs WHERE target_id = ? AND kind = 'barber' ORDER BY created_at DESC, rowid DESC LIMIT 1", r.id)?.error ?? null : null,
      created_at: r.created_at };
  }
  const trashOf = (r) => [r.ref_image_path, r.front_out_path, r.side_out_path];
  // Photo sets and cuts on their way out. Nothing new may start on them while the old work is being stopped.
  const deleting = new Set();
  const staying = (...ids) => { if (ids.some((id) => deleting.has(id))) throw new AppError(409, 'That is being deleted.', 'deleting'); };
  const stayingRender = (r) => { staying(r.id, r.photo_set_id); return r; };
  async function whileDeleting(id, fn) { deleting.add(id); try { return await fn(); } finally { deleting.delete(id); } }
  const activeJobs = () => db.get("SELECT count(*) n FROM jobs WHERE status IN ('queued','running')").n;
  /** What a request says about its AI, with the route of the last job of these kinds for the same photos or cut (id). */
  function wants(what, b, { kinds = [], id, quality } = {}) {
    const before = id ? jsonOf(db.get(`SELECT input_json FROM jobs WHERE target_id = ? AND kind IN (${kinds.map(() => '?').join(',')}) ORDER BY created_at DESC, rowid DESC LIMIT 1`, id, ...kinds)?.input_json)?.route : undefined;
    return { mode: b[`${what}_mode`], provider: b[`${what}_provider`], model: b[`${what}_model`], effort: b[`${what}_effort`], quality, before };
  }
  const textWants = (b, kind, id) => wants('text', b, { kinds: [kind], id }), imageWants = (b, quality, from) => wants('image', b, { kinds: ['render', 'tweak'], id: from, quality });
  /**
   * Where a new job goes: { route }, checked now and kept with the job. Without a source in the request it goes where the last job
   * of these kinds went, or is turned away when that is gone. It never moves to the source in use by now: that could be a bill.
   * ai.prepare comes first in each of these requests: it may take a moment, and nothing may change between the checks and the saving.
   */
  const textRoute = (...a) => ({ route: ai.pick('text', textWants(...a)) }), imageRoute = (b, quality, from) => ({ route: ai.pick('image', imageWants(b, quality, from)) });
  const asksText = (b) => ['mode', 'provider', 'model', 'effort'].some((k) => b[`text_${k}`] !== undefined);
  /** What a picture costs with the source in use. null on a subscription, which has no price here. */
  function imagePrices({ current, sources }) { const s = sources.find((x) => x.provider === current?.provider); return s?.usd ? { standard: s.usd[s.standardModel], pro: s.usd[s.proModel] } : null; }
  const go = (status, body) => { queue.pump(); return { status, body }; };

  function readOptions(o = {}, photoSet, style) {
    if (o === null || typeof o !== 'object') throw new AppError(400, 'Those options could not be read.');
    const beardMode = o.beardMode ?? 'keep';
    if (!BEARDS.includes(beardMode)) throw new AppError(400, 'Pick one of the beard options.');
    const quality = o.quality ?? ai.status.image.current?.quality ?? 'standard';
    if (!QUALITIES.includes(quality)) throw new AppError(400, 'Pick Standard or Pro quality.');
    const styleGroup = groupOf(photoSet, style?.key);
    return {
      lockNaturalHair: o.lockNaturalHair !== false,
      allowGrowOut: o.allowGrowOut === true || !!style?.allowGrowOutDefault, // a long style cannot be shown without it
      allowColor: !!style?.allowColorDefault,
      beardMode: styleGroup === 'womens' ? 'keep' : beardMode,
      styleGroup, quality,
      renderSide: !!photoSet.side_path && o.renderSide !== false,
    };
  }

  // A fourth entry, true, marks what works without signing in.
  const routes = [
    ['GET', '/healthz', () => ({ status: 200, body: { ok: true } }), true],
    ['GET', '/api/auth/status', (req) => ({ status: 200, body: { auth_required: auth.required, authenticated: auth.signedIn(req) } }), true],
    ['POST', '/api/auth/login', async (req) => {
      const { password } = await readJson(req, 4096);
      return { status: 200, body: { ok: true }, cookie: auth.required ? auth.login(password, clientIp(req, trustProxy), isHttps(req, trustProxy)) : undefined };
    }, true],
    ['POST', '/api/auth/logout', (req) => ({ status: 200, body: { ok: true }, cookie: auth.required ? auth.logout(req, isHttps(req, trustProxy)) : undefined }), true],
    ['GET', '/api/styles', () => ({ status: 200, body: { styles: STYLES.map(({ prompt, ...s }) => s), tweaks: { mens: Object.keys(CHIPS_MENS), womens: Object.keys(CHIPS_WOMENS) } } })],
    ['GET', '/api/state', () => {
      const { status } = ai;
      return { status: 200, body: { active_jobs: activeJobs(), configured: status.text.state === 'ready' && status.image.state === 'ready', ai: status, budget: ai.budget(), image_usd: imagePrices(status.image),
        photo_sets: db.all('SELECT * FROM photo_sets ORDER BY created_at DESC, rowid DESC').map(showSet), renders: db.all('SELECT * FROM renders ORDER BY created_at DESC, rowid DESC').map(showRender) } };
    }],
    ['GET', '/api/ai/settings', async () => ({ status: 200, body: await ai.settings() })],
    ['POST', '/api/ai/connections/refresh', async () => ({ status: 200, body: await ai.settings({ fresh: true }) })],
    ['POST', '/api/ai/settings', async (req) => ({ status: 200, body: await ai.save(await readJson(req, 16_384)) })],

    ['POST', '/api/photo-sets', async (req) => {
      const b = await readJson(req); if (asksText(b)) { await ai.prepare('text', textWants(b)); textRoute(b); } // a bad choice is turned away before anything is saved
      const label = text(b.label, 'a name', 40, { required: false }) || new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric' }), style_group = readGroup(b.style_group ?? 'auto');
      const front = decodeUpload(b.front, 'front photo'), side = b.side ? decodeUpload(b.side, 'side photo') : null, id = randomUUID();
      const row = db.addPhotoSet({ id, label, style_group, front_path: files.savePhoto('photos', `${id}-front`, front), side_path: side && files.savePhoto('photos', `${id}-side`, side) });
      return { status: 201, body: showSet(set(row.id)) };
    }],
    ['PATCH', '/api/photo-sets/:id', async (req, id) => {
      const b = await readJson(req), s = set(id), change = {};
      if ('label' in b) change.label = text(b.label, 'a name', 40);
      if ('style_group' in b) change.style_group = readGroup(b.style_group);
      if (b.side) {
        if (s.side_path) throw new AppError(409, 'This set already has a side photo. Start a new set to use another one.');
        change.side_path = files.savePhoto('photos', `${id}-side`, decodeUpload(b.side, 'side photo'));
      }
      if (Object.keys(change).length) db.setPhotoSet(id, change);
      return { status: 200, body: showSet(set(id)) };
    }],
    ['DELETE', '/api/photo-sets/:id', async (req, id) => {
      set(id); staying(id);
      const renders = () => db.all('SELECT * FROM renders WHERE photo_set_id = ?', id);
      return whileDeleting(id, async () => {
        await queue.cancel([id, ...renders().map((r) => r.id)]);
        const s = set(id), trash = [s.front_path, s.side_path, ...renders().flatMap(trashOf)]; // read now: stopped work may have left files since
        db.run('DELETE FROM photo_sets WHERE id = ?', id); files.remove(...trash);
        return go(200, { ok: true });
      });
    }],
    ['POST', '/api/photo-sets/:id/analyze', async (req, id) => {
      const b = await readJson(req); await ai.prepare('text', textWants(b, 'analyze', id));
      const s = set(id); staying(id); const route = textRoute(b, 'analyze', id);
      if (!['queued', 'running'].includes(s.analysis_status)) db.tx(() => { db.setPhotoSet(id, { analysis_status: 'queued', analysis_error: null }); db.addJob('analyze', id, route); });
      return go(202, showSet(set(id)));
    }],

    ['POST', '/api/renders', async (req) => {
      const b = await readJson(req); await ai.prepare('image', imageWants(b));
      const s = set(String(b.photo_set_id ?? '')), id = randomUUID(); let row;
      staying(s.id); const route = imageRoute(b, b.options?.quality);
      if (b.mode === 'preset') {
        const st = styleByKey(b.style_key); if (!st) throw new AppError(400, 'That style is not in the library.');
        row = { mode: 'preset', style_key: st.key, style_name: st.name, prompt: st.prompt, options: readOptions(b.options, s, st) };
      } else if (b.mode === 'ai_pick') {
        const a = jsonOf(s.analysis_json), p = a?.recommendations.find((r) => r.id === b.pick_id); if (!p) throw new AppError(400, 'That pick is not on this photo set any more.');
        if (s.style_group !== 'auto' && s.style_group !== a.style_group) throw new AppError(409, 'Analyze again to get picks for this group.');
        row = { mode: 'ai_pick', style_key: p.id, style_name: p.name, prompt: p.prompt, options: readOptions(b.options, s, { allowGrowOutDefault: p.length_group === 'long' }) };
      } else if (b.mode === 'custom') row = { mode: 'custom', style_name: 'Custom cut', prompt: text(b.prompt, 'a description', 800), options: readOptions(b.options, s) };
      else if (b.mode === 'steal') {
        const ref = decodeUpload(b.ref, 'reference photo');
        row = { mode: 'steal', style_name: 'Stolen cut', prompt: text(b.prompt, 'the note', 400, { required: false }) || 'The haircut in the reference photo, matched as closely as their own hair allows.', options: readOptions(b.options, s), ref_image_path: files.savePhoto('refs', id, ref) };
      } else throw new AppError(400, 'Pick a style first.');
      const { options, ...rest } = row;
      db.tx(() => { db.addRender({ id, photo_set_id: s.id, ...rest, options_json: JSON.stringify(options) }); db.addJob('render', id, route); });
      return go(202, showRender(render(id)));
    }],
    ['POST', '/api/renders/:id/tweak', async (req, pid) => {
      const b = await readJson(req); await ai.prepare('image', imageWants(b, undefined, pid));
      const p = stayingRender(render(pid)), tweak = text(b.instruction, 'the change', 400), id = randomUUID();
      if (!p.front_out_path) throw new AppError(409, 'Wait until this cut is finished, then change it.');
      const s = set(p.photo_set_id), was = JSON.parse(p.options_json), options = { ...was, tweak, styleGroup: groupOfRender(p), renderSide: !!s.side_path && was.renderSide }, route = imageRoute(b, was.quality, pid);
      db.tx(() => { db.addRender({ id, photo_set_id: s.id, parent_render_id: p.id, mode: 'tweak', style_key: p.style_key, style_name: p.style_name, prompt: p.prompt, options_json: JSON.stringify(options) }); db.addJob('tweak', id, route); });
      return go(202, showRender(render(id)));
    }],
    ['POST', '/api/renders/:id/retry', async (req, id) => {
      const b = await readJson(req); await ai.prepare('image', imageWants(b, undefined, id));
      const r = stayingRender(render(id)), options = JSON.parse(r.options_json);
      staying(r.parent_render_id); const route = imageRoute(b, options.quality, id);
      const sideMissing = r.status === 'done' && !r.side_out_path && !!set(r.photo_set_id).side_path; // failed there, or the side photo came later
      if (r.status !== 'failed' && !sideMissing) throw new AppError(409, 'There is nothing to retry here.');
      db.tx(() => { db.setRender(id, { status: 'queued', error: null, ...(sideMissing ? { options_json: JSON.stringify({ ...options, renderSide: true }) } : {}) }); db.addJob(r.mode === 'tweak' ? 'tweak' : 'render', id, route); });
      return go(202, showRender(render(id)));
    }],
    ['PATCH', '/api/renders/:id', async (req, id) => {
      const b = await readJson(req), r = render(id), change = {};
      if ('is_favorite' in b) change.is_favorite = b.is_favorite === true ? 1 : 0;
      if ('barber_notes' in b) {
        const notes = jsonOf(r.barber_notes_json);
        if (!notes || !b.barber_notes || typeof b.barber_notes !== 'object') throw new AppError(409, 'There are no notes to edit yet.');
        for (const [k, v] of Object.entries(b.barber_notes)) { if (!BARBER_FIELDS.includes(k)) throw new AppError(400, 'That note does not exist.'); notes[k] = text(v, 'the note', 1500, { required: false }); }
        change.barber_notes_json = JSON.stringify(notes);
      }
      if (Object.keys(change).length) db.setRender(id, change);
      return { status: 200, body: showRender(render(id)) };
    }],
    ['DELETE', '/api/renders/:id', async (req, id) => {
      stayingRender(render(id));
      // A change draws from the cut it came from until its last view is done. (Notes being written for it do not.)
      if (db.get(`SELECT 1 FROM renders r WHERE r.parent_render_id = ? AND (r.status IN ('queued','rendering_front','rendering_side')
        OR EXISTS (SELECT 1 FROM jobs j WHERE j.target_id = r.id AND j.kind <> 'barber' AND j.status IN ('queued','running')))`, id)) throw new AppError(409, 'Wait until the tweaked version finishes before deleting this cut.');
      return whileDeleting(id, async () => {
        await queue.cancel([id]);
        const trash = trashOf(render(id));
        db.run('DELETE FROM renders WHERE id = ?', id); files.remove(...trash);
        return go(200, { ok: true });
      });
    }],
    ['POST', '/api/renders/:id/barber', async (req, id) => {
      const b = await readJson(req); await ai.prepare('text', textWants(b, 'barber', id));
      const r = stayingRender(render(id)), route = textRoute(b, 'barber', id);
      if (!r.front_out_path) throw new AppError(409, 'Wait until this cut is finished.');
      if (!['queued', 'running'].includes(r.barber_status)) db.tx(() => { db.setRender(id, { barber_status: 'queued' }); db.addJob('barber', id, route); });
      return go(202, showRender(render(id)));
    }],

    ['GET', '/media/:kind/:id/:angle', (req, kind, id, angle) => {
      const row = kind === 'photo' ? set(id) : kind === 'render' ? render(id) : need(null);
      const column = { photo: { front: 'front_path', side: 'side_path' }, render: { front: 'front_out_path', side: 'side_out_path', ref: 'ref_image_path' } }[kind];
      return { file: files.abs(need(Object.hasOwn(column, angle) ? row[column[angle]] : null)) };
    }],
  ].map(([method, pattern, run, open = false]) => ({ method, run, open, re: new RegExp(`^${pattern.replace(/:(\w+)/g, '([\\w-]{1,64})')}$`) }));

  function sendFile(req, res, file) {
    const st = statSync(file, { throwIfNoEntry: false }); if (!st) throw new AppError(404, 'That is not here any more.');
    res.writeHead(200, { ...HEADERS, 'Content-Type': MIME[path.extname(file).slice(1)] ?? 'application/octet-stream', 'Cache-Control': 'no-store', 'Content-Length': st.size });
    if (req.method === 'HEAD') return res.end();
    createReadStream(file).on('error', () => res.destroy()).pipe(res);
  }

  const server = http.createServer(async (req, res) => {
    const json = (status, body, cookie) => { if (res.headersSent) return res.destroy(); const s = JSON.stringify(body); res.writeHead(status, { ...HEADERS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(s), ...(cookie ? { 'Set-Cookie': cookie } : {}) }); res.end(req.method === 'HEAD' ? undefined : s); };
    try {
      const why = refuse(req, hosts, trustProxy); if (why) throw new AppError(403, why);
      if (!URL.canParse(req.url, 'http://x')) throw new AppError(400, 'That request could not be read.');
      const { pathname } = new URL(req.url, 'http://x'), method = req.method === 'HEAD' ? 'GET' : req.method;
      if (method === 'GET' && Object.hasOwn(STATIC, pathname)) {
        const [name, type] = STATIC[pathname], body = readFileSync(path.join(PUBLIC, name));
        res.writeHead(200, { ...HEADERS, 'Content-Type': type, 'Cache-Control': 'no-cache', 'Content-Length': body.length }); return res.end(req.method === 'HEAD' ? undefined : body);
      }
      const here = routes.map((r) => ({ r, m: r.re.exec(pathname) })).filter((x) => x.m);
      if (!here.length) throw new AppError(404, 'There is nothing here.');
      const hit = here.find((x) => x.r.method === method); if (!hit) throw new AppError(405, 'That is not possible here.');
      if (!hit.r.open && !auth.signedIn(req)) throw new AppError(401, 'Sign in first.', 'auth');
      const out = await hit.r.run(req, ...hit.m.slice(1));
      if (out.file) return sendFile(req, res, out.file);
      json(out.status, out.body, out.cookie);
    } catch (e) {
      if (!(e instanceof AppError)) log(`${req.method} ${req.url}: ${e.stack}`);
      if (!req.complete) res.setHeader('Connection', 'close');
      json(e instanceof AppError ? e.status : 500, { error: publicMessage(e), code: e instanceof AppError ? e.code : 'server' });
    }
  });
  server.requestTimeout = 120_000;
  return server;
}
