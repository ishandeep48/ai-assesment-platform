import { describe, it, expect, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dap-insecure-'));
process.env.DAP_DATA_DIR = tmpDir;
process.env.SANDBOX_BACKEND = 'insecure';
process.env.ENABLE_INSECURE_SANDBOX = 'true';

const { initDb, closeDb } = await import('../../server/db.js');
const {
  probeBackends,
  getSandboxStatus,
  SandboxSession,
  normalizeOutput,
} = await import('../../server/sandbox/index.js');

initDb();
const status = await probeBackends();

describe('insecure tier (explicit opt-in)', () => {
  it('activates only when forced and enabled', () => {
    expect(status.active).toBe('insecure');
    expect(status.tier).toBe('weak');
    expect(getSandboxStatus().description).toMatch(/NOT SECURELY SANDBOXED/i);
  });

  it('compiles and runs C++ code', async () => {
    const session = await SandboxSession.create(
      '#include <iostream>\n#include <string>\nint main(){ std::string s; std::cin >> s; std::cout << "hi " << s << std::endl; return 0; }\n',
    );
    try {
      const compile = await session.compile();
      expect(compile.ok, compile.output).toBe(true);
      const run = await session.run('world\n', { cpuSec: 2, memKb: 524288 });
      expect(run.exitCode).toBe(0);
      expect(run.stdout.trim()).toBe('hi world');
      expect(run.runtimeMs).not.toBeNull();
      expect(run.memKb).not.toBeNull();
    } finally {
      await session.dispose();
    }
  });

  it('kills a CPU-bound infinite loop via rlimit/wall timeout', async () => {
    const session = await SandboxSession.create('int main(){ volatile long x=0; while(true){ x++; } }');
    try {
      const compile = await session.compile();
      expect(compile.ok).toBe(true);
      const run = await session.run('', { cpuSec: 1, memKb: 524288 });
      expect(run.timedOut || run.exitCode === null || (run.exitCode ?? 0) !== 0).toBe(true);
      expect(run.error).toBeTruthy();
    } finally {
      await session.dispose();
    }
  });

  it('reports compile errors honestly', async () => {
    const session = await SandboxSession.create('int main(){ syntax error here }');
    try {
      const compile = await session.compile();
      expect(compile.ok).toBe(false);
      expect(compile.output.length).toBeGreaterThan(0);
    } finally {
      await session.dispose();
    }
  });

  it('cleans up work directories', async () => {
    const session = await SandboxSession.create('int main(){ return 0; }');
    const dir = session.workDir;
    expect(fs.existsSync(dir)).toBe(true);
    await session.dispose();
    expect(fs.existsSync(dir)).toBe(false);
  });
});

describe('normalizeOutput', () => {
  it('strips trailing whitespace per line and trailing blank lines', () => {
    expect(normalizeOutput('a  \r\nb\n\n')).toBe('a\nb');
    expect(normalizeOutput('  x \n y \n ')).toBe('  x\n y'); // leading whitespace is preserved
    expect(normalizeOutput('')).toBe('');
  });
});

afterAll(() => {
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});