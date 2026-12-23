// Every test file gets its own temporary Orbit folder, so tests never read or write the real ~/.orbit
// (caches, workbook, archive) and parallel test files cannot race on the same cache.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.ORBIT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-test-home-'));
