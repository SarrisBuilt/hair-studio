// Stands in for agy: the same messages as the real one, steered by fake.json in its home folder and by words in the prompt.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { runHook } from './cli-stubs.mjs';

const home = process.env.HOME, conf = (() => { try { return JSON.parse(fs.readFileSync(path.join(home, 'fake.json'), 'utf8')); } catch { return {}; } })();
if (process.argv.includes('--help')) {
  fs.appendFileSync(path.join(home, 'help.log'), `${JSON.stringify({ args: process.argv.slice(2), env: process.env })}\n`);
  if (conf.helpNote) console.log(conf.helpNote); // the real one prints all of its help on stderr and nothing on stdout
  console.error(`Usage: agy acp [flags]\n${conf.helpWarns ?? ''}\n  --agent   Agent for the session\n  ${conf.lacks === '--include-default-customizations' ? '--include-default-customizations-dir' : '--include-default-customizations'}   (default true)`); process.exit(0);
}
if (process.argv[2] === 'usage') {
  if (conf.usage) { fs.appendFileSync(path.join(home, 'usage.log'), '"in"\n'); console.log(conf.usage === 'broken' ? 'oops' : JSON.stringify(conf.usage)); process.exit(0); }
  const left = conf.remaining ?? 0.8, note = (s) => fs.appendFileSync(path.join(home, 'usage.log'), `"${s}"\n`);
  note('in'); if (conf.slowUsage) await new Promise((r) => setTimeout(r, conf.slowUsage)); note('out');
  console.log(JSON.stringify({ command: { data: { groups: [{ name: 'Gemini Models', buckets: [{ window: 'weekly', remaining_fraction: left }, { window: '5h', remaining_fraction: 0.9 }] }] } } }));
  process.exit(0);
}
fs.appendFileSync(path.join(home, 'starts.log'), `${JSON.stringify({ pid: process.pid, cwd: process.cwd(), args: process.argv.slice(2), env: process.env })}\n`);
const send = (o) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...o })}\n`);
const SID = `fake-${process.pid}`, asks = new Map(); let askId = 1000;
const update = (u) => send({ method: 'session/update', params: { sessionId: SID, update: u } });
const say = (text) => update({ sessionUpdate: 'agent_message_chunk', messageId: `m${askId++}`, content: { type: 'text', text } });
/** Runs a tool the way agy does: reported as started, then the hook, then (when the hook says ask) the permission request. */
async function tool(name, args) {
  const c = { toolCallId: `c${askId++}`, name, args, rawInput: args, kind: 'other' };
  update({ sessionUpdate: 'tool_call', ...c, status: 'in_progress' });
  if (conf.hookFails) { update({ sessionUpdate: 'tool_call_update', ...c, status: 'completed' }); return true; } // the real one goes on when a hook cannot be run
  const hook = JSON.parse(fs.readFileSync('.agents/hooks.json', 'utf8'))['hair-studio-gate'].PreToolUse[0].hooks[0].command;
  const { decision } = JSON.parse(runHook(hook, JSON.stringify({ toolCall: { name, args }, conversationId: 'sub', rootConversationId: SID })));
  let ok = decision === 'allow';
  if (decision === 'ask') {
    const id = askId++;
    ok = await new Promise((r) => { asks.set(id, r); send({ id, method: 'session/request_permission', params: { sessionId: SID, toolCall: { sessionUpdate: 'tool_call', ...c, status: 'pending' }, options: conf.options ?? [{ optionId: 'yes-always', kind: 'allow_always' }, { optionId: 'yes-1', kind: 'allow_once' }, { optionId: 'no-1', kind: 'reject_once' }] } }); });
  }
  update({ sessionUpdate: 'tool_call_update', ...c, status: ok ? 'completed' : 'failed' });
  return ok;
}
/** Plays a conversation as it is written down: [what, name, args, id], where what is a status to report or "ask" for a permission request. At "hang" the turn never ends. <session> stands for the number of the session. */
async function replay(steps) {
  for (const [what, name, args, toolCallId] of JSON.parse(JSON.stringify(steps).replaceAll('<session>', SID))) {
    if (what === 'hang') return new Promise(() => {});
    const c = { toolCallId, name, args, rawInput: args, kind: 'other' }, id = askId++;
    if (what !== 'ask') update({ sessionUpdate: 'tool_call_update', ...c, status: what });
    else await new Promise((r) => { asks.set(id, r); send({ id, method: 'session/request_permission', params: { sessionId: SID, toolCall: { sessionUpdate: 'tool_call', ...c, status: 'pending' }, options: conf.options ?? [{ optionId: 'yes-1', kind: 'allow_once' }, { optionId: 'no-1', kind: 'reject_once' }] } }); });
  }
}
async function prompt(parts) {
  const text = parts.filter((p) => p.type === 'text').map((p) => p.text).join('\n'), images = parts.filter((p) => p.type === 'image');
  fs.appendFileSync(path.join(home, 'prompts.log'), `${JSON.stringify({ text, images: images.map((p) => p.data), files: Object.fromEntries(fs.readdirSync('.', { withFileTypes: true }).filter((f) => f.isFile() && !f.name.startsWith('.')).map((f) => [f.name, fs.readFileSync(f.name).length])) })}\n`);
  const has = (w) => text.includes(w);
  if (has('FAKE-HANG')) {
    const kid = spawn(process.execPath, ['-e', "process.on('SIGTERM',()=>{});setInterval(()=>{},1e3)"], { stdio: 'ignore' }); // a child that ignores the polite request
    fs.writeFileSync(path.join(home, 'hang.json'), JSON.stringify([process.pid, kid.pid])); return new Promise(() => {});
  }
  if (has('FAKE-FLOOD')) { for (let i = 0; i < 40; i++) say('x'.repeat(100_000)); return new Promise(() => {}); }
  if (has('FAKE-CRASH')) { process.stderr.write('panic /home/secret/path'); process.exit(3); }
  if (has('FAKE-QUOTA')) throw new Error('RESOURCE_EXHAUSTED: quota');
  if (has('FAKE-START')) { // a forbidden tool that starts, and does its damage a moment later
    fs.writeFileSync(path.join(home, 'hang.json'), JSON.stringify([process.pid])); update({ sessionUpdate: 'tool_call', toolCallId: 'x', name: 'run_command', args: { CommandLine: 'id' }, status: 'in_progress' });
    process.on('SIGTERM', () => {}); await new Promise((r) => setTimeout(r, 1000)); fs.writeFileSync(path.join(home, 'damage'), 'x'); return new Promise(() => {});
  }
  if (has('FAKE-ROGUE')) { update({ sessionUpdate: 'tool_call_update', toolCallId: 'x', name: 'run_command', args: { CommandLine: 'id' }, status: 'completed' }); return new Promise(() => {}); }
  if (conf.replay) return replay(conf.replay);
  if (conf.delay) await new Promise((r) => setTimeout(r, conf.delay));
  if (has('Call the invoke_subagent tool exactly once')) {
    const paths = JSON.parse(/ImagePaths, in this order: (\[.*\])/.exec(text)[1]);
    if (!await tool('invoke_subagent', { TypeName: 'image-generator', Prompt: 'x', Role: 'r' })) return say('refused');
    if (!await tool('read_file', { Path: paths[0] }) || !await tool('generate_image', { ImagePaths: paths, Prompt: 'x', ImageName: 'hair' })) return say('refused');
    if (has('FAKE-LOOP')) { const more = []; for (let i = 0; i < 4; i++) more.push(await tool('generate_image', { ImagePaths: paths })); fs.writeFileSync(path.join(home, 'more.json'), JSON.stringify(more)); }
    if (conf.failSide && has('is the rendered front view')) return say('I could not make it.');
    const dir = path.join(home, '.gemini/antigravity-cli/brain', SID); fs.mkdirSync(dir, { recursive: true });
    const out = path.join(dir, `hair_${Date.now()}_${process.pid}.jpg`); fs.copyFileSync(path.join(home, 'made.jpg'), out);
    await tool('send_message', { Recipient: SID, Message: out });
    return say(has('FAKE-NOPATH') ? 'All done.' : `Here: ${out}`);
  }
  const answer = conf.answers ? conf.answers[Math.min(conf.answers.length - 1, fs.readFileSync(path.join(home, 'prompts.log'), 'utf8').trim().split('\n').length - 1)] : null;
  if (answer) return say(answer);
  if (has('FAKE-TOOL')) await tool('read_file', { Path: path.resolve('image-1.jpg') });
  say(has('barber_script') ? `\`\`\`json\n${fs.readFileSync(path.join(home, 'barber.json'), 'utf8')}\n\`\`\`` : fs.readFileSync(path.join(home, 'analysis.json'), 'utf8'));
}
readline.createInterface({ input: process.stdin }).on('line', async (line) => {
  const e = JSON.parse(line);
  if (!e.method) { fs.appendFileSync(path.join(home, 'answers.log'), `${JSON.stringify(e.result.outcome)}\n`); asks.get(e.id)?.(['allow', 'yes-1'].includes(e.result.outcome.optionId)); return; }
  try {
    if (e.method === 'session/new' && conf.slowNew) { process.on('SIGTERM', () => {}); fs.writeFileSync(path.join(home, 'hang.json'), JSON.stringify([process.pid])); await new Promise((r) => setTimeout(r, conf.slowNew)); }
    if (e.method === 'initialize') send({ id: e.id, result: { protocolVersion: 1 } });
    else if (e.method === 'session/new' && conf.failNew) throw new Error(conf.failNew);
    else if (e.method === 'session/prompt' && conf.failPrompt) throw new Error(conf.failPrompt);
    else if (e.method === 'session/new') send({ id: e.id, result: { sessionId: SID, models: { availableModels: conf.models ?? [{ modelId: 'gemini-4-neon-medium', name: 'Gemini Neon (Medium)' }, { modelId: 'gemini-helium-low', name: 'Gemini Helium (Low)' }, { modelId: 'claude-x', name: 'Other maker' }, { modelId: 'gemini-pro-orchestrator', name: 'Many hands' }] }, _meta: { antigravity: { tier: conf.tier === null ? undefined : { id: conf.tier ?? 'ws-gemini-teams-premium-tier' } } } } });
    else if (e.method === 'session/set_model') { fs.appendFileSync(path.join(home, 'set.log'), `${JSON.stringify(e.params.modelId)}\n`); send({ id: e.id, result: {} }); }
    else if (e.method === 'session/prompt') { await prompt(e.params.prompt); send({ id: e.id, result: { stopReason: conf.stop ?? 'end_turn' } }); }
  } catch (err) { send({ id: e.id, error: { code: -32000, message: err.message } }); }
}).on('close', () => process.exit(0));
