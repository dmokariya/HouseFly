import { execFileSync } from 'node:child_process';

/** Local GitHub backup status. Never pushes automatically and never reads .env. */
export function githubStatus(rootDir) {
  const git = (args) => execFileSync('git', ['-C', rootDir, ...args], { encoding: 'utf8' }).trim();
  try {
    const branch = git(['rev-parse', '--abbrev-ref', 'HEAD']);
    const remote = git(['remote', 'get-url', 'origin']);
    const changed = git(['status', '--porcelain'])
      .split('\n')
      .filter(Boolean);
    const lastCommit = git(['log', '-1', '--format=%h %s (%ci)']);
    let ahead = null;
    let behind = null;
    try {
      const [a, b] = git(['rev-list', '--left-right', '--count', 'HEAD...@{u}'])
        .split(/\s+/)
        .map(Number);
      ahead = a;
      behind = b;
    } catch {
      ahead = null;
      behind = null;
    }
    return {
      ok: true,
      branch,
      remote,
      clean: changed.length === 0,
      changedFiles: changed.length,
      lastCommit,
      ahead,
      behind,
    };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}
