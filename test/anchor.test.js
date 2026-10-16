import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describe, resolve, approxSearch, similarity } from '../public/js/anchor.js';

const DOC = `Friction and Environment Design
In spatial design as in cognitive habits, friction is never neutral.
The tactile substrate must recede. The tool you use to inspect your own memory must leave zero residue. Every visual ornament subtracts from reflective flow.
Longevity is the quiet virtue of self-governed archives. Portable plain-text ensures your ideas outlive the software used to record them.`;

const QUOTE = 'The tool you use to inspect your own memory must leave zero residue.';

function anchorFor(text, quote, blocks) {
  const s = text.indexOf(quote);
  return describe(text, s, s + quote.length, blocks);
}

test('describe captures exact, prefix, suffix, position', () => {
  const a = anchorFor(DOC, QUOTE);
  assert.equal(a.exact, QUOTE);
  assert.equal(a.prefix.length, 32);
  assert.ok(a.suffix.startsWith(' Every visual'));
  assert.equal(a.position, DOC.indexOf(QUOTE));
});

test('unchanged text resolves exactly', () => {
  const a = anchorFor(DOC, QUOTE);
  const r = resolve(DOC, a);
  assert.equal(r.status, 'exact');
  assert.equal(DOC.slice(r.start, r.end), QUOTE);
});

test('AC-3: text inserted above the highlight still resolves', () => {
  const a = anchorFor(DOC, QUOTE);
  const edited = '# New heading\n\nA whole new paragraph was added up here, shifting every offset.\n\n' + DOC;
  const r = resolve(edited, a);
  assert.equal(r.status, 'exact');
  assert.equal(edited.slice(r.start, r.end), QUOTE);
});

test('duplicate quotes are disambiguated by prefix/suffix context', () => {
  const text = 'alpha says: remember this. Then beta says: remember this. Finally gamma.';
  const second = text.lastIndexOf('remember this.');
  const a = describe(text, second, second + 'remember this.'.length);
  const shifted = 'PREAMBLE PREAMBLE PREAMBLE PREAMBLE PREAMBLE ' + text;
  const r = resolve(shifted, a);
  assert.equal(r.start, shifted.lastIndexOf('remember this.'));
});

test('edited quote (typo fix + word change) resolves fuzzily', () => {
  const a = anchorFor(DOC, QUOTE);
  const edited = DOC.replace(QUOTE, 'The tool you use to inspect your own memories should leave zero residue.');
  const r = resolve(edited, a);
  assert.equal(r.status, 'fuzzy');
  assert.match(edited.slice(r.start, r.end), /^The tool you use.*residue\.?$/);
});

test('long quote edited in the middle resolves via head/tail pairing', () => {
  const long = 'Storing character offsets is fragile because any edit to the note shifts every number after it. ' +
    'Anchoring to the quoted text itself, together with a little surrounding context, survives insertions above, ' +
    'reflowed paragraphs, and small wording changes. When the quote itself is rewritten we fall back to fuzzy matching, ' +
    'then to the enclosing block, and only then flag the highlight as orphaned so nothing is silently lost.';
  const text = 'Intro paragraph here.\n' + long + '\nOutro paragraph.';
  const a = anchorFor(text, long);
  const edited = text.replace('reflowed paragraphs, and small', 'reformatted paragraphs and minor');
  const r = resolve(edited, a);
  assert.equal(r.status, 'fuzzy');
  assert.equal(r.start, edited.indexOf('Storing'));
  assert.equal(r.end, edited.indexOf('\nOutro'));
});

test('rewritten passage falls back to its block', () => {
  const blocks = [
    { id: 'root#1', start: 0, end: 32 },
    { id: 'h2:Friction#1', start: 32, end: DOC.length },
  ];
  const a = anchorFor(DOC, QUOTE, blocks);
  assert.equal(a.blockId, 'h2:Friction#1');
  const edited = DOC.replace(QUOTE, 'Completely different sentence now lives here, nothing alike.');
  const newBlocks = [{ id: 'root#1', start: 0, end: 32 }, { id: 'h2:Friction#1', start: 32, end: edited.length }];
  const r = resolve(edited, a, newBlocks);
  assert.equal(r.status, 'block');
  assert.equal(r.start, 32);
});

test('deleted passage with no block is flagged orphaned, not dropped', () => {
  const a = anchorFor(DOC, QUOTE);
  const r = resolve('Something else entirely.', a);
  assert.equal(r.status, 'orphan');
});

test('approxSearch finds span with errors and its start', () => {
  const [hit] = approxSearch('xxxx hello wrld yyyy', 'hello world');
  assert.equal(hit.start, 5);
  assert.equal(hit.end, 15);
  assert.equal(hit.errors, 1);
});

test('similarity is 1 for equal and lower for different', () => {
  assert.equal(similarity('abc', 'abc'), 1);
  assert.ok(similarity('abcd', 'abxd') < 1);
});
