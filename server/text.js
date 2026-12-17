/** Turn a raw user prompt into something worth showing, or null for noise (slash noise, reminders). */
export function cleanPrompt(raw) {
  if (typeof raw !== 'string') return null;
  let t = raw.trim();
  if (!t) return null;
  // Claude Code wraps local commands/meta in tags
  if (/^<(command-|local-command|system-reminder|user-prompt-submit-hook|bash-)/.test(t)) {
    const name = t.match(/<command-name>([^<]+)<\/command-name>/);
    const args = t.match(/<command-args>([^<]*)<\/command-args>/);
    if (name) return `${name[1].trim()}${args && args[1].trim() ? ' ' + args[1].trim() : ''}`;
    return null;
  }
  if (t.startsWith('Caveat:')) return null;
  return t;
}

/** Extract plain text from a message.content (string or block array). */
export function contentText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('\n');
}

export function truncate(s, n) {
  if (typeof s !== 'string') return s;
  return s.length > n ? s.slice(0, n) + `… [${s.length - n} more chars]` : s;
}
