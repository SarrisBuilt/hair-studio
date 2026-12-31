import test from 'node:test';
import assert from 'node:assert/strict';
import { readAi } from '../src/ai-config.mjs';

/** A layer in short: its state, the mode it starts with, and per source "provider: model". */
const brief = (l) => (l.state === 'ready' ? { mode: l.mode, ...Object.fromEntries(Object.values(l.sources).map((s) => [s.mode, `${s.provider}: ${s.model}`])) } : l.state);
const text = (env) => brief(readAi(env).text), image = (env) => brief(readAi(env).image);
const G = { GEMINI_API_KEY: 'g-key' }, O = { OPENAI_API_KEY: 'o-key' }, A = { ANTHROPIC_API_KEY: 'a-key' }, L = { AI_BASE_URL: 'http://127.0.0.1:11434/v1/', TEXT_MODEL: 'llava' };

test('a .env from before there was a choice still means what it meant', () => {
  const ai = readAi({ ...G, TEXT_MODEL: 'gemini-3.8-flash', IMAGE_MODEL: 'one', IMAGE_MODEL_PRO: 'two' });
  assert.deepEqual(brief(ai.text), { mode: 'api', api: 'gemini: gemini-3.8-flash' }); assert.deepEqual(ai.text.sources.api.models, ['gemini-3.8-flash', 'gemini-3.5-flash-lite']);
  assert.deepEqual([ai.image.mode, ai.image.sources.api.standardModel, ai.image.sources.api.proModel, ai.image.sources.api.models], ['api', 'one', 'two', ['one', 'two']]);
  assert.deepEqual([text(G), image(G)], [{ mode: 'api', api: 'gemini: gemini-3.5-flash-lite' }, { mode: 'api', api: 'gemini: gemini-3.1-flash-image' }]);
});
test('text: every provider by name, by alias, and through the shared AI_ names', () => {
  for (const [name, env, want] of [['gemini', G, 'gemini: gemini-3.5-flash-lite'], ['openai', O, 'openai: gpt-6-luna'], ['anthropic', A, 'anthropic: claude-sonnet-4-6'], ['openai-compatible', L, 'openai-compatible: llava'], ['compatible', L, 'openai-compatible: llava'], ['local', L, 'openai-compatible: llava']]) for (const setting of ['TEXT_PROVIDER', 'AI_PROVIDER']) assert.deepEqual(text({ ...G, ...env, [setting]: name }), { mode: 'api', api: want }, name);
  for (const [name, want] of [['agy', 'agy: Gemini Neon (Medium)'], ['Antigravity', 'agy: Gemini Neon (Medium)'], ['claude', 'claude: sonnet'], ['claude-cli', 'claude: sonnet'], ['codex', 'codex: gpt-6-astra'], ['codex-cli', 'codex: gpt-6-astra']]) assert.deepEqual(text({ ...G, ...O, TEXT_PROVIDER: name }), { mode: 'subscription', subscription: want }, name);
  assert.deepEqual(text({ ...G, ...O, TEXT_PROVIDER: 'openai', AI_PROVIDER: 'gemini', TEXT_MODEL: 'mine', AI_MODEL: 'other' }), { mode: 'api', api: 'openai: mine' }); // TEXT_ before AI_
  assert.deepEqual(text({ ...O, AI_MODEL: 'shared', AI_MODELS: 'x, y' }), { mode: 'api', api: 'openai: shared' }); assert.deepEqual(readAi({ ...O, AI_MODELS: 'x, y' }).text.sources.api.models.slice(0, 3), ['gpt-6-luna', 'x', 'y']);
});
test('text: without a name, the one key that is there; two are never guessed between; a CLI only when it was named', () => {
  for (const [env, want] of [[O, 'openai: gpt-6-luna'], [A, 'anthropic: claude-sonnet-4-6'], [L, 'openai-compatible: llava']]) assert.deepEqual(text(env), { mode: 'api', api: want });
  assert.equal(text({ ...G, ...O }), 'invalid'); assert.match(readAi({ ...G, ...O }).text.error, /gemini, openai.*TEXT_PROVIDER/); assert.deepEqual(image({ ...G, ...O }), { mode: 'api', api: 'gemini: gemini-3.1-flash-image' }); // the pictures do not mind
  assert.equal(text({}), 'disabled'); assert.equal(text({ PATH: process.env.PATH }), 'disabled');
  for (const env of [{ IMAGE_PROVIDER: 'agy' }, { AGY_IMAGE_ENABLED: '1' }]) assert.deepEqual(text(env), { mode: 'subscription', subscription: 'agy: Gemini Neon (Medium)' });
  assert.deepEqual(text({ ...O, IMAGE_PROVIDER: 'agy' }), { mode: 'api', api: 'openai: gpt-6-luna' });
});
test('text: an API and a CLI side by side, each with its own models', () => {
  const env = { ...O, TEXT_PROVIDER: 'openai', TEXT_SUB_PROVIDER: 'claude', TEXT_MODEL: 'gpt-x', TEXT_SUB_MODEL: 'opus', TEXT_SUB_MODELS: 'extra' }, both = { api: 'openai: gpt-x', subscription: 'claude: opus' };
  assert.deepEqual(text(env), { mode: 'api', ...both }); assert.deepEqual(text({ ...env, TEXT_MODE: 'subscription' }), { mode: 'subscription', ...both }); assert.deepEqual(text({ ...env, AI_MODE: 'Subscription' }), { mode: 'subscription', ...both });
  assert.deepEqual(readAi(env).text.sources.subscription.models, ['opus', 'extra', 'sonnet', 'haiku']);
  assert.deepEqual(text({ ...O, AI_SUB_PROVIDER: 'codex', TEXT_MODEL: 'gpt-x' }), { mode: 'api', api: 'openai: gpt-x', subscription: 'codex: gpt-6-astra' }); // an API model name never goes to the CLI
  assert.deepEqual(text({ TEXT_SUB_PROVIDER: 'codex' }), { mode: 'subscription', subscription: 'codex: gpt-6-astra' });
});
test('pictures: Google only, by key, by agy, or both', () => {
  const api = 'gemini: gemini-3.1-flash-image', subscription = 'agy: Gemini Helium (Low)';
  for (const [env, want] of [
    [{}, 'disabled'], [O, 'disabled'], [{ IMAGE_PROVIDER: 'agy' }, { mode: 'subscription', subscription }], [{ ...G, IMAGE_PROVIDER: 'agy' }, { mode: 'subscription', subscription }], // the key may be there for the text
    [{ AGY_IMAGE_ENABLED: '1' }, { mode: 'subscription', subscription }], [{ ...G, AGY_IMAGE_ENABLED: '1' }, { mode: 'api', api, subscription }], [{ ...G, AGY_IMAGE_ENABLED: '1', IMAGE_MODE: 'subscription' }, { mode: 'subscription', api, subscription }],
    [{ ...G, AGY_IMAGE_ENABLED: '1', IMAGE_PROVIDER: 'agy' }, { mode: 'subscription', api, subscription }], [{ ...G, AGY_IMAGE_ENABLED: '1', IMAGE_PROVIDER: 'agy', IMAGE_MODE: 'api' }, { mode: 'api', api, subscription }], [{ ...G, AGY_IMAGE_ENABLED: '0' }, { mode: 'api', api }],
    [{ IMAGE_PROVIDER: 'gemini' }, 'invalid'], [{ ...G, IMAGE_PROVIDER: 'openai' }, 'invalid'], [{ ...G, IMAGE_MODE: 'subscription' }, 'invalid'], [{ ...G, IMAGE_PROVIDER: 'agy', IMAGE_MODE: 'api' }, 'invalid'], [{ AGY_IMAGE_ENABLED: '1', IMAGE_MODE: 'api' }, 'invalid'],
  ]) assert.deepEqual(image(env), want, JSON.stringify(env));
  const s = readAi({ ...G, IMAGE_MODELS: 'a,b', AGY_IMAGE_ENABLED: 'yes', AGY_IMAGE_MODEL: 'Gemini X', AGY_IMAGE_MODELS: 'Gemini Y' }).image.sources; assert.deepEqual([s.api.models, s.subscription.models, s.subscription.standardModel, s.subscription.proModel], [['gemini-3.1-flash-image', 'gemini-3-pro-image', 'a', 'b'], ['Gemini X', 'Gemini Neon (Medium)', 'Gemini Y'], 'Gemini X', 'Gemini Neon (Medium)']);
});
test('a mode, provider or model that makes no sense is said, never worked around, and never repeated back', () => {
  const long = 'x'.repeat(121), many = Array.from({ length: 20 }, (_, i) => `m${i}`).join();
  for (const [env, words] of [
    [{ TEXT_PROVIDER: 'sk-pasted-key' }, /not a provider/], [{ ...G, TEXT_PROVIDER: 'openai' }, /OPENAI_API_KEY is empty/], [{ ...G, TEXT_MODE: 'subscription' }, /no subscription CLI/], [{ TEXT_PROVIDER: 'claude', TEXT_MODE: 'api' }, /no API provider/], [{ ...G, TEXT_MODE: 'both' }, /api or subscription/],
    [{ ...G, TEXT_SUB_PROVIDER: 'openai' }, /not a provider/], [{ TEXT_PROVIDER: 'claude', TEXT_SUB_PROVIDER: 'codex' }, /two different/], [{ ...G, TEXT_MODEL: long }, /120/], [{ ...G, TEXT_MODELS: `a,${long}` }, /120/], [{ ...G, TEXT_MODEL: 'a\nb' }, /120/], [{ ...G, TEXT_MODELS: many }, /too long.*20/],
    [{ TEXT_PROVIDER: 'claude', TEXT_MODEL: '--mcp-config=x' }, /120/], [{ TEXT_PROVIDER: 'codex', TEXT_MODELS: 'a,-b' }, /120/], [{ TEXT_PROVIDER: 'agy', TEXT_MODEL: 'Orchestrator (Neon)' }, /Orchestrator/], [{ ...G, TEXT_SUB_PROVIDER: 'agy', TEXT_SUB_MODELS: 'gemini-pro-orchestrator' }, /Orchestrator/],
    [{ TEXT_PROVIDER: 'claude', CLAUDE_BIN: 'claude; rm -rf x' }, /CLAUDE_BIN/], [{ TEXT_PROVIDER: 'codex', CODEX_BIN: './codex' }, /CODEX_BIN/], [{ TEXT_PROVIDER: 'agy', AGY_QUOTA_RESERVE: '3' }, /AGY_QUOTA_RESERVE/], [{ TEXT_PROVIDER: 'agy', AGY_REQUIRE_TIER: long }, /AGY_REQUIRE_TIER/],
    [{ AI_BASE_URL: 'http://x/v1' }, /TEXT_MODEL/], [{ ...L, AI_BASE_URL: 'ftp://x' }, /http/], [{ ...L, AI_BASE_URL: 'http://u:p@x/v1' }, /password/], [{ ...L, AI_BASE_URL: 'http://x/v1?' }, /\?/], [{ ...L, AI_OUTPUT_MODE: 'xml' }, /AI_OUTPUT_MODE/], [{ ...L, AI_COST_PER_CALL_USD: '-1' }, /AI_COST/],
  ]) { const { text: t } = readAi(env); assert.equal(t.state, 'invalid', JSON.stringify(env)); assert.match(t.error, words); assert.deepEqual([t.mode, t.sources], [null, {}]); assert.doesNotMatch(t.error, /pasted|rm -rf|u:p@/); }
  for (const env of [{ IMAGE_PROVIDER: 'agy', AGY_IMAGE_MODEL: 'Orchestrator (Carbon)' }, { IMAGE_PROVIDER: 'agy', AGY_IMAGE_MODELS: '-x' }, { ...G, IMAGE_MODELS: many }, { IMAGE_PROVIDER: 'agy', AGY_BIN: '-x' }]) assert.equal(image(env), 'invalid', JSON.stringify(env));
  assert.equal(readAi({ ...G, TEXT_MODEL: '-odd' }).text.state, 'ready'); // no command line, no danger
});
test('details of a source, and every key known for hiding', () => {
  const { quotaReserve, requireTier, bin, billing } = readAi({ TEXT_PROVIDER: 'agy', AGY_BIN: '/opt/agy' }).text.sources.subscription; assert.deepEqual([quotaReserve, requireTier, bin, billing], [0.03, '', '/opt/agy', 'subscription']); assert.equal(readAi({ TEXT_PROVIDER: 'agy', AGY_QUOTA_RESERVE: '0' }).text.sources.subscription.quotaReserve, 0);
  const own = readAi({ ...L, AI_API_KEY: 'local-key', AI_COST_PER_CALL_USD: '0' }).text.sources.api; assert.deepEqual([own.apiKey, own.baseUrl, own.outputMode, own.costPerCallUsd], ['local-key', 'http://127.0.0.1:11434/v1', 'auto', 0]);
  assert.equal(readAi({ ...L, ...G, TEXT_PROVIDER: 'local' }).text.sources.api.apiKey, ''); // never another provider's key
  assert.deepEqual(readAi({ ...G, ...O, ...A, AI_API_KEY: 'x-key', TEXT_PROVIDER: 'codex' }).secrets.sort(), ['a-key', 'g-key', 'o-key', 'x-key']);
});
