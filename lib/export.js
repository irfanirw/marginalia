// Markdown export — REQ-17. Matches the vault's [[Book Highlights]] convention:
//
//   > "quoted text"
//
//   *Added YYYY-MM-DD*
//
// Exports are regenerated from the sidecar each time (idempotent, no duplicate appends).

export const START = '<!-- marginalia:highlights -->';
export const END = '<!-- /marginalia:highlights -->';

// Calendar date in the reader's timezone (`tz` = Date#getTimezoneOffset() minutes from the
// phone), falling back to the server's local zone. The vault's dates are local, not UTC.
let tz = null;
const day = iso => {
  const t = iso ? Date.parse(iso) : Date.now();
  if (tz === null) {
    const d = new Date(t);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }
  return new Date(t - tz * 60000).toISOString().slice(0, 10);
};
export function setTimezoneOffset(minutes) { tz = Number.isFinite(minutes) ? minutes : null; }

export function highlightBlock(h) {
  const quote = h.anchor.exact.trim().split(/\r?\n/).filter(Boolean);
  quote[0] = '"' + quote[0];
  quote[quote.length - 1] += '"';
  const lines = [quote.map(l => '> ' + l).join('\n'), ''];
  if (h.note) lines.push(h.note.trim(), '');
  const tags = [h.category && '#' + h.category, h.color && h.color !== 'yellow' && `#hl/${h.color}`].filter(Boolean);
  lines.push(`*Added ${day(h.created)}*` + (tags.length ? ' · ' + tags.join(' ') : ''));
  return lines.join('\n');
}

// Order highlights by where they sit in the document, orphans last.
function ordered(highlights) {
  return [...highlights].sort((a, b) => (a.anchor.position ?? 1e12) - (b.anchor.position ?? 1e12));
}

export function exportMarkdown(docId, title, highlights) {
  const name = title || docId.replace(/^local:/, '').replace(/^.*\//, '').replace(/\.md$/i, '');
  const link = docId.startsWith('local:') ? name : `[[${docId.replace(/\.md$/i, '')}]]`;
  const parts = [
    '---', 'tags: [highlights]', `source: "${link}"`, `exported: ${day()}`, '---', '',
    `# Highlights — ${name}`, '',
    `*Exported from Marginalia · ${highlights.length} highlight${highlights.length === 1 ? '' : 's'} · source ${link}*`, '',
  ];
  let section = null;
  for (const h of ordered(highlights)) {
    if (h.section && h.section !== section) { section = h.section; parts.push(`## ${section}`, ''); }
    parts.push(highlightBlock(h), '');
  }
  return parts.join('\n');
}

// "Append to note" mode: own a fenced section at the end of the note and replace it on every export.
export function mergeExportIntoNote(note, highlights) {
  const section = [START, '## Highlights', '', ...ordered(highlights).map(h => highlightBlock(h) + '\n'), END].join('\n');
  const s = note.indexOf(START), e = note.indexOf(END);
  if (s !== -1 && e > s) return note.slice(0, s) + section + note.slice(e + END.length);
  return note.replace(/\s*$/, '') + '\n\n' + section + '\n';
}
