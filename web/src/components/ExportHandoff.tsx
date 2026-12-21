import { useEffect, useState } from 'react';
import { api, type Session } from '../api';
import { useOrbit } from '../ctx';
import { md } from '../md';
import { tildify } from '../util';

/** Preview a session as a handoff note, then copy, download or save it into the project. */
export function ExportHandoff({ s, onClose }: { s: Session; onClose: () => void }) {
  const o = useOrbit();
  const [doc, setDoc] = useState<{ markdown: string; fileName: string; folder: string | null } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [view, setView] = useState<'preview' | 'markdown'>('preview');
  const [busy, setBusy] = useState(false);
  const sum = o.data.headlines?.[s.key];

  useEffect(() => { api.sessionHandoff(s.key).then(setDoc).catch((e) => setErr(e.message)); }, [s.key, o.summaries?.count]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);

  const copy = async () => { if (doc) { await navigator.clipboard.writeText(doc.markdown); o.flash('Handoff note copied.'); } };
  const download = () => {
    if (!doc) return;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([doc.markdown], { type: 'text/markdown' }));
    a.download = doc.fileName;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  const save = async () => {
    setBusy(true);
    try {
      const r = await api.saveSessionHandoff(s.key);
      o.flash(`Saved ${tildify(r.path, o.home)}`);
      api.handoffs().then(o.setHandoffs).catch(() => {});
      onClose();
    } catch (e) { o.flash((e as Error).message); } finally { setBusy(false); }
  };

  return (
    <div className="modal-veil" onMouseDown={onClose}>
      <div className="modal wide" role="dialog" aria-label="Handoff note" onMouseDown={(e) => e.stopPropagation()}>
        <header className="modal-head">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5M9 13h6M9 17h4" /></svg>
          <h2>Handoff note</h2>
          <div className="seg small">
            <button className={view === 'preview' ? 'on' : ''} onClick={() => setView('preview')}>Preview</button>
            <button className={view === 'markdown' ? 'on' : ''} onClick={() => setView('markdown')}>Markdown</button>
          </div>
          <button className="iconbtn" onClick={onClose} aria-label="Close">✕</button>
        </header>
        {!sum && (
          <p className="small dim exp-tip">
            No AI summary yet, so the note has prompts, files and the last reply but no “Done / Decided / Still open”.{' '}
            <button className="link" onClick={() => o.summarize([s.key])}>Summarize this session</button> and it fills in.
          </p>
        )}
        <div className="exp-body">
          {err ? <p className="error">{err}</p>
            : !doc ? <div className="pane-empty"><div className="spinner" /></div>
            : view === 'preview' ? <div className="md" dangerouslySetInnerHTML={{ __html: md(doc.markdown) }} />
            : <pre className="exp-md">{doc.markdown}</pre>}
        </div>
        <footer className="modal-foot">
          {doc?.folder && <span className="small faint grow mono" title={doc.folder}>{tildify(doc.folder, o.home)}/{doc.fileName}</span>}
          <button onClick={copy} disabled={!doc}>Copy</button>
          <button onClick={download} disabled={!doc}>Download .md</button>
          <button className="primary" onClick={save} disabled={!doc?.folder || busy} title={doc?.folder ? 'Saves next to the project, never overwriting a file' : 'The session\'s folder no longer exists'}>
            {busy ? 'Saving…' : 'Save to project'}
          </button>
        </footer>
      </div>
    </div>
  );
}
