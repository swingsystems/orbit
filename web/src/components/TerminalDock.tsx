import { useEffect, useRef } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import type { TermInfo } from '../api';

const THEME = {
  background: '#07090d', foreground: '#e3e6ee', cursor: '#ffb547', cursorAccent: '#07090d',
  selectionBackground: '#2b3550', black: '#12151c', brightBlack: '#5d6579',
  red: '#ff7a73', green: '#7be0a8', yellow: '#ffb547', blue: '#6ea8ff', magenta: '#a48bff', cyan: '#3dd6c0', white: '#e3e6ee',
};

/** One live terminal bound to a server PTY over WebSocket. Stays mounted while hidden so scrollback and process survive tab switches. */
export function TermView({ term, active }: { term: TermInfo; active: boolean }) {
  const el = useRef<HTMLDivElement>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const xtRef = useRef<Terminal | null>(null);

  useEffect(() => {
    const xt = new Terminal({
      fontFamily: '"JetBrains Mono", ui-monospace, Menlo, monospace', fontSize: 13, lineHeight: 1.25,
      theme: THEME, cursorBlink: true, scrollback: 10000,
    });
    const fit = new FitAddon();
    xt.loadAddon(fit);
    xt.open(el.current!);
    xtRef.current = xt;
    fitRef.current = fit;
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${location.host}/ws/term/${term.id}`);
    const sendSize = () => ws.readyState === 1 && ws.send(JSON.stringify({ type: 'resize', cols: xt.cols, rows: xt.rows }));
    ws.onopen = () => { try { fit.fit(); } catch {} sendSize(); };
    ws.onmessage = (e) => {
      if (typeof e.data !== 'string' || e.data.startsWith('{"type":"exit"')) return;
      xt.write(e.data);
    };
    ws.onclose = () => xt.write('\r\n\x1b[38;5;244m── disconnected ──\x1b[0m\r\n');
    const d = xt.onData((data) => ws.readyState === 1 && ws.send(JSON.stringify({ type: 'input', data })));
    const r = xt.onResize(sendSize);
    const ro = new ResizeObserver(() => { if (el.current?.offsetParent) try { fit.fit(); } catch {} });
    ro.observe(el.current!);
    return () => { ro.disconnect(); d.dispose(); r.dispose(); ws.close(); xt.dispose(); };
  }, [term.id]);

  useEffect(() => {
    if (active) requestAnimationFrame(() => { try { fitRef.current?.fit(); } catch {} xtRef.current?.focus(); });
  }, [active]);

  return <div ref={el} className="termview" style={{ visibility: active ? 'visible' : 'hidden', zIndex: active ? 1 : 0 }} />;
}
