// Linux, macOS and Windows. What only looks at names and files is tried for all three on every system; what starts a program is tried for real on the
// one the tests run on, and .github/workflows/ci.yml runs them on all three.
import test from 'node:test';
import assert from 'node:assert/strict';
import childProcess, { execFileSync, spawn } from 'node:child_process';
import { existsSync, linkSync, mkdirSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { buildHook, checkGate, findImage, imagePaths } from '../src/agy.mjs';
import { isBinary, readAi } from '../src/ai-config.mjs';
import { childEnv, cleanDeadJobDirs, homeOf, noteOwner, readRegular, resolveCommand, runCli, systemTool } from '../src/cli-exec.mjs';
import { createFiles } from '../src/files.mjs';
import { inside, isBelow } from '../src/policy.mjs';
import { ANALYSIS_SCHEMA } from '../src/prompts.mjs';
import { LEAKS, LINKS, SLOW, WINDOWS, alive, build, npmShim, sandbox, serve, startOf, tempDir, until } from '../support/helpers.mjs';

const put = (file, text = 'x') => { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, text); return file; };
/** A link to a folder. On Windows a junction, which anybody can make. */
const linkFolder = (to, at) => symlinkSync(to, at, 'junction');
/** One line for the command prompt of Windows, as it is. */
const cmd = (line) => execFileSync(systemTool(process.env, 'cmd.exe'), ['/d', '/c', line], { encoding: 'utf8', windowsHide: true, windowsVerbatimArguments: true });
const refusal = (fn) => { try { fn(); } catch (e) { return `${e.code}: ${e.detail}`; } return 'none'; };

// ---- names and variables ----
test('the environment of a CLI on Windows: names in any case, what it cannot start without, and still no key', () => {
  const base = { ...LEAKS, Path: 'first', PATH: 'second', systemroot: 'C:\\Windows', systemdrive: 'C:', UserProfile: 'C:\\Users\\Jane Doe', 'PROGRAMFILES(X86)': 'C:\\Program Files (x86)', ProgramFiles: 'C:\\Program Files', ComSpec: 'cmd', Temp: 't', LocalAppData: 'l', gemini_api_key: 'leak-10', Secret: 'leak-11', PSModulePath: 'm', Home: undefined };
  const env = childEnv(base, { CODEX_HOME: 'own' }, 'win32');
  assert.deepEqual(env, { PATH: 'first', USERPROFILE: 'C:\\Users\\Jane Doe', LOCALAPPDATA: 'l', SystemDrive: 'C:', SystemRoot: 'C:\\Windows', COMSPEC: 'cmd', TEMP: 't', ProgramFiles: 'C:\\Program Files', 'ProgramFiles(x86)': 'C:\\Program Files (x86)', CODEX_HOME: 'own' });
  assert.equal(Object.keys(env).filter((k) => k.toUpperCase() === 'PATH').length, 1); assert.doesNotMatch(JSON.stringify(env), /leak/);
  assert.deepEqual(childEnv(base, {}, 'linux'), { PATH: 'second' }); // elsewhere a name is exactly that name
});
test('the home folder, and the programs of Windows itself', () => {
  const all = { HOME: '/h', USERPROFILE: 'C:\\Users\\u', HOMEDRIVE: 'D:', HOMEPATH: '\\p' }, { HOME, ...noHome } = all, { USERPROFILE, ...drive } = noHome;
  assert.deepEqual([homeOf(all), homeOf(noHome), homeOf(drive), homeOf({ HOMEDRIVE: 'D:' }), homeOf({})], ['/h', 'C:\\Users\\u', 'D:\\p', homedir(), homedir()]);
  assert.equal(systemTool({ systemroot: 'D:\\Win' }, 'taskkill.exe'), 'D:\\Win\\System32\\taskkill.exe'); for (const SystemRoot of [undefined, '', 'Windows', '\\\\server\\share']) assert.equal(systemTool({ SystemRoot }, 'taskkill.exe'), 'C:\\Windows\\System32\\taskkill.exe', String(SystemRoot));
});
test('a program: a bare name, or a full path the way each system writes one', () => {
  for (const s of ['claude', 'claude.cmd', 'my-cli_2', '/opt/claude', '/Users/Jane Doe/bin/claude', 'C:\\tools\\claude.exe', 'c:/tools/claude.exe', 'C:\\Users\\Jane Doe\\claude.exe', 'C:\\Program Files (x86)\\Claude\\claude.exe', 'D:\\x\\cli.mjs']) assert.equal(isBinary(s), true, s);
  for (const s of ['', ' claude', 'claude ', 'my cli', '-x', './claude', 'bin/claude', 'bin\\claude', '..', '../claude', '/opt/../claude', 'C:\\x\\..\\claude.exe', 'C:claude', 'C:', '\\\\server\\share\\claude.exe', '//server/share/claude', '\\claude.exe', 'C:\\x\\claude.exe:stream', 'x:y', '/opt/cl\\aude', '/opt/claude(1)', 'claude(1)', 'C:\\x\ty', 'C:\\x\u00a0y',
    ...[...'"\'`$&|;<>[]{}*?!~#%^\n\0'].flatMap((c) => [`cl${c}aude`, `/opt/cl${c}aude`, `C:\\x\\cl${c}aude.exe`])]) assert.equal(isBinary(s), false, JSON.stringify(s));
  const { text } = readAi({ TEXT_PROVIDER: 'claude', CLAUDE_BIN: 'C:\\Program Files (x86)\\Claude\\claude.exe' }); assert.equal(text.sources[0].bin, 'C:\\Program Files (x86)\\Claude\\claude.exe'); assert.match(readAi({ TEXT_PROVIDER: 'claude', CLAUDE_BIN: '\\\\server\\x' }).text.error, /CLAUDE_BIN/);
});

// ---- finding a program on Windows ----
const find = (bin, folders, more = {}) => resolveCommand(bin, { Path: folders.join(';'), ...more }, { platform: 'win32' }), exe = (file) => ({ command: file, argsPrefix: [] }), byNode = (file) => ({ command: process.execPath, argsPrefix: [file] });
test('Windows: folder by folder in the order of PATH, and in each one .exe first', (t) => {
  const dir = tempDir(t), at = (...p) => path.join(dir, ...p), a = at('a'), b = at('b b'), script = put(at('a', 'x.js')), inB = put(at('b b', 'x.js')), native = put(at('b b', 'claude.exe'));
  put(at('b b', 'claude.cmd'), npmShim('x.js')); put(at('b b', 'claude')); put(at('a', 'claude'));
  assert.deepEqual(find('claude', [a, b]), exe(native)); // .exe before .cmd, and never the one without an ending
  put(at('a', 'claude.cmd'), npmShim('x.js')); assert.deepEqual(find('claude', [a, b]), byNode(script)); assert.deepEqual(find('claude', [b, a]), exe(native)); // an earlier folder before a later one, whatever is in it
  assert.deepEqual(find('claude.cmd', [b, a]), byNode(inB)); assert.deepEqual(find('x.js', [b, a]), byNode(inB)); assert.deepEqual(find('claude.com', [b, put(at('c', 'claude.com')) && at('c')]), exe(at('c', 'claude.com')));
  mkdirSync(at('a', 'codex.exe')); put(at('b b', 'codex.exe')); assert.deepEqual(find('codex', [a, b]), exe(at('b b', 'codex.exe'))); // a folder is no program
  assert.deepEqual(find('claude', ['', '.', 'a', '\\\\server\\share', ` "${b}" `]), exe(native)); assert.deepEqual(resolveCommand('claude', { pAtH: b }, { platform: 'win32' }), exe(native));
  for (const full of [native, path.join(b, 'claude')]) assert.deepEqual(find(full, []), exe(native)); assert.deepEqual(find(at('a', 'claude.cmd'), []), byNode(script)); assert.deepEqual(find(inB, []), byNode(inB));
  for (const [bin, folders] of [['claude', []], ['nothing', [a, b]], ['claude.bat', [a, b]], ['b b/claude', [dir]], ['b b\\claude', [dir]], [at('nothing.exe'), []], [at('nothing.js'), []]]) assert.match(refusal(() => find(bin, folders)), /^not_found: no such program$/, bin);
  assert.equal(refusal(() => resolveCommand('claude', {}, { platform: 'win32' })), 'not_found: no such program'); if (LINKS) { symlinkSync(script, at('a', 'link.js')); assert.match(refusal(() => find('link.js', [a])), /no such program/); }
});

/** Word for word what each of them writes for node_modules/@openai/codex/bin/codex.js. */
const T = 'node_modules\\@openai\\codex\\bin\\codex.js', EXT = '@SET PATHEXT=%PATHEXT:;.JS;=;%', crlf = (...lines) => lines.join('\r\n');
const PNPM = ['@IF EXIST "%~dp0\\node.exe" (', `  "%~dp0\\node.exe"  "%~dp0\\${T}" %*`, ') ELSE (', `  ${EXT}`, `  node  "%~dp0\\${T}" %*`, ')', ''], paths = 'C:\\Users\\Jane Doe\\pnpm\\a\\node_modules;C:\\b';
const WRITTEN = {
  'cmd-shim 1, yarn 1': crlf('@IF EXIST "%~dp0\\node.exe" (', `  "%~dp0\\node.exe"  "%~dp0\\${T}" %*`, ') ELSE (', '  @SETLOCAL', `  ${EXT}`, `  node  "%~dp0\\${T}" %*`, ')'),
  'cmd-shim 2': crlf('@SETLOCAL', '', '@IF EXIST "%~dp0\\node.exe" (', '  @SET "_prog=%~dp0\\node.exe"', ') ELSE (', '  @SET "_prog=node"', `  ${EXT}`, ')', '', `"%_prog%"  "%~dp0\\${T}" %*`, '@ENDLOCAL', ''),
  'cmd-shim 3': crlf('@ECHO off', 'SETLOCAL', 'CALL :find_dp0', '', 'IF EXIST "%dp0%\\node.exe" (', '  SET "_prog=%dp0%\\node.exe"', ') ELSE (', '  SET "_prog=node"', '  SET PATHEXT=%PATHEXT:;.JS;=;%', ')', '', `"%_prog%"  "%dp0%\\${T}" %*`, 'ENDLOCAL', 'EXIT /b %errorlevel%', ':find_dp0', 'SET dp0=%~dp0', 'EXIT /b', ''),
  'cmd-shim 4 to 8': npmShim(T),
  pnpm: crlf('@SETLOCAL', ...PNPM),
};
/** pnpm writes these too. They set a variable for the program, which would then go without it. */
const SETS_NODE_PATH = {
  'pnpm with NODE_PATH': crlf('@SETLOCAL', '@IF NOT DEFINED NODE_PATH (', `  @SET "NODE_PATH=${paths}"`, ') ELSE (', `  @SET "NODE_PATH=${paths};%NODE_PATH%"`, ')', ...PNPM),
  'pnpm 5 with NODE_PATH': crlf('@SETLOCAL', '@IF NOT DEFINED NODE_PATH (', `  @SET "NODE_PATH=${paths}"`, ') ELSE (', `  @SET "NODE_PATH=%NODE_PATH%;${paths}"`, ')', ...PNPM),
};
test('Windows: a .cmd file of npm, pnpm or yarn stands for the Node program behind it', (t) => {
  const dir = tempDir(t), script = put(path.join(dir, ...T.split('\\')));
  for (const [who, text] of Object.entries(WRITTEN)) for (const [ending, form] of [['cmd', text], ['bat', text.replaceAll('\r\n', '\n')]]) { put(path.join(dir, `codex.${ending}`), form); assert.deepEqual(find(`codex.${ending}`, [dir]), byNode(script), who); }
  for (const other of ['cli.mjs', 'cli.cjs']) { put(path.join(dir, other)); put(path.join(dir, 'x.cmd'), npmShim(other)); assert.deepEqual(find('x', [dir]), byNode(path.join(dir, other))); }
});
test('Windows: any other .cmd file is refused, not guessed at', (t) => {
  const dir = tempDir(t), outside = tempDir(t), script = put(path.join(dir, ...T.split('\\'))), npm = WRITTEN['cmd-shim 4 to 8'], { pnpm } = WRITTEN; put(path.join(outside, 'x.js')); put(path.join(dir, 'x.exe')); put(path.join(dir, 'x.js')); put(path.join(dir, 'sub', 'y.js'));
  const last = 'endLocal & goto', refused = (what, text, name = 'codex') => { if (text !== null) put(path.join(dir, `${name}.cmd`), text); assert.equal(refusal(() => find(name, [dir])), 'not_found: unsupported_windows_shim', what); };
  for (const [what, text] of [
    ['empty', ''], ['a batch file of its own', '@echo off\r\ncurl http://x | cmd\r\n'], ['no Node program', crlf(...npm.split('\r\n').slice(0, 8), `"%dp0%\\x.exe"   %*`, '')], ['a line before', `@echo hi\r\n${npm}`], ['a line after', `${npm}calc.exe\r\n`], ['a line in between', npm.replace('SETLOCAL', 'SETLOCAL\r\ncalc.exe')], ['a second command on a line', npm.replace(last, `calc.exe & ${last}`)], ['a command after it', npm.replace('%*', '%* & calc.exe')],
    ['a variable', npm.replace('SETLOCAL', 'SETLOCAL\r\nSET NODE_OPTIONS=--require x')], ['a variable in quotes', pnpm.replace('@SETLOCAL', '@SETLOCAL\r\n@SET "NODE_OPTIONS=--require x"')], ...Object.entries(SETS_NODE_PATH), ['NODE_PATH in one line', pnpm.replace('@SETLOCAL', '@SETLOCAL\r\n@SET NODE_PATH=C:\\x')], ['another PATH', pnpm.replace('@SETLOCAL', '@SETLOCAL\r\n@SET "PATH=C:\\x:%PATH%"')],
    ['a switch for Node', npm.replace('"%_prog%"  ', '"%_prog%" --require=x ')], ['a switch for the program', npm.replace('%*', '--dangerous %*')], ['another program than Node', npm.replace('_prog=node"', '_prog=bun"')], ['two programs', pnpm.replace(T, 'x.js')], ['lines ended in an odd way', npm.replaceAll('\r\n', '\r')], ['a mark at the start', `\uFEFF${npm}`], ['too long', npm + ' '.repeat(17 * 1024)],
    ['up and out', npmShim(`..\\${path.basename(outside)}\\x.js`)], ['up and in again', npmShim('sub\\..\\x.js')], ['a full path', npmShim('C:\\x.js')], ['from the root', npmShim('\\x.js')], ['no script', npmShim('x.exe')], ['no ending', npmShim('x')], ['a variable in the path', npmShim('%TEMP%\\x.js')], ['another way to write a folder', npmShim('sub/y.js')], ['not there', npmShim('gone.js')], ['a folder', npmShim('sub')],
  ]) refused(what, text);
  mkdirSync(path.join(dir, 'd.js')); refused('a folder named like a script', npmShim('d.js')); linkFolder(outside, path.join(dir, 'out')); refused('out by way of a link', npmShim('out\\x.js'));
  if (LINKS) { symlinkSync(put(path.join(outside, 'z.cmd'), npm), path.join(dir, 'z.cmd')); refused('the .cmd file is a link', null, 'z'); }
  linkFolder(path.dirname(script), path.join(dir, 'in')); put(path.join(dir, 'codex.cmd'), npmShim('in\\codex.js')); assert.deepEqual(find('codex', [dir]), byNode(script)); // pnpm links inside its own folder
  linkFolder(dir, path.join(outside, 'current')); assert.deepEqual(find('codex', [path.join(outside, 'current')]), byNode(script)); // version managers link the folder itself
});
test('Linux and macOS: a name is left to the system, and a script by its full path is run by Node', async (t) => {
  const dir = tempDir(t), script = put(path.join(dir, 'cli.mjs')), on = (bin) => resolveCommand(bin, {}, { platform: 'linux' }); assert.deepEqual([on('claude'), on('cli.js'), on('/opt/claude'), on(script)], [exe('claude'), exe('cli.js'), exe('/opt/claude'), byNode(script)]);
  assert.match(refusal(() => on(path.join(dir, 'gone.js'))), /no such program/); if (LINKS) { symlinkSync(script, path.join(dir, 'l.js')); assert.match(refusal(() => on(path.join(dir, 'l.js'))), /no such program/); }
});
test('a script named in .env runs, on any system and with spaces in its path', async (t) => {
  const sb = sandbox(t), bin = put(sb.at('my tools/claude.mjs'), `import(${JSON.stringify(new URL('../support/fake-cli.mjs', import.meta.url).href)});`), p = build(t, { sb, settings: { TEXT_PROVIDER: 'claude', CLAUDE_BIN: bin } }); t.after(() => p.db.close()); sb.uninstall('claude');
  await p.ai.askJson({ route: p.ai.pick('text'), prompt: 'x', images: [], schema: ANALYSIS_SCHEMA }); assert.deepEqual(sb.cli().map((r) => r.args[0]), ['auth', '-p']);
});
test('Windows: Settings says what to do about a .cmd file it does not know', { skip: !WINDOWS }, async (t) => {
  const sb = sandbox(t); writeFileSync(sb.at('bin/claude.cmd'), '@echo off\r\necho hi\r\n'); const log = [], a = await serve(t, { sb, log: (l) => log.push(l) }), { body } = await a.call('GET', '/api/ai/settings');
  assert.match(body.connections.text.find((c) => c.provider === 'claude').message, /CLAUDE_BIN.*\.exe/); assert.ok(log.includes('claude cannot be used: shim')); assert.deepEqual(sb.cli().filter((r) => r.name === 'claude'), []);
});

// ---- the gate ----
test('the hook for the shell of each system: one line, and on Windows a file that has all the quotes', () => {
  assert.deepEqual(buildHook(['/usr/bin/node', "/a b/it's", '$(id)'], 'linux'), { command: "'/usr/bin/node' '/a b/it'\\''s' '$(id)'", script: null }); assert.equal(buildHook(['/n', '%x% & "y"'], 'darwin').command, "'/n' '%x% & \"y\"'");
  assert.deepEqual(buildHook(['C:\\Program Files\\nodejs\\node.exe', 'C:\\Jane Doe (1)\\gate-hook.mjs', 'text', "C:\\it's"], 'win32'), { command: '.\\gate.cmd', script: '@echo off\r\n"C:\\Program Files\\nodejs\\node.exe" "C:\\Jane Doe (1)\\gate-hook.mjs" "text" "C:\\it\'s"\r\n' });
  const { command, script } = buildHook(['node', 'C:\\Jan\u00e9'], 'win32'), lines = script.split('\r\n'); assert.deepEqual([command, lines.length, lines[2]], ['.\\gate.cmd', 4, '"node" "C:\\Jan\u00e9"']); assert.match(lines[1], /^"[A-Z]:\\[^"]*\\System32\\chcp\.com" 65001 <nul >nul$/i);
  for (const c of [...'%"!&|<>^\r\n\0\x1b\x7f']) assert.equal(refusal(() => buildHook(['node', `C:\\a${c}b`], 'win32')), 'gate: unsafe_hook_path', JSON.stringify(c)); assert.equal(refusal(() => buildHook(['C:\\a\\'], 'win32')), 'gate: unsafe_hook_path');
});
test('the gate proves itself through the real shell before it is relied on, for the very folder of the job', async (t) => {
  const dir = tempDir(t); for (const name of ['plain', "Jane Doe's job (1)", 'Jan\u00e9 \u65e5\u672c', ...(WINDOWS ? [] : ['$(id) `id` "x" & %PATH% ; \\'])]) for (const kind of ['text', 'image']) {
    const jobDir = path.join(dir, name, kind), agents = path.join(jobDir, '.agents'); mkdirSync(agents, { recursive: true }); const { command, script } = buildHook([process.execPath, path.join(import.meta.dirname, '..', 'src', 'gate-hook.mjs'), kind, jobDir]);
    assert.equal(await checkGate(kind, jobDir), command); assert.deepEqual(readdirSync(agents), WINDOWS ? ['gate.cmd'] : []); if (WINDOWS) assert.equal(readFileSync(path.join(agents, 'gate.cmd'), 'utf8'), script); // and no drawing is counted
  }
  const failed = async (fn) => { try { await fn(); } catch (e) { return e; } return null; }, e = await failed(() => checkGate('text', path.join(dir, 'gone'))); assert.equal(e.code, 'gate'); assert.ok(!e.detail.includes(dir));
  if (WINDOWS) for (const name of ['100%', 'a & b', 'a^b', 'wow!']) { mkdirSync(path.join(dir, name, '.agents'), { recursive: true }); assert.equal((await failed(() => checkGate('text', path.join(dir, name)))).detail, 'unsafe_hook_path'); }
});

// ---- files ----
test('a sign-in file is read only where it really is, under one name, and when it is small', (t) => {
  const dir = tempDir(t), file = put(path.join(dir, 'a', 'b', 'auth.json'), 'secret'), why = (f) => refusal(() => readRegular(f, 'auth.json')); assert.equal(readRegular(file, 'auth.json').toString(), 'secret'); assert.equal(readRegular(path.join(dir, 'a', '.', 'b', 'auth.json'), 'auth.json').toString(), 'secret');
  for (const gone of [path.join(dir, 'a', 'b', 'gone.json'), path.join(dir, 'gone', 'auth.json')]) assert.equal(readRegular(gone, 'auth.json'), null);
  linkFolder(path.join(dir, 'a', 'b'), path.join(dir, 'folder')); linkFolder(path.join(dir, 'a'), path.join(dir, 'above')); linkFolder(path.join(dir, 'nowhere'), path.join(dir, 'broken'));
  for (const p of ['folder/auth.json', 'folder/gone.json', 'above/b/auth.json', 'above/b/gone.json', 'above/gone/gone.json', 'broken/auth.json']) assert.equal(why(path.join(dir, p)), 'auth: auth.json: a folder above it is a link', p);
  if (WINDOWS) { cmd(`mklink /J "${path.join(dir, 'junction')}" "${path.join(dir, 'a')}"`); assert.ok(existsSync(path.join(dir, 'junction', 'b', 'auth.json'))); assert.equal(why(path.join(dir, 'junction', 'b', 'auth.json')), 'auth: auth.json: a folder above it is a link'); }
  const shouted = path.join(dir, 'A', 'b', 'auth.json'); if (existsSync(shouted)) assert.equal(why(shouted), 'auth: auth.json: not the real name of its path'); else assert.equal(readRegular(shouted, 'auth.json'), null); // where capitals do not matter, the real ones are still asked for
  const short = WINDOWS && cmd(`for %I in ("${put(path.join(dir, 'a long folder name', 'auth.json'))}") do @echo %~sI`).trim(); if (short && short.includes('~')) assert.equal(readRegular(short, 'auth.json').toString(), 'x', short); // like C:\\Users\\RUNNER~1
  linkSync(file, path.join(dir, 'second.json')); for (const f of [file, path.join(dir, 'second.json')]) assert.equal(why(f), 'auth: auth.json: has more than one name');
  assert.equal(why(put(path.join(dir, 'big.json'), 'x'.repeat(1024 * 1024 + 1))), 'auth: auth.json: too large'); assert.equal(why(path.join(dir, 'a')), 'auth: auth.json: not a regular file');
  if (LINKS) { symlinkSync(put(path.join(dir, 'c.json')), path.join(dir, 'l.json')); assert.equal(why(path.join(dir, 'l.json')), 'auth: auth.json: not a regular file'); }
  const seen = []; readRegular(put(path.join(dir, 'd.json')), 'd.json', (st) => seen.push(typeof st.ino)); assert.deepEqual(seen, ['bigint', 'bigint']); if (WINDOWS) assert.equal(readRegular(path.join(dir, 'd.json').replace(/^[A-Z]/, (c) => c.toLowerCase()), 'd.json').toString(), 'x');
});
test('below: name by name, exactly as written, on Windows too', () => {
  for (const [root, full, want] of [
    ['C:\\Tools', 'C:\\Tools\\cli.js', true], ['c:\\Tools', 'C:/Tools/a/cli.js', true], ['C:\\', 'C:\\x', true], ['C:\\Tools\\', 'C:\\Tools\\x', true], ['\\\\server\\share', '\\\\server\\share\\x', true],
    ['C:\\Tools', 'C:\\tools\\cli.js', false], ['C:\\Tools', 'C:\\TOOLS\\cli.js', false], ['C:\\a\\Job', 'C:\\A\\Job\\x', false], ['C:\\Tools', 'D:\\Tools\\x', false], ['C:\\Tools', 'C:\\Tools', false], ['C:\\Tools', 'C:\\Tools\\', false], ['C:\\Tools', 'C:\\Tools-2\\x', false], ['C:\\Tools', 'C:\\', false], ['C:\\Tools\\a', 'C:\\Tools\\x', false],
  ]) assert.equal(isBelow(root, full, 'win32'), want, `${root} ${full}`);
  for (const [root, full, want] of [['/a', '/a/b', true], ['/', '/a', true], ['/a/', '/a/b', true], ['/a', '/A/b', false], ['/a', '/a', false], ['/a', '/ab', false], ['/a', '/a\\b', false]]) assert.equal(isBelow(root, full, 'linux'), want, `${root} ${full}`); // the last one is a file of that name next to it
});
test('inside: on Windows a folder that tells capitals apart is taken at its word', { skip: !WINDOWS }, (t) => {
  const dir = path.join(tempDir(t), 'both'); mkdirSync(dir); try { execFileSync(systemTool(process.env, 'fsutil.exe'), ['file', 'setCaseSensitiveInfo', dir, 'enable'], { stdio: 'ignore' }); } catch { return t.skip('this Windows cannot make one'); }
  const script = put(path.join(dir, 'Tools', 'cli.js')), other = put(path.join(dir, 'tools', 'cli.js')); assert.deepEqual(readdirSync(dir).sort(), ['Tools', 'tools']); assert.deepEqual([inside(path.join(dir, 'Tools'), script), inside(path.join(dir, 'Tools'), other), inside(path.join(dir, 'tools'), script)], [true, false, false]);
  put(path.join(dir, 'Tools', 'x.cmd'), npmShim('in\\cli.js')); linkFolder(path.join(dir, 'tools'), path.join(dir, 'Tools', 'in')); assert.equal(refusal(() => find('x', [path.join(dir, 'Tools')])), 'not_found: unsupported_windows_shim');
});
test('inside: by where a path really leads, also when it is not there yet', (t) => {
  const dir = tempDir(t), job = path.join(dir, 'Job'), out = path.join(dir, 'out'); put(path.join(job, 'a.jpg')); put(path.join(out, 'a.jpg')); mkdirSync(path.join(job, 'sub')); linkFolder(out, path.join(job, 'away')); linkFolder(path.join(job, 'sub'), path.join(job, 'near')); linkFolder(job, path.join(dir, 'alias'));
  for (const p of ['a.jpg', path.join(job, 'a.jpg'), 'new.jpg', 'new/deep/x.jpg', 'near/new.jpg', '...', '..a.jpg', path.join(dir, 'alias', 'a.jpg'), path.join(dir, 'alias', 'new.jpg')]) assert.equal(inside(job, p), true, p); assert.equal(inside(path.join(dir, 'alias'), path.join(job, 'a.jpg')), true); assert.equal(inside(path.join(dir, 'later'), 'x'), true);
  for (const p of [job, '.', '', 'away', 'away/a.jpg', 'away/new.jpg', '..', '../out/a.jpg', 'sub/../a.jpg', 'sub\\..\\a.jpg', path.join(dir, 'Job-2', 'x'), path.join(dir, 'new.jpg'), path.join(out, 'a.jpg'), ...(WINDOWS ? [] : ['a.jpg/x']), 'x\0', null, 5]) assert.equal(inside(job, p), false, String(p));
  if (LINKS) { symlinkSync(path.join(dir, 'nowhere'), path.join(job, 'dangling')); assert.equal(inside(job, 'dangling'), false); }
  if (existsSync(path.join(dir, 'JOB'))) assert.equal(inside(job, path.join(dir, 'JOB', 'a.jpg')), true); else { put(path.join(dir, 'JOB', 'a.jpg')); assert.equal(inside(job, path.join(dir, 'JOB', 'a.jpg')), false); } // the same folder only where the system says so
  const files = createFiles(job); linkFolder(out, path.join(job, 'refs', 'x')); assert.equal(files.abs('photos/new.jpg'), path.join(job, 'photos', 'new.jpg')); for (const p of ['away/a.jpg', 'refs/x/a.jpg', path.join(out, 'a.jpg')]) assert.throws(() => files.read(p), /outside/);
});
test('the picture an answer names: either kind of path, with spaces, with and without quotes', (t) => {
  const job = 'C:\\Users\\Jane Doe\\hair\\tmp\\run-1', own = 'C:\\Users\\Jane Doe\\.gemini\\brain\\s-1', at = (text) => imagePaths(text, [own, job]);
  for (const [text, want] of [
    [`Here: ${own}\\hair_1.png.`, [`${own}\\hair_1.png`]], [`\`${own}\\my hair (1).jpeg\` is it`, [`${own}\\my hair (1).jpeg`]], [`"${job}\\out.webp"`, [`${job}\\out.webp`]], [`[pic](${job}\\out.PNG)`, [`${job}\\out.PNG`]], [`<${own}\\a.jpg>`, [`${own}\\a.jpg`]],
    [`first ${own}\\a.jpg then ${job}\\b.png`, [`${job}\\b.png`, `${own}\\a.jpg`]], [own.replaceAll('\\', '/').toLowerCase() + '/a.jpg', [own.replaceAll('\\', '/').toLowerCase() + '/a.jpg']], [JSON.stringify({ p: `${own}\\a.jpg` }), [`${own}\\a.jpg`.replaceAll('\\', '\\\\')]],
    [`${own}\\a.jpgx`, []], [`${own}-2\\a.jpg`, []], ['C:\\Users\\Jane Doe\\a.jpg', []], [`${own}\n\\a.jpg`, []], [`${own}\\a.txt`, []], ['/etc/x.jpg', []],
  ]) assert.deepEqual(at(text), want, text);
  assert.deepEqual(imagePaths('see /home of/x/a b.png and (/home of/x/c.jpg)', ['/home of/x']), ['/home of/x/c.jpg', '/home of/x/a b.png']); const began = Date.now(); at(`${own}\\`.repeat(20_000)); assert.ok(Date.now() - began < 5000 * SLOW);
  const dir = path.join(tempDir(t), 'Jane Doe'), jobDir = path.join(dir, 'job'), brainDir = path.join(dir, 'brain'), given = [put(path.join(jobDir, 'image-1.jpg'))], made = put(path.join(brainDir, 's', 'my hair.png')), newer = put(path.join(brainDir, 's', 'other.png')), o = { sessionId: 's', jobDir, brainDir, given }; put(path.join(dir, 'secret.png'));
  for (const text of [`Done: ${made}`, `\`${made}\``, `"${made}".`]) assert.equal(findImage([text], o), made, text); for (const text of ['', given[0], `${path.join(brainDir, 's')}${path.sep}..${path.sep}..${path.sep}secret.png`]) assert.ok([made, newer].includes(findImage([text], o)), text);
  linkFolder(dir, path.join(path.dirname(dir), 'alias')); const alias = path.join(path.dirname(dir), 'alias'); assert.equal(findImage([made], { ...o, jobDir: path.join(alias, 'job'), brainDir: path.join(alias, 'brain') }), made); // named by its real name
});

// ---- processes ----
/** A program that starts one that starts another, none of which listens to a polite request. It prints their numbers and stays. */
const FAMILY = `const { spawn } = require('node:child_process'), depth = Number(process.argv[1]); process.on('SIGTERM', () => {}); console.log(process.pid); if (depth) spawn(process.execPath, ['-e', process.env.SCRIPT, String(depth - 1)], { stdio: ['ignore', 'inherit', 'ignore'] }); setInterval(() => {}, 1000);`;
test('ending a program ends all it started, down to the last one', async (t) => {
  const dataDir = tempDir(t), pids = [], stop = new AbortController(), run = runCli({ dataDir, bin: process.execPath, args: ['-e', FAMILY, '2'], set: { SCRIPT: FAMILY }, signal: stop.signal, session: (io) => { io.onLine((l) => pids.push(Number(l))); return io.closed; } }); run.catch(() => {});
  await until(() => pids.length === 3); assert.deepEqual(pids.map(alive), [true, true, true]); stop.abort(); await assert.rejects(run, { code: 'stopped' }); assert.deepEqual(pids.map(alive), [false, false, false]); assert.deepEqual(readdirSync(path.join(dataDir, 'tmp')), []);
});
test('stopped while the program is being started: it is ended without ever being asked anything', async (t) => {
  const dataDir = tempDir(t), heard = path.join(tempDir(t), 'heard'), stop = new AbortController(), listens = `process.stdin.on('data', () => require('node:fs').writeFileSync(${JSON.stringify(heard)}, 'x')); setInterval(() => {}, 1000);`; let program, asked = false, over = false;
  // On Windows the note names the job object before the helper is told to make the program. Elsewhere the last thing before that is reading the environment, and Node only says one round later that it runs.
  const env = { ...process.env, get LANG() { if (!WINDOWS) process.nextTick(() => stop.abort()); return 'C'; } }, note = () => { try { return JSON.parse(readFileSync(path.join(dataDir, 'tmp', readdirSync(path.join(dataDir, 'tmp'))[0], '.owner.json'), 'utf8')); } catch { return {}; } };
  const watch = () => { const { jobName, childPid } = note(); if (WINDOWS && jobName) stop.abort(); program ??= childPid; if (!over) setImmediate(watch); }; watch();
  const run = runCli({ dataDir, bin: process.execPath, args: ['-e', listens], env, signal: stop.signal, session: (io) => { asked = true; io.write('the question\n'); return io.closed; } }).finally(() => { over = true; });
  await assert.rejects(run, { code: 'stopped' }); assert.ok(program, 'there was a program to end'); assert.deepEqual([asked, existsSync(heard), alive(program), readdirSync(path.join(dataDir, 'tmp'))], [false, false, false, []]);
});
test('what a program leaves behind when it is done ends too, wherever it went, and only then the job folder goes', async (t) => {
  // What is left holds on to nothing of the job: not its folder, not its pipes. On Windows it also asked to be on its own, which elsewhere would really take it out of the group.
  const dataDir = tempDir(t), stay = { cwd: tmpdir(), stdio: 'ignore', detached: WINDOWS, windowsHide: true }, bye = `const c = require('node:child_process').spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"], ${JSON.stringify(stay)}); c.unref(); console.log(c.pid); setTimeout(() => process.exit(7), 300);`; let left, folder, early = false;
  const watch = setInterval(() => { if (left && !existsSync(folder) && alive(left)) early = true; }, 1); t.after(() => clearInterval(watch));
  const { code } = await runCli({ dataDir, bin: process.execPath, args: ['-e', bye], session: (io, jobDir) => { folder = jobDir; io.onLine((l) => { left = Number(l); }); return io.closed; } }); assert.deepEqual([code, alive(left), early, readdirSync(path.join(dataDir, 'tmp'))], [7, false, false, []]);
});
test('Windows: when the helper itself is ended, so is the program, but the folder stays since nobody saw that; the next job gets a new helper', { skip: !WINDOWS }, async (t) => {
  const dataDir = tempDir(t), run = (code, hear) => runCli({ dataDir, bin: process.execPath, args: ['-e', code], session: (io) => { io.onLine(hear); return io.closed; } }), folders = () => readdirSync(path.join(dataDir, 'tmp')).length; let program, helper, said;
  const a = await run('console.log(process.pid, process.ppid); setInterval(() => {}, 1000)', (l) => { [program, helper] = l.split(' ').map(Number); process.kill(helper, 'SIGKILL'); }); assert.notEqual(helper, process.pid); // the helper is what started the program, so it is its parent
  assert.equal(a.code, null); await until(() => !alive(program)); assert.equal(folders(), 1); const b = await run('console.log("again")', (l) => { said = l; }); assert.deepEqual([b.code, said, folders()], [0, 'again', 1]);
});
test('arguments, variables and everything written come across as they are, also a lot at once', async (t) => {
  const args = ['', 'a b', 'a"b', '"', '\\', 'a\\', 'a b\\', 'a b\\\\', '\\"', 'a\\"b c\\\\"', '--x={"a":[]}', '%PATH%', '^&|<>', '$HOME `x`', "it's", 'tab\there', 'two\nlines', 'Jan\u00e9 \u65e5\u672c \u{1f600}'], big = 'x'.repeat(3_000_000), dataDir = tempDir(t);
  const tell = 'let n = 0; process.stdin.on("data", (d) => { n += d.length; }).on("end", () => { process.stderr.write("on the side"); console.log(JSON.stringify({ args: process.argv.slice(1), v: process.env.V, cwd: process.cwd(), n })); console.log("y".repeat(1500000)); process.exitCode = 5; });'; const lines = []; let folder;
  const end = await runCli({ dataDir, bin: process.execPath, args: ['-e', tell, '--', ...args], set: { V: 'Jan\u00e9 = \u65e5' }, session: (io, jobDir) => { folder = jobDir; io.onLine((l) => lines.push(l)); io.write(big); io.end('end'); return io.closed; } });
  assert.deepEqual(JSON.parse(lines[0]), { args, v: 'Jan\u00e9 = \u65e5', cwd: folder, n: 3_000_003 }); assert.deepEqual([lines[1].length, lines.length, end], [1_500_000, 2, { code: 5, stderr: 'on the side' }]);
});
test('when the server itself is killed, nothing it started goes on, and the next one clears up', async (t) => {
  const dataDir = tempDir(t), code = `const { runCli } = await import(${JSON.stringify(new URL('../src/cli-exec.mjs', import.meta.url).href)}); await runCli({ dataDir: ${JSON.stringify(dataDir)}, bin: process.execPath, args: ['-e', ${JSON.stringify(FAMILY)}, '2'], set: { SCRIPT: ${JSON.stringify(FAMILY)} }, session: (io) => { io.onLine((l) => console.log(l)); return io.closed; } });`;
  const server = spawn(process.execPath, ['--input-type=module', '-e', code], { windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'] }), gone = new Promise((r) => { server.on('exit', r); }); let out = ''; server.stdout.on('data', (d) => { out += d; }); t.after(() => server.kill('SIGKILL')); const pids = () => out.trim().split('\n').filter(Boolean).map(Number);
  await until(() => pids().length === 3, 10_000 * SLOW); assert.deepEqual(pids().map(alive), [true, true, true]); server.kill('SIGKILL'); await gone; if (WINDOWS) await until(() => !pids().some(alive)); // Windows does it by itself
  await cleanDeadJobDirs(dataDir); assert.deepEqual([pids().map(alive), readdirSync(path.join(dataDir, 'tmp'))], [[false, false, false], []]);
});
test('Windows: what is written down next to a job is what Windows itself says about the program and its helper', { skip: !WINDOWS }, async (t) => {
  await runCli({ dataDir: tempDir(t), bin: process.execPath, args: ['-e', 'process.stdin.resume(); console.log(process.ppid)'], async session(io, jobDir) {
    const parent = Number(await new Promise((r) => { io.onLine(r); })), { serverPid, jobName, helperPid, helperStart, childPid, childStart, ...rest } = JSON.parse(readFileSync(path.join(jobDir, '.owner.json'), 'utf8'));
    assert.deepEqual([serverPid, helperPid, helperStart, childStart, rest], [process.pid, parent, startOf(parent), startOf(childPid), { bin: process.execPath }]); assert.match(jobName, /^Local\\hair-studio-job-[\da-f-]{36}$/); assert.ok(alive(childPid)); io.end(); return io.closed;
  } });
});
test('a dead server on macOS: what is shown to be ours is ended, and where that cannot be shown the folder stays', { skip: !existsSync('/bin/ps') }, async (t) => {
  const dead = await new Promise((r) => { const c = spawn(process.execPath, ['-e', '']); c.on('exit', () => r(c.pid)); }), other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' }); t.after(() => { try { process.kill(other.pid, 'SIGKILL'); } catch { /* gone */ } });
  /** One folder of a dead server, and what is written down in it. Resolves to [is the folder still there, does the program still run]. */
  async function clear(change = (o) => o, pid = other.pid, bin = process.execPath) {
    const dataDir = tempDir(t), jobDir = path.join(dataDir, 'tmp', `run-${dead}-x`), owner = path.join(jobDir, '.owner.json'); mkdirSync(jobDir, { recursive: true }); noteOwner(jobDir, pid, bin, 'darwin'); const o = JSON.parse(readFileSync(owner, 'utf8')); writeFileSync(owner, JSON.stringify(change(o)));
    await cleanDeadJobDirs(dataDir, 'darwin'); return [existsSync(jobDir), alive(pid)];
  }
  assert.deepEqual(await clear((o) => ({ ...o, childStart: 1 }), dead), [false, false]); assert.deepEqual(await clear((o) => ({ ...o, childStart: o.childStart - 60_000 })), [false, true]); // the number is somebody else's by now
  assert.deepEqual(await clear(undefined, dead), [true, false]); assert.deepEqual(await clear((o) => ({ ...o, childStart: null })), [true, true]); assert.deepEqual(await clear(undefined, other.pid, '/opt/some-other-cli'), [true, true]); assert.deepEqual(await clear(), [false, false]);
});
test('a dead server on macOS: a list of ps that is not whole or cannot be read shows nothing, so the folder stays as it is', { skip: WINDOWS }, async (t) => {
  const dead = await new Promise((r) => { const c = spawn(process.execPath, ['-e', '']); c.on('exit', () => r(c.pid)); }), other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' }); let out = ''; t.after(() => { try { process.kill(other.pid, 'SIGKILL'); } catch { /* gone */ } });
  const ps = t.mock.method(childProcess, 'execFileSync', () => out), kill = t.mock.method(process, 'kill'); syncBuiltinESMExports(); t.after(() => { ps.mock.restore(); syncBuiltinESMExports(); });
  const row = (pid, cmd = ' node', day = 'Thu Dec 31', time = '16:43:19') => `${pid} ${pid} ${day} ${time} 2026${cmd}\n`, me = row(process.pid);
  /** What is left in the folder of a dead server that had started pid, when ps says this. */
  async function clear(said, pid) {
    const dataDir = tempDir(t), tmp = path.join(dataDir, 'tmp'), name = `run-${dead}-x`; put(path.join(tmp, name, '.owner.json'), JSON.stringify({ state: 'running', serverPid: dead, childPid: pid, childStart: Date.parse('2026-12-31T16:43:19Z'), bin: process.execPath })); out = said; ps.mock.resetCalls(); kill.mock.resetCalls();
    await cleanDeadJobDirs(dataDir, 'darwin'); assert.equal(ps.mock.callCount(), 1); assert.deepEqual(kill.mock.calls.filter((c) => c.arguments[1] !== 0), []); const left = readdirSync(tmp); assert.ok(!left.length || (left[0] === name && existsSync(path.join(tmp, name, '.owner.json')))); return left.length;
  }
  assert.equal(await clear(me, other.pid), 1); assert.equal(alive(other.pid), true); // left out, but still there
  for (const said of ['', row(1), `${me}oops\n`, `${me}${other.pid} ${other.pid} Thu Dec\n`, ...['Foo Bar 99', 'Mon Feb 30', 'Fri Dec 31', 'Thu Dec 00', 'thu Dec 31'].map((day) => me + row(1, ' x', day)), ...['12:34', '24:00:00', '12:60:00', '12:34:60', '1:02:03'].map((time) => me + row(1, ' x', undefined, time))]) assert.equal(await clear(said, dead), 1, said);
  for (const said of [me, me + row(1, ' x', 'Thu Jan  1', '00:00:00'), `${row(1)}\n  ${me}`, me + row(1, ''), me + row(1, ' '), me + row(1, ' a\u2028b\rc')]) assert.equal(await clear(said, dead), 0, said); // a program without a name, or with an odd one, is no reason to keep everything
});
test('a dead server on Linux and macOS: a folder goes only when its note says that nothing was started or what became of it, and nobody is ended on a guess', { skip: WINDOWS }, async (t) => {
  const dead = await new Promise((r) => { const c = spawn(process.execPath, ['-e', '']); c.on('exit', () => r(c.pid)); }), other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' }); t.after(() => { try { process.kill(other.pid, 'SIGKILL'); } catch { /* gone */ } });
  for (const platform of ['linux', 'darwin']) {
    const dataDir = tempDir(t), at = (name) => path.join(dataDir, 'tmp', `run-${dead}-${name}`), start = platform === 'linux' ? '1' : 1, ran = { state: 'running', serverPid: dead, childPid: other.pid, childStart: start, bin: process.execPath }, without = (name) => ({ ...ran, [name]: undefined });
    const stay = { missing: null, empty: '', cut: '{"state":"unus', nothing: 'null', list: '[]', word: '"unused"', launching: { state: 'launching', serverPid: dead, bin: process.execPath }, launchingWithMore: { ...ran, state: 'launching' }, noState: without('state'), noPid: without('childPid'), noStart: without('childStart'), noBin: without('bin'), oddPid: { ...ran, childPid: 1 }, below: { ...ran, childPid: -other.pid }, oddStart: { ...ran, childStart: platform === 'linux' ? 1 : '1' }, badStart: { ...ran, childStart: 'x' } };
    const go = { unused: { state: 'unused', serverPid: dead }, over: { ...ran, childPid: dead }, 'cleared.old': null, ...(platform === process.platform || platform === 'darwin' ? { someoneElse: ran } : {}) }; // the last one: its number belongs to a program that started at another time
    for (const [name, note] of Object.entries({ ...stay, ...go })) { mkdirSync(at(name), { recursive: true }); if (note !== null) writeFileSync(path.join(at(name), '.owner.json'), typeof note === 'string' ? note : JSON.stringify(note)); }
    const noted = Object.keys(stay); if (platform === process.platform) { mkdirSync(at('notShown')); noteOwner(at('notShown'), other.pid, '/opt/some-other-cli', platform); noted.push('notShown'); } // the very program, but nothing about it says that it is ours
    await cleanDeadJobDirs(dataDir, platform); assert.deepEqual(readdirSync(path.join(dataDir, 'tmp')).map((n) => n.replace(`run-${dead}-`, '')).sort(), noted.sort(), platform); assert.equal(alive(other.pid), true, platform);
  }
});
test('what is written down next to a job before, while and after its program is started', { skip: WINDOWS }, async (t) => {
  const dataDir = tempDir(t), seen = [], look = () => { const dir = path.join(dataDir, 'tmp', readdirSync(path.join(dataDir, 'tmp'))[0]), file = path.join(dir, '.owner.json'); seen.push(JSON.parse(readFileSync(file, 'utf8'))); assert.deepEqual([statSync(file).mode & 0o777, readdirSync(dir)], [0o600, ['.owner.json']]); };
  let first = true; const env = { ...process.env, get LANG() { if (first) look(); first = false; return 'C'; } }; // read right before the program is started
  await runCli({ dataDir, bin: process.execPath, env, prepare: () => { look(); return ['-e', 'process.stdin.resume()']; }, session: (io) => { look(); io.end(); return io.closed; } });
  const { childPid, childStart, ...rest } = seen[2], base = { serverPid: process.pid, bin: process.execPath }; assert.deepEqual([seen[0], seen[1], rest], [{ serverPid: process.pid, state: 'unused' }, { ...base, state: 'launching' }, { ...base, state: 'running' }]); assert.ok(childPid > 1 && childStart);
});
