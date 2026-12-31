// Errors the phone may see. Anything else is logged on the server and shown as one plain line.
export class AppError extends Error {
  constructor(status, message, code = 'app') { super(message); this.status = status; this.code = code; }
}
export const publicMessage = (e) => (e instanceof AppError ? e.message : 'Something went wrong on the server. Tap Retry.');

/** What is taken out of any text, in this order: tokens, then addresses, then paths. Web addresses stay readable, and so do this app's own /api/ and /v1/ ones. */
const PRIVATE = [
  [/\bBearer\s+\S+/gi, '<redacted>'],
  [/((?:access|refresh|id)[_-]?token(?:\\*["'])?\s*[:=]\s*(?:\\*["'])?)[^\s"'\\,;&})\]]+/gi, '$1<redacted>'], // access_token=x, "refresh_token":"x", accessToken: x
  [/(?<![a-z\d])eyJ[\w-]+\.[\w-]+\.[\w.-]*/gi, '<redacted>'],
  [/\b(?:sk-|AIza|ya29\.|eyJ)[\w*.-]+/g, '<redacted>'],
  [/[^\s"'`<>(),;:=@/\\]{1,64}@[^\s"'`<>(),;:=@/\\]{1,255}\.[a-z]{2,}/gi, '<email>'],
  [/\bfile:\/\/[^\s"'`<>)]+?(?=(?::\d+)*(?:[\s"'`<>)]|$))/gi, '<path>'],
  [/(["'`])(?:file:\/\/|[a-z]:[\\/]|\\\\|\/(?!(?:api|v\d\w*)\/)[^"'`/\n]+\/)[^"'`\n]*\1/gi, '$1<path>$1'], // in quotes, so spaces belong to it
  [/(?:\b[a-z]:[\\/]|\\\\(?=[\w.-]+\\))(?:[^\\/:*?"'`<>|\r\n]*[\\/]+)*[^\\/:*?"'`<>|\s]*/gi, '<path>'],
  [/(?<![\w/\].-])\/(?!(?:api|v\d\w*)\/)(?:[^\s/\\"'`<>(),;:|]+\/)+[^\s/\\"'`<>(),;:|]*/g, '<path>'],
];
/** Text made safe to show or log, without configured keys, anything that looks like one, accounts, or folders of the machine it runs on. */
export function redact(value, secrets = []) {
  let out = String(value);
  for (const key of [...secrets].sort((a, b) => b.length - a.length)) out = out.replaceAll(key, '<redacted>').replaceAll(encodeURIComponent(key), '<redacted>');
  return PRIVATE.reduce((s, [what, by]) => s.replace(what, by), out);
}
