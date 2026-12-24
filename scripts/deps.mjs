// Pinned external tools. Only script with network access (GitHub release download).
// Usage: deps.mjs status            -> JSON report, exit 0
//        deps.mjs install [--replace] -> download, verify, register codebase-memory-mcp
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { execSync, execFileSync } from 'node:child_process';
import { fail, parseArgs, isMain } from './lib.mjs';

export const CBM = {
  name: 'codebase-memory-mcp',
  version: '0.12.1',
  repo: 'DeusData/codebase-memory-mcp',
  sha256: {
    'windows-amd64.zip': '4e4e0f16b45233af5c757a1fcbe3c3b16e9056375b1fbe2ce020b6de75dedcc0',
    'windows-arm64.zip': '934ab6bd67a76c6ebd9e110d87b7090ffd629919bedaeddabe5a19175038b063',
    'darwin-amd64.tar.gz': 'ca6e64397a8ae80cec898a8205a6aa16750ac798acc05a0c3ed983837944a581',
    'darwin-arm64.tar.gz': '9bfcbe38414b47969a3e1d1c1999f5357409387c86fa3d24221b5458267660d2',
    // ponytail: Linux uses the "-portable" build for unknown distros; unverified on a real Linux box.
    'linux-amd64-portable.tar.gz': '8c3d0341064301e78ecc84cf7348d4e2c6562a0f57448243ea560aaa34de36c1',
    'linux-arm64-portable.tar.gz': 'ed0f1f548cd79b121c401c2e9f7841c189a001af26d3768368088c24f6a53533',
  },
};

export function cbmAsset(platform = process.platform, arch = process.arch) {
  const os = { win32: 'windows', darwin: 'darwin', linux: 'linux' }[platform];
  const cpu = { x64: 'amd64', arm64: 'arm64' }[arch];
  if (!os || !cpu) throw new Error(`no codebase-memory-mcp build for ${platform}/${arch}`);
  const ext = os === 'windows' ? 'zip' : 'tar.gz';
  return `${os}-${cpu}${os === 'linux' ? '-portable' : ''}.${ext}`;
}

export function cbmInstallDir() {
  const base = process.platform === 'win32'
    ? join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'eh')
    : join(homedir(), '.local', 'share', 'eh');
  return join(base, 'bin', CBM.name, CBM.version);
}

const exeName = () => (process.platform === 'win32' ? `${CBM.name}.exe` : CBM.name);
const sh = (cmd) => execSync(cmd, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

export function cbmStatus() {
  const s = { expected_version: CBM.version, registered: false, command: null, version: null, auto_index: null };
  try {
    const out = sh(`claude mcp get ${CBM.name}`);
    s.registered = true;
    s.command = /Command:\s*(.+)/.exec(out)?.[1].trim() ?? null;
  } catch { return s; }
  if (s.command && existsSync(s.command)) {
    try { s.version = /(\d+\.\d+\.\d+)/.exec(execFileSync(s.command, ['--version'], { encoding: 'utf8' }))?.[1] ?? null; } catch { /* reported as null */ }
    try { s.auto_index = /true/.test(execFileSync(s.command, ['config', 'get', 'auto_index'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })); } catch { /* reported as null */ }
  }
  return s;
}

export async function installCbm({ replace = false } = {}) {
  const status = cbmStatus();
  if (status.registered && status.version === CBM.version) {
    if (!status.auto_index) execFileSync(status.command, ['config', 'set', 'auto_index', 'true']);
    return `${CBM.name} ${CBM.version} already registered (${status.command}); auto_index on`;
  }
  if (status.registered && !replace) {
    throw new Error(`${CBM.name} is already registered with version ${status.version ?? 'unknown'} at ${status.command}. All copies on one machine must be the same build. Ask the user, then rerun with --replace to switch it to ${CBM.version}.`);
  }
  const asset = cbmAsset();
  const file = `${CBM.name}-${asset}`;
  const url = `https://github.com/${CBM.repo}/releases/download/v${CBM.version}/${file}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`download failed: ${res.status} ${url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  const got = createHash('sha256').update(buf).digest('hex');
  if (got !== CBM.sha256[asset]) throw new Error(`checksum mismatch for ${file}: got ${got}, pinned ${CBM.sha256[asset]}. Nothing was installed.`);

  const tmp = mkdtempSync(join(tmpdir(), 'eh-cbm-'));
  const archive = join(tmp, file);
  writeFileSync(archive, buf);
  const dest = cbmInstallDir();
  mkdirSync(dest, { recursive: true });
  // Extract only the binary; the bundled installer script is never run (it would add CBM hooks/skills).
  // Windows: System32 bsdtar reads zip; a GNU tar earlier on PATH (Git Bash) would not.
  const tar = process.platform === 'win32' ? join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
  execFileSync(tar, ['-xf', archive, '-C', dest, exeName()]);
  rmSync(tmp, { recursive: true, force: true });
  const exe = join(dest, exeName());
  if (process.platform !== 'win32') chmodSync(exe, 0o755);

  if (status.registered) sh(`claude mcp remove ${CBM.name} --scope user`);
  sh(`claude mcp add --scope user ${CBM.name} -- "${exe}"`);
  execFileSync(exe, ['config', 'set', 'auto_index', 'true']);
  return `${CBM.name} ${CBM.version} installed at ${exe}, registered for this user, auto_index on. Restart Claude Code so new sessions see its tools.`;
}

if (isMain(import.meta.url)) {
  const args = parseArgs(process.argv.slice(2));
  const cmd = args._[0];
  try {
    if (cmd === 'status') process.stdout.write(`${JSON.stringify(cbmStatus(), null, 2)}\n`);
    else if (cmd === 'install') process.stdout.write(`${await installCbm({ replace: args.replace === true })}\n`);
    else fail('usage: deps.mjs status | install [--replace]');
  } catch (err) {
    fail(`deps: ${err.message}`);
  }
}
