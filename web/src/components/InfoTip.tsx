import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

/**
 * The ⓘ affordance: hover or focus shows a quick card; click runs onOpen (full detail).
 * Card is portalled and flipped to stay on-screen.
 */
export function InfoTip({ children, onOpen, label = 'Details' }: { children: ReactNode; onOpen?: () => void; label?: string }) {
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const timer = useRef<number>(0);
  const [pos, setPos] = useState({ top: 0, left: 0 });

  const show = () => { window.clearTimeout(timer.current); timer.current = window.setTimeout(() => setOpen(true), 120); };
  const hide = () => { window.clearTimeout(timer.current); timer.current = window.setTimeout(() => setOpen(false), 140); };

  useLayoutEffect(() => {
    if (!open || !btn.current || !card.current) return;
    const b = btn.current.getBoundingClientRect();
    const c = card.current.getBoundingClientRect();
    let left = b.right + 10;
    if (left + c.width > window.innerWidth - 12) left = b.left - c.width - 10;
    let top = b.top - 8;
    if (top + c.height > window.innerHeight - 12) top = window.innerHeight - c.height - 12;
    setPos({ top: Math.max(12, top), left: Math.max(12, left) });
  }, [open]);

  return (
    <>
      <button
        ref={btn}
        className="info"
        aria-label={label}
        onMouseEnter={show}
        onMouseLeave={hide}
        onFocus={show}
        onBlur={hide}
        onClick={(e) => { e.stopPropagation(); setOpen(false); onOpen?.(); }}
      >
        i
      </button>
      {open &&
        createPortal(
          <div ref={card} className="tipcard" role="tooltip" style={pos} onMouseEnter={show} onMouseLeave={hide}>
            {children}
          </div>,
          document.body,
        )}
    </>
  );
}
