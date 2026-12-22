import fs from 'node:fs';
import readline from 'node:readline';
import zlib from 'node:zlib';

// Records we never need for listing; they are huge (full API payloads).
const SKIP = /^\{"type":"(api-request|api-request-blob|api-request-shape|file-history-snapshot|file-history-delta)"/;

/**
 * Stream a JSONL file, calling fn(record) per complete, parseable line.
 * `only`: a regex a raw line must match before it is parsed (fast path for one record type).
 * Partial trailing lines (file being written) and malformed lines are skipped, never thrown.
 */
export async function eachLine(file, fn, { skipHeavy = true, only = null } = {}) {
  let stream;
  try {
    stream = fs.createReadStream(file);
  } catch {
    return;
  }
  // Archived transcripts are Brotli (.br) or gzip (.gz); a corrupt one ends the read like a vanished file.
  let input = stream;
  // Codex compresses its rollouts with zstd (.zst); Node 22.15+ reads that natively.
  const unzip = file.endsWith('.br') ? zlib.createBrotliDecompress() : file.endsWith('.gz') ? zlib.createGunzip()
    : file.endsWith('.zst') && zlib.createZstdDecompress ? zlib.createZstdDecompress() : null;
  if (file.endsWith('.zst') && !unzip) { stream.destroy(); return; }
  if (unzip) { input = stream.pipe(unzip); input.on('error', () => input.destroy()); }
  input.setEncoding('utf8');
  const rl = readline.createInterface({ input, crlfDelay: Infinity });
  try {
    for await (const line of rl) {
      if (!line || line[0] !== '{') continue;
      if (only ? !only.test(line) : skipHeavy && SKIP.test(line)) continue;
      let rec;
      try { rec = JSON.parse(line); } catch { continue; }
      if (fn(rec) === false) break;
    }
  } catch {
    // file vanished mid-read (cleanup) — treat as end
  } finally {
    rl.close();
    stream.destroy();
    if (input !== stream) input.destroy();
  }
}

export function statSafe(file) {
  try { return fs.statSync(file); } catch { return null; }
}
