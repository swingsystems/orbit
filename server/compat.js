/**
 * Orbit reads Claude Code's on-disk files, which are not a public API and can change in any release.
 * This module records which Claude Code versions Orbit has been tested against and flags drift,
 * so users see "may be incomplete" instead of silently wrong data.
 */
export const TESTED_UP_TO = '2.1'; // bump after verifying fixtures against a newer Claude Code

const mm = (v) => {
  const m = String(v || '').match(/^(\d+)\.(\d+)/);
  return m ? [Number(m[1]), Number(m[2])] : null;
};

export function newer(a, b) {
  const x = mm(a), y = mm(b);
  if (!x || !y) return false;
  return x[0] > y[0] || (x[0] === y[0] && x[1] > y[1]);
}

/** Inspect an index build and return compatibility notes. */
export function checkCompat({ sessions, transcriptFiles, parsedTranscripts }) {
  const versions = sessions.map((s) => s.version || s.live?.version).filter(Boolean);
  const newest = versions.sort((a, b) => (newer(a, b) ? -1 : newer(b, a) ? 1 : 0))[0] || null;
  const notes = [];
  if (newest && newer(newest, TESTED_UP_TO)) {
    notes.push(`You are running Claude Code ${newest}; Orbit was tested up to ${TESTED_UP_TO}.x. Some details may be missing until Orbit is updated.`);
  }
  if (transcriptFiles > 0 && parsedTranscripts === 0) {
    notes.push('Orbit found transcript files but could not read any conversations from them. Claude Code may have changed its file format.');
  }
  return { testedUpTo: TESTED_UP_TO, newest, ok: notes.length === 0, notes };
}
