// DOM ⇄ plain-text offsets for the rendered article, block ids, and highlight painting.
// The anchoring text is the concatenation of the article's text nodes, skipping any
// subtree marked [data-noanchor] (reader chrome such as code headers).

export function indexText(root) {
  const nodes = [];
  let text = '';
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: n => (n.parentElement.closest('[data-noanchor]') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  for (let n; (n = walker.nextNode());) {
    nodes.push({ node: n, start: text.length, end: text.length + n.data.length });
    text += n.data;
  }
  return { text, nodes };
}

const BLOCKS = 'h1,h2,h3,h4,h5,h6,p,li,pre,td,th';

// Blocks with ids like "h2:Design Decisions#3" (heading + occurrence) and their heading path.
export function indexBlocks(root, index) {
  const pos = new Map(index.nodes.map(n => [n.node, n]));
  const blocks = [];
  const path = [];
  let key = 'root', n = 0;
  for (const el of root.querySelectorAll(BLOCKS)) {
    if (el.tagName === 'LI' && el.querySelector('p, li')) continue; // its children are the blocks
    const range = elementRange(el, pos);
    if (!range) continue;
    const label = el.textContent.trim().replace(/\s+/g, ' ');
    if (/^H\d$/.test(el.tagName)) {
      const level = +el.tagName[1];
      path.length = Math.min(path.length, level - 1);
      path[level - 1] = label;
      key = `${el.tagName.toLowerCase()}:${label}`;
      n = 0;
      blocks.push({ id: key, el, ...range, headingPath: path.filter(Boolean), heading: true });
    } else {
      blocks.push({ id: `${key}#${++n}`, el, ...range, headingPath: path.filter(Boolean) });
    }
  }
  return blocks;
}

function elementRange(el, pos) {
  const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let first = null, last = null;
  for (let t; (t = w.nextNode());) {
    const p = pos.get(t);
    if (!p) continue;
    if (!first) first = p;
    last = p;
  }
  return first ? { start: first.start, end: last.end } : null;
}

// DOM boundary point → text offset.
export function pointToOffset(index, container, offset) {
  if (container.nodeType === Node.TEXT_NODE) {
    const hit = index.nodes.find(n => n.node === container);
    if (hit) return hit.start + Math.min(offset, hit.node.data.length);
  }
  // Element boundary (or skipped text): first indexed text node at/after the point.
  const ref = container.nodeType === Node.TEXT_NODE ? container : (container.childNodes[offset] || null);
  for (const n of index.nodes) {
    if (ref === null) {
      if (container.contains(n.node)) continue; // still inside, before the end
      if (container.compareDocumentPosition(n.node) & Node.DOCUMENT_POSITION_FOLLOWING) return n.start;
    } else if (ref === n.node || ref.contains?.(n.node) || (ref.compareDocumentPosition(n.node) & Node.DOCUMENT_POSITION_FOLLOWING)) {
      return n.start;
    }
  }
  return index.text.length;
}

export function rangeToOffsets(index, range) {
  let start = pointToOffset(index, range.startContainer, range.startOffset);
  let end = pointToOffset(index, range.endContainer, range.endOffset);
  // Trim whitespace at the edges so the stored quote is clean.
  while (start < end && /\s/.test(index.text[start])) start++;
  while (end > start && /\s/.test(index.text[end - 1])) end--;
  return { start, end };
}

// Wrap [start, end) in <mark> elements (one per text node touched). Returns the marks.
export function paint(root, start, end, make) {
  const { nodes } = indexText(root);
  const marks = [];
  for (const n of nodes) {
    if (n.end <= start || n.start >= end) continue;
    let node = n.node;
    const a = Math.max(0, start - n.start), b = Math.min(node.data.length, end - n.start);
    if (b <= a) continue;
    if (b < node.data.length) node.splitText(b);
    if (a > 0) node = node.splitText(a);
    const mark = make();
    node.parentNode.insertBefore(mark, node);
    mark.appendChild(node);
    marks.push(mark);
  }
  return marks;
}

export function unpaintAll(root) {
  for (const m of root.querySelectorAll('mark.hl')) {
    const parent = m.parentNode;
    while (m.firstChild) parent.insertBefore(m.firstChild, m);
    m.remove();
    parent.normalize();
  }
}
