import { test } from 'node:test';
import assert from 'node:assert/strict';
import { exportMarkdown, mergeExportIntoNote, highlightBlock, setTimezoneOffset, START, END } from '../lib/export.js';

const h = (exact, extra = {}) => ({
  id: 'h_' + exact.length, anchor: { exact, position: exact.length }, color: 'yellow',
  created: '2026-10-14T09:12:00Z', ...extra,
});

setTimezoneOffset(0);

test('highlight block follows the Book Highlights convention', () => {
  assert.equal(highlightBlock(h('Portable plain-text wins.')), '> "Portable plain-text wins."\n\n*Added 2026-10-14*');
});

test('note, category and non-default colour are included', () => {
  const out = highlightBlock(h('Quote.', { note: 'Why it matters', category: 'concept', color: 'green' }));
  assert.equal(out, '> "Quote."\n\nWhy it matters\n\n*Added 2026-10-14* · #concept #hl/green');
});

test('multi-line quotes stay inside one blockquote', () => {
  assert.equal(highlightBlock(h('line one\nline two')).split('\n\n')[0], '> "line one\n> line two"');
});

test('export file links back to the source note', () => {
  const md = exportMarkdown('04 Resources/Book Habits.md', null, [h('A.')]);
  assert.match(md, /source: "\[\[04 Resources\/Book Habits\]\]"/);
  assert.match(md, /# Highlights — Book Habits/);
});

test('append mode is idempotent — re-export replaces its own section', () => {
  const note = '# Note\n\nBody.\n';
  const once = mergeExportIntoNote(note, [h('A.')]);
  const twice = mergeExportIntoNote(once, [h('A.'), h('Bee.')]);
  assert.equal(twice.split(START).length, 2);
  assert.equal(twice.split(END).length, 2);
  assert.match(twice, /"Bee\."/);
  assert.ok(twice.startsWith('# Note\n\nBody.\n\n' + START));
});

test('dates follow the reader timezone offset', () => {
  const late = h('Late.', { created: '2026-10-14T20:00:00Z' });
  setTimezoneOffset(-480); // UTC+8
  assert.match(highlightBlock(late), /\*Added 2026-10-15\*/);
  setTimezoneOffset(300);  // UTC-5
  assert.match(highlightBlock(late), /\*Added 2026-10-14\*/);
  setTimezoneOffset(null);
});
