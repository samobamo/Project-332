/** Converts JSON text into escaped HTML with token spans (hl-key, hl-string, hl-number, hl-literal, hl-punct). */
function highlightJson(text) {
  const token = /("(?:\\.|[^"\\\n])*"?)(\s*:)?|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|\b(?:true|false|null)\b|[{}[\],:]/g;
  const escapeHtml = (value) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const span = (className, value) => `<span class="${className}">${escapeHtml(value)}</span>`;

  let html = '';
  let last = 0;
  let match;
  while ((match = token.exec(text)) !== null) {
    html += escapeHtml(text.slice(last, match.index));
    const [full, string, colon] = match;
    if (string !== undefined) {
      html += span(colon ? 'hl-key' : 'hl-string', string);
      if (colon) html += span('hl-punct', colon);
    } else if (/^[{}[\],:]$/.test(full)) {
      html += span('hl-punct', full);
    } else if (/^(?:true|false|null)$/.test(full)) {
      html += span('hl-literal', full);
    } else {
      html += span('hl-number', full);
    }
    last = match.index + full.length;
  }
  return html + escapeHtml(text.slice(last));
}

if (typeof module !== 'undefined') module.exports = { highlightJson };
