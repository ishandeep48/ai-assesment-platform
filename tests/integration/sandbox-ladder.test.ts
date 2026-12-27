import { describe, it, expect, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dap-ladder-'));
process.env.DAP_DATA_DIR = tmpDir;
process.env.SANDBOX_BACKEND = 'insecure';
// ENABLE_INSECURE_SANDBOX deliberately NOT set

const { initDb, closeDb } = await import('../../server/db.js');
const { probeBackends, SandboxSession, SandboxUnavailableError } = await import(
  '../../server/sandbox/index.js'
);

initDb();
const status = await probeBackends();

describe('sandbox ladder gating', () => {
  it('refuses the insecure tier without explicit opt-in', () => {
    expect(status.active).toBeNull();
    expect(status.lastError).toMatch(/insecure/i);
  });

  it('code execution endpoints fail with instructions when no backend is available', async () => {
    await expect(SandboxSession.create('int main(){}')).rejects.toThrow(SandboxUnavailableError);
    try {
      await SandboxSession.create('int main(){}');
      throw new Error('should have thrown');
    } catch (e) {
      expect(e).toBeInstanceOf(SandboxUnavailableError);
      expect((e as { instructions?: string }).instructions).toMatch(/ENABLE_INSECURE_SANDBOX|docker|bubblewrap/i);
    }
  });

  it('forced docker falls through when the daemon is unreachable', async () => {
    process.env.SANDBOX_BACKEND = 'docker';
    const s = await probeBackends();
    if (s.docker.available) {
      // On a machine with a working daemon the ladder must pick it.
      expect(s.active).toBe('docker');
    } else {
      expect(s.active).toBeNull();
      expect(s.lastError).toMatch(/docker/i);
    }
    // restore for cleanliness
    process.env.SANDBOX_BACKEND = 'insecure';
    await probeBackends();
  });
});

afterAll(() => {
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});