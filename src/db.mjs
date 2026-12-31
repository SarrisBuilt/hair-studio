import { DatabaseSync } from 'node:sqlite';
import { chmodSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

// One entry per schema version. Add to the end; never change one that has shipped.
const MIGRATIONS = [`
CREATE TABLE photo_sets (
  id TEXT PRIMARY KEY, label TEXT NOT NULL,
  -- Which catalog this person uses: "auto" until the analysis or a tap decides.
  style_group TEXT NOT NULL DEFAULT 'auto' CHECK (style_group IN ('auto','mens','womens')),
  front_path TEXT NOT NULL, side_path TEXT,
  analysis_json TEXT, analysis_status TEXT, analysis_error TEXT, created_at INTEGER NOT NULL
);
CREATE TABLE renders (
  id TEXT PRIMARY KEY,
  photo_set_id TEXT NOT NULL REFERENCES photo_sets(id) ON DELETE CASCADE,
  parent_render_id TEXT REFERENCES renders(id) ON DELETE SET NULL,
  mode TEXT NOT NULL CHECK (mode IN ('preset','ai_pick','steal','custom','tweak')),
  style_key TEXT, style_name TEXT NOT NULL, prompt TEXT NOT NULL, options_json TEXT NOT NULL,
  ref_image_path TEXT, front_out_path TEXT, side_out_path TEXT,
  status TEXT NOT NULL CHECK (status IN ('queued','rendering_front','rendering_side','done','failed')),
  error TEXT, is_favorite INTEGER NOT NULL DEFAULT 0,
  barber_notes_json TEXT, barber_status TEXT,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE INDEX renders_by_set ON renders(photo_set_id, created_at DESC);
CREATE INDEX renders_by_parent ON renders(parent_render_id);
CREATE TABLE jobs (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('analyze','render','tweak','barber')),
  target_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued','running','done','failed')),
  input_json TEXT NOT NULL DEFAULT '{}', error TEXT,
  started_at INTEGER, finished_at INTEGER, created_at INTEGER NOT NULL
);
CREATE INDEX jobs_open ON jobs(status, created_at) WHERE status IN ('queued','running');
CREATE INDEX jobs_by_target ON jobs(target_id, created_at DESC);
-- One row per paid call, written before it is sent. "reserved" counts at its estimate until the answer settles or releases it.
CREATE TABLE spend_events (
  id TEXT PRIMARY KEY, month TEXT NOT NULL, kind TEXT NOT NULL, model TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('reserved','settled','released')),
  est_usd REAL NOT NULL, actual_usd REAL,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE INDEX spend_by_month ON spend_events(month);
`, `
-- What was picked in the app's own Settings (ai.mjs). A row here wins over .env.
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`];

export function openDb(file) {
  const raw = new DatabaseSync(file);
  if (file !== ':memory:' && process.platform !== 'win32') chmodSync(file, 0o600);
  raw.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;');
  const tx = (fn) => { raw.exec('BEGIN IMMEDIATE'); try { const r = fn(); raw.exec('COMMIT'); return r; } catch (e) { raw.exec('ROLLBACK'); throw e; } };
  const { user_version: at } = raw.prepare('PRAGMA user_version').get();
  for (let i = at; i < MIGRATIONS.length; i++) tx(() => { raw.exec(MIGRATIONS[i]); raw.exec(`PRAGMA user_version = ${i + 1}`); });

  const cache = new Map();
  const st = (sql) => { let s = cache.get(sql); if (!s) cache.set(sql, s = raw.prepare(sql)); return s; };
  const get = (sql, ...a) => st(sql).get(...a), all = (sql, ...a) => st(sql).all(...a), run = (sql, ...a) => st(sql).run(...a);
  // Column names below come from this app's own code, never from a request.
  const insert = (table, row) => { const k = Object.keys(row); run(`INSERT INTO ${table} (${k.join(',')}) VALUES (${k.map(() => '?').join(',')})`, ...Object.values(row)); return row; };
  const update = (table, id, set) => { const k = Object.keys(set); return run(`UPDATE ${table} SET ${k.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`, ...Object.values(set), id).changes; };
  const now = () => Date.now();
  return {
    raw, tx, get, all, run,
    close: () => raw.close(),
    photoSet: (id) => get('SELECT * FROM photo_sets WHERE id = ?', id),
    render: (id) => get('SELECT * FROM renders WHERE id = ?', id),
    addPhotoSet: (row) => insert('photo_sets', { created_at: now(), ...row }),
    addRender: (row) => insert('renders', { status: 'queued', created_at: now(), updated_at: now(), ...row }),
    addJob: (kind, target_id, input = {}) => insert('jobs', { id: randomUUID(), kind, target_id, status: 'queued', input_json: JSON.stringify(input), created_at: now() }),
    addSpend: (row) => insert('spend_events', { id: randomUUID(), status: 'reserved', created_at: now(), updated_at: now(), ...row }),
    setPhotoSet: (id, set) => update('photo_sets', id, set),
    setRender: (id, set) => update('renders', id, { ...set, updated_at: now() }),
    setJob: (id, set) => update('jobs', id, set),
    setSpend: (id, set) => update('spend_events', id, { ...set, updated_at: now() }),
    getSetting: (key) => get('SELECT value FROM settings WHERE key = ?', key)?.value ?? null,
    setSetting: (key, value) => { run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', key, String(value)); },
    allSettings: () => Object.fromEntries(all('SELECT key, value FROM settings ORDER BY key').map((r) => [r.key, r.value])),
    openJobs: (target) => all("SELECT * FROM jobs WHERE target_id = ? AND status IN ('queued','running')", target),
    /** What a month has cost so far, by this app's own estimate. A call without a settled price counts at what was reserved for it. */
    monthSpend: (month) => get("SELECT COALESCE(SUM(COALESCE(actual_usd, est_usd)), 0) usd FROM spend_events WHERE month = ? AND status IN ('reserved','settled')", month).usd,
  };
}
