// posix-shell.mjs — locates a POSIX `sh` to launch shell scripts through, on every platform, and
// the git and gh other hook code spawns.
//
// Off Windows `sh` is always on PATH. On Windows it is only reachable when an MSYS or Git-for-Windows
// `usr/bin` sits on PATH, which a plain Git install does not guarantee, so the fallback is the `sh.exe`
// Git for Windows ships three levels above its exec path (`mingw64/libexec/git-core`). sh.exe,
// git.exe and gh.exe are looked up through PATH's absolute entries only, because Windows' default
// executable search and a relative PATH entry both reach the working directory, where a repository
// could plant any of them. Returns null when neither shell exists, so the caller can refuse loudly instead of spawning
// a missing shell.

import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

function findOnPath(name, env, exists) {
  // Windows treats PATH spellings as aliases, and Node passes only the lexicographically first key.
  const key = Object.keys(env).filter((entry) => entry.toUpperCase() === 'PATH').sort()[0];
  const search = key === undefined ? undefined : env[key];
  if (typeof search !== 'string') return undefined;
  return search
    .split(';')
    .filter((dir) => path.win32.isAbsolute(dir))
    .map((dir) => path.win32.join(dir, name))
    .find((candidate) => exists(candidate));
}

// Off Windows `git` from PATH; on Windows the first git.exe in an absolute PATH entry, or null.
export function gitExecutable({ platform = process.platform, env = process.env, exists = existsSync } = {}) {
  if (platform !== 'win32') return 'git';
  return findOnPath('git.exe', env, exists) ?? null;
}

// Off Windows `gh` from PATH; on Windows the first gh.exe in an absolute PATH entry, or null.
export function ghExecutable({ platform = process.platform, env = process.env, exists = existsSync } = {}) {
  if (platform !== 'win32') return 'gh';
  return findOnPath('gh.exe', env, exists) ?? null;
}

function gitExecPathFromGit(env, exists) {
  const git = gitExecutable({ platform: 'win32', env, exists });
  if (!git) return '';
  try {
    return execFileSync(git, ['--exec-path'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return '';
  }
}

// Every input is injectable so the Windows branch is exercised deterministically on any host; the Git
// exec path is only asked of git when PATH has no sh.exe.
export function posixShell({
  platform = process.platform,
  env = process.env,
  gitExecPath,
  exists = existsSync,
} = /** @type {{ platform?: string, env?: NodeJS.ProcessEnv, gitExecPath?: string, exists?: (path: string) => boolean }} */ ({})) {
  if (platform !== 'win32') return 'sh';
  const onPath = findOnPath('sh.exe', env, exists);
  if (onPath) return onPath;
  const execPath = gitExecPath ?? gitExecPathFromGit(env, exists);
  // An empty or relative exec path would resolve against the working directory, never beside Git.
  if (!execPath || !path.win32.isAbsolute(execPath)) return null;
  const besideGit = path.win32.resolve(execPath, '..', '..', '..', 'usr', 'bin', 'sh.exe');
  return exists(besideGit) ? besideGit : null;
}

// The located POSIX shell, null when there is none. On Windows it can be Git's bin\sh.exe, a launcher
// that puts Git's own tool directories, real git included, ahead of the PATH it is given, which would
// shadow the fixture's fake git; there the fixture runs the MSYS sh.exe behind it, which keeps PATH as given.
export function fixtureShell() {
  const shell = posixShell();
  if (process.platform !== 'win32' || !shell) return shell;
  return spawnSync(shell, ['-c', 'cygpath -w /usr/bin/sh.exe'], { encoding: 'utf8' }).stdout.trim();
}

// Git Bash exposes PATH with that spelling, so the Windows resolver would find the host's npm.cmd or npx.cmd.
// Remove those directories so the tests' stand-in runner receives the original npm or npx command.
export function withoutHostNpm(env) {
  if (process.platform !== 'win32') return { ...env };
  const key = Object.keys(env).find((name) => name.toUpperCase() === 'PATH');
  if (key === undefined) return { ...env };
  const kept = env[key].split(path.delimiter).filter((dir) => !['npm.cmd', 'npx.cmd'].some((name) => existsSync(path.join(dir.replace(/^"(.*)"$/, '$1'), name))));
  return { ...env, [key]: kept.join(path.delimiter) };
}
