import { useLayoutEffect, useRef, useState, type CSSProperties, type ElementType } from 'react';
import { createPortal } from 'react-dom';

/**
 * One-line text that ends in "…" when it doesn't fit. Only when it is actually cut,
 * hovering (or focusing) shows the full text in a floating card.
 */
export function Clip({ text, as: Tag = 'span', className = '', lines = 1, style }: {
  text: string; as?: ElementType; className?: string; lines?: number; style?: CSSProperties;
}) {
  const ref = useRef<HTMLElement>(null);
  const [cut, setCut] = useState(false);
  const [tip, setTip] = useState<{ top: number; left: number; width: number } | null>(null);
  const timer = useRef(0);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const check = () => setCut(lines > 1 ? el.scrollHeight > el.clientHeight + 1 : el.scrollWidth > el.clientWidth + 1);
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => ro.disconnect();
  }, [text, lines]);

  const show = () => {
    if (!cut || !ref.current) return;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      const r = ref.current!.getBoundingClientRect();
      const width = Math.min(520, Math.max(260, r.width));
      const left = Math.min(window.innerWidth - width - 12, Math.max(12, r.left - 10));
      const top = r.bottom + 6 + 160 > window.innerHeight ? Math.max(12, r.top - 6 - 160) : r.bottom + 6;
      setTip({ top, left, width });
    }, 260);
  };
  const hide = () => { window.clearTimeout(timer.current); setTip(null); };

  const clampStyle: CSSProperties = lines > 1
    ? { display: '-webkit-box', WebkitLineClamp: lines, WebkitBoxOrient: 'vertical', overflow: 'hidden', ...style }
    : { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', display: 'block', minWidth: 0, ...style };

  return (
    <>
      <Tag ref={ref} className={`clip ${className}`} style={clampStyle} onMouseEnter={show} onMouseLeave={hide}>
        {text}
      </Tag>
      {tip && createPortal(<div className="cliptip" style={{ top: tip.top, left: tip.left, width: tip.width }}>{text}</div>, document.body)}
    </>
  );
}
