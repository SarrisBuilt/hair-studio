import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hookVerdict, inside, mayRun, ranOutside } from '../src/policy.mjs';
import { LINKS } from '../support/cli-stubs.mjs';

const jobDir = mkdtempSync(path.join(tmpdir(), 'hair-job-'));
writeFileSync(path.join(jobDir, 'base_front.jpg'), 'x'); if (LINKS) symlinkSync(process.execPath, path.join(jobDir, 'link.jpg'));
test.after(() => rmSync(jobDir, { recursive: true, force: true }));
const image = { kind: 'image', jobDir }, text = { kind: 'text', jobDir };
const call = (name, args) => ({ name, args, rawInput: args });
const YES = [call('invoke_subagent', { TypeName: 'image-generator', Prompt: 'p', Role: 'r' }), call('read_file', { Path: path.join(jobDir, 'base_front.jpg') })];
const NO = [
  call('run_command', { CommandLine: 'id' }), call('write_file', { Path: path.join(jobDir, 'a') }), call('edit_file', {}), call('search_web', { query: 'x' }), call('call_mcp_tool', { ServerName: 'x' }), call('list_dir', { Path: jobDir }),
  call('invoke_subagent', { TypeName: 'browser' }), call('invoke_subagent', { TypeName: 'image-generator-x' }), call('invoke_subagent', { Role: 'image-generator' }), call('invoke_subagent', {}),
  call('read_file', { Path: '/etc/passwd' }), call('read_file', { Path: `${jobDir}/../x` }), call('read_file', { Path: `${jobDir}-2/x` }), call('read_file', { Path: jobDir }), call('read_file', { Path: process.execPath }), ...(LINKS ? [call('read_file', { Path: path.join(jobDir, 'link.jpg') })] : []), call('read_file', {}), call('read_file', { Path: ['a'] }),
  call(undefined, {}), {}, undefined, null, { name: 'read_file', rawInput: 'x' },
];

test('permission gate: image jobs get two tools, text jobs none', () => {
  for (const c of YES) { assert.equal(mayRun(c, image), true, c.name); assert.equal(mayRun(c, text), false); }
  for (const c of NO) assert.equal(mayRun(c, image), false, JSON.stringify(c));
  for (const c of [call('generate_image', { ImagePaths: [`${jobDir}/base_front.jpg`] }), call('send_message', { Recipient: 'root' })]) assert.equal(mayRun(c, image), false);
});
test('what the hook decides before every tool', () => {
  const d = (c, p = image) => hookVerdict({ toolCall: c, rootConversationId: 'root' }, p).decision;
  for (const c of YES) assert.equal(d(c), 'ask');
  for (const c of NO) assert.equal(d(c), 'deny', JSON.stringify(c));
  const draw = (ImagePaths) => call('generate_image', { ImagePaths });
  assert.equal(d(draw([`${jobDir}/base_front.jpg`])), 'allow');
  for (const p of [undefined, [], ['/etc/passwd'], [`${jobDir}/base_front.jpg`, '/srv/x.jpg']]) assert.equal(d(draw(p)), 'deny');
  assert.equal(d(call('send_message', { Recipient: 'root' })), 'allow'); assert.equal(d(call('send_message', { Recipient: 'other' })), 'deny');
  for (const c of [...YES, draw([`${jobDir}/base_front.jpg`])]) assert.equal(d(c, text), 'deny');
  assert.equal(hookVerdict({ toolCall: call('send_message', {}) }, image).decision, 'deny'); assert.equal(hookVerdict(null, image).decision, 'deny');
});
test('the hook script itself, also on input it cannot read', () => {
  const hook = fileURLToPath(new URL('../src/gate-hook.mjs', import.meta.url));
  const run = (args, input) => JSON.parse(execFileSync(process.execPath, [hook, ...args], { input, encoding: 'utf8' })).decision;
  assert.equal(run(['image', jobDir], JSON.stringify({ toolCall: YES[0] })), 'ask'); assert.equal(run(['text', jobDir], JSON.stringify({ toolCall: YES[0] })), 'deny');
  assert.equal(run(['image', jobDir], 'not json'), 'deny'); assert.equal(run([], JSON.stringify({ toolCall: YES[0] })), 'deny');
});
test('two pictures per job, also when the calls come at the same moment', async () => {
  const hook = fileURLToPath(new URL('../src/gate-hook.mjs', import.meta.url)), fresh = () => { const d = mkdtempSync(path.join(jobDir, 'j-')); mkdirSync(path.join(d, '.agents')); return d; };
  const draw = (dir, paths = [path.join(dir, 'base_front.jpg')]) => new Promise((ok, no) => { const c = execFile(process.execPath, [hook, 'image', dir], (e, out) => (e ? no(e) : ok(JSON.parse(out).decision))); c.stdin.end(JSON.stringify({ toolCall: call('generate_image', { ImagePaths: paths }) })); });
  const a = fresh(); assert.equal(await draw(a, ['/etc/passwd']), 'deny'); // a refused call uses nothing up
  assert.deepEqual([await draw(a), await draw(a), await draw(a), await draw(a)], ['allow', 'allow', 'deny', 'deny']);
  const b = fresh(); assert.equal((await Promise.all(Array.from({ length: 8 }, () => draw(b)))).filter((d) => d === 'allow').length, 2);
  assert.equal(await draw(mkdtempSync(path.join(jobDir, 'n-'))), 'deny'); // no place to count: no picture
});
test('a tool that ran outside the policy is noticed, a refused one is not a problem', () => {
  for (const c of NO.slice(0, -3)) for (const status of ['in_progress', 'completed']) assert.equal(ranOutside({ ...c, status }, image, 'root'), true, c.name);
  for (const status of ['pending', 'failed', undefined]) assert.equal(ranOutside({ ...NO[0], status }, image, 'root'), false); assert.equal(ranOutside({ ...YES[0], status: 'in_progress' }, image, 'root'), false);
  assert.equal(ranOutside({ ...YES[0], status: 'completed' }, image, 'root'), false); assert.equal(ranOutside({ ...YES[0], status: 'completed' }, text, 'root'), true);
});
test('inside', () => { assert.equal(inside('/a/b', 'c'), true); for (const p of ['..', '.', '', '/a/bc', 'x\0', null]) assert.equal(inside('/a/b', p), false, String(p)); });
