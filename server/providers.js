/*
 * Providers: where a session comes from, and what Orbit can honestly do with it.
 *
 * Orbit 2.0 is Claude Code-first with a provider-independent foundation. Every session carries a
 * `provider` and a `capabilities` object, and the UI decides which actions to offer from the
 * capabilities alone, never from provider names. That keeps "no unsupported replies, approvals or
 * resumes" enforceable in one place as more providers (Codex, ChatGPT imports) are added.
 */

/** @typedef {'claude-code' | 'claude-desktop' | 'remote' | 'codex' | 'chatgpt'} ProviderId */

/**
 * @typedef {object} Capabilities
 * @property {boolean} resume   Orbit can resume it in a terminal now (has a transcript, folder exists, not running elsewhere).
 * @property {'orbit-terminal' | 'none'} reply  Replies are possible only when the session runs in a terminal Orbit started.
 * @property {boolean} live     Orbit can tell whether it is working or waiting.
 * @property {boolean} conversation  The full conversation is readable.
 * @property {boolean} versions Earlier versions of edited files may be available (Claude Code file history).
 * @property {'tokens' | 'none'} usage  What usage information exists.
 * @property {'auto' | 'on-request'} summarize  'auto': included in summary runs. 'on-request': only when you ask for that session
 *   (other tools' conversations are not sent to Claude unless you click Summarize on one).
 * @property {boolean} projectFolder It belongs to a project folder.
 */

export const PROVIDERS = {
  'claude-code': { id: 'claude-code', label: 'Claude Code' },
  'claude-desktop': { id: 'claude-desktop', label: 'Claude desktop app' },
  remote: { id: 'remote', label: 'Another computer' },
  codex: { id: 'codex', label: 'Codex', note: 'Read from Codex\'s own session files. Orbit cannot resume, answer or watch Codex sessions.' },
  chatgpt: { id: 'chatgpt', label: 'ChatGPT', note: 'Imported from a ChatGPT data export. Read-only: nothing is sent back to ChatGPT.' },
};

/** @returns {ProviderId} */
export function providerOf(s) {
  if (s.machine) return 'remote';
  if (s.origin === 'codex') return 'codex';
  if (s.origin === 'chatgpt') return 'chatgpt';
  if (s.origin === 'desktop') return 'claude-desktop';
  return 'claude-code';
}

/** @returns {Capabilities} */
export function capabilitiesOf(s) {
  const p = providerOf(s);
  const hasTranscript = !!s.transcript;
  // Other tools: reading only. Every action below stays off, so the UI never offers it.
  if (p === 'codex' || p === 'chatgpt') {
    return { resume: false, reply: 'none', live: false, conversation: hasTranscript, versions: false,
      usage: p === 'codex' && s.tokens ? 'tokens' : 'none', summarize: 'on-request', projectFolder: p === 'codex' };
  }
  return {
    // Never offer to resume something still running: two processes on one session corrupt it.
    resume: !!s.resumable && !s.live,
    reply: p === 'claude-code' ? 'orbit-terminal' : 'none',
    live: p !== 'claude-desktop',
    conversation: hasTranscript || p === 'remote',
    versions: p === 'claude-code' && hasTranscript,
    usage: s.tokens ? 'tokens' : 'none',
    summarize: 'auto',
    projectFolder: true,
  };
}

/** Add provider and capabilities to a session without changing anything it already has. */
export function withProvider(s) {
  return { ...s, provider: providerOf(s), capabilities: capabilitiesOf(s) };
}
