// Errors the phone may see. Anything else is logged on the server and shown as one plain line.
export class AppError extends Error {
  constructor(status, message, code = 'app') { super(message); this.status = status; this.code = code; }
}
export const publicMessage = (e) => (e instanceof AppError ? e.message : 'Something went wrong on the server. Tap Retry.');

/** Text made safe to show or log: every configured key, and anything that looks like one, removed. */
export function redact(value, secrets = []) {
  let out = String(value);
  for (const key of [...secrets].sort((a, b) => b.length - a.length)) out = out.replaceAll(key, '<redacted>').replaceAll(encodeURIComponent(key), '<redacted>');
  return out.replace(/\bBearer\s+\S+/gi, '<redacted>').replace(/\b(?:sk-|AIza|ya29\.|eyJ)[\w*.-]+/g, '<redacted>');
}
