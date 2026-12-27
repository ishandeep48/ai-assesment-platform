import fs from 'node:fs';
import path from 'node:path';

/**
 * Screenshots dir for the rendered-verification audit. DB cleanup for the e2e
 * server happens in the webServer command (playwright.config.ts) — it must run
 * BEFORE the server process starts, which globalSetup cannot guarantee.
 */
export default function globalSetup() {
  fs.mkdirSync(path.join(process.cwd(), 'tests', 'e2e', 'screenshots'), { recursive: true });
}