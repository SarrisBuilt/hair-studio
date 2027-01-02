// Hair Studio on the phone. One state from the server, redrawn piece by piece only where it changed.
const $ = (s, el = document) => el.querySelector(s), $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const store = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } }, del: (k) => { try { localStorage.removeItem(k); } catch { /* private mode */ } } };

const STAR = '<svg class="star" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.9-5.2-2.8-5.2 2.8 1-5.9L3.5 9.7l5.9-.8z"/></svg>';
const BACK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>';
const BIN = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13"/></svg>';
const SUN = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4"/></svg>';
const MOON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5z"/></svg>';
const STATUS = { queued: 'Queued', rendering_front: 'Rendering front...', rendering_side: 'Rendering side...', done: 'Done', failed: 'Failed. Tap to retry' };
const FIELDS_MENS = [['barber_script', 'Say this to your barber'], ['summary', 'The cut'], ['sides_and_back', 'Sides and back'], ['fade_or_taper', 'Fade or taper'], ['top_length_and_texture', 'Top: length and texture'], ['hairline_and_neck', 'Hairline and neck'], ['styling_product', 'Product'], ['daily_routine', 'Every morning']];
const FIELDS_WOMENS = [['barber_script', 'Say this to your stylist'], ['summary', 'The cut'], ['sides_and_back', 'Length and perimeter'], ['fade_or_taper', 'Layers and weight'], ['top_length_and_texture', 'Bangs and face framing'], ['hairline_and_neck', 'Parting and hairline'], ['styling_product', 'Product'], ['daily_routine', 'Styling routine']];
const CATS = [['all', 'All'], ['ai', 'AI Picks'], ['short', 'Short'], ['medium', 'Medium'], ['long', 'Long'], ['wildcard', 'Wildcard']];

const EMPTY = { active_jobs: 0, configured: true, ai: null, budget: null, image_usd: null, photo_sets: [], renders: [] };
let state = EMPTY, styles = [], tweaks = {}, loaded = false, auth = null;
const ui = { tab: store.get('tab') || 'photos', theme: store.get('theme') === 'light' ? 'light' : 'dark', set: store.get('set'), cat: 'all', fav: false, beard: 'keep', angle: 'front', detail: null, barber: false, picked: {}, sending: new Set(), links: null, looking: false };
/** Sets 'dark' or 'light' on the page and the browser's own bars. The button shows the theme it switches to. */
function applyTheme(t) {
  const light = t === 'light', b = $('#themeBtn'), label = `Switch to ${light ? 'dark' : 'light'} theme`;
  document.documentElement.dataset.theme = t;
  $('meta[name="color-scheme"]').content = t; $('meta[name="theme-color"]').content = light ? '#fbfbfd' : '#0a0a0d';
  b.innerHTML = light ? MOON : SUN; b.setAttribute('aria-label', label); b.title = label;
}
applyTheme(ui.theme);
const isBusy = (r) => ['queued', 'rendering_front', 'rendering_side'].includes(r.status);
const isWorking = (s) => ['queued', 'running'].includes(s);
const currentSet = () => state.photo_sets.find((s) => s.id === ui.set) ?? state.photo_sets[0] ?? null;
/** 'mens' or 'womens' for a photo set. While it is still "auto": what the analysis saw, or men's until there is one. */
const pickedGroup = (s) => s?.analysis?.style_group ?? 'mens';
const modeOf = (s) => (['mens', 'womens'].includes(s?.style_group) ? s.style_group : pickedGroup(s));
/** The six picks, only while they are for the group being shown. */
const picksOf = (s) => (s?.analysis && pickedGroup(s) === modeOf(s) ? s.analysis.recommendations : []);
const GROUP_NAME = { mens: "men's", womens: "women's" };
const setRenders = () => state.renders.filter((r) => r.photo_set_id === currentSet()?.id);
const byId = (id) => state.renders.find((r) => r.id === id);
// ---- who does the AI work: kind is 'text' (analysis, notes) or 'image' (pictures). The server keeps the pick, this page shows it. ----
/** A server that was not restarted since this page is newer says it differently: then everything works, and there is nothing to pick. */
const layerOf = (kind) => (Array.isArray(state.ai?.[kind]?.sources) ? state.ai[kind] : { state: 'ready', error: null, current: null, sources: [] });
const works = (kind) => layerOf(kind).state === 'ready';
/** { mode, provider, model, effort } or, for pictures, { mode, provider, model, quality }, where model "" stands for Standard or Pro. A pick that is gone stays the pick: who pays never changes by itself. */
const pickOf = (kind) => layerOf(kind).current;
/** The source in use, or null when it is not there any more. */
const sourceOf = (kind) => { const { current: c, sources } = layerOf(kind); return sources.find((s) => s.mode === c?.mode && s.provider === c.provider) ?? null; };
const quality = () => pickOf('image')?.quality ?? (store.get('quality') === 'pro' ? 'pro' : 'standard');
/** agy draws with Nano Banana whichever model passes the job on, so for pictures there is no model or quality to pick there. */
const viaAgy = () => pickOf('image')?.provider === 'agy';
/** The picture model beside Standard and Pro, when one is picked. */
const extraModel = () => pickOf('image')?.model || null;
// ---- picks from version 1.1, which every browser kept for itself: textMode, textModel:<mode>:<provider>, the same for image, and quality ----
const V1_PROVIDERS = { api: ['gemini', 'openai', 'anthropic', 'openai-compatible'], subscription: ['agy', 'claude', 'codex'] };
const v1Models = (kind) => Object.entries(V1_PROVIDERS).flatMap(([mode, names]) => names.map((provider) => ({ mode, provider, key: `${kind}Model:${mode}:${provider}` })));
/** What this browser had picked in 1.1: a pick as the server keeps them, null when there is none, or false when it cannot be told or is not there now. */
function v1Pick(kind, { current, sources, enabled_sources: enabled }) {
  const mode = store.get(`${kind}Mode`), pro = kind === 'image' && store.get('quality') === 'pro', named = v1Models(kind).filter((x) => store.get(x.key) !== null);
  let s;
  if (mode) {
    // 1.1 had one source per mode and did not write down which. A model picked there names it; otherwise it has to be the only one that is on.
    // One that is on but cannot run now counts too: it may be the one, and the others do not take its place because it failed.
    const known = named.filter((x) => x.mode === mode), hits = enabled.filter((x) => x.mode === mode && (!known.length || known.some((k) => k.provider === x.provider)));
    s = hits.length === 1 && sources.find((x) => x.mode === mode && x.provider === hits[0].provider); if (!s) return false;
  } else s = sources.find((x) => x.mode === current?.mode && x.provider === current.provider);
  const model = s && store.get(`${kind}Model:${s.mode}:${s.provider}`); if (!s || !(mode || model || pro)) return null;
  const { provider } = s, extra = model && provider !== 'agy' && ![s.standardModel, s.proModel].includes(model) ? model : '', cap = s.models.find((m) => m.id === (kind === 'text' ? model || s.model : extra || (pro ? s.proModel : s.standardModel)));
  if (!cap) return false;
  return kind === 'text' ? { mode: s.mode, provider, model: cap.id, effort: cap.id === s.model ? s.effort : cap.defaultEffort } : { mode: s.mode, provider, model: extra, quality: pro ? 'pro' : 'standard' };
}
/**
 * The server's word on the AI, with a pick from 1.1 on top until somebody makes a new one: on this phone only, because another phone may have had another.
 * One that cannot be matched pauses that kind of work. It never becomes whatever the server starts with: that could be a key, and a bill.
 */
function withV1(ai) {
  for (const kind of ['text', 'image']) {
    const l = ai?.[kind]; if (!Array.isArray(l?.sources) || !l.sources.length) continue; // nothing there to go wrong with, and the server says why
    if (l.picked) { for (const k of [`${kind}Mode`, ...v1Models(kind).map((x) => x.key), ...(kind === 'image' ? ['quality'] : [])]) store.del(k); continue; }
    const pick = v1Pick(kind, l);
    if (pick) Object.assign(l, { current: pick, state: 'ready', error: null });
    else if (pick === false) Object.assign(l, { current: null, state: 'unavailable', error: 'What this phone used before the update is not available now, so this is paused. Pick a provider to go on.' });
  }
  return ai;
}
/** What goes along with a request, so that it runs on what the screen shows. While that cannot run, nothing is asked at all. */
function choice(kind) {
  if (!works(kind)) throw new Error(layerOf(kind).error);
  const c = pickOf(kind); if (!c) return {};
  return kind === 'text' ? { text_mode: c.mode, text_provider: c.provider, text_model: c.model, text_effort: c.effort } : { image_mode: c.mode, image_provider: c.provider, ...(c.model ? { image_model: c.model } : {}) };
}
let saving = Promise.resolve(), unsaved = 0, answer = null; // answer: what the server last said on the AI, until the last change is through
/** Changes the settings on the server, one after the other in the order that was asked for. Resolves to whether this one was saved. */
function send(body) {
  let ok = false; unsaved++;
  saving = saving.then(() => api('POST', '/api/ai/settings', body)).then((r) => { ok = true; answer = r.ai; say('Saved.'); }).catch((e) => { if (!locked()) toast(e.message, true); }).then(async () => {
    if (--unsaved) return ok; // a newer one is on its way
    const ai = answer; answer = null;
    if (ai && !locked()) { state.ai = withV1(ai); draw(); } // now, because the read below can fail
    await refresh(); return ok;
  });
  return saving;
}
/** Shows a pick at once and keeps it on the server. */
function keep(kind, pick) { Object.assign(state.ai[kind], { current: pick, state: 'ready', error: null }); draw(); return send({ [kind]: pick }); }
/** Adds a model to an API for the text or takes one out. A second tap while that is on its way does nothing. */
async function changeModels(provider, change, more) {
  if (ui.sending.has('models')) return false;
  ui.sending.add('models'); try { return await send({ text_api_models: { [provider]: change }, ...more }); } finally { ui.sending.delete('models'); }
}
/** The API in use for the text, or null. Only there can a model be added by hand: the CLIs and the pictures have lists of their own. */
const textApi = () => { const s = sourceOf('text'); return s?.mode === 'api' ? s : null; };
/** The model in use for the text, when it was added in Settings. */
const addedModel = () => textApi()?.models.find((m) => m.id === pickOf('text').model && m.source === 'settings')?.id ?? null;
/** One of the menus was used, on the page or in Settings: part is 'provider', 'model' or 'effort'. */
function choose(kind, part, value) {
  const [mode, provider] = value.split(':'), s = part === 'provider' ? layerOf(kind).sources.find((x) => x.mode === mode && x.provider === provider) : sourceOf(kind), c = pickOf(kind);
  if (!s) return draw();
  if (kind === 'image') {
    const preset = value === s.standardModel ? 'standard' : value === s.proModel ? 'pro' : null; // the quality buttons under another name
    return keep(kind, { mode: s.mode, provider: s.provider, model: part === 'provider' || preset ? '' : value, quality: preset ?? quality() });
  }
  if (part === 'provider') { // what .env asks for may not be there: then the first model, or the usual level, which the menus show
    const m = s.models.find((x) => x.id === s.model) ?? s.models[0]; return keep(kind, { mode, provider, model: m?.id ?? s.model, effort: !m || m.efforts.includes(s.effort) ? s.effort : m.defaultEffort });
  }
  if (part === 'effort') return keep(kind, { ...c, effort: value });
  const { efforts, defaultEffort } = s.models.find((m) => m.id === value); return keep(kind, { ...c, model: value, effort: efforts.includes(c.effort) ? c.effort : defaultEffort });
}
/** Buttons that need the AI are off until the server has a source for it. */
const off = (kind) => (works(kind) ? '' : ' disabled');
const locked = () => !!auth?.auth_required && !auth.authenticated;
const modelFor = (s, quality) => (quality === 'pro' ? s.proModel : s.standardModel);
/** Nothing on a subscription: what a picture uses there is not known here. */
const price = (model) => { const usd = sourceOf('image')?.usd?.[model]; return usd ? ` (~$${usd.toFixed(2)})` : ''; };
const QUALITY = [['standard', 'Standard'], ['pro', 'Pro']];

/** The line at the top of Settings. */
function say(text, bad = false) { const note = $('#settingsNote'); note.textContent = text; note.className = bad ? 'hint problem' : 'hint'; }
function toast(text, bad = false) {
  if ($('#settings').open) return say(text, bad); // it covers the toasts
  const t = document.createElement('div'); t.className = `toast${bad ? ' bad' : ''}`; t.textContent = text; $('#toasts').append(t);
  while ($('#toasts').children.length > 3) $('#toasts').firstChild.remove();
  setTimeout(() => t.remove(), bad ? 6000 : 2800);
}

// ---- server ----
async function api(method, url, body) {
  let res;
  try { res = await fetch(url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined }); } catch { throw new Error('Cannot reach Hair Studio. Check that it is running and that this device is on the same network.'); }
  const data = await res.json().catch(() => ({}));
  if (data.code === 'auth') { auth = { auth_required: true, authenticated: false }; draw(); } // the session ended
  if (!res.ok) throw Object.assign(new Error(data.error || 'That did not work. Try again.'), { code: data.code });
  return data;
}
let timer = 0, asking = null, offline = false, again = false;
/** Reads the state now and, while anything is running or a sign-in is still being looked at, again every 2.5 seconds. Stops when idle or hidden. */
function refresh() {
  if (asking) { again = true; return asking; } // callers share one loop and resolve only after the replacement read commits
  clearTimeout(timer);
  asking = (async () => {
    do {
      again = false;
      try {
        auth ??= await api('GET', '/api/auth/status');
        if (locked()) { draw(); break; }
        if (!styles.length) ({ styles, tweaks } = await api('GET', '/api/styles'));
        const next = await api('GET', '/api/state'), before = new Map(state.renders.map((r) => [r.id, r]));
        if (loaded) for (const r of next.renders) {
          const was = before.get(r.id); if (!was) continue;
          if (isBusy(was) && r.status === 'done') toast(r.error ? `${r.style_name}: front is ready, side failed` : `${r.style_name} is ready`);
          if (isBusy(was) && r.status === 'failed') toast(`${r.style_name}: ${r.error}`, true);
        }
        if (again) continue; // out of date already, and the next one is about to be read
        next.ai = unsaved ? state.ai : withV1(next.ai); // a pick still on its way is newer
        state = next; loaded = true; offline = false; draw();
      } catch (e) { if (locked()) break; if (!offline) toast(e.message, true); offline = true; }
    } while (again);
  })().finally(() => {
    asking = null;
    if (!document.hidden && !locked() && (state.active_jobs > 0 || offline || layerOf('text').checking || layerOf('image').checking)) timer = setTimeout(refresh, offline ? 6000 : 2500);
  });
  return asking;
}
document.addEventListener('visibilitychange', () => { if (document.hidden) clearTimeout(timer); else refresh(); });
/** Runs one action: a second tap while it is on its way does nothing, a failure is shown. */
async function act(key, fn) {
  if (ui.sending.has(key)) return;
  ui.sending.add(key);
  try { await fn(); await refresh(); } catch (e) { if (!locked()) toast(e.message, true); if (e.code === 'ai_choice') refresh(); } finally { ui.sending.delete(key); }
}

// ---- photos ----
/** Turns any picture upright, at most 1600 px, as a JPEG without the camera's location data. */
async function shrink(file) {
  let bmp;
  try { bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch { throw new Error('That picture could not be opened. Try a JPEG or PNG.'); }
  const k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height)), c = document.createElement('canvas');
  c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
  const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(bmp, 0, 0, c.width, c.height); bmp.close();
  return c.toDataURL('image/jpeg', 0.9);
}
/** The same picture a quarter turn to the right, for a photo whose camera did not say which way is up. */
async function turn(url) {
  const img = new Image(); img.src = url; await img.decode();
  const c = document.createElement('canvas'); c.width = img.naturalHeight; c.height = img.naturalWidth;
  const g = c.getContext('2d'); g.translate(c.width, 0); g.rotate(Math.PI / 2); g.drawImage(img, 0, 0);
  return c.toDataURL('image/jpeg', 0.9);
}
function showPicked(el, url) { el.classList.toggle('has', !!url); $('img', el)?.remove(); if (url) { const i = new Image(); i.alt = ''; i.src = url; el.append(i); } }
document.addEventListener('change', async (e) => {
  const t = e.target;
  if (t.id === 'setSelect') { chooseSet(t.value); return; }
  if (t.dataset.choose) { await choose(t.dataset.kind, t.dataset.choose, t.value); return; }
  if (t.dataset.pick) {
    const file = t.files[0], setId = currentSet()?.id; t.value = ''; if (!file) return; // the set on screen now: opening the picture takes a moment
    try {
      const url = await shrink(file), kind = t.dataset.pick;
      if (kind === 'late-side') return act(`late-side-${setId}`, async () => { await api('PATCH', `/api/photo-sets/${setId}`, { side: url }); toast('Side photo added'); });
      ui.picked[kind] = url;
      showPicked(kind === 'ref' ? $('#refShot') : $(`[data-slot=${kind}] .shot`), url);
      $('#saveSet').disabled = !ui.picked.front; drawFixed();
    } catch (err) { toast(err.message, true); }
  }
  if (t.dataset.note) await saveNote(t.dataset.render, t.dataset.note, t.value);
});
const noteEdits = new Map(); // "render/field" → { value, unsent, error }, while a line is being saved, and after that when it could not be
/** Saves one line of a card. A newer edit made meanwhile goes out right after, so the last one typed always wins. One that could not be saved stays on the card, to try again. */
async function saveNote(id, field, value) {
  const key = `${id}/${field}`, going = noteEdits.get(key);
  if (going && !going.error) { going.value = value; going.unsent = true; return; }
  const edit = { value, unsent: true, error: null }; noteEdits.set(key, edit); if (going) drawUnsaved();
  let failed;
  while (edit.unsent) {
    edit.unsent = false; failed = null;
    try { await api('PATCH', `/api/renders/${id}`, { barber_notes: { [field]: edit.value } }); } catch (e) { failed = e; }
  }
  if (!failed) { noteEdits.delete(key); toast('Saved'); await refresh(); return; }
  edit.error = failed.message; drawUnsaved(); if (!locked()) toast(`Not saved. ${failed.message}`, true);
}
function chooseSet(id) { ui.set = id; store.set('set', id); draw(); }

$('#newSet').addEventListener('submit', (e) => {
  e.preventDefault(); if (!ui.picked.front || ui.sending.has('rotate')) return;
  $('#saveSet').disabled = true; $('#saveSet').textContent = 'Saving...';
  act('save', async () => {
    const s = await api('POST', '/api/photo-sets', { label: $('#setLabel').value, front: ui.picked.front, side: ui.picked.side });
    delete ui.picked.front; delete ui.picked.side; $('#setLabel').value = '';
    $$('[data-slot] .shot').forEach((el) => showPicked(el, null));
    state.photo_sets = [s, ...state.photo_sets.filter((x) => x.id !== s.id)]; // before drawing, or the previous set is chosen again
    chooseSet(s.id); toast('Photos saved'); scrollTo({ top: 0 });
  }).finally(() => { $('#saveSet').textContent = 'Save photos'; $('#saveSet').disabled = !ui.picked.front; });
});
$('#customForm').addEventListener('submit', (e) => { e.preventDefault(); const prompt = $('#customText').value.trim(); if (!prompt) return toast('Describe the cut first', true); tryOn({ mode: 'custom', prompt }, 'Custom cut').then((ok) => { if (ok) $('#customText').value = ''; }); });

$('#addModel').addEventListener('submit', async (e) => {
  e.preventDefault(); const s = textApi(), field = $('#addModelId'), typed = field.value, id = typed.trim(); if (!s) return;
  if (!id) return say('Type the ID of a model first.', true);
  if (await changeModels(s.provider, { add: id }, { text: { mode: 'api', provider: s.provider, model: id } }) && field.value === typed) field.value = '';
});

async function tryOn(what, name) {
  const s = currentSet();
  if (!s) { toast('Add a front selfie first', true); go('photos'); return false; }
  let ok = false;
  await act(`try-${JSON.stringify(what).slice(0, 120)}`, async () => {
    await api('POST', '/api/renders', { photo_set_id: s.id, ...what, ...choice('image'), options: { lockNaturalHair: $('#optLock').checked, allowGrowOut: $('#optGrow').checked, beardMode: ui.beard, quality: quality(), renderSide: $('#optSide').checked } });
    ok = true; toast(`${name} is in the queue`);
  });
  return ok;
}

// ---- drawing ----
const drawn = new WeakMap();
/** Puts html in el only when it differs from last time, so taps and scrolling are left alone. */
function put(el, html) { if (drawn.get(el) === html) return false; drawn.set(el, html); el.innerHTML = html; return true; }
const pic = (url, alt) => `<div class="shot has"><img src="${esc(url)}" alt="${alt}"></div>`;
/** Men's or Women's, for the whole photo set. */
const groupSwitch = (s) => (s ? `<div class="who"><div class="seg" role="radiogroup" aria-label="Men's or women's cuts">${[['mens', "Men's"], ['womens', "Women's"]].map(([k, n]) => `<button type="button" role="radio" data-act="group" data-group="${k}" aria-checked="${s.style_group === k}">${n}</button>`).join('')}</div>${s.style_group === 'auto' ? `<p class="hint">Not set yet, showing ${GROUP_NAME[modeOf(s)]} cuts. Analyze decides from the photo, or tap one.</p>` : ''}</div>` : '');
const pickCard = (r) => `<button class="pick${r.category === 'wildcard' ? ' wild' : ''}" data-act="pick" data-id="${r.id}"${off('image')}><b>${esc(r.name)}</b><em>${r.category === 'wildcard' ? 'Wildcard. ' : ''}${esc(r.pitch)}</em><span>${esc(r.why_it_fits)}</span><span class="go">Try it on</span></button>`;

function drawPhotos(s) {
  $('#newSetTitle').textContent = s ? 'Start a new photo set' : 'Start with a selfie';
  if (!s) return put($('#current'), '');
  const a = s.analysis, working = isWorking(s.analysis_status), h = a?.hair_profile, picks = picksOf(s);
  put($('#current'), `<div class="panel"><div class="head"><h2>${esc(s.label)}</h2><button class="link" data-act="del-set">Delete set</button></div>
    <div class="me">${pic(s.front, 'Your front photo')}${s.side ? pic(s.side, 'Your side photo') : `<div class="shot"><label class="btn small ghost">Add a side photo<input type="file" accept="image/*" data-pick="late-side"></label></div>`}</div>${groupSwitch(s)}
    <button class="btn primary wide${working ? ' spin' : ''}" data-act="analyze"${working ? ' disabled' : off('text')}>${working ? 'Studying your face...' : a ? 'Analyze again' : 'Analyze My Face &amp; Pick Cuts'}</button>
    ${s.analysis_status === 'failed' ? `<p class="err">${esc(s.analysis_error)}</p>` : ''}</div>
    ${a ? `<div class="panel"><p class="hint">Your face shape</p><p class="shape">${esc(a.face_shape)}</p><p class="hint">${esc(h.summary)}</p>
      <dl class="facts"><dt>Color</dt><dd>${esc(h.color)}</dd><dt>Texture</dt><dd>${esc(h.texture)}</dd><dt>Density</dt><dd>${esc(h.density)}</dd><dt>Hairline</dt><dd>${esc(h.hairline)}</dd><dt>Length</dt><dd>${esc(h.current_length)}</dd></dl></div>
      ${picks.length ? `<h2>Picked for you</h2><div class="picks">${picks.map(pickCard).join('')}</div>` : `<div class="note">The picks for these photos are ${GROUP_NAME[pickedGroup(s)]} cuts. Tap Analyze again for ${GROUP_NAME[modeOf(s)]} ones.</div>`}` : ''}`);
}
function drawTry(s) {
  const mode = modeOf(s);
  $('#sideRow').hidden = !s?.side; $('#beard').hidden = mode === 'womens';
  $('#customText').placeholder = mode === 'womens' ? 'Collarbone lob, soft curtain bangs, light face-framing layers' : 'Low taper, 5 cm on top, pushed forward, a bit messy';
  put($('#tryGroup'), groupSwitch(s));
  put($('#cats'), CATS.map(([k, n]) => `<button data-act="cat" data-cat="${k}" aria-pressed="${ui.cat === k}">${n}</button>`).join(''));
  const picks = ['all', 'ai'].includes(ui.cat) ? picksOf(s) : [];
  const cards = styles.filter((x) => x.group === mode && (ui.cat === 'all' || x.category === ui.cat));
  const html = picks.map((r) => `<button class="style" data-act="pick" data-id="${r.id}"${off('image')}><span>${r.category === 'wildcard' ? 'AI wildcard' : 'AI pick'}</span><b>${esc(r.name)}</b><span>${esc(r.pitch)}</span></button>`).join('')
    + cards.map((x) => `<button class="style" data-act="style" data-key="${x.key}"${off('image')}>${x.icon}<b>${esc(x.name)}</b><span>${esc(x.tagline)}</span></button>`).join('');
  put($('#styles'), html || `<div class="empty"><b>No ${GROUP_NAME[mode]} AI picks yet</b>${s?.analysis ? 'Analyze again' : 'Analyze your face first'} and six cuts show up here.<br><button class="btn primary small" data-act="tab" data-tab="photos">Go to Photos</button></div>`);
}
const starred = (r) => (r.is_favorite ? `<span class="fav">${STAR}</span>` : '');
function drawGallery(s) {
  $$('#favs button').forEach((b) => b.setAttribute('aria-pressed', String((b.dataset.fav === '1') === ui.fav)));
  const list = setRenders().filter((r) => !ui.fav || r.is_favorite);
  put($('#gallery'), list.map((r) => `<button class="card-r${isBusy(r) ? ' busy' : ''}" data-act="open" data-id="${r.id}">${starred(r)}<div class="pic"><img src="${esc(r.front ?? s.front)}" alt="" loading="lazy"></div>
    <div class="cap">${esc(r.style_name)}${r.tweak ? `<small>${esc(r.tweak)}</small>` : ''}<small class="${r.status === 'failed' ? 'bad' : ''}">${r.status === 'done' && r.error ? 'Done, side view failed' : STATUS[r.status]}</small></div></button>`).join('')
    || `<div class="empty"><b>${ui.fav ? 'No favorites yet' : 'No cuts yet'}</b>${ui.fav ? 'Open a cut and tap the star.' : 'Pick a style and it shows up here.'}<br><button class="btn primary small" data-act="tab" data-tab="${ui.fav ? 'gallery' : 'try'}"${ui.fav ? ' hidden' : ''}>Try a cut</button></div>`);
}
function drawBusy() {
  const n = state.active_jobs, busy = state.renders.filter(isBusy), badge = $('#badge'), tray = $('#tray');
  badge.hidden = !n; badge.textContent = String(n); badge.setAttribute('aria-label', `${n} running`);
  tray.hidden = !busy.length || ui.tab === 'gallery';
  const first = busy.findLast((r) => r.status !== 'queued') ?? busy.at(-1);
  if (first) put(tray, `<span>${esc(first.style_name)}: ${STATUS[first.status].replace('...', '')}${busy.length > 1 ? `, ${busy.length - 1} more` : ''}</span>`);
}
const MODES = { text: { subscription: 'Subscription', api: 'API key or own server' }, image: { subscription: 'Subscription', api: 'API key' } };
const EFFORTS = { default: 'Default', minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max', ultra: 'Ultra' };
const GONE = 'The AI picked for this is turned off or not set up any more. Pick a provider above to go on.';
/** A model picked earlier and gone since then stays in the menu, marked, until another one is picked. */
const modelOptions = (models, now, checking) => [...(models.some((m) => m.id === now) ? [] : [{ id: now, label: `${now}${checking ? '' : ' (not offered any more)'}` }]), ...models].map((m) => `<option value="${esc(m.id)}">${esc(m.label)}</option>`).join('');
const billing = (s) => (s.billing === 'subscription' ? `Runs on the subscription signed in to ${s.label} on the server. What it uses is not tracked here.`
  : s.provider === 'openai-compatible' ? 'Runs on the server set in AI_BASE_URL. Anything it charges is billed to you.' : `Each request is billed to your own ${s.label} key.`);
/** What a model ID looks like at each API. */
const MODEL_IDS = { gemini: 'gemini-2.5-pro', openai: 'gpt-5.4', anthropic: 'claude-opus-4-6', 'openai-compatible': 'llama3.2-vision:11b' };
/** Every provider of a kind, by how it is paid for. One that cannot be picked now stays in the menu, greyed out, and says why. */
const providerOptions = (kind, all) => Object.entries(MODES[kind]).map(([mode, title]) => `<optgroup label="${title}">${all.filter((x) => x.mode === mode).map((x) => `<option value="${mode}:${x.provider}"${x.why ? ' disabled' : ''}>${esc(x.label)}${x.why ? ` (${esc(x.why)})` : ''}</option>`).join('')}</optgroup>`).join('');
/** Provider, model and effort menus of one kind. at: '' for the ones on the page, 's-' for the same ones in Settings. */
function drawMenus(at, kind) {
  const { sources, options = sources, checking } = layerOf(kind), s = sourceOf(kind), el = (part) => $(`#${at}${kind}${part}`), menu = (part, html, value) => { const m = el(part); put(m, html); m.value = value; m.disabled = !html; };
  menu('Provider', options.length ? `${s ? '' : '<option value="" disabled>Pick one</option>'}${providerOptions(kind, options)}` : '', s ? `${s.mode}:${s.provider}` : '');
  const model = s && (kind === 'text' ? pickOf(kind).model : extraModel() ?? modelFor(s, quality())); menu('Model', s ? modelOptions(s.models, model, checking) : '', model ?? '');
  if (kind === 'text') { const levels = s?.models.find((m) => m.id === model)?.efforts ?? []; el('EffortRow').hidden = levels.length < 2; menu('Effort', levels.map((x) => `<option value="${x}">${EFFORTS[x]}</option>`).join(''), pickOf(kind)?.effort ?? ''); }
}
/** Provider, model, effort and quality, for both kinds of work. */
function drawAi() {
  const t = sourceOf('text'), i = sourceOf('image'), extra = extraModel(), many = (kind) => layerOf(kind).sources.length;
  for (const at of ['', 's-']) for (const kind of ['text', 'image']) drawMenus(at, kind);
  $('#textAi').hidden = !many('text'); $('#textProviderRow').hidden = many('text') < 2 && !!t; $('#imageProviderRow').hidden = many('image') < 2 && (!!i || !many('image')); // one is enough to choose from when the pick is gone
  put($('#quality'), QUALITY.map(([k, n]) => `<button type="button" role="radio" data-act="quality" data-quality="${k}" aria-checked="${!extra && quality() === k}"${i ? '' : ' disabled'}>${n}${i ? price(modelFor(i, k)) : ''}</button>`).join(''));
  $('#s-textModelRow').hidden = !t; $('#s-imageModelRow').hidden = viaAgy() || !i; $('#quality').hidden = viaAgy(); $('#imageModelRow').hidden = viaAgy() || !extra && !i?.models.some((m) => ![i.standardModel, i.proModel].includes(m.id));
  const estimate = i && price(extra ?? modelFor(i, quality())), hints = { text: t ? billing(t) : many('text') ? GONE : '', image: i ? `${billing(i)}${estimate ? ` Estimated price per picture${estimate}.` : ''} A side view is a second picture.` : many('image') ? GONE : 'A side view is a second picture.' };
  for (const [kind, s] of [['text', t], ['image', i]]) { $(`#${kind}Hint`).textContent = hints[kind]; $(`#s-${kind}Hint`).textContent = s ? hints[kind] : ''; } // without one, Settings says why at the top
  const to = textApi(), field = $('#addModelId'); $('#addModel').hidden = !to; field.disabled = $('#addModelGo').disabled = !to; // Enter must not reach a button that is not there
  field.placeholder = to ? MODEL_IDS[to.provider] : ''; $('#removeModel').hidden = !addedModel();
}
// ---- Settings: which subscriptions this app may use, and what it uses when nothing else is picked ----
/** What the pill of each state says and its color. What needs somebody comes first: the one at the top shows the first that is true. */
const STATE_TAGS = { checking: ['Checking...', ''], invalid: ['Needs a fix', 'warn'], unavailable: ['Pick a provider', 'warn'], ready: ['Configured', 'good'], disabled: ['Off (optional)', ''] };
const API_TAGS = { configured: ['Configured', 'good'], excluded: ['Excluded', ''], not_set: ['Not set', ''] };
const setTag = (id, [text, tone]) => { const el = $(`#tag-${id}`); el.textContent = text; el.className = `tag ${tone}`; };
/** Text with the names of settings in it, such as GEMINI_API_KEY in .env, those set as code. */
const coded = (s) => esc(s).replace(/\.env\b|\b[A-Z]+(?:_[A-Z]+)+(?:=\w+)?/g, '<code>$&</code>');
const apiRow = ({ label, status, hint }) => `<div class="line"><span class="name"><b>${esc(label)}</b><span class="tag ${API_TAGS[status][1]}">${API_TAGS[status][0]}</span></span></div><small>${coded(hint)}</small>`;
const linkOf = (kind, provider) => ui.links?.connections[kind].find((x) => x.provider === provider);
function drawSettings() {
  const unknown = ui.looking ? 'Checking...' : 'Not checked', states = ['text', 'image'].map((kind) => (!ui.links && ui.looking ? 'checking' : layerOf(kind).state));
  setTag('all', STATE_TAGS[Object.keys(STATE_TAGS).find((s) => states.includes(s))]);
  for (const [n, kind] of ['text', 'image'].entries()) {
    const { error } = layerOf(kind), rows = ui.links?.api_providers?.[kind].map(apiRow) ?? [`<small>${ui.links ? 'Restart Hair Studio to see the API keys here.' : unknown}</small>`];
    setTag(kind, STATE_TAGS[states[n]]); $(`#problem-${kind}`).hidden = !error; put($(`#problem-${kind}`), coded(error)); $(`#problem-${kind}`).className = `hint${states[n] === 'disabled' ? '' : ' problem'}`;
    put($(`#apis-${kind}`), kind === 'text' ? rows.map((x) => `<li>${x}</li>`).join('') : rows[0]); // for pictures it is one row, below the CLI
  }
  for (const [kind, provider] of [['text', 'agy'], ['text', 'claude'], ['text', 'codex'], ['image', 'agy']]) {
    const c = linkOf(kind, provider), id = `${kind}-${provider}`, b = $(`#sub-${id}`);
    b.setAttribute('aria-checked', String(!!c?.enabled)); b.disabled = !c || (!c.enabled && !c.connected); // off always works, on needs a sign-in that is there
    $(`#on-${id}`).textContent = c?.enabled ? 'On' : 'Off'; $(`#why-${id}`).textContent = (!c?.connected && c?.message) || '';
    setTag(id, !c ? [unknown, ''] : c.connected ? ['Connected', 'good'] : ['Not connected', c.enabled ? 'warn' : '']);
  }
  $('#recheck').setAttribute('aria-busy', String(ui.looking)); $('#recheckText').textContent = ui.looking ? 'Checking...' : 'Refresh'; // not disabled meanwhile: that would take the focus away
}
/** Reads or changes the settings. The answer is always the whole of them. */
async function loadSettings(method, url, body) {
  if (ui.looking) return;
  ui.looking = true; say('Checking the sign-ins on the server...'); draw();
  try { await saving; ui.links = await api(method, url, body); if (!unsaved) state.ai = withV1(ui.links.ai); say(body ? 'Saved.' : ''); } catch (e) { if (!locked()) toast(e.message, true); }
  ui.looking = false; draw(); await refresh();
}
/** The parts that stand in the page itself: price strip, setup note, sign-in, the AI choices and the buttons that need them. */
function drawFixed() {
  const b = state.budget, usd = (n) => `$${n.toFixed(2)}`, broken = ['image', 'text'].filter((k) => !works(k));
  $('#setup').hidden = !broken.length;
  $('#setupWhy').textContent = broken.map((k) => `${k === 'image' ? 'Pictures' : 'Analysis and notes'}: ${layerOf(k).state === 'disabled' ? 'not set up yet.' : layerOf(k).error}`).join(' ');
  $('#stealGo').disabled = !ui.picked.ref || !works('image'); $('#customGo').disabled = !works('image');
  drawAi(); drawSettings();
  const modes = ['text', 'image'].flatMap((k) => layerOf(k).sources.map((s) => s.mode)), paid = !modes.length || modes.includes('api') || !!b?.spent_usd;
  $('#meter').hidden = !b;
  if (b) put($('#meter'), `${paid ? `<span title="Estimated by this app from prices of ${esc(b.as_of)}. Counts API keys only. Your provider's bill is what counts.">This month: ${usd(b.spent_usd)}${b.limit_usd ? ` / ${usd(b.limit_usd)}` : ''} est.</span>` : '<span>Subscription use is not tracked here.</span>'}${auth?.auth_required ? '<button class="link" data-act="signout">Sign out</button>' : ''}`);
  const shut = locked(), was = $('#login').hidden;
  $('#login').hidden = !shut; for (const s of ['#main', '#nav', '#detail', '#barber']) $(s).inert = shut;
  $('#settingsBtn').hidden = shut; if (shut && $('#settings').open) $('#settings').close(); // it would cover the sign-in
  if (shut && was) $('#password').focus();
}
function draw() {
  const s = currentSet(); if (loaded) ui.set = s?.id ?? null; // before that, keep the one remembered from last time
  $('#switcher').hidden = state.photo_sets.length < 2;
  put($('#setSelect'), state.photo_sets.map((x) => `<option value="${x.id}">${esc(x.label)}</option>`).join('')); if (s) $('#setSelect').value = s.id;
  for (const t of ['photos', 'try', 'gallery']) $(`#tab-${t}`).hidden = ui.tab !== t;
  $$('.tabs button').forEach((b) => (b.dataset.tab === ui.tab ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current')));
  drawFixed(); drawPhotos(s); drawTry(s); drawGallery(s); drawBusy(); drawDetail(); drawBarber();
}
function go(tab) { ui.tab = tab; store.set('tab', tab); draw(); scrollTo({ top: 0 }); }

// ---- one cut ----
function drawDetail() {
  const el = $('#detail'), r = byId(ui.detail), s = state.photo_sets.find((x) => x.id === r?.photo_set_id);
  if (!r || !s) { el.hidden = true; el.innerHTML = ''; if (ui.detail && loaded) { ui.detail = null; ui.barber = false; lock(); } return; }
  if (ui.angle === 'side' && !r.side) ui.angle = 'front';
  const angle = ui.angle, parent = byId(r.parent_render_id);
  // The parts are separate, so typing a change survives the next update.
  if (!$('.body', el)) el.innerHTML = `<div class="bar"></div><div class="body"><div id="dPic"></div><div id="dInfo"></div>
    <form class="sec" id="tweakForm"><h3>Change something</h3><div class="chips" id="dChips"></div>
      <div class="row"><input id="tweakText" maxlength="400" placeholder="Or say it in your own words" aria-label="Your change" enterkeyhint="send" autocomplete="off"><button class="btn primary" id="tweakGo">Apply</button></div><p class="hint" id="tweakHint"></p></form>
    <div class="acts" id="dActs"></div></div>`;
  put($('.bar', el), `<button class="icon" data-act="back" aria-label="Back">${BACK}</button><h2>${esc(r.style_name)}</h2><button class="icon${r.is_favorite ? ' on' : ''}" data-act="star" aria-label="Favorite" aria-pressed="${r.is_favorite}">${STAR}</button><button class="icon" data-act="del" aria-label="Delete">${BIN}</button>`);
  const base = angle === 'side' ? s.side : s.front;
  put($('#dPic'), r[angle] ? `<div class="cmp" id="cmp" role="slider" tabindex="0" aria-label="Before and after" aria-valuemin="0" aria-valuemax="100" aria-valuenow="50"><img src="${esc(base)}" alt="Before"><img class="after" src="${esc(r[angle])}" alt="After"><i></i><span>Before</span><span>After</span></div>`
    : `<div class="wait${isBusy(r) ? ' busy' : ''}"><div class="pic"><img src="${esc(base)}" alt="Your photo"></div><p>${esc(isBusy(r) ? STATUS[r.status] : 'No picture yet')}</p></div>`);
  put($('#dInfo'), `${r.side ? `<div class="seg"><button data-act="angle" data-angle="front" aria-pressed="${angle === 'front'}">Front</button><button data-act="angle" data-angle="side" aria-pressed="${angle === 'side'}">Side</button></div>` : ''}
    ${r.front && isBusy(r) ? `<div class="note">${STATUS[r.status]}</div>` : ''}
    ${r.error ? `<div class="note bad">${esc(r.error)}<br><button class="btn small" data-act="retry"${off('image')}>Retry</button></div>` : ''}
    ${r.status === 'done' && !r.error && !r.side && s.side ? `<div class="note">No side view for this cut.<br><button class="btn small" data-act="retry"${off('image')}>Add side view</button></div>` : ''}
    ${r.tweak ? `<div class="note">Changed: ${esc(r.tweak)}${parent ? `<br><button class="btn small ghost" data-act="open" data-id="${parent.id}">See the version before</button>` : ''}</div>` : r.mode === 'custom' ? `<div class="note">You asked for: ${esc(r.request)}</div>` : ''}`);
  $('#tweakForm').hidden = !r.front;
  put($('#dChips'), (tweaks[r.style_group] ?? []).map((t) => `<button type="button" data-act="tweak" data-tweak="${esc(t)}"${off('image')}>${esc(t)}</button>`).join(''));
  put($('#dActs'), r.front ? `<button class="btn primary wide" data-act="barber">Show the ${r.style_group === 'womens' ? 'Stylist' : 'Barber'}</button>` : '');
  $('#tweakGo').disabled = !works('image');
  const q = r.options.quality, i = sourceOf('image'), extra = extraModel();
  $('#tweakHint').textContent = `Makes a new ${extra || viaAgy() ? '' : q === 'pro' ? 'Pro ' : 'Standard '}picture${extra ? ` with ${extra}` : ''}${i ? price(extra ?? modelFor(i, q)) : ''}${r.options.renderSide ? ' for each view' : ''}.`;
  el.hidden = false;
}
const HEX = /^#[0-9A-F]{6}$/i;
/** The color is a filled circle in an svg: the page's own rules block inline styles. */
const swatchItem = (x) => `<li class="swatch-item"><svg class="swatch-dot" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10" fill="${x.hex}"/></svg><div><span>${esc(x.label)}</span><b class="swatch-code">${esc(x.salon_code)}</b><code class="swatch-hex">${x.hex}</code></div></li>`;
function drawBarber() {
  const el = $('#barber'), r = byId(ui.detail);
  if (!ui.barber || !r?.front) { el.hidden = true; return; }
  if (el.contains(document.activeElement) && document.activeElement.tagName === 'TEXTAREA') return drawUnsaved(); // somebody is typing in it
  const n = r.barber_notes, working = isWorking(r.barber_status), womens = r.style_group === 'womens';
  const line = ([k, label]) => `<label class="${k === 'barber_script' ? 'say' : ''}"><span>${label}</span><textarea rows="1" maxlength="1500" data-note="${k}" data-render="${r.id}">${esc(noteEdits.get(`${r.id}/${k}`)?.value ?? n[k])}</textarea></label><div class="unsaved" id="unsaved-${k}" role="alert"></div>`;
  const swatches = (n?.color_swatches ?? []).filter((x) => HEX.test(x.hex)); // cards written before color notes have none
  const color = swatches.length || n?.color_formula ? `<section class="color"><h3>Color &amp; codes</h3>${swatches.length ? `<ul class="swatches">${swatches.map(swatchItem).join('')}</ul>` : ''}${line(['color_formula', 'Color formula &amp; placement'])}</section>` : '';
  put(el, `<div class="bar"><button class="icon" data-act="back" aria-label="Back">${BACK}</button><h2>${esc(r.style_name)}</h2></div><div class="body">
    <div class="pair"><img src="${esc(r.front)}" alt="Front view">${r.side ? `<img src="${esc(r.side)}" alt="Side view">` : ''}</div>
    ${working ? '<p class="est">Writing the notes...</p>' : r.barber_status === 'failed' ? `<p class="err">${esc(r.barber_error ?? 'The notes could not be written.')}</p>` : ''}
    ${n ? `<p class="est">Suggested estimates read from a picture. Confirm them with your ${womens ? 'stylist' : 'barber'}. Tap any line to edit it.</p>${color}${(womens ? FIELDS_WOMENS : FIELDS_MENS).map(line).join('')}` : ''}
    ${working ? '' : `<button class="btn wide" data-act="notes"${off('text')}>${n ? 'Write new notes' : 'Write the notes'}</button>`}</div>`);
  drawUnsaved(); el.hidden = false;
}
/** Below each line of the open card that could not be saved: why, and a button to try again. Apart from the card, so that it shows while somebody types in another line. */
function drawUnsaved() {
  for (const [k] of [...FIELDS_MENS, ['color_formula']]) {
    const el = $(`#unsaved-${k}`), why = noteEdits.get(`${ui.detail}/${k}`)?.error;
    if (el) put(el, why ? `<p class="err">Not saved. ${esc(why)}</p><button type="button" class="btn small" data-act="save-note" data-field="${k}">Try again</button>` : '');
  }
}

// ---- layers: the phone's own Back button closes them ----
function lock() { document.body.classList.toggle('locked', !!ui.detail || ui.barber); }
function openCut(id) {
  if (!ui.detail) history.pushState({ layer: 1 }, '');
  ui.detail = id; ui.angle = 'front'; $('#detail').innerHTML = ''; lock(); draw(); $('#detail').scrollTop = 0;
}
addEventListener('popstate', () => { if ($('#settings').open) { $('#settings').close(); return; } if ($('#ask').open) $('#ask').close(); if (ui.barber) ui.barber = false; else ui.detail = null; lock(); draw(); });
history.replaceState({}, '');
$('#settings').addEventListener('cancel', (e) => { e.preventDefault(); history.back(); }); // the Escape key
$('#settings').addEventListener('click', (e) => { if (e.target === $('#settings')) history.back(); }); // beside it

/** A question with two buttons. Resolves true only on the confirming one. */
function ask(title, lines, yes, danger = false) {
  const d = $('#ask');
  d.innerHTML = `<h2>${esc(title)}</h2>${lines.map((l) => `<p>${esc(l)}</p>`).join('')}<div class="two"><button class="btn" value="no">Cancel</button><button class="btn ${danger ? 'danger' : 'primary'}" value="yes">${esc(yes)}</button></div>`;
  return new Promise((resolve) => {
    let answer = false;
    d.onclick = (e) => { const b = e.target.closest('button'); if (b) { answer = b.value === 'yes'; d.close(); } else if (e.target === d) d.close(); };
    d.onclose = () => resolve(answer);
    d.showModal();
  });
}

const actions = {
  tab: (d) => go(d.tab),
  theme: () => { ui.theme = ui.theme === 'light' ? 'dark' : 'light'; store.set('theme', ui.theme); applyTheme(ui.theme); },
  cat: (d) => { ui.cat = d.cat; draw(); },
  fav: (d) => { ui.fav = d.fav === '1'; draw(); },
  group: (d) => { const id = currentSet().id; if (currentSet().style_group !== d.group) return act('group', async () => { const s = await api('PATCH', `/api/photo-sets/${id}`, { style_group: d.group }); state.photo_sets = state.photo_sets.map((x) => (x.id === id ? s : x)); draw(); }); },
  beard: (d) => { ui.beard = d.beard; $$('#beard button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.beard === ui.beard))); },
  quality: (d) => { const s = sourceOf('image'); if (s) return choose('image', 'model', modelFor(s, d.quality)); },
  settings: () => { $('#settings').showModal(); history.pushState({ layer: 1 }, ''); return loadSettings('GET', '/api/ai/settings'); },
  'settings-close': () => history.back(),
  sub: ({ sub: kind, provider }) => loadSettings('POST', '/api/ai/settings', { [`${kind}_subscriptions`]: { [provider]: !linkOf(kind, provider)?.enabled } }),
  recheck: () => loadSettings('POST', '/api/ai/connections/refresh'),
  // The pick stays as it is, so the text is paused until somebody picks another model.
  'remove-model': async () => { const s = textApi(), id = addedModel(); if (id && await changeModels(s.provider, { remove: id })) $('#s-textModel').focus(); },
  signout: () => act('signout', async () => { await api('POST', '/api/auth/logout'); signedOut(); }),
  style: (d) => tryOn({ mode: 'preset', style_key: d.key }, styles.find((s) => s.key === d.key).name),
  pick: (d) => tryOn({ mode: 'ai_pick', pick_id: d.id }, picksOf(currentSet()).find((r) => r.id === d.id).name),
  steal: async () => { if (ui.picked.ref && await tryOn({ mode: 'steal', ref: ui.picked.ref }, 'Stolen cut')) { delete ui.picked.ref; showPicked($('#refShot'), null); drawFixed(); } },
  analyze: () => act('analyze', () => api('POST', `/api/photo-sets/${currentSet().id}/analyze`, choice('text'))),
  open: (d) => openCut(d.id),
  back: () => history.back(),
  angle: (d) => { ui.angle = d.angle; draw(); },
  star: () => act('star', () => api('PATCH', `/api/renders/${ui.detail}`, { is_favorite: !byId(ui.detail).is_favorite })),
  retry: () => act('retry', () => api('POST', `/api/renders/${ui.detail}/retry`, choice('image'))),
  tweak: (d) => sendTweak(d.tweak),
  barber: () => { ui.barber = true; history.pushState({ layer: 2 }, ''); const r = byId(ui.detail); draw(); $('#barber').scrollTop = 0; if (works('text') && !r.barber_notes && !isWorking(r.barber_status)) actions.notes(); },
  notes: async () => {
    if (byId(ui.detail).barber_notes && !await ask('Write new notes?', ['This replaces the notes on this card, your edits too.'], 'Replace')) return;
    const id = ui.detail;
    act('notes', async () => { await api('POST', `/api/renders/${id}/barber`, choice('text')); for (const [key, { error }] of noteEdits) if (error && key.startsWith(`${id}/`)) noteEdits.delete(key); }); // those lines are replaced too
  },
  'save-note': ({ field }) => { const edit = noteEdits.get(`${ui.detail}/${field}`); if (edit?.error) return saveNote(ui.detail, field, edit.value); },
  rotate: async ({ turn: slot }) => {
    const url = ui.picked[slot]; if (!url || ['rotate', 'save'].some((k) => ui.sending.has(k))) return;
    ui.sending.add('rotate');
    try { const turned = await turn(url); if (ui.picked[slot] === url) { ui.picked[slot] = turned; showPicked($(`[data-slot=${slot}] .shot`), turned); } } // unless another one was picked meanwhile
    catch { toast('That photo could not be rotated. Pick it again.', true); } finally { ui.sending.delete('rotate'); }
  },
  del: async () => { const id = ui.detail; if (await ask('Delete this cut?', ['The pictures and notes go with it. This cannot be undone.'], 'Delete', true)) act('del', async () => { await api('DELETE', `/api/renders/${id}`); history.back(); toast('Deleted'); }); },
  'del-set': async () => { const s = currentSet(), n = setRenders().length; if (await ask(`Delete "${s.label}"?`, [`Its photos${n ? ` and ${n} ${n === 1 ? 'cut' : 'cuts'}` : ''} go with it. This cannot be undone.`], 'Delete', true)) act('del-set', async () => { await api('DELETE', `/api/photo-sets/${s.id}`); toast('Deleted'); }); },
};
/** Nothing of the photos stays on the page once somebody has signed out. */
function signedOut() {
  auth = { auth_required: true, authenticated: false }; state = EMPTY; loaded = false; ui.detail = null; ui.barber = false; ui.picked = {}; ui.links = null; noteEdits.clear();
  $('#detail').innerHTML = ''; put($('#barber'), ''); $$('[data-slot] .shot, #refShot').forEach((el) => showPicked(el, null)); $('#saveSet').disabled = true;
  lock(); draw();
}
$('#loginForm').addEventListener('submit', async (e) => {
  e.preventDefault(); const field = $('#password'), error = $('#loginError'); error.hidden = true;
  try { await api('POST', '/api/auth/login', { password: field.value }); field.value = ''; auth = null; await refresh(); }
  catch (err) { error.textContent = err.message; error.hidden = false; field.select(); }
});
function sendTweak(instruction) {
  return act(`tweak-${instruction}`, async () => {
    const r = await api('POST', `/api/renders/${ui.detail}/tweak`, { instruction, ...choice('image') });
    if ($('#tweakText')) $('#tweakText').value = '';
    await refresh(); openCut(r.id); toast(`${instruction}: in the queue`);
  });
}
document.addEventListener('click', (e) => { const b = e.target.closest('[data-act]'); if (b && !b.disabled) actions[b.dataset.act](b.dataset); });
document.addEventListener('submit', (e) => { if (e.target.id !== 'tweakForm') return; e.preventDefault(); const t = $('#tweakText').value.trim(); if (t && works('image')) sendTweak(t); });

// ---- before and after ----
function slide(el, x) { const p = Math.max(0, Math.min(100, x)); el.style.setProperty('--x', `${p}%`); el.setAttribute('aria-valuenow', String(Math.round(p))); }
const slideTo = (el, e) => { const b = el.getBoundingClientRect(); slide(el, ((e.clientX - b.left) / b.width) * 100); };
document.addEventListener('pointerdown', (e) => { const el = e.target.closest?.('#cmp'); if (!el) return; el.setPointerCapture(e.pointerId); el.dataset.drag = '1'; slideTo(el, e); });
document.addEventListener('pointermove', (e) => { const el = e.target.closest?.('#cmp'); if (el?.dataset.drag) slideTo(el, e); });
for (const t of ['pointerup', 'pointercancel']) document.addEventListener(t, () => { const el = $('#cmp'); if (el) delete el.dataset.drag; });
document.addEventListener('keydown', (e) => { if (e.target.id === 'cmp' && ['ArrowLeft', 'ArrowRight'].includes(e.key)) { e.preventDefault(); slide(e.target, Number(e.target.getAttribute('aria-valuenow')) + (e.key === 'ArrowLeft' ? -5 : 5)); } });

if (!['photos', 'try', 'gallery'].includes(ui.tab)) ui.tab = 'photos';
draw(); refresh();
