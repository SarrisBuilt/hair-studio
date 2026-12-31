// Reading .env, once, at the start.
import { existsSync, readFileSync } from 'node:fs';

const ENV_LINE = /^[ \t]*(?:export[ \t]+)?([A-Za-z_][A-Za-z0-9_]*)[ \t]*=(.*)$/s;
const SINGLE = /^'([^']*)'[ \t]*(?:#.*)?$/s, DOUBLE = /^"((?:[^"\\]|\\.)*)"[ \t]*(?:#.*)?$/s;
const ESCAPES = { n: '\n', r: '\r', t: '\t', '"': '"', '\\': '\\' };
/**
 * The text of a .env file as { KEY: value }. Not node:util's parseEnv: that one reads "KEY=   " as the whole next line.
 * One line, one value: a value never reaches into the next line. Blank lines, # lines and malformed lines are skipped.
 *   KEY=plain # note     outer spaces go, and so does a # with a space or tab before it; abc#123 stays whole
 *   KEY='as $is #1'      exactly what is between the quotes; Docker Compose can refuse one that ends in a backslash
 *   KEY="a\tb"           the same, but \n \r \t \" \\ are expanded; $ is never replaced
 * After a closing quote only a # note may follow. "export " in front of the key is allowed.
 */
export function parseDotEnv(text) {
  const out = Object.create(null); // so a key named __proto__ is a key like any other
  for (const line of text.replace(/^\uFEFF/, '').split(/\r\n?|\n/)) {
    const [, key, rest] = ENV_LINE.exec(line) ?? []; if (!key) continue;
    const value = rest.replace(/^[ \t]+/, '');
    if (value[0] === "'") { const m = SINGLE.exec(value); if (m) out[key] = m[1]; }
    else if (value[0] === '"') { const m = DOUBLE.exec(value); if (m) out[key] = m[1].replace(/\\([nrt"\\])/g, (_, c) => ESCAPES[c]); }
    else out[key] = rest.replace(/[ \t]#.*$/s, '').replace(/^[ \t]+|[ \t]+$/g, '');
  }
  return out;
}

/** Reads a .env file into env. A variable that is already set is never replaced. */
export function loadDotEnv(file, env = process.env) {
  if (!existsSync(file)) return;
  for (const [k, value] of Object.entries(parseDotEnv(readFileSync(file, 'utf8')))) if (!Object.hasOwn(env, k)) Object.defineProperty(env, k, { value, enumerable: true, writable: true, configurable: true });
}
