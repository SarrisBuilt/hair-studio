// What an agy job may do. One policy, enforced in three places:
//   1. mayRun      answers agy's session/request_permission (agy.mjs)
//   2. hookVerdict runs before EVERY tool, the image subagent's own included (gate-hook.mjs)
//   3. ranOutside  kills the job as soon as a tool outside the policy is reported as started (agy.mjs)
// The hook matters most: agy runs invoke_subagent, and all a subagent does, without asking permission unless a hook says "ask".
import { appendFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';

export const IMAGE_AGENT = 'image-generator';
const argsOf = (call) => { const a = call?.rawInput ?? call?.args; return a && typeof a === 'object' ? a : {}; };

/** Is this path strictly inside dir, also after following links? */
export function inside(dir, target) {
  if (typeof target !== 'string' || !target || target.includes('\0')) return false;
  const under = (root, p) => p.startsWith(root + path.sep);
  const root = path.resolve(dir), full = path.resolve(root, target);
  if (!under(root, full)) return false;
  try { return under(realpathSync(root), realpathSync(full)); } catch (e) { return e.code === 'ENOENT'; }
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
/** Counts one generate_image call of this job and says whether it still fits. One byte is added before looking, so calls made at the same moment can never pass the limit together. */
export function takeDraw(jobDir) {
  const file = path.join(jobDir, '.agents', 'draws');
  appendFileSync(file, '.', { mode: 0o600 });
  return statSync(file).size <= MAX_DRAWS;
}
