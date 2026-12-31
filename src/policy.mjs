// What an agy job may do. One policy, enforced in three places:
//   1. mayRun      answers agy's session/request_permission (agy.mjs)
//   2. hookVerdict runs before EVERY tool, the image subagent's own included (gate-hook.mjs)
//   3. ranOutside  kills the job as soon as a tool outside the policy is reported as started (agy.mjs)
// The hook matters most: agy runs invoke_subagent, and all a subagent does, without asking permission unless a hook says "ask".
import { lstatSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const IMAGE_AGENT = 'image-generator';
const argsOf = (call) => { const a = call?.rawInput ?? call?.args; return a && typeof a === 'object' ? a : {}; };

/** Where a path really leads, spelled the way the system spells it. What is not there yet counts from the nearest folder that is. null: cannot be told. */
function canonical(full) {
  for (let at = full, rest = []; ; at = path.dirname(at)) {
    try { return path.join(realpathSync.native(at), ...rest); } catch (e) {
      if (e.code !== 'ENOENT' || at === path.dirname(at) || lstatSync(at, { throwIfNoEntry: false })) return null; // the last one: a link to nowhere, which a write would follow
    }
    rest.unshift(path.basename(at));
  }
}
/** The names a full path is made of. Only the letter of a Windows drive is the same either way: a folder there can tell "Job" and "job" apart. Elsewhere "\" is part of a name. */
export const segments = (full, platform = process.platform) => (platform === 'win32' ? full.replace(/^[a-z]:/, (drive) => drive.toUpperCase()).replace(/[\\/]+$/, '').split(/[\\/]/) : full.replace(/\/+$/, '').split('/'));
/** Is full below root, name by name and exactly as written? Not path.relative: on Windows that one does not look at capitals. */
export const isBelow = (root, full, platform) => { const above = segments(root, platform), all = segments(full, platform); return all.length > above.length && above.every((name, i) => name === all[i]); };
/** Is this path strictly inside dir, also after following links? One with ".." in it never is: what that means depends on who follows it. */
export function inside(dir, target) {
  if (typeof target !== 'string' || !target || target.includes('\0') || target.split(/[\\/]/).includes('..')) return false;
  try { const root = canonical(path.resolve(dir)), full = canonical(path.resolve(dir, target)); return !!root && !!full && isBelow(root, full); } catch { return false; }
}

/** kind 'text' gets no tools at all; kind 'image' gets the image subagent and reads inside its own job folder. */
export function mayRun(call, { kind, jobDir }) {
  if (kind !== 'image') return false;
  const args = argsOf(call);
  if (call?.name === IMAGE_AGENT) return true;
  if (call?.name === 'invoke_subagent') return args.TypeName === IMAGE_AGENT;
  if (call?.name === 'read_file') return inside(jobDir, args.Path ?? args.AbsolutePath ?? args.path);
  return false;
}

/** The two steps the image subagent cannot work without: draw from our photos, and hand its answer back to the job that started it. */
export function subagentStep(call, { kind, jobDir }, rootConversationId) {
  if (kind !== 'image') return false;
  const args = argsOf(call);
  if (call?.name === 'generate_image') return Array.isArray(args.ImagePaths) && args.ImagePaths.length > 0 && args.ImagePaths.every((p) => inside(jobDir, p));
  if (call?.name === 'send_message') return !!rootConversationId && args.Recipient === rootConversationId;
  return false;
}

/** 'ask' sends the call on to mayRun; 'allow' leaves the subagent's own step as agy would run it; everything else stops here. */
export function hookVerdict(payload, policy) {
  const call = payload?.toolCall;
  if (mayRun(call, policy)) return { decision: 'ask' };
  if (subagentStep(call, policy, payload?.rootConversationId)) return { decision: 'allow' };
  return { decision: 'deny', reason: 'Not available in this job. Continue without it.' };
}

/** agy reports a tool as started before anything has refused it, so even an attempt counts. A refusal ("failed") or a question ("pending") does not. */
export const ranOutside = (call, policy, sessionId) => ['in_progress', 'completed'].includes(call?.status) && !mayRun(call, policy) && !subagentStep(call, policy, sessionId);

export const MAX_DRAWS = 2;
/** Takes one of the places this job has for a generate_image call, and says whether there was one left. Only one call can make a file that must be new, on every system, so calls made at the same moment can never pass the limit together. */
export function takeDraw(jobDir) {
  for (let i = 1; i <= MAX_DRAWS; i++) try { writeFileSync(path.join(jobDir, '.agents', `draw-${i}`), '', { flag: 'wx', mode: 0o600 }); return true; } catch (e) { if (e.code !== 'EEXIST') throw e; }
  return false;
}
