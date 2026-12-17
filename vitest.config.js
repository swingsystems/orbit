import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { defineConfig } from 'vitest/config';

// Tests must never touch the real ~/.orbit (link + server.json of a running instance).
export default defineConfig({
  test: { env: { ORBIT_HOME: fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-home-')) } },
});
