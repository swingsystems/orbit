import { Fragment } from 'react';

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Text with every term wrapped in <mark>. Plain React text, so nothing from the data is parsed as HTML. */
export function Highlight({ text, terms }: { text: string; terms: string[] }) {
  const t = terms.filter(Boolean);
  if (!t.length) return <>{text}</>;
  const re = new RegExp(`(${t.sort((a, b) => b.length - a.length).map(esc).join('|')})`, 'ig');
  return <>{text.split(re).map((part, i) => (i % 2 ? <mark key={i}>{part}</mark> : <Fragment key={i}>{part}</Fragment>))}</>;
}
