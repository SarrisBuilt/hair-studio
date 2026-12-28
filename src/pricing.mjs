// What a call costs, by Google's public price list. LOCAL ESTIMATES: the bill in Google Cloud / AI Studio is what counts.
// Source: https://ai.google.dev/gemini-api/docs/pricing (standard paid tier, USD). Update the numbers and AS_OF together.
export const AS_OF = '2026-12-27';

/** USD per picture, by output size. */
const IMAGE = {
  'gemini-3.1-flash-image': { '1K': 0.067 },
  'gemini-3-pro-image': { '1K': 0.134 },
};
const IMAGE_FALLBACK = 0.24; // a model or size not listed counts as the dearest Pro picture
const INPUT_IMAGE = 0.002; // allowance for every photo sent along

/** USD per 1M tokens. Output includes thinking tokens. */
const TEXT = {
  'gemini-2.5-flash': { in: 0.30, out: 2.50 }, // deprecated by Google: answered by gemini-3.5-flash-lite, at that model's price
  'gemini-3.5-flash-lite': { in: 0.30, out: 2.50 },
  'gemini-3.8-flash': { in: 0.75, out: 3.75, next: { from: '2027-01-01', in: 1.50, out: 7.50 } }, // announced price change
};
const TEXT_FALLBACK = { in: 2.00, out: 12.00 };
const TOKENS_PER_IMAGE = 1600, CHARS_PER_TOKEN = 3; // both on the high side, so a reservation covers the real call

function textRate(model, at) {
  const p = Object.hasOwn(TEXT, model) ? TEXT[model] : TEXT_FALLBACK;
  return p.next && at.toISOString().slice(0, 10) >= p.next.from ? p.next : p;
}
const textUsd = (rate, tokensIn, tokensOut) => (tokensIn * rate.in + tokensOut * rate.out) / 1e6;

/** Before a text call: its whole allowed answer, at full price. */
export const estimateTextUsd = (model, promptChars, imageCount, maxOut, at = new Date()) =>
  textUsd(textRate(model, at), Math.ceil(promptChars / CHARS_PER_TOKEN) + imageCount * TOKENS_PER_IMAGE, maxOut);

/** After it: what Gemini says it used. null when the counts are missing or inconsistent, so a call can never undercount. */
export function actualTextUsd(model, usage, at = new Date()) {
  const sent = usage?.promptTokenCount, cand = usage?.candidatesTokenCount, thought = usage?.thoughtsTokenCount ?? 0, total = usage?.totalTokenCount;
  if (![sent, cand, thought].every((n) => Number.isFinite(n) && n >= 0) || sent === 0 || cand === 0) return null;
  if (total !== undefined && (!Number.isFinite(total) || total !== sent + cand + thought)) return null;
  return textUsd(textRate(model, at), sent, cand + thought);
}

/** One picture, plus the photos sent along with it. */
export const imageUsd = (model, imageSize = '1K', inputImages = 0) =>
  ((Object.hasOwn(IMAGE, model) && IMAGE[model][imageSize]) || IMAGE_FALLBACK) + INPUT_IMAGE * inputImages;
