import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawnCaptured } from './exec.js';
import { RUNS_DIR } from '../db.js';

export type BackendName = 'docker' | 'bwrap' | 'insecure';
export type SecurityTier = 'strong' | 'moderate' | 'weak';

export interface BackendCheck {
  available: boolean;
  detail: string;
}

export interface SandboxStatus {
  active: BackendName | null;
  tier: SecurityTier | null;
  description: string;
  probedAt: number | null;
  forced: BackendName | null;
  insecureEnabled: boolean;
  docker: BackendCheck;
  bwrap: BackendCheck;
  lastError: string | null;
}

export class SandboxUnavailableError extends Error {
  constructor(
    message: string,
    readonly instructions: string,
  ) {
    super(message);
    this.name = 'SandboxUnavailableError';
  }
}

export interface CompileOutcome {
  ok: boolean;
  output: string;
}

export interface RunLimits {
  cpuSec: number;
  memKb: number;
}

export interface RunOutcome {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  timedOut: boolean;
  runtimeMs: number | null;
  memKb: number | null;
  truncated: boolean;
  error: string | null;
}

const TIER: Record<BackendName, SecurityTier> = {
  docker: 'strong',
  bwrap: 'moderate',
  insecure: 'weak',
};

const DESCRIPTIONS: Record<BackendName, string> = {
  docker:
    'Docker container: no network, read-only rootfs, dropped capabilities, no-new-privileges, ' +
    'memory/CPU/pids/tmpfs limits. Source mounted into an isolated container.',
  bwrap:
    'bubblewrap sandbox: user+mount+pid+net namespaces, minimal read-only host surface (/usr, /etc), ' +
    'tmpfs-masked /home /root /run /var /tmp, scrubbed environment, rlimit CPU/memory/file-size caps.',
  insecure:
    'WARNING — NOT SECURELY SANDBOXED. Plain child process with rlimits (CPU/memory/file-size) and a ' +
    'scrubbed environment only. No filesystem, network, or process isolation. Enabled only by ' +
    'ENABLE_INSECURE_SANDBOX=true; every report flags this tier.',
};

export const COMPILER_TIMEOUT_MS = 45_000;
export const COMPILE_CPU_SEC = 30;

/** Per-test limits for candidate code during visible runs and validation. */
export const RUN_LIMITS_VISIBLE = { cpuSec: 2, memKb: 524288 };
/** Per-test limits for the final hidden evaluation (slightly more generous). */
export const RUN_LIMITS_HIDDEN = { cpuSec: 3, memKb: 524288 };

let status: SandboxStatus = {
  active: null,
  tier: null,
  description: '',
  probedAt: null,
  forced: null,
  insecureEnabled: false,
  docker: { available: false, detail: 'not probed' },
  bwrap: { available: false, detail: 'not probed' },
  lastError: null,
};

export function getSandboxStatus(): SandboxStatus {
  return status;
}

const MINIMAL_ENV = { PATH: '/usr/bin:/bin' };

async function probeDocker(): Promise<BackendCheck> {
  const r = await spawnCaptured(['docker', 'info'], { env: MINIMAL_ENV, timeoutMs: 6000 });
  if (r.spawnError) return { available: false, detail: `docker CLI not usable (${r.spawnError})` };
  if (r.timedOut) return { available: false, detail: 'docker daemon probe timed out' };
  if (r.exitCode !== 0) {
    const msg = (r.stderr || r.stdout).split('\n')[0] || `exit ${r.exitCode}`;
    return { available: false, detail: `docker daemon unreachable: ${msg}` };
  }
  return { available: true, detail: 'docker daemon reachable' };
}

async function probeBwrap(): Promise<BackendCheck> {
  // usrmerge-aware exec probe (binds /lib,/lib64 compat paths explicitly).
  const r = await spawnCaptured(
    [
      'bwrap',
      '--ro-bind', '/usr', '/usr',
      '--ro-bind-try', '/usr/lib', '/lib',
      '--ro-bind-try', '/usr/lib64', '/lib64',
      '--ro-bind-try', '/etc/alternatives', '/etc/alternatives',
      '--dev', '/dev',
      '--proc', '/proc',
      '--unshare-all',
      '--die-with-parent',
      '--', '/usr/bin/true',
    ],
    { env: MINIMAL_ENV, timeoutMs: 8000 },
  );
  if (r.spawnError) return { available: false, detail: `bwrap not usable (${r.spawnError})` };
  if (r.exitCode === 0) return { available: true, detail: 'bwrap namespaces + exec verified' };
  return { available: false, detail: `bwrap probe failed: ${(r.stderr || '').trim().split('\n')[0] || `exit ${r.exitCode}`}` };
}

/**
 * Auto-detect ladder: docker (strongest) -> bwrap -> opt-in insecure fallback.
 * SANDBOX_BACKEND env can force a single tier.
 */
export async function probeBackends(): Promise<SandboxStatus> {
  const forcedRaw = (process.env.SANDBOX_BACKEND || '').trim();
  const forced: BackendName | null =
    forcedRaw === 'docker' || forcedRaw === 'bwrap' || forcedRaw === 'insecure' ? forcedRaw : null;
  const insecureEnabled = process.env.ENABLE_INSECURE_SANDBOX === 'true';

  const [docker, bwrap] = await Promise.all([
    forced && forced !== 'docker' ? Promise.resolve<BackendCheck>({ available: false, detail: 'skipped (forced backend)' }) : probeDocker(),
    forced && forced !== 'bwrap' ? Promise.resolve<BackendCheck>({ available: false, detail: 'skipped (forced backend)' }) : probeBwrap(),
  ]);

  let active: BackendName | null = null;
  let lastError: string | null = null;

  if (forced) {
    if (forced === 'docker' && docker.available) active = 'docker';
    else if (forced === 'bwrap' && bwrap.available) active = 'bwrap';
    else if (forced === 'insecure' && insecureEnabled) active = 'insecure';
    else lastError = `SANDBOX_BACKEND=${forced} was forced but is unavailable.`;
  } else {
    if (docker.available) active = 'docker';
    else if (bwrap.available) active = 'bwrap';
    else if (insecureEnabled) {
      active = 'insecure';
      lastError = 'No secure sandbox available; insecure tier active by explicit opt-in.';
    } else {
      lastError =
        'No sandbox backend available. Fix one of: docker group/daemon, bubblewrap user-namespace support, ' +
        'or set ENABLE_INSECURE_SANDBOX=true to accept the unisolated fallback.';
    }
  }

  status = {
    active,
    tier: active ? TIER[active] : null,
    description: active ? DESCRIPTIONS[active] : '',
    probedAt: Date.now(),
    forced,
    insecureEnabled,
    docker,
    bwrap,
    lastError,
  };
  return status;
}

function requireActive(): BackendName {
  if (!status.active) {
    throw new SandboxUnavailableError(
      status.lastError ?? 'No sandbox backend available.',
      'Enable Docker for the current user (sudo usermod -aG docker $USER, re-login), verify bubblewrap ' +
        'user-namespace support, or set ENABLE_INSECURE_SANDBOX=true to run code WITHOUT isolation (not recommended).',
    );
  }
  return status.active;
}

// ---------------------------------------------------------------------------
// bwrap
// ---------------------------------------------------------------------------

function bwrapBaseArgs(workDir: string): string[] {
  return [
    'bwrap',
    '--ro-bind', '/usr', '/usr',
    '--ro-bind', '/etc', '/etc',
    '--ro-bind-try', '/usr/lib', '/lib',
    '--ro-bind-try', '/usr/lib64', '/lib64',
    '--ro-bind-try', '/usr/bin', '/bin',
    '--ro-bind-try', '/usr/sbin', '/sbin',
    '--size', '16777216', '--tmpfs', '/home',
    '--size', '16777216', '--tmpfs', '/root',
    '--size', '16777216', '--tmpfs', '/run',
    '--size', '16777216', '--tmpfs', '/var',
    '--size', '67108864', '--tmpfs', '/tmp',
    '--dev', '/dev',
    '--proc', '/proc',
    '--bind', workDir, '/work',
    '--chdir', '/work',
    '--clearenv',
    '--setenv', 'PATH', '/usr/bin:/bin',
    '--setenv', 'TMPDIR', '/work/tmp',
    '--setenv', 'HOME', '/work',
    '--unshare-net',
    '--unshare-pid',
    '--unshare-ipc',
    '--unshare-uts',
    '--unshare-cgroup',
    '--die-with-parent',
    '--', '/usr/bin/sh', '-c',
  ];
}

// ---------------------------------------------------------------------------
// docker
// ---------------------------------------------------------------------------

const RUNNER_IMAGE = 'dap-runner:latest';

const RUNNER_DOCKERFILE = `FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends g++ time ca-certificates && rm -rf /var/lib/apt/lists/*
`;

let dockerBuildAttempted = false;

async function ensureDockerImage(): Promise<void> {
  const inspect = await spawnCaptured(['docker', 'image', 'inspect', RUNNER_IMAGE], {
    env: MINIMAL_ENV,
    timeoutMs: 10000,
  });
  if (inspect.exitCode === 0) return;
  if (dockerBuildAttempted) {
    throw new SandboxUnavailableError('Docker runner image build previously failed; see server log.', 'Run: docker build to inspect the failure.');
  }
  dockerBuildAttempted = true;
  const ctxDir = path.join(RUNS_DIR, '_dockerctx');
  fs.mkdirSync(ctxDir, { recursive: true });
  fs.writeFileSync(path.join(ctxDir, 'Dockerfile'), RUNNER_DOCKERFILE);
  const build = await spawnCaptured(['docker', 'build', '-t', RUNNER_IMAGE, ctxDir], {
    env: MINIMAL_ENV,
    timeoutMs: 900_000,
  });
  if (build.exitCode !== 0) {
    throw new SandboxUnavailableError(
      `Failed to build Docker runner image: ${(build.stderr || build.stdout).slice(-400)}`,
      'Check docker daemon access and network; the image is built from debian:bookworm-slim + g++.',
    );
  }
}

function dockerRunArgs(workDir: string, script: string): string[] {
  // Runs as the invoking uid so the mounted volume is writable; isolation comes
  // from the container (no network, read-only root, dropped caps), not the uid.
  const uid = typeof process.getuid === 'function' ? process.getuid() : 1000;
  const gid = typeof process.getgid === 'function' ? process.getgid() : 1000;
  return [
    'docker', 'run', '--rm',
    '--network', 'none',
    '--memory', '512m',
    '--cpus', '1',
    '--pids-limit', '64',
    '--read-only',
    '--cap-drop', 'ALL',
    '--security-opt', 'no-new-privileges',
    '--user', `${uid}:${gid}`,
    '-v', `${workDir}:/work`,
    '-w', '/work',
    '--tmpfs', '/tmp:rw,size=64m',
    RUNNER_IMAGE,
    '/bin/sh', '-c', script,
  ];
}

// ---------------------------------------------------------------------------
// Session
// ---------------------------------------------------------------------------

const MEM_MARKER = 'DAPMEM:';
const TIME_MARKER = 'DAPTIME:';

export function hasGnuTime(): boolean {
  try {
    fs.accessSync('/usr/bin/time', fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function parseTimeMarkers(stderr: string): { stderr: string; memKb: number | null; runtimeMs: number | null } {
  let memKb: number | null = null;
  let runtimeMs: number | null = null;
  const cleaned = stderr
    .split('\n')
    .filter((line) => {
      const mi = line.indexOf(MEM_MARKER);
      if (mi >= 0) {
        const m = line.slice(mi + MEM_MARKER.length).match(/^\s*(\d+)/);
        if (m) memKb = parseInt(m[1], 10);
        const ti = line.indexOf(TIME_MARKER);
        if (ti >= 0) {
          const t = line.slice(ti + TIME_MARKER.length).match(/^\s*([\d.]+)/);
          if (t) runtimeMs = Math.round(parseFloat(t[1]) * 1000);
        }
        return false;
      }
      return true;
    })
    .join('\n');
  return { stderr: cleaned, memKb, runtimeMs };
}

export class SandboxSession {
  private constructor(readonly workDir: string, private readonly backend: BackendName) {}

  static async create(source: string): Promise<SandboxSession> {
    const backend = requireActive();
    const workDir = path.join(RUNS_DIR, randomUUID());
    fs.mkdirSync(path.join(workDir, 'tmp'), { recursive: true });
    fs.writeFileSync(path.join(workDir, 'main.cpp'), source, 'utf8');
    return new SandboxSession(workDir, backend);
  }

  async compile(): Promise<CompileOutcome> {
    const t0 = Date.now();
    let r;
    if (this.backend === 'bwrap') {
      r = await spawnCaptured(
        [
          ...bwrapBaseArgs(this.workDir),
          `ulimit -t ${COMPILE_CPU_SEC}; ulimit -f 204800; exec /usr/bin/g++ -std=c++17 -O2 -Wall -o /work/prog /work/main.cpp`,
        ],
        { env: MINIMAL_ENV, timeoutMs: COMPILER_TIMEOUT_MS },
      );
    } else if (this.backend === 'docker') {
      await ensureDockerImage();
      r = await spawnCaptured(
        dockerRunArgs(this.workDir, 'ulimit -f 204800; exec g++ -std=c++17 -O2 -Wall -o prog main.cpp'),
        { env: MINIMAL_ENV, timeoutMs: COMPILER_TIMEOUT_MS },
      );
    } else {
      r = await spawnCaptured(
        ['/bin/sh', '-c', `ulimit -t ${COMPILE_CPU_SEC}; ulimit -f 204800; exec g++ -std=c++17 -O2 -Wall -o prog main.cpp`],
        { cwd: this.workDir, env: { PATH: '/usr/bin:/bin', HOME: this.workDir }, timeoutMs: COMPILER_TIMEOUT_MS },
      );
    }
    const output = [r.stdout, r.stderr].filter(Boolean).join('\n').trim();
    return {
      ok: r.exitCode === 0 && !r.timedOut && !r.spawnError,
      output: r.timedOut ? `${output}\n[wall-clock compile timeout ${Date.now() - t0}ms]` : output,
    };
  }

  async run(input: string, limits: RunLimits): Promise<RunOutcome> {
    const wallMs = (limits.cpuSec + 8) * 1000;
    const timePrefix = hasGnuTime() ? `exec /usr/bin/time -f '${MEM_MARKER}%M ${TIME_MARKER}%e' ` : 'exec ';
    const core = `ulimit -t ${limits.cpuSec}; ulimit -v ${limits.memKb}; ulimit -f 16384; ${timePrefix}/work/prog`;
    let r;
    if (this.backend === 'bwrap') {
      r = await spawnCaptured([...bwrapBaseArgs(this.workDir), core], {
        env: MINIMAL_ENV,
        timeoutMs: wallMs,
        input,
      });
    } else if (this.backend === 'docker') {
      r = await spawnCaptured(
        dockerRunArgs(this.workDir, `ulimit -t ${limits.cpuSec}; ulimit -v ${limits.memKb}; ulimit -f 16384; ${timePrefix.replace('/work/prog', './prog')}`),
        { env: MINIMAL_ENV, timeoutMs: wallMs, input },
      );
    } else {
      r = await spawnCaptured(
        ['/bin/sh', '-c', core.replace('/work/prog', './prog')],
        { cwd: this.workDir, env: { PATH: '/usr/bin:/bin', HOME: this.workDir }, timeoutMs: wallMs, input },
      );
    }

    const parsed = parseTimeMarkers(r.stderr);
    let error: string | null = null;
    if (r.timedOut) error = `Wall-clock timeout (killed after ${wallMs}ms)`;
    else if (r.spawnError) error = r.spawnError;
    else if (r.exitCode === null) error = 'Process killed by signal (CPU/memory limit or crash)';
    else if (r.exitCode !== 0) {
      const firstLine = parsed.stderr.trim().split('\n')[0];
      error = firstLine
        ? `Exited with code ${r.exitCode}: ${firstLine.slice(0, 120)}`
        : `Exited with code ${r.exitCode} (no output)`;
    }

    return {
      stdout: r.stdout,
      stderr: parsed.stderr,
      exitCode: r.exitCode,
      timedOut: r.timedOut,
      runtimeMs: parsed.runtimeMs,
      memKb: parsed.memKb,
      truncated: r.truncated,
      error,
    };
  }

  async dispose(): Promise<void> {
    try {
      fs.rmSync(this.workDir, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
  }
}

/** Normalise program/expected output for comparison: strip trailing whitespace per line and trailing blank lines. */
export function normalizeOutput(s: string): string {
  return s
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.replace(/\s+$/, ''))
    .join('\n')
    .replace(/\n+$/, '');
}