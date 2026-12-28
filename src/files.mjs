// Everything on disk: photos, reference pictures and renders, all of it under one data folder.
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { AppError } from './errors.mjs';

export const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
export const MIME = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };

/** { mime, width, height } from the bytes themselves, or null when it is not a readable JPEG, PNG or WebP. */
export function sniff(b) {
  if (b.length < 32) return null;
  if (b.readUInt32BE(0) === 0x89504e47 && b.readUInt32BE(4) === 0x0d0a1a0a && b.toString('latin1', 12, 16) === 'IHDR') return { mime: 'image/png', width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') {
    const kind = b.toString('latin1', 12, 16);
    if (kind === 'VP8 ') return { mime: 'image/webp', width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff };
    if (kind === 'VP8L') { const n = b.readUInt32LE(21); return { mime: 'image/webp', width: (n & 0x3fff) + 1, height: ((n >>> 14) & 0x3fff) + 1 }; }
    if (kind === 'VP8X') return { mime: 'image/webp', width: b.readUIntLE(24, 3) + 1, height: b.readUIntLE(27, 3) + 1 };
    return null;
  }
  if (b[0] !== 0xff || b[1] !== 0xd8 || b[2] !== 0xff) return null;
  for (let i = 2; i + 9 < b.length;) {
    if (b[i] !== 0xff) return null;
    const m = b[i + 1];
    if (m === 0xff) { i++; continue; }
    if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return { mime: 'image/jpeg', height: b.readUInt16BE(i + 5), width: b.readUInt16BE(i + 7) };
    i += 2 + b.readUInt16BE(i + 2);
  }
  return null;
}

/** A photo from the phone, as a data: address, checked by its bytes and not by what it says it is. */
export function decodeUpload(value, what = 'photo') {
  const m = typeof value === 'string' ? /^data:image\/(?:jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value) : null;
  if (!m) throw new AppError(400, `That ${what} could not be read. Use a JPEG, PNG or WebP picture.`);
  const buf = Buffer.from(m[1], 'base64');
  if (buf.length > 12 * 1024 * 1024) throw new AppError(413, `That ${what} is too large.`);
  const info = sniff(buf);
  if (!info) throw new AppError(400, `That ${what} is not a JPEG, PNG or WebP picture.`);
  if (Math.min(info.width, info.height) < 200 || Math.max(info.width, info.height) > 8000) throw new AppError(400, `That ${what} must be between 200 and 8000 pixels on each side.`);
  return { buf, ...info };
}

const RENDER_MIN = 5 * 1024, RENDER_MAX = 20 * 1024 * 1024;
/** A picture Gemini made, once its size and bytes check out: { bytes, mime, ext }. */
export function checkRender(bytes) {
  if (bytes.length < RENDER_MIN || bytes.length > RENDER_MAX) throw new AppError(502, 'Gemini returned a picture of the wrong size. Tap Retry.', 'bad_image');
  const info = sniff(bytes);
  if (!info) throw new AppError(502, 'Gemini returned a file that is not a picture. Tap Retry.', 'bad_image');
  return { bytes, mime: info.mime, ext: EXT[info.mime] };
}

export function createFiles(dataDir) {
  const root = path.resolve(dataDir);
  for (const d of ['', 'photos', 'refs', 'renders']) mkdirSync(path.join(root, d), { recursive: true, mode: 0o700 });
  /** The database holds paths relative to the data folder; nothing outside it can be opened or removed. */
  const abs = (rel) => {
    const to = path.resolve(root, rel);
    if (!to.startsWith(root + path.sep)) throw new Error('path outside the data folder');
    return to;
  };
  const write = (rel, buf) => { const to = abs(rel), tmp = `${to}.${randomUUID()}.tmp`; writeFileSync(tmp, buf, { mode: 0o600 }); renameSync(tmp, to); return rel; };
  return {
    root, abs, write,
    read: (rel) => readFileSync(abs(rel)),
    remove(...rels) { for (const rel of rels) if (rel) rmSync(abs(rel), { force: true }); },
    savePhoto: (folder, name, up) => write(`${folder}/${name}.${EXT[up.mime]}`, up.buf),
    saveRender: (renderId, angle, made) => write(`renders/${renderId}-${angle}.${made.ext}`, made.bytes),
  };
}
