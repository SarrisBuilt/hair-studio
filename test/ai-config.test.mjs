import test from 'node:test';
import assert from 'node:assert/strict';
import { badApiModelName, readAi } from '../src/ai-config.mjs';

const on = (l) => l.sources.filter((s) => s.optIn), source = (l, provider) => l.sources.find((s) => s.provider === provider), ids = (s) => s.models.map((m) => m.id);
/** A layer in short: its state, the mode it starts with, and per source that .env sets up "provider: model". */
const brief = (l) => (l.state === 'ready' ? { mode: l.start.mode, ...Object.fromEntries(on(l).map((s) => [s.mode, `${s.provider}: ${s.model}`])) } : l.state);
const text = (env) => brief(readAi(env).text), image = (env) => brief(readAi(env).image);
const G = { GEMINI_API_KEY: 'g-key' }, O = { OPENAI_API_KEY: 'o-key' }, A = { ANTHROPIC_API_KEY: 'a-key' }, L = { AI_BASE_URL: 'http://127.0.0.1:11434/v1/', TEXT_MODEL: 'llava' };

test('a .env from before there was a choice still means what it meant', () => {
  const ai = readAi({ ...G, TEXT_MODEL: 'gemini-3.8-flash', IMAGE_MODEL: 'one-image', IMAGE_MODEL_PRO: 'two-image' }), pictures = source(ai.image, 'gemini');
  assert.deepEqual(brief(ai.text), { mode: 'api', api: 'gemini: gemini-3.8-flash' }); assert.deepEqual(ids(source(ai.text, 'gemini')), ['gemini-3.8-flash', 'gemini-3.5-flash-lite']);
  assert.deepEqual([ai.image.start, pictures.standardModel, pictures.proModel, ids(pictures)], [{ mode: 'api', provider: 'gemini' }, 'one-image', 'two-image', ['one-image', 'two-image', 'gemini-3.1-flash-image', 'gemini-3-pro-image']]);
  assert.deepEqual([text(G), image(G)], [{ mode: 'api', api: 'gemini: gemini-3.5-flash-lite' }, { mode: 'api', api: 'gemini: gemini-3.1-flash-image' }]);
});
test('text: every provider by name, by alias, and through the shared AI_ names', () => {
  for (const [name, env, want] of [['gemini', G, 'gemini: gemini-3.5-flash-lite'], ['openai', O, 'openai: gpt-6-luna'], ['anthropic', A, 'anthropic: claude-sonnet-4-6'], ['openai-compatible', L, 'openai-compatible: llava'], ['compatible', L, 'openai-compatible: llava'], ['local', L, 'openai-compatible: llava']]) for (const setting of ['TEXT_PROVIDER', 'AI_PROVIDER']) assert.deepEqual(text({ ...G, ...env, [setting]: name }), { mode: 'api', api: want }, name);
  for (const [name, want] of [['agy', 'agy: Gemini Neon (Medium)'], ['Antigravity', 'agy: Gemini Neon (Medium)'], ['claude', 'claude: sonnet'], ['claude-cli', 'claude: sonnet'], ['codex', 'codex: gpt-6-astra'], ['codex-cli', 'codex: gpt-6-astra']]) assert.deepEqual(text({ ...G, ...O, TEXT_PROVIDER: name }), { mode: 'subscription', subscription: want }, name);
  assert.deepEqual(text({ ...G, ...O, TEXT_PROVIDER: 'openai', AI_PROVIDER: 'gemini', TEXT_MODEL: 'mine', AI_MODEL: 'other' }), { mode: 'api', api: 'openai: mine' }); // TEXT_ before AI_
  assert.deepEqual(text({ ...O, AI_MODEL: 'shared', AI_MODELS: 'x, y' }), { mode: 'api', api: 'openai: shared' }); assert.deepEqual(ids(source(readAi({ ...O, AI_MODELS: 'x, y' }).text, 'openai')).slice(0, 3), ['gpt-6-luna', 'x', 'y']);
});
test('text: without a name, the one key that is there; two are never guessed between; a CLI only when it was named for the text', () => {
  for (const [env, want] of [[O, 'openai: gpt-6-luna'], [A, 'anthropic: claude-sonnet-4-6'], [L, 'openai-compatible: llava']]) assert.deepEqual(text(env), { mode: 'api', api: want });
  assert.equal(text({ ...G, ...O }), 'invalid'); assert.match(readAi({ ...G, ...O }).text.error, /gemini, openai.*TEXT_PROVIDER.*TEXT_API_PROVIDERS/); assert.deepEqual(image({ ...G, ...O }), { mode: 'api', api: 'gemini: gemini-3.1-flash-image' }); // the pictures do not mind
  for (const env of [{}, { PATH: process.env.PATH }, { IMAGE_PROVIDER: 'agy' }, { AGY_IMAGE_ENABLED: '1' }]) assert.equal(text(env), 'disabled', JSON.stringify(env));
  for (const env of [{ TEXT_PROVIDER: 'agy' }, { TEXT_SUB_PROVIDERS: 'claude,codex' }]) assert.equal(image(env), 'disabled'); // and the other way round
  assert.deepEqual(text({ ...O, IMAGE_PROVIDER: 'agy' }), { mode: 'api', api: 'openai: gpt-6-luna' });
});
test('every CLI is there to be switched on, and off until .env names it', () => {
  const flags = (l) => Object.fromEntries(l.sources.filter((s) => s.mode === 'subscription').map((s) => [s.provider, s.optIn])), none = { agy: false, claude: false, codex: false };
  assert.deepEqual([flags(readAi({}).text), flags(readAi({}).image), flags(readAi(G).text)], [none, { agy: false }, none]);
  for (const env of [{ TEXT_PROVIDER: 'codex' }, { AI_PROVIDER: 'codex' }, { TEXT_SUB_PROVIDER: 'codex' }, { AI_SUB_PROVIDER: 'codex' }, { TEXT_SUB_PROVIDERS: 'codex' }, { AI_SUB_PROVIDERS: ' codex ,' }]) assert.deepEqual([flags(readAi(env).text), flags(readAi(env).image)], [{ ...none, codex: true }, { agy: false }], JSON.stringify(env));
  for (const env of [{ IMAGE_PROVIDER: 'agy' }, { AGY_IMAGE_ENABLED: '1' }]) assert.deepEqual([flags(readAi(env).text), flags(readAi(env).image)], [none, { agy: true }]);
  // Settings of a CLI nobody asked for harm nothing but that CLI.
  const { text: t } = readAi({ ...G, CLAUDE_BIN: 'claude; rm -rf x', TEXT_CODEX_MODEL: '-x' }); assert.equal(t.state, 'ready'); assert.match(source(t, 'claude').error, /CLAUDE_BIN/); assert.match(source(t, 'codex').error, /TEXT_CODEX_MODEL/); assert.equal(source(t, 'agy').error, undefined);
});
test('text: several APIs and several CLIs at once, each with its own models', () => {
  const { text: t } = readAi({ ...G, ...O, ...L, TEXT_API_PROVIDERS: 'openai, gemini, local', TEXT_SUB_PROVIDERS: 'claude,codex', TEXT_MODEL: 'gpt-6.1-terra', TEXT_EFFORT: 'high', TEXT_GEMINI_MODEL: 'gemini-3.8-flash', TEXT_COMPATIBLE_MODEL: 'qwen', TEXT_SUB_MODEL: 'opus', TEXT_SUB_EFFORT: 'max', TEXT_CODEX_EFFORT: 'ultra' });
  assert.deepEqual(on(t).map((s) => [s.mode, s.provider, s.model, s.effort]), [['api', 'openai', 'gpt-6.1-terra', 'high'], ['api', 'gemini', 'gemini-3.8-flash', 'default'], ['api', 'openai-compatible', 'qwen', 'default'], ['subscription', 'claude', 'opus', 'max'], ['subscription', 'codex', 'gpt-6-astra', 'ultra']]); assert.deepEqual(t.start, { mode: 'api', provider: 'openai' });
  assert.deepEqual(readAi({ ...G, ...O, TEXT_PROVIDER: 'openai', AI_API_PROVIDERS: 'gemini', TEXT_SUB_PROVIDERS: 'codex' }).text.start, { mode: 'api', provider: 'openai' }); assert.deepEqual(readAi({ ...G, TEXT_PROVIDER: 'claude', TEXT_API_PROVIDERS: 'gemini', TEXT_SUB_PROVIDER: 'codex' }).text.start, { mode: 'subscription', provider: 'claude' });
});
test('text: an API and a CLI side by side, each with its own models', () => {
  const env = { ...O, TEXT_PROVIDER: 'openai', TEXT_SUB_PROVIDER: 'claude', TEXT_MODEL: 'gpt-x', TEXT_SUB_MODEL: 'opus', TEXT_SUB_MODELS: 'extra' }, both = { api: 'openai: gpt-x', subscription: 'claude: opus' };
  assert.deepEqual(text(env), { mode: 'api', ...both }); assert.deepEqual(text({ ...env, TEXT_MODE: 'subscription' }), { mode: 'subscription', ...both }); assert.deepEqual(text({ ...env, AI_MODE: 'Subscription' }), { mode: 'subscription', ...both });
  assert.deepEqual(ids(source(readAi(env).text, 'claude')), ['opus', 'extra', 'sonnet', 'haiku']);
  assert.deepEqual(text({ ...O, AI_SUB_PROVIDER: 'codex', TEXT_MODEL: 'gpt-x' }), { mode: 'api', api: 'openai: gpt-x', subscription: 'codex: gpt-6-astra' }); // an API model name never goes to the CLI
  assert.deepEqual(text({ TEXT_SUB_PROVIDER: 'codex' }), { mode: 'subscription', subscription: 'codex: gpt-6-astra' });
});
test('what every model can do: its levels, the one it starts with, and where it comes from', () => {
  const { text: t } = readAi({ ...G, ...O, ...A, ...L, TEXT_API_PROVIDERS: 'gemini,openai,anthropic,local', TEXT_MODEL: '', TEXT_COMPATIBLE_MODEL: 'llava', TEXT_SUB_PROVIDERS: 'claude,codex,agy', TEXT_CLAUDE_MODELS: 'my-claude', TEXT_CODEX_MODELS: 'my-codex', TEXT_ANTHROPIC_MODELS: 'my-api', TEXT_OPENAI_MODELS: 'my-gpt', TEXT_GEMINI_MODELS: 'my-gemini' });
  /** Per model: its levels, and after the arrow the one it starts with. */
  const levels = (provider) => Object.fromEntries(source(t, provider).models.map((m) => [m.id, `${m.efforts.join()}>${m.defaultEffort}`])), xhigh = 'default,low,medium,high,xhigh', max = `${xhigh},max`, custom = 'default>default';
  assert.deepEqual(levels('gemini'), { 'gemini-3.5-flash-lite': 'default,minimal,low,medium,high>default', 'gemini-3.8-flash': 'default,low,medium,high>default', 'my-gemini': custom });
  assert.deepEqual(levels('openai'), { 'gpt-6-luna': `${xhigh}>default`, 'gpt-6.1-terra': `${xhigh}>default`, 'gpt-6.2-sol': `${xhigh}>default`, 'my-gpt': custom }); assert.deepEqual(levels('openai-compatible'), { llava: `${xhigh}>default` });
  assert.deepEqual(levels('anthropic'), { 'claude-sonnet-4-6': 'default,low,medium,high,max>default', 'claude-haiku-4-5': '>', ...Object.fromEntries(['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-sonnet-5-6', 'claude-opus-5-6'].map((m) => [m, `${max}>default`])), 'my-api': custom });
  assert.deepEqual(levels('claude'), { sonnet: `${max}>high`, opus: `${max}>high`, haiku: '>', 'my-claude': custom }); assert.deepEqual(levels('codex'), { 'gpt-6-astra': `${max},ultra>medium`, 'gpt-5.6-luna': `${max}>medium`, 'my-codex': custom }); assert.deepEqual(levels('agy'), { 'Gemini Neon (Medium)': '>' });
  assert.deepEqual(source(t, 'claude').models.find((m) => m.id === 'my-claude'), { id: 'my-claude', label: 'my-claude', efforts: ['default'], defaultEffort: 'default', source: 'env' });
});
test('effort from .env: blank is the usual one, "default" is a level of its own, and a name is only taken where it is known', () => {
  const effort = (provider, env) => source(readAi({ ...G, ...O, ...A, ...L, TEXT_MODEL: '', TEXT_COMPATIBLE_MODEL: 'llava', TEXT_PROVIDER: provider, ...env }).text, provider)?.effort;
  for (const [provider, usual] of [['claude', 'high'], ['codex', 'medium'], ['gemini', 'default'], ['openai', 'default'], ['anthropic', 'default'], ['openai-compatible', 'default']]) {
    const own = `TEXT_${provider === 'openai-compatible' ? 'COMPATIBLE' : provider.toUpperCase()}_EFFORT`; assert.equal(effort(provider, {}), usual, provider); for (const k of ['TEXT_EFFORT', 'AI_EFFORT', own]) { assert.equal(effort(provider, { [k]: 'default' }), 'default', `${provider} ${k}`); assert.equal(effort(provider, { [k]: 'Low' }), 'low'); }
  }
  for (const provider of ['claude', 'gemini', 'openai', 'anthropic']) { assert.equal(effort(provider, { TEXT_MODEL: 'my-model', TEXT_EFFORT: 'default' }), 'default'); assert.match(readAi({ ...G, ...O, ...A, TEXT_PROVIDER: provider, TEXT_MODEL: 'my-model', TEXT_EFFORT: 'high' }).text.error, /Use one of: default\./, provider); }
  for (const [TEXT_MODEL, level] of [['my-model', 'default'], ['my-model', 'high'], ['gpt-5.6-luna', 'ultra']]) assert.equal(effort('codex', { TEXT_MODEL, TEXT_EFFORT: level }), level); // codex may say itself that the model has it
  assert.match(readAi({ TEXT_PROVIDER: 'codex', TEXT_EFFORT: 'turbo' }).text.error, /Use one of: default, minimal, .*ultra\./);
  for (const env of [{ ...G, TEXT_MODEL: 'gemini-3.8-flash', TEXT_EFFORT: 'minimal' }, { ...A, TEXT_EFFORT: 'xhigh' }]) assert.equal(readAi(env).text.state, 'invalid', JSON.stringify(env)); // levels their neighbours have, and they do not
});
test('effort: Anthropic\'s full names are known to the Claude CLI too, and only on the menu when .env names them', () => {
  const max = 'default,low,medium,high,xhigh,max', want = { 'claude-sonnet-4-6': 'default,low,medium,high,max>high', 'claude-haiku-4-5': '>', ...Object.fromEntries(['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-sonnet-5-6', 'claude-opus-5-6'].map((m) => [m, `${max}>high`])) };
  const s = source(readAi({ TEXT_PROVIDER: 'claude', TEXT_MODELS: Object.keys(want).join(), TEXT_CUSTOM_EFFORTS: 'ultra' }).text, 'claude'); for (const [id, w] of Object.entries(want)) { const m = s.models.find((x) => x.id === id); assert.equal(`${m.efforts.join()}>${m.defaultEffort}`, w, id); }
  assert.deepEqual(ids(source(readAi({ TEXT_PROVIDER: 'claude' }).text, 'claude')), ['sonnet', 'opus', 'haiku']); const one = source(readAi({ TEXT_PROVIDER: 'claude', TEXT_MODEL: 'claude-sonnet-4-6', TEXT_EFFORT: 'high' }).text, 'claude'); assert.deepEqual([one.model, one.effort], ['claude-sonnet-4-6', 'high']);
});
test('effort: .env says what a model of your own can do, for all providers or for one', () => {
  const of = (provider, env) => { const s = source(readAi({ ...G, ...O, ...A, ...L, TEXT_PROVIDER: provider, TEXT_MODEL: 'my-model', ...env }).text, provider); return [s.models[0].efforts.join(), s.models[0].defaultEffort, s.effort]; }, name = (p) => (p === 'openai-compatible' ? 'COMPATIBLE' : p.toUpperCase());
  for (const p of ['gemini', 'openai', 'anthropic', 'claude', 'codex', 'openai-compatible']) {
    for (const k of ['TEXT_CUSTOM_EFFORTS', 'AI_CUSTOM_EFFORTS', `TEXT_${name(p)}_CUSTOM_EFFORTS`, `AI_${name(p)}_CUSTOM_EFFORTS`]) assert.deepEqual(of(p, { [k]: ' High, low ,low', TEXT_EFFORT: 'high' }), ['default,low,high', 'default', 'high'], `${p} ${k}`);
    assert.deepEqual(of(p, { TEXT_CUSTOM_EFFORTS: 'low', [`TEXT_${name(p)}_CUSTOM_EFFORTS`]: 'max,default' }), ['default,max', 'default', 'default'], p); assert.deepEqual(of(p, { TEXT_CUSTOM_EFFORTS: 'default' })[0], 'default');
  }
  assert.equal(of('openai-compatible', {})[0], 'default,low,medium,high,xhigh'); assert.equal(of('claude', {})[0], 'default'); assert.equal(source(readAi({ TEXT_PROVIDER: 'agy', TEXT_MODEL: 'Gemini New', TEXT_CUSTOM_EFFORTS: 'high' }).text, 'agy').models[0].efforts.length, 0);
  assert.equal(source(readAi({ ...G, TEXT_CUSTOM_EFFORTS: 'max' }).text, 'gemini').models[0].efforts.includes('max'), false);
});
test('text: a subscription that is asked for but not named leaves the choice to Settings, and never means a key', () => {
  for (const env of [{ TEXT_MODE: 'subscription' }, { ...G, AI_MODE: 'subscription' }, { ...G, ...O, TEXT_MODE: 'subscription' }]) { const { text: t } = readAi(env); assert.deepEqual([t.state, t.start, t.wants], ['disabled', null, 'subscription']); assert.match(t.error, /no subscription CLI is turned on.*Settings/); assert.equal(t.sources.filter((s) => s.mode === 'subscription' && !s.error).length, 3); }
  assert.deepEqual(readAi({ ...G, ...O, TEXT_MODE: 'subscription' }).text.sources.filter((s) => s.mode === 'api'), []); // two keys are still not guessed between
});
test('text: with no CLI named in .env the general settings are for whichever is turned on, as far as they can be meant for it', () => {
  const see = (env) => Object.fromEntries(readAi(env).text.sources.filter((s) => s.mode === 'subscription').map((s) => [s.provider, s.error ?? `${s.model}|${s.effort}|${s.models.filter((m) => m.source === 'env').map((m) => m.id)}`])), CODEX = 'gpt-6-astra|medium|', AGY = 'Gemini Neon (Medium)||';
  for (const [p, m, e] of [['TEXT_MODEL', 'TEXT_MODELS', 'TEXT_EFFORT'], ['AI_MODEL', 'AI_MODELS', 'AI_EFFORT'], ['TEXT_SUB_MODEL', 'TEXT_SUB_MODELS', 'TEXT_SUB_EFFORT'], ['AI_SUB_MODEL', 'AI_SUB_MODELS', 'AI_SUB_EFFORT']]) {
    assert.deepEqual(see({ [p]: 'opus', [m]: 'custom-claude' }), { agy: AGY, claude: 'opus|high|custom-claude', codex: CODEX }, p); assert.deepEqual(see({ [p]: 'opus', [e]: 'max' }), { agy: AGY, claude: 'opus|max|', codex: 'gpt-6-astra|max|' }); assert.deepEqual(see({ [p]: 'gpt-5.6-luna', [e]: 'ultra' }), { agy: AGY, claude: 'sonnet|high|', codex: 'gpt-5.6-luna|ultra|' }); // a level codex may have for it
  }
  assert.deepEqual(see({ TEXT_MODEL: 'Gemini Carbon (High)', TEXT_MODELS: 'gemini-orchestrator, -x' }), { agy: 'Gemini Carbon (High)||Gemini Carbon (High)', claude: 'sonnet|high|', codex: CODEX }); assert.deepEqual(see({ TEXT_MODEL: 'my-own' }), { agy: AGY, claude: 'my-own|default|my-own', codex: 'my-own|default|my-own' }); // nobody can tell whose that is
  assert.deepEqual(see({ TEXT_SUB_MODEL: 'haiku', TEXT_MODEL: 'opus', TEXT_CLAUDE_MODEL: 'sonnet', TEXT_CODEX_EFFORT: 'low' }), { agy: AGY, claude: 'sonnet|high|', codex: 'gpt-6-astra|low|' }); // a CLI's own settings win
  assert.deepEqual(see({ ...O, TEXT_MODEL: 'gpt-6.2-sol', TEXT_EFFORT: 'xhigh' }), { agy: AGY, claude: 'sonnet|high|', codex: CODEX }); assert.equal(see({ ...O, TEXT_MODEL: 'gpt-6.2-sol', TEXT_SUB_MODEL: 'opus' }).claude, 'opus|high|'); // next to an API only the TEXT_SUB_ ones
  assert.equal(see({ TEXT_SUB_PROVIDER: 'claude', TEXT_SUB_MODEL: 'opus', TEXT_MODEL: 'gpt-5.6-luna' }).codex, CODEX); // named: then they are for that one
  assert.match(see({ TEXT_CLAUDE_EFFORT: 'ultra' }).claude, /not a level/); // a mistake in its own settings is still said
});
test('pictures: Google only, by key, by agy, or both', () => {
  const api = 'gemini: gemini-3.1-flash-image', subscription = 'agy: Gemini Helium (Low)';
  for (const [env, want] of [
    [{}, 'disabled'], [O, 'disabled'], [{ IMAGE_PROVIDER: 'agy' }, { mode: 'subscription', subscription }], [{ ...G, IMAGE_PROVIDER: 'agy' }, { mode: 'subscription', subscription }], // the key may be there for the text
    [{ AGY_IMAGE_ENABLED: '1' }, { mode: 'subscription', subscription }], [{ ...G, AGY_IMAGE_ENABLED: '1' }, { mode: 'api', api, subscription }], [{ ...G, AGY_IMAGE_ENABLED: '1', IMAGE_MODE: 'subscription' }, { mode: 'subscription', api, subscription }],
    [{ ...G, AGY_IMAGE_ENABLED: '1', IMAGE_PROVIDER: 'agy' }, { mode: 'subscription', api, subscription }], [{ ...G, AGY_IMAGE_ENABLED: '1', IMAGE_PROVIDER: 'agy', IMAGE_MODE: 'api' }, { mode: 'api', api, subscription }], [{ ...G, AGY_IMAGE_ENABLED: '0' }, { mode: 'api', api }],
    [{ IMAGE_PROVIDER: 'gemini' }, 'invalid'], [{ ...G, IMAGE_PROVIDER: 'openai' }, 'invalid'], [{ ...G, IMAGE_MODE: 'subscription' }, 'disabled'], // one may be turned on in Settings [{ ...G, IMAGE_PROVIDER: 'agy', IMAGE_MODE: 'api' }, 'invalid'], [{ AGY_IMAGE_ENABLED: '1', IMAGE_MODE: 'api' }, 'invalid'],
  ]) assert.deepEqual(image(env), want, JSON.stringify(env));
  const { image: l } = readAi({ ...G, IMAGE_MODELS: 'a-image,nano-banana-x', AGY_IMAGE_ENABLED: 'yes', AGY_IMAGE_MODEL: 'Gemini X' }), a = source(l, 'agy'); assert.deepEqual([ids(source(l, 'gemini')), ids(a), a.standardModel, a.proModel], [['gemini-3.1-flash-image', 'gemini-3-pro-image', 'a-image', 'nano-banana-x'], ['Gemini X'], 'Gemini X', 'Gemini X']);
});
test('pictures: a text model is never offered for them', () => {
  assert.deepEqual(ids(source(readAi({ ...G, TEXT_MODELS: 'gemini-9-flash' }).image, 'gemini')), ['gemini-3.1-flash-image', 'gemini-3-pro-image']);
  for (const env of [{ IMAGE_MODELS: 'gemini-3.8-flash' }, { IMAGE_MODEL: 'gemini-3.5-flash-lite' }, { IMAGE_MODEL_PRO: 'gpt-6-luna' }, { IMAGE_MODELS: 'gemini-3-pro-image,imagen-9.0-generate' }]) { const { image: l } = readAi({ ...G, ...env }); assert.equal(l.state, 'invalid', JSON.stringify(env)); assert.match(l.error, /picture models only/); }
});
test('a mode, provider, model or effort that makes no sense is said, never worked around, and never repeated back', () => {
  const long = 'x'.repeat(121), many = Array.from({ length: 50 }, (_, i) => `m${i}`).join();
  for (const [env, words] of [
    [{ TEXT_PROVIDER: 'sk-pasted-key' }, /not a provider/], [{ ...G, TEXT_PROVIDER: 'openai' }, /OPENAI_API_KEY is empty/], [{ TEXT_PROVIDER: 'claude', TEXT_MODE: 'api' }, /no API provider/], [{ ...G, TEXT_MODE: 'both' }, /api or subscription/],
    [{ ...G, TEXT_SUB_PROVIDER: 'openai' }, /not a provider/], [{ ...G, TEXT_SUB_PROVIDERS: 'claude,gemini' }, /not a provider/], [{ ...G, TEXT_API_PROVIDERS: 'gemini,claude' }, /not a provider/], [{ ...G, TEXT_API_PROVIDERS: 'gemini,openai' }, /OPENAI_API_KEY is empty/],
    [{ ...G, TEXT_MODEL: long }, /120/], [{ ...G, TEXT_MODELS: `a,${long}` }, /120/], [{ ...G, TEXT_MODEL: 'a\nb' }, /120/], [{ ...G, TEXT_MODELS: many }, /too long.*50/],
    [{ TEXT_PROVIDER: 'claude', TEXT_MODEL: '--mcp-config=x' }, /120/], [{ TEXT_PROVIDER: 'codex', TEXT_MODELS: 'a,-b' }, /120/], [{ TEXT_PROVIDER: 'agy', TEXT_MODEL: 'Orchestrator (Neon)' }, /Orchestrator/], [{ ...G, TEXT_SUB_PROVIDER: 'agy', TEXT_SUB_MODELS: 'gemini-pro-orchestrator' }, /Orchestrator/],
    [{ ...G, TEXT_EFFORT: 'max' }, /default, minimal, low, medium, high/], [{ TEXT_PROVIDER: 'claude', TEXT_EFFORT: 'pasted' }, /low, medium, high, xhigh, max/], [{ TEXT_PROVIDER: 'claude', TEXT_MODEL: 'haiku', AI_EFFORT: 'low' }, /has none/], [{ TEXT_PROVIDER: 'agy', TEXT_EFFORT: 'high' }, /has none/],
    [{ ...G, TEXT_CUSTOM_EFFORTS: 'low,pasted' }, /TEXT_CUSTOM_EFFORTS.*default, minimal, low, medium, high, xhigh, max, ultra/], [{ AI_CUSTOM_EFFORTS: 'pasted' }, /AI_CUSTOM_EFFORTS/], [{ TEXT_PROVIDER: 'claude', TEXT_CLAUDE_CUSTOM_EFFORTS: 'none' }, /TEXT_CLAUDE_CUSTOM_EFFORTS/], [{ TEXT_PROVIDER: 'claude', TEXT_MODEL: 'claude-sonnet-4-6', TEXT_EFFORT: 'xhigh', TEXT_CUSTOM_EFFORTS: 'xhigh' }, /low, medium, high, max\./], // what is known here stays known
    [{ TEXT_PROVIDER: 'claude', CLAUDE_BIN: 'claude; rm -rf x' }, /CLAUDE_BIN/], [{ TEXT_PROVIDER: 'codex', CODEX_BIN: './codex' }, /CODEX_BIN/], [{ TEXT_PROVIDER: 'agy', AGY_QUOTA_RESERVE: '3' }, /AGY_QUOTA_RESERVE/], [{ TEXT_PROVIDER: 'agy', AGY_REQUIRE_TIER: long }, /AGY_REQUIRE_TIER/],
    [{ AI_BASE_URL: 'http://x/v1' }, /TEXT_MODEL/], [{ ...L, AI_BASE_URL: 'ftp://x' }, /http/], [{ ...L, AI_BASE_URL: 'http://u:p@x/v1' }, /password/], [{ ...L, AI_BASE_URL: 'http://x/v1?' }, /\?/], [{ ...L, AI_OUTPUT_MODE: 'xml' }, /AI_OUTPUT_MODE/], [{ ...L, AI_COST_PER_CALL_USD: '-1' }, /AI_COST/],
  ]) { const { text: t } = readAi(env); assert.equal(t.state, 'invalid', JSON.stringify(env)); assert.match(t.error, words); assert.deepEqual([t.start, t.sources], [null, []]); assert.doesNotMatch(t.error, /pasted|rm -rf|u:p@/); }
  for (const env of [{ IMAGE_PROVIDER: 'agy', AGY_IMAGE_MODEL: 'Orchestrator (Carbon)' }, { IMAGE_PROVIDER: 'agy', AGY_IMAGE_MODEL: '-x' }, { ...G, IMAGE_MODELS: many.replaceAll('m', 'image-') }, { IMAGE_PROVIDER: 'agy', AGY_BIN: '-x' }]) assert.equal(image(env), 'invalid', JSON.stringify(env));
  assert.equal(readAi({ ...G, TEXT_MODEL: '-odd' }).text.state, 'ready'); // no command line, no danger
});
test('details of a source, and every key known for hiding', () => {
  const { quotaReserve, requireTier, bin, billing } = source(readAi({ TEXT_PROVIDER: 'agy', AGY_BIN: '/opt/agy' }).text, 'agy'); assert.deepEqual([quotaReserve, requireTier, bin, billing], [0.03, '', '/opt/agy', 'subscription']); assert.equal(source(readAi({ TEXT_PROVIDER: 'agy', AGY_QUOTA_RESERVE: '0' }).text, 'agy').quotaReserve, 0);
  const own = source(readAi({ ...L, AI_API_KEY: 'local-key', AI_COST_PER_CALL_USD: '0' }).text, 'openai-compatible'); assert.deepEqual([own.apiKey, own.baseUrl, own.outputMode, own.costPerCallUsd], ['local-key', 'http://127.0.0.1:11434/v1', 'auto', 0]);
  assert.equal(source(readAi({ ...L, ...G, TEXT_PROVIDER: 'local' }).text, 'openai-compatible').apiKey, ''); // never another provider's key
  assert.deepEqual(readAi({ ...G, ...O, ...A, AI_API_KEY: 'x-key', TEXT_PROVIDER: 'codex' }).secrets.sort(), ['a-key', 'g-key', 'o-key', 'x-key']);
});
test('a model ID from Settings: one plain part of an address for Google, maker/model and model:tag for the others, never for a CLI', () => {
  const APIS = ['gemini', 'openai', 'anthropic', 'openai-compatible'], BAD = [undefined, null, 5, {}, ['m'], '', ' ', 'a b', ' m', 'm ', 'm\n', 'a\tb', 'a b', 'a b', 'a\0b', 'a\x7fb', 'a\u0085b', '-m', '--help', 'm?key=1', 'm#x', 'm%2Fx', 'm%3Ax', '%2e%2e', '..', 'a..b', '../x', 'a/../b', 'm'.repeat(121)];
  for (const provider of APIS) { for (const m of BAD) assert.equal(badApiModelName(provider, m), true, `${provider} ${JSON.stringify(m)}`); for (const m of ['m', 'gemini-2.5-pro', 'gpt_5.4', '__proto__', 'm'.repeat(120)]) assert.equal(badApiModelName(provider, m), false, `${provider} ${m}`); }
  for (const m of ['meta/llama-3', 'llama3.2-vision:11b', 'maker/model:free', '@maker/model']) assert.deepEqual(APIS.map((provider) => badApiModelName(provider, m)), [true, false, false, false], m);
  for (const m of ['.', 'a\\b', 'models/x', '/x', 'x:generateContent', 'mé', 'a+b', 'a&b']) assert.equal(badApiModelName('gemini', m), true, m);
  for (const provider of ['agy', 'claude', 'codex', 'image', 'nope', 'constructor', undefined]) assert.equal(badApiModelName(provider, 'm'), true, String(provider));
});
