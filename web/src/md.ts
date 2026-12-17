import { marked } from 'marked';
import DOMPurify from 'dompurify';

DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  if (node.tagName === 'A') { node.setAttribute('target', '_blank'); node.setAttribute('rel', 'noopener noreferrer'); }
});

/** Markdown → sanitized HTML. Files and transcripts are untrusted: no images, styles, iframes or forms. */
export const md = (s: string) =>
  DOMPurify.sanitize(marked.parse(s, { async: false, gfm: true, breaks: true }) as string, { FORBID_TAGS: ['style', 'img', 'iframe', 'form', 'svg', 'math'] });
