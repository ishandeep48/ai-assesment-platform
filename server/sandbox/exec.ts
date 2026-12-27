import { spawn } from 'node:child_process';

export interface SpawnResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  timedOut: boolean;
  truncated: boolean;
  spawnError: string | null;
}

export interface SpawnOpts {
  cwd?: string;
  /** Explicitly scrubbed environment. If omitted, a minimal PATH-only env is used. */
  env?: Record<string, string>;
  timeoutMs: number;
  /** Max bytes kept per stream; overflow is dropped (stream still drained) and flagged. */
  maxOutputBytes?: number;
  input?: string;
}

const DEFAULT_MAX_OUTPUT = 64 * 1024;

/**
 * Spawn a process, capture stdout/stderr with a hard byte cap, enforce a
 * wall-clock timeout with SIGKILL, and never let a blocked pipe hang us:
 * streams keep being drained even after truncation.
 */
export function spawnCaptured(argv: string[], opts: SpawnOpts): Promise<SpawnResult> {
  return new Promise((resolve) => {
    if (argv.length === 0) {
      resolve({ stdout: '', stderr: '', exitCode: null, timedOut: false, truncated: false, spawnError: 'empty argv' });
      return;
    }
    const maxOut = opts.maxOutputBytes ?? DEFAULT_MAX_OUTPUT;
    let truncated = false;
    let timedOut = false;
    let spawnError: string | null = null;
    let settled = false;

    /** Byte-capped collector: keeps draining even after the cap so the child never blocks. */
    const makeCollector = (onTruncated: () => void) => {
      let buf = new Uint8Array(0);
      return {
        push(chunk: Uint8Array) {
          if (buf.length + chunk.length > maxOut) {
            onTruncated();
            if (buf.length < maxOut) {
              const keep = chunk.subarray(0, maxOut - buf.length);
              const next = new Uint8Array(buf.length + keep.length);
              next.set(buf, 0);
              next.set(keep, buf.length);
              buf = next;
            }
          } else {
            const next = new Uint8Array(buf.length + chunk.length);
            next.set(buf, 0);
            next.set(chunk, buf.length);
            buf = next;
          }
        },
        text: () => Buffer.from(buf).toString('utf8'),
      };
    };
    const out = makeCollector(() => (truncated = true));
    const errc = makeCollector(() => (truncated = true));

    let child;
    try {
      child = spawn(argv[0], argv.slice(1), {
        cwd: opts.cwd,
        env: opts.env ?? { PATH: '/usr/bin:/bin' },
        stdio: ['pipe', 'pipe', 'pipe'],
        detached: false,
      });
    } catch (e) {
      resolve({ stdout: '', stderr: '', exitCode: null, timedOut: false, truncated: false, spawnError: String(e) });
      return;
    }

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill('SIGKILL');
      } catch {
        /* already dead */
      }
    }, opts.timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => out.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => errc.push(chunk));

    child.on('error', (err) => {
      spawnError = String(err?.message ?? err);
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        stdout: out.text(),
        stderr: errc.text(),
        exitCode: code,
        timedOut,
        truncated,
        spawnError,
      });
    });

    if (opts.input != null) {
      child.stdin.on('error', () => {
        /* child exited before reading stdin; close handler resolves */
      });
      child.stdin.end(opts.input);
    } else {
      child.stdin.end();
    }
  });
}