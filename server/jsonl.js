import fs from 'node:fs';
import readline from 'node:readline';

// Records we never need for listing; they are huge (full API payloads).
const SKIP = /^\{"type":"(api-request|api-request-blob|api-request-shape|file-history-snapshot|file-history-delta)"/;

/**
 * Stream a JSONL file, calling fn(record) per complete, parseable line.
 * Partial trailing lines (file being written) and malformed lines are skipped, never thrown.
 */
export async function eachLine(file, fn, { skipHeavy = true } = {}) {
  let stream;
  try {
    stream = fs.createReadStream(file, { encoding: 'utf8' });
  } catch {
    return;
  }
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
  try {
    for await (const line of rl) {
      if (!line || line[0] !== '{') continue;
      if (skipHeavy && SKIP.test(line)) continue;
      let rec;
      try { rec = JSON.parse(line); } catch { continue; }
      if (fn(rec) === false) break;
    }
  } catch {
    // file vanished mid-read (cleanup) — treat as end
  } finally {
    rl.close();
    stream.destroy();
  }
}

export function statSafe(file) {
  try { return fs.statSync(file); } catch { return null; }
}
