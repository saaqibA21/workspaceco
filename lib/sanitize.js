// Allowlist HTML sanitizer for shared documents. Anything not listed is dropped:
// unknown tags are unwrapped (their text kept), except dangerous ones which are removed whole.
const { parseDocument } = require('htmlparser2');

const ALLOWED_TAGS = new Set([
  'p', 'h1', 'h2', 'h3', 'h4', 'strong', 'b', 'em', 'i', 'u', 's', 'strike', 'sub', 'sup', 'ul', 'ol', 'li',
  'blockquote', 'a', 'img', 'br', 'hr', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'span', 'div', 'code', 'pre', 'mark',
]);
const DROP_WITH_CONTENT = new Set(['script', 'style', 'iframe', 'object', 'embed', 'noscript', 'template', 'svg', 'math', 'form', 'textarea', 'select', 'button', 'head', 'title', 'link', 'meta']);
const VOID_TAGS = new Set(['br', 'hr', 'img']);
const ATTRS = {
  a: ['href', 'title'],
  img: ['src', 'alt', 'width', 'height'],
  td: ['colspan', 'rowspan'],
  th: ['colspan', 'rowspan'],
  '*': ['style', 'data-agent'],
};
const COLOR = /^(#[0-9a-f]{3,6}|rgb\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*\))$/i;
const STYLES = {
  'text-align': /^(left|right|center|justify)$/i,
  color: COLOR,
  'background-color': COLOR,
  'font-size': /^\d{1,2}(px|pt|em|rem)$/i,
};

function escapeText(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
function escapeAttr(s) {
  return escapeText(s).replace(/"/g, '&quot;');
}

function cleanStyle(value) {
  const kept = [];
  for (const decl of String(value || '').split(';')) {
    const idx = decl.indexOf(':');
    if (idx === -1) continue;
    const prop = decl.slice(0, idx).trim().toLowerCase();
    const val = decl.slice(idx + 1).trim();
    if (STYLES[prop] && STYLES[prop].test(val)) kept.push(`${prop}: ${val}`);
  }
  return kept.join('; ');
}

function safeUrl(url, { allowData = false } = {}) {
  // Strip control chars/whitespace that browsers ignore inside schemes ("java\nscript:")
  const u = String(url || '').replace(/[\u0000- \u007f]/g, '');
  if (/^https?:\/\//i.test(u) || /^mailto:/i.test(u)) return u;
  if (u.startsWith('/') && !u.startsWith('//')) return u;
  if (allowData && /^data:image\/(png|jpe?g|gif|webp);base64,[a-z0-9+/=]+$/i.test(u)) return u;
  return '';
}

function serialize(nodes) {
  let out = '';
  for (const node of nodes || []) {
    if (node.type === 'text') {
      out += escapeText(node.data);
      continue;
    }
    if (node.type !== 'tag' && node.type !== 'script' && node.type !== 'style') continue;
    const name = String(node.name || '').toLowerCase();
    if (DROP_WITH_CONTENT.has(name) || node.type !== 'tag') continue;
    if (!ALLOWED_TAGS.has(name)) {
      out += serialize(node.children);
      continue;
    }
    const allowed = [...(ATTRS[name] || []), ...ATTRS['*']];
    let attrs = '';
    for (const [rawKey, rawVal] of Object.entries(node.attribs || {})) {
      const key = rawKey.toLowerCase();
      if (!allowed.includes(key)) continue;
      let val = rawVal;
      if (key === 'style') val = cleanStyle(val);
      else if (key === 'href') val = safeUrl(val);
      else if (key === 'src') val = safeUrl(val, { allowData: true });
      else if (key === 'width' || key === 'height' || key === 'colspan' || key === 'rowspan') val = /^\d{1,4}$/.test(val) ? val : '';
      else val = String(val).slice(0, 300);
      if (val === '') continue;
      attrs += ` ${key}="${escapeAttr(val)}"`;
    }
    if (name === 'a') attrs += ' target="_blank" rel="noopener noreferrer"';
    if (name === 'img' && !/ src="/.test(attrs)) continue;
    out += VOID_TAGS.has(name) ? `<${name}${attrs}>` : `<${name}${attrs}>${serialize(node.children)}</${name}>`;
  }
  return out;
}

function sanitizeDocHtml(html, maxLength = 600 * 1024) {
  const dom = parseDocument(String(html || '').slice(0, maxLength), { decodeEntities: true, lowerCaseTags: true, lowerCaseAttributeNames: true });
  return serialize(dom.children);
}

function stripTags(html) {
  return sanitizeDocHtml(html).replace(/<[^>]*>/g, '');
}

module.exports = { sanitizeDocHtml, stripTags };
