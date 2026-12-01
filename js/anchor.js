// Robust text anchoring — W3C TextQuoteSelector + position hint + block fallback.
// Isomorphic ES module (browser + Node). PRD §7: resolve order is
//   exact prefix+exact+suffix → fuzzy match → block fallback → "orphan".
//
// `text`   — the document's plain text (the reader's rendered text, not raw markdown).
// `blocks` — optional [{ id, start, end }] ranges into `text`, e.g. id "h2:Design Decisions#3".

export const CONTEXT = 32;
export const FUZZY_THRESHOLD = 0.75; // min similarity of the matched span to `exact`
const LONG = 256;                    // above this, fuzzy-match head + tail separately

export function describe(text, start, end, blocks = []) {
  const block = blockAt(blocks, start);
  return {
    exact: text.slice(start, end),
    prefix: text.slice(Math.max(0, start - CONTEXT), start),
    suffix: text.slice(end, end + CONTEXT),
    position: start,
    blockId: block ? block.id : null,
  };
}

export function resolve(text, anchor, blocks = []) {
  const { exact } = anchor;
  if (!exact) return orphan();

  // 1. Exact quote; disambiguate multiple hits by context, then by position hint.
  const hits = [];
  for (let i = text.indexOf(exact); i !== -1; i = text.indexOf(exact, i + 1)) hits.push(i);
  if (hits.length) {
    let best = null;
    for (const s of hits) {
      const score = contextScore(text, anchor, s, s + exact.length) + proximity(text, anchor, s) * 0.1;
      if (!best || score > best.score) best = { start: s, end: s + exact.length, score };
    }
    return { start: best.start, end: best.end, status: 'exact', score: 1 };
  }

  // 2. Fuzzy — search near the hint first (cheap), then the whole text.
  const fuzzy = fuzzyFind(text, anchor);
  if (fuzzy) return fuzzy;

  // 3. Block fallback — highlight the block the quote used to live in.
  const block = anchor.blockId && blocks.find(b => b.id === anchor.blockId);
  if (block) return { start: block.start, end: block.end, status: 'block', score: 0 };

  // 4. Never drop silently.
  return orphan();
}

function orphan() { return { start: -1, end: -1, status: 'orphan', score: 0 }; }

export function blockAt(blocks, pos) {
  for (const b of blocks) if (pos >= b.start && pos < b.end) return b;
  return null;
}

// ---- fuzzy ----------------------------------------------------------------

function fuzzyFind(text, anchor) {
  const m = anchor.exact.length;
  const pad = 4000;
  const hint = Number.isFinite(anchor.position) ? anchor.position : null;
  const windows = [];
  if (hint !== null && text.length > m + 2 * pad) {
    windows.push([Math.max(0, hint - pad), Math.min(text.length, hint + m + pad)]);
  }
  windows.push([0, text.length]);

  for (const [from, to] of windows) {
    const slice = text.slice(from, to);
    const spans = m > LONG ? longCandidates(slice, anchor.exact) : approxSearch(slice, anchor.exact);
    let best = null;
    for (const sp of spans) {
      const start = sp.start + from, end = sp.end + from;
      const sim = similarity(anchor.exact, text.slice(start, end));
      if (sim < FUZZY_THRESHOLD) continue;
      const score = sim * 0.7 + contextScore(text, anchor, start, end) * 0.1 + proximity(text, anchor, start) * 0.1;
      if (!best || score > best.score) best = { start, end, status: 'fuzzy', score, similarity: sim };
    }
    if (best) return best;
  }
  return null;
}

// Sellers' approximate substring search with start tracking.
// Returns the best (lowest-error) span per run of acceptable end positions.
export function approxSearch(t, p, maxErrRatio = 1 - FUZZY_THRESHOLD) {
  const m = p.length, n = t.length;
  if (!m) return [];
  const k = Math.floor(m * maxErrRatio);
  let D = new Int32Array(m + 1), S = new Int32Array(m + 1);
  let D2 = new Int32Array(m + 1), S2 = new Int32Array(m + 1);
  for (let i = 0; i <= m; i++) { D[i] = i; S[i] = 0; }
  const out = [];
  let run = null;
  for (let j = 1; j <= n; j++) {
    const c = t.charCodeAt(j - 1);
    D2[0] = 0; S2[0] = j;
    for (let i = 1; i <= m; i++) {
      // substitution / match (diag), deletion from text (left), insertion (up)
      let best = D[i - 1] + (p.charCodeAt(i - 1) === c ? 0 : 1), s = S[i - 1];
      if (D[i] + 1 < best) { best = D[i] + 1; s = S[i]; }
      if (D2[i - 1] + 1 < best) { best = D2[i - 1] + 1; s = S2[i - 1]; }
      D2[i] = best; S2[i] = s;
    }
    [D, D2] = [D2, D]; [S, S2] = [S2, S];
    if (D[m] <= k) {
      if (!run || D[m] < run.errors) run = { start: S[m], end: j, errors: D[m] };
    } else if (run) { out.push(run); run = null; }
  }
  if (run) out.push(run);
  return out;
}

// Long quotes: locate head and tail independently, pair them by plausible length.
function longCandidates(t, p) {
  const H = 128, m = p.length;
  const heads = approxSearch(t, p.slice(0, H));
  const tails = approxSearch(t, p.slice(-H));
  const out = [];
  for (const h of heads) for (const tl of tails) {
    const len = tl.end - h.start;
    if (len >= m * 0.7 && len <= m * 1.3) out.push({ start: h.start, end: tl.end });
  }
  return out.slice(0, 20);
}

// ---- scoring --------------------------------------------------------------

function contextScore(text, anchor, start, end) {
  let s = 0, n = 0;
  if (anchor.prefix) { s += similarity(anchor.prefix, text.slice(Math.max(0, start - anchor.prefix.length), start)); n++; }
  if (anchor.suffix) { s += similarity(anchor.suffix, text.slice(end, end + anchor.suffix.length)); n++; }
  return n ? s / n : 0;
}

function proximity(text, anchor, start) {
  if (!Number.isFinite(anchor.position) || !text.length) return 0;
  return 1 - Math.min(1, Math.abs(start - anchor.position) / text.length);
}

// 1 − normalised Levenshtein distance.
export function similarity(a, b) {
  if (a === b) return 1;
  const max = Math.max(a.length, b.length);
  return max ? 1 - levenshtein(a, b) / max : 1;
}

export function levenshtein(a, b) {
  if (a.length < b.length) [a, b] = [b, a];
  let prev = new Int32Array(b.length + 1), cur = new Int32Array(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    cur[0] = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (ca === b.charCodeAt(j - 1) ? 0 : 1));
    }
    [prev, cur] = [cur, prev];
  }
  return prev[b.length];
}
