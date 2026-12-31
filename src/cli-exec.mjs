// Runs command-line programs for one job: a folder of its own, a process group for each, a short list of environment
// variables, and limits on time and output. Nothing of it is left behind when runJob returns.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';

/** How long a question may take, and a command that only reports something. */
export const CLI_TIMEOUT_MS = 180_000, REPORT_TIMEOUT_MS = 15_000;
const MAX_OUTPUT = 2 * 1024 * 1024, STDERR_TAIL = 8 * 1024, GRACE_MS = 3000, DEAD_WAIT_MS = 5000;

/**
 * code says what went wrong, detail is for the server log only. It is always worded here: never a path, and never what a program wrote,
 * which could hold an account, a token or a folder name.
 */
export class CliError extends Error {
  constructor(code, detail = '') { super(code); this.code = code; this.detail = String(detail); }
}
/** The one thing of a program's own that may go into a detail: a short name, such as a plan or a tool. "?" for anything else. */
export const plain = (s) => (typeof s === 'string' && /^[\w.-]{1,120}$/.test(s) ? s : '?');
/**
 * The bytes of a sign-in or settings file, or null when there is none. Looked at and read through one handle, and never through a link.
 * sound: throws when the file is no good for another reason, given what fstat says. name: how to call it, since its path is never told.
 */
export function readRegular(file, name, sound = () => {}) {
  const no = (why) => new CliError('auth', `${name}: ${why}`), check = (st) => { if (!st.isFile()) throw no('not a regular file'); sound(st); };
  let seen, fd;
  try {
    seen = lstatSync(file); check(seen); // of the link itself, never of what it points to
    fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    const open = fstatSync(fd); check(open); if (open.ino !== seen.ino || open.dev !== seen.dev) throw no('replaced while it was read');
    return readFileSync(fd);
  } catch (e) {
    if (e instanceof CliError) throw e;
    if (!seen && e.code === 'ENOENT') return null;
    throw no(e.code ?? 'cannot be read');
  } finally { if (fd !== undefined) closeSync(fd); }
}

/** Which of the codes a program's own words mean. */
export function classify(text, fallback = 'crashed') {
  if (/quota|resource.?exhausted|rate.?limit|too many requests|\b429\b|usage limit|hit your [\w -]*limit|spending limit|out of credits|prepaid|ai credits/i.test(text)) return 'quota';
  if (/unauthenticated|unauthorized|not (?:logged|signed) in|(?:log|sign).?in (?:is )?required|please (?:log|sign).?in|run \/login|\b401\b|invalid_grant/i.test(text)) return 'auth';
  if (/model\b.{0,120}(?:not (?:exist|found|supported|available)|no access)/i.test(text)) return 'model';
  return fallback;
}
/** A program that ended before it should have. Its words only decide which code it gets. */
export const ended = ({ code, stderr }, said = '') => new CliError(classify(`${said}\n${stderr}`), `exit ${code}`);
/** One line of its output as an object. Anything else it prints is not for us. */
export const event = (line) => { try { const e = JSON.parse(line); return e !== null && typeof e === 'object' ? e : {}; } catch { return {}; } };

const ALLOWED = ['HOME', 'PATH', 'USER', 'LOGNAME', 'LANG', 'TERM', 'TMPDIR', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'XDG_STATE_HOME', 'XDG_RUNTIME_DIR'];
/** What a program needs to run as the signed-in user, plus what this job sets itself. A list of what stays, so that no key or password can slip through. */
export const childEnv = (base, set = {}) => ({ ...Object.fromEntries(ALLOWED.filter((k) => base[k] !== undefined).map((k) => [k, base[k]])), ...set });

// ---- processes ----
const live = new Set(); // leaders of process groups that may still have members
const signalGroup = (pid, sig) => { try { process.kill(-pid, sig); } catch { /* gone */ } };
const groupAlive = (pid) => { try { process.kill(-pid, 0); return true; } catch (e) { return e.code !== 'ESRCH'; } };
process.on('exit', () => { for (const pid of live) signalGroup(pid, 'SIGKILL'); });
async function groupEnds(pid, ms) {
  for (const end = Date.now() + ms; groupAlive(pid);) { if (Date.now() >= end) return false; await new Promise((r) => setTimeout(r, 20)); }
  return true;
}
/** Ends a whole process group: asked first, forced after the grace period. Can be called again at any time. True once nothing of it is left. */
export async function killGroup(pid, graceMs = GRACE_MS) {
  if (!live.has(pid)) return true; // the number may belong to somebody else by now
  signalGroup(pid, 'SIGTERM');
  if (!await groupEnds(pid, graceMs)) { signalGroup(pid, 'SIGKILL'); if (!await groupEnds(pid, DEAD_WAIT_MS)) return false; }
  live.delete(pid);
  return true;
}

// ---- job folders ----
const OWNER = '.owner.json';
/** What Linux says about a process, or null: elsewhere, or when it is gone. start is counted from boot, so a number that is used again has another one. */
function inspect(pid) {
  const read = (f) => { try { return f(); } catch { return ''; } }, at = `/proc/${pid}`;
  const stat = read(() => readFileSync(`${at}/stat`, 'utf8')), fields = stat.slice(stat.lastIndexOf(')') + 2).split(' '); // the name before it may hold spaces
  const args = read(() => readFileSync(`${at}/cmdline`, 'utf8')).split('\0');
  return stat && { start: fields[19], group: Number(fields[2]), session: Number(fields[3]), name: stat.slice(stat.indexOf('(') + 1, stat.lastIndexOf(')')), args, cmd: args.join(' ').trim(), cwd: read(() => readlinkSync(`${at}/cwd`)) };
}
/** Written down next to the job, for the next server in case this one is killed. */
function noteOwner(jobDir, childPid, bin) {
  const p = inspect(childPid);
  writeFileSync(path.join(jobDir, OWNER), JSON.stringify({ serverPid: process.pid, childPid, bin, childStart: p?.start ?? null, cmd: p?.cmd.slice(0, 200) ?? '' }), { mode: 0o600 });
}
/**
 * The process group a dead server left running for this folder, or null. The program itself has to match in start time and looks: the number alone may be
 * somebody else's by now. When the program has ended, one member of its group that is shown to be ours is enough.
 */
function orphanOf(jobDir) {
  let o, real; try { o = JSON.parse(readFileSync(path.join(jobDir, OWNER), 'utf8')); real = realpathSync(jobDir); } catch { return null; }
  if (!Number.isInteger(o?.childPid) || o.childPid < 2 || typeof o.bin !== 'string' || !o.bin || !/^\d+$/.test(o.childStart ?? '')) return null;
  const { childPid: pid, childStart, bin } = o, name = path.basename(bin), leader = inspect(pid);
  // A number is not given out again while a group still goes by it: if somebody else has it now, nothing of ours is left.
  if (leader && leader.start !== childStart) return null;
  const inFolder = (p) => p.cwd === real || p.cwd.startsWith(real + path.sep) || p.cmd.includes(jobDir) || p.cmd.includes(real);
  if (leader && (inFolder(leader) || leader.name === name || leader.cmd.includes(name))) return pid;
  if (!groupAlive(pid)) return null;
  // runCli starts every program in a session of its own, so its group and its session have the same number. A job started from a shell does not.
  const ours = (p) => p && p.group === pid && p.session === pid && Number(p.start) >= Number(childStart) && (inFolder(p) || p.args.some((a) => a === bin || path.basename(a) === bin));
  let all; try { all = readdirSync('/proc'); } catch { return null; }
  return all.some((n) => /^\d+$/.test(n) && ours(inspect(n))) ? pid : null;
}
/**
 * Clears up after servers that are no longer running: first what they left running, then its folder.
 * A folder that belongs to a living server is never touched, and neither is a process that cannot be shown to be ours.
 */
export async function cleanDeadJobDirs(dataDir) {
  const root = path.join(dataDir, 'tmp');
  let names; try { names = readdirSync(root); } catch { return; } // nothing was ever run
  await Promise.all(names.map(async (name) => {
    const server = Number(/^run-([1-9]\d*)-/.exec(name)?.[1]); if (!server) return;
    try { process.kill(server, 0); return; } catch (e) { if (e.code !== 'ESRCH') return; }
    const jobDir = path.join(root, name), orphan = orphanOf(jobDir);
    if (orphan) { live.add(orphan); if (!await killGroup(orphan)) return; } // it can still write there
    rmSync(jobDir, { recursive: true, force: true });
  }));
}

/**
 * One folder for one job. work(jobDir, run) may start several programs in it, one after the other, with run({ bin, args, session, ... }):
 * see start() below. The folder goes when work is done, and only when nothing can write to it any more.
 */
export async function runJob({ dataDir, signal }, work) {
  if (signal?.aborted) throw new CliError('stopped');
  const jobDir = path.join(dataDir, 'tmp', `run-${process.pid}-${randomUUID()}`), left = { running: false };
  mkdirSync(jobDir, { recursive: true, mode: 0o700 });
  try { return await work(jobDir, (o) => start(jobDir, left, { signal, ...o })); } finally { if (!left.running) rmSync(jobDir, { recursive: true, force: true, maxRetries: 3 }); }
}
/** A job of one program. prepare(jobDir) returns the arguments, for a job that needs files first. */
export const runCli = ({ dataDir, args, prepare = () => args, ...o }) => runJob({ dataDir, signal: o.signal }, async (jobDir, run) => run({ ...o, args: await prepare(jobDir) }));

/**
 * session(io, jobDir) holds the conversation and returns the result:
 *   io.write(text), io.end(text)   to the program's stdin
 *   io.onLine(fn)                  every line of its stdout; an error thrown there ends the run at once
 *   io.closed                      resolves to { code, stderr } when the program has ended
 * set: environment variables for this program, on top of the short list.
 */
async function start(jobDir, left, { bin, args, session, env = process.env, set, timeoutMs = CLI_TIMEOUT_MS, signal }) {
  if (signal?.aborted) throw new CliError('stopped');
  let child, timer, fail; const failed = new Promise((_, reject) => { fail = reject; }), onAbort = () => fail(new CliError('stopped')); failed.catch(() => {});
  try {
    child = spawn(bin, args, { cwd: jobDir, env: childEnv(env, set), shell: false, detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
    if (child.pid) { live.add(child.pid); noteOwner(jobDir, child.pid, bin); }
    child.on('error', (e) => fail(new CliError(['ENOENT', 'EACCES'].includes(e.code) ? 'not_found' : 'crashed', `could not be started: ${e.code}`)));
    // The program itself is done: whatever it started and left behind ends too, and with it the last hold on the pipes.
    child.on('exit', () => killGroup(child.pid));
    timer = setTimeout(() => fail(new CliError('timeout')), timeoutMs); signal?.addEventListener('abort', onAbort, { once: true });

    let onLine = () => {}, size = 0, rest = '', over = false, stderr = '';
    const decoder = new StringDecoder('utf8');
    /** No grace period: the program is doing something it must not, or flooding us. */
    const stopNow = (e) => { over = true; rest = ''; signalGroup(child.pid, 'SIGKILL'); fail(e); };
    const take = (line) => { if (over || !line.trim()) return; try { onLine(line); } catch (e) { stopNow(e); } };
    child.stdout.on('data', (d) => {
      if (over) return;
      size += d.length; if (size > MAX_OUTPUT) return stopNow(new CliError('too_large'));
      const lines = (rest + decoder.write(d)).split('\n'); rest = lines.pop(); lines.forEach(take);
    });
    child.stderr.setEncoding('utf8'); child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-STDERR_TAIL); });
    child.stdin.on('error', () => {}); // it ended without reading everything, which its exit code will say
    const closed = new Promise((resolve) => { child.on('close', (code) => { take(rest); resolve({ code, stderr }); }); });

    const io = { write: (s) => child.stdin.write(s), end: (s) => child.stdin.end(s), onLine: (fn) => { onLine = fn; }, closed };
    return await Promise.race([failed, session(io, jobDir)]);
  } finally {
    clearTimeout(timer); signal?.removeEventListener('abort', onAbort);
    if (child?.pid && !await killGroup(child.pid)) left.running = true;
  }
}

// ---- before the first question ----
/** Runs a command that only reports something and resolves to { out, stderr, code }. run: runCli or a job's own, with bin and folder filled in. */
export const report = (run, args, o) => run({
  timeoutMs: REPORT_TIMEOUT_MS, ...o, args,
  async session(io) { let out = ''; io.onLine((line) => { out += `${line}\n`; }); io.end(); return { ...await io.closed, out }; },
});
let checked = new Set();
/** For the tests: forget which programs were looked at. */
export const forgetFlags = () => { checked = new Set(); };
/**
 * Asks a program for its help text, once per program, and refuses it when a switch that keeps it shut in is not there:
 * a version that ignores one, or never had it, would run with tools or personal settings on. Nothing is sent to a model for this.
 * A switch counts only where the help lists it: at the start of a line, after its short form at most, and followed by its value, its description or
 * nothing. A sentence about it ("WARNING: --safe-mode is not supported") does not. onStderr: for a program that prints its help there and nothing on stdout.
 */
export async function checkFlags(run, bin, args, flags, { onStderr = false, ...o } = {}) {
  const key = `${bin} ${args.join(' ')}`; if (checked.has(key)) return;
  const { out, stderr, code } = await report(run, args, o), help = onStderr && !out.trim() ? stderr : out;
  const missing = flags.filter((f) => !new RegExp(`^[ \\t]{0,8}(?:--?[\\w-]+,[ \\t]+)*${f}(?=\\r?$|,|=|[ \\t]{2}|[ \\t]+[<[])`, 'm').test(help));
  if (code !== 0 || missing.length) throw new CliError('flags', `${args.join(' ')}: exit ${code}, missing ${missing.join(' ') || 'nothing'}`);
  checked.add(key);
}
