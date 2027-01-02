// Stands in for claude and codex: notes how it was called, then plays its part as fake.json in its home folder says.
import fs from 'node:fs';
import path from 'node:path';

const FLAGS = {
  claude: ['--print', '--tools <tools...>', '--allowedTools <tools...>', '--setting-sources <sources>', '--safe-mode', '--strict-mcp-config', '--mcp-config <configs...>', '--permission-mode <mode>', '--permission-prompts <target>', '--json-schema <schema>', '--no-session-persistence', '--disable-slash-commands', '--effort <level>'],
  codex: ['--ephemeral', '--ignore-user-config', '--ignore-rules', '--disable <FEATURE>', '-s, --sandbox <SANDBOX_MODE>', '--output-schema <FILE>', '--skip-git-repo-check', '--json'],
};
const { name } = path.parse(process.argv[1]), args = process.argv.slice(2), home = process.env.HOME, conf = JSON.parse(fs.readFileSync(path.join(home, 'fake.json'), 'utf8'));
const read = (dir) => Object.fromEntries(fs.readdirSync(dir, { withFileTypes: true }).filter((f) => f.isFile()).map((f) => [f.name, fs.readFileSync(path.join(dir, f.name), 'latin1')]));
let stdin = ''; process.stdin.setEncoding('utf8'); for await (const d of process.stdin) stdin += d;
const { CODEX_HOME } = process.env, codexHome = CODEX_HOME && { files: read(CODEX_HOME), mode: fs.statSync(path.join(CODEX_HOME, 'auth.json')).mode & 0o777 };
fs.appendFileSync(path.join(home, args.includes('--help') ? 'help.log' : 'cli.log'), `${JSON.stringify({ name, args, env: process.env, cwd: process.cwd(), files: read('.'), codexHome, stdin })}\n`);
const say = (o) => process.stdout.write(`${typeof o === 'string' ? o : JSON.stringify(o)}\n`);

if (args.includes('--help')) {
  const there = FLAGS[name].filter((f) => !f.split(/,? /).includes(conf.lacks)), print = conf.helpOnStderr ? (s) => process.stderr.write(`${s}\n`) : say;
  there.forEach((f) => print(name === 'codex' ? `  ${f}\n          what it does` : `  ${f}   what it does`)); if (conf.helpNote) say(conf.helpNote); if (conf.helpWarns) process.stderr.write(`${conf.helpWarns}\n`); process.exitCode = conf.helpExit ?? 0; // laid out like the real ones
}
else if (name === 'claude' && args[0] === 'auth') { say(conf.claudeAuth ?? { loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'pro' }); process.exitCode = conf.claudeAuthExit ?? 0; }
else if (name === 'codex' && args[0] === 'login') {
  if (conf.swapAuth) fs.writeFileSync(path.join(home, 'codex', 'auth.json'), conf.swapAuth); // the original changes between the check and the question
  process.stderr.write(`${conf.codexAuth ?? 'Logged in using ChatGPT'}\n`);
} else {
  const answer = fs.readFileSync(path.join(home, stdin.includes('barber_script') ? 'barber.json' : 'analysis.json'), 'utf8');
  const usual = name === 'claude'
    ? [{ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'StructuredOutput', input: JSON.parse(answer) }] } }, { type: 'result', subtype: 'success', is_error: false, structured_output: JSON.parse(answer) }]
    : [{ type: 'item.completed', item: { type: 'error', message: 'a slower connection is used' } }, { type: 'item.completed', item: { type: 'reasoning', text: 'x' } }, { type: 'item.completed', item: { type: 'agent_message', text: answer } }, { type: 'turn.completed' }];
  process.stderr.write(conf.stderr ?? ''); (conf.lines ?? usual).forEach(say);
  if (conf.stay) setInterval(() => {}, 1000); else process.exitCode = conf.exit ?? 0;
}
