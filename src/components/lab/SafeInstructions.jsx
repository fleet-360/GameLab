import React from 'react';
const allowed = new Set(['H1', 'H2', 'H3', 'P', 'BR', 'STRONG', 'B', 'EM', 'I', 'U', 'OL', 'UL', 'LI', 'BLOCKQUOTE', 'SPAN']);
function sanitize(html) {
  const doc = new DOMParser().parseFromString(html || '', 'text/html');
  const walk = (node) => { for (const child of [...node.children]) { if (['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT'].includes(child.tagName)) { child.remove(); continue; } walk(child); if (!allowed.has(child.tagName)) { child.replaceWith(...child.childNodes); continue; } const list = child.getAttribute('data-list'); for (const attribute of [...child.attributes]) child.removeAttribute(attribute.name); if (child.tagName === 'LI' && list === 'bullet') child.style.listStyleType = 'disc'; } };
  walk(doc.body); return doc.body.innerHTML;
}
export default function SafeInstructions({ html }) { return <div className="instructions-content" dangerouslySetInnerHTML={{ __html: sanitize(html) }} />; }