export const WORD_FOCUS_LEVELS = ['off', 'light', 'strong'] as const;
export type WordFocus = (typeof WORD_FOCUS_LEVELS)[number];

// Match whole tokens before checking for English letters, so a digit, accent
// or combining mark can't leave half an identifier or a name emphasized.
const tokens = new RegExp(
  String.raw`(?:https?://|www\.)\S+|[\p{L}\p{N}\p{M}_]+(?:[.’'@][\p{L}\p{N}\p{M}_]+)*`,
  'giu'
);

// A publisher may put a drop cap or part of a word in a separate span.
// Find the word on the full inline run, then decorate its original nodes.
function emphasize(nodes: Text[], level: Exclude<WordFocus, 'off'>) {
  const text = nodes.map((node) => node.data).join('');
  const prefixes: [number, number][] = [];
  tokens.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = tokens.exec(text))) {
    const word = match[0];
    if (!/^[a-z]+(?:['’][a-z]+)*$/i.test(word) || word.length < 2) continue;
    const letters = word.replace(/['’]/g, '').length;
    const count =
      level === 'strong'
        ? Math.ceil(letters / 2)
        : Math.max(1, Math.round(letters / 3));
    const first = word.split(/['’]/, 1)[0];
    prefixes.push([match.index, match.index + Math.min(count, first.length)]);
  }

  let index = 0;
  let offset = 0;
  for (const node of nodes) {
    const end = offset + node.length;
    if (!/[a-z]/i.test(node.data)) {
      offset = end;
      continue;
    }
    // Scope the lighter weight to this English text node. Styling its
    // paragraph would also lighten embedded translations, code and notes.
    const run = node.ownerDocument.createElement('span');
    run.dataset.ovFocusRun = '';
    let cursor = 0;
    while (index < prefixes.length && prefixes[index][0] < end) {
      const [from, to] = prefixes[index];
      const start = Math.max(0, from - offset);
      if (start > cursor) run.append(node.data.slice(cursor, start));
      const span = node.ownerDocument.createElement('span');
      span.dataset.ovFocus = '';
      cursor = Math.min(to, end) - offset;
      span.textContent = node.data.slice(start, cursor);
      run.append(span);
      if (to > end) break;
      index++;
    }
    if (cursor < node.length) run.append(node.data.slice(cursor));
    node.replaceWith(run);
    offset = end;
  }
}

const skip = [
  'script',
  'style',
  'noscript',
  'pre',
  'code',
  'kbd',
  'samp',
  'svg',
  'math',
  'textarea',
  'button',
  'select',
  'rt',
  'rp',
  'b',
  'strong',
  'sup',
  'sub',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  '[hidden]',
  '[data-ov-hidden]',
  '[data-ov-note]',
  '[data-ov-focus-run]',
].join(',');

/** Run after the reader has recorded its XPaths and original HTML. A
 * translated paragraph's lang overrides the chapter's source language. */
export function applyWordFocus(root: HTMLElement, level: WordFocus) {
  if (level === 'off') return;
  const run: Text[] = [];
  const flush = () => {
    if (run.length) emphasize(run, level);
    run.length = 0;
  };
  const visit = (el: Element, english: boolean) => {
    if (el.matches(skip)) return flush();
    const lang = el.getAttribute('lang') ?? el.getAttribute('xml:lang');
    if (lang !== null) english = /^en(?:-|$)/i.test(lang);
    const boundary =
      !english || !el.matches('a,abbr,em,i,span,small,u,s,mark,cite,dfn');
    if (boundary) flush();
    for (let child = el.firstChild; child; ) {
      const next = child.nextSibling;
      if (child.nodeType === Node.ELEMENT_NODE)
        visit(child as Element, english);
      else if (english && child.nodeType === Node.TEXT_NODE && child.nodeValue)
        run.push(child as Text);
      child = next;
    }
    if (boundary) flush();
  };
  visit(root, false);
  flush();
}

export function clearWordFocus(root: HTMLElement) {
  // Each wrapper replaces exactly one text node, never an EPUB element.
  root.querySelectorAll('span[data-ov-focus-run]').forEach((run) => {
    run.replaceWith(run.textContent ?? '');
  });
}
