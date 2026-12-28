import { describe, it, expect } from 'vitest';
import { assertLlmUrlSafe } from '../../server/llm/providers.js';

// The SSRF guard must block cloud-metadata / link-local / reserved targets while
// keeping localhost, LAN and tailnet addresses usable — a local LLM is the
// primary deployment, so over-blocking would break the common case.
describe('assertLlmUrlSafe — SSRF guard', () => {
  it('allows loopback / localhost', async () => {
    await expect(assertLlmUrlSafe('http://127.0.0.1:8082/v1/chat/completions')).resolves.toBeUndefined();
    await expect(assertLlmUrlSafe('http://localhost:11434/v1/chat/completions')).resolves.toBeUndefined();
  });

  it('allows private / LAN / tailnet addresses', async () => {
    await expect(assertLlmUrlSafe('http://10.0.0.5:11434/v1')).resolves.toBeUndefined();
    await expect(assertLlmUrlSafe('http://192.168.1.50:8080/v1')).resolves.toBeUndefined();
    await expect(assertLlmUrlSafe('http://172.16.0.5:8080/v1')).resolves.toBeUndefined();
    await expect(assertLlmUrlSafe('http://100.64.0.10:8080/v1')).resolves.toBeUndefined(); // CGNAT / Tailscale
  });

  it('blocks cloud metadata + link-local', async () => {
    await expect(assertLlmUrlSafe('http://169.254.169.254/latest/meta-data/')).rejects.toThrow(/SSRF guard/);
    await expect(assertLlmUrlSafe('http://169.254.1.1/v1')).rejects.toThrow(/SSRF guard/);
  });

  it('blocks multicast, reserved and unspecified IPv4', async () => {
    await expect(assertLlmUrlSafe('http://224.0.0.1/v1')).rejects.toThrow(/SSRF guard/);
    await expect(assertLlmUrlSafe('http://240.0.0.1/v1')).rejects.toThrow(/SSRF guard/);
    await expect(assertLlmUrlSafe('http://0.0.0.0/v1')).rejects.toThrow(/SSRF guard/);
  });

  it('blocks non-HTTP(S) schemes', async () => {
    await expect(assertLlmUrlSafe('file:///etc/passwd')).rejects.toThrow(/scheme/);
    await expect(assertLlmUrlSafe('gopher://127.0.0.1:1234/x')).rejects.toThrow(/scheme/);
  });

  it('rejects malformed URLs', async () => {
    await expect(assertLlmUrlSafe('not a url')).rejects.toThrow(/Invalid LLM URL/);
  });
});