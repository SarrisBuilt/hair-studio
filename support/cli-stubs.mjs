// What the tests need from the system they run on: programs in PATH, a shell for the hook, folders that go away again.
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

export const WINDOWS = process.platform === 'win32';
/** Can links to files be made here? Windows leaves that to some users only. */
export const LINKS = !WINDOWS || (() => { const dir = mkdtempSync(path.join(tmpdir(), 'hair-link-')); try { symlinkSync(process.execPath, path.join(dir, 'x')); return true; } catch { return false; } finally { rmSync(dir, { recursive: true, force: true }); } })();
/** For limits on time: starting a program takes longer elsewhere, on the machines that test this most of all. */
export const SLOW = process.platform === 'linux' ? 1 : 5;

/** What npm writes on Windows for a Node program, word for word (cmd-shim 8). script: where that is, seen from the .cmd file. */
export const npmShim = (script) => ['@ECHO off', 'GOTO start', ':find_dp0', 'SET dp0=%~dp0', 'EXIT /b', ':start', 'SETLOCAL', 'CALL :find_dp0', '', 'IF EXIST "%dp0%\\node.exe" (', '  SET "_prog=%dp0%\\node.exe"', ') ELSE (', '  SET "_prog=node"', '  SET PATHEXT=%PATHEXT:;.JS;=;%', ')', '',
  `endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\${script}" %*`, ''].join('\r\n');
/** Puts a stand-in in a folder of PATH, the way a real one gets there: a script that starts itself, or on Windows npm's .cmd file next to a script. */
export function addCli(dir, name, url) {
  const load = `import(${JSON.stringify(url)});\n`, file = path.join(dir, name);
  if (WINDOWS) { writeFileSync(`${file}.mjs`, load); writeFileSync(`${file}.cmd`, npmShim(`${name}.mjs`)); } else { writeFileSync(file, `#!${process.execPath}\n${load}`); chmodSync(file, 0o755); }
}
export const removeCli = (dir, name) => rmSync(path.join(dir, WINDOWS ? `${name}.cmd` : name));
/** The variables a program needs to start at all here, and PATH with one folder in front. */
export const systemEnv = (bin) => (WINDOWS
  ? { Path: [bin, `${process.env.SystemRoot}\\System32`].join(';'), SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP }
  : { PATH: [bin, path.dirname(process.execPath), '/usr/bin', '/bin'].join(':') });
/** Runs a hook the way agy does: from the folder its hooks.json is in, on Windows with whatever quotes Node puts in. */
export function runHook(command, input) {
  const [shell, flag] = WINDOWS ? [`${process.env.SystemRoot}\\System32\\cmd.exe`, '/c'] : ['/bin/sh', '-c'];
  return execFileSync(shell, [flag, command], { cwd: '.agents', input, encoding: 'utf8', windowsHide: true });
}

const later = [];
process.on('exit', () => { for (const dir of later) try { rmSync(dir, { recursive: true, force: true }); } catch { /* still in use; it is the system's own temporary folder */ } });
/** By its real name: on macOS and Windows the temporary folder usually goes by another one. */
export function tempDir(t) {
  const dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'hair-test-')));
  if (WINDOWS) later.push(dir); else t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 })); // Windows removes nothing that is still open
  return dir;
}
/** When Windows made a process, as .NET reads it: the other way to the number that the job objects go by. */
export const startOf = (pid) => execFileSync(`${process.env.SystemRoot}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`, ['-NoProfile', '-NonInteractive', '-InputFormat', 'None', '-Command', `[Diagnostics.Process]::GetProcessById(${Number(pid)}).StartTime.ToFileTimeUtc()`], { stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8', windowsHide: true }).trim();
/** Does it still run? One that is over and only waits to be counted (Linux) does not. */
export function alive(pid) {
  try { process.kill(pid, 0); } catch { return false; }
  return process.platform !== 'linux' || !/^State:\s+Z/m.test((() => { try { return readFileSync(`/proc/${pid}/status`, 'utf8'); } catch { return 'State: Z'; } })());
}
