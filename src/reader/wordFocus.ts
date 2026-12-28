export const WORD_FOCUS_LEVELS = ['off', 'light', 'strong'] as const;
export type WordFocus = (typeof WORD_FOCUS_LEVELS)[number];

export interface WordFocusSettings {
  wordFocus: WordFocus;
  saccadeInterval: number;
  fixationStrength?: number;
}

export const DEFAULT_WORD_FOCUS: WordFocusSettings = {
  wordFocus: 'off',
  saccadeInterval: 0,
};

export function readWordFocus({
  wordFocus,
  saccadeInterval = 0,
  fixationStrength = 0,
}: Partial<WordFocusSettings>): WordFocusSettings {
  return {
    wordFocus:
      wordFocus === 'strong' || wordFocus === 'light' ? wordFocus : 'off',
    saccadeInterval: [0, 1, 2, 3].includes(saccadeInterval)
      ? saccadeInterval
      : 0,
    fixationStrength: [1, 2, 3, 4].includes(fixationStrength)
      ? fixationStrength
      : undefined,
  };
}

// Keep the original Light and Strong lengths until the reader picks one.
export function focusStrength(settings: WordFocusSettings) {
  return settings.fixationStrength ?? (settings.wordFocus === 'strong' ? 3 : 2);
}

function prefixLength(letters: number, strength: number) {
  switch (strength) {
    case 1:
      return 1;
    case 2:
      return Math.max(1, Math.round(letters / 3));
    case 3:
      return Math.ceil(letters / 2);
    default:
      return Math.min(letters - 1, Math.ceil((letters * 2) / 3));
  }
}

// Match whole tokens before checking for English letters, so a digit, accent
// or combining mark can't leave half an identifier or a name emphasized.
const tokens = new RegExp(
  String.raw`(?:https?://|www\.)\S+|[\p{L}\p{N}\p{M}_]+(?:[.’'@][\p{L}\p{N}\p{M}_]+)*`,
  'giu'
);

// A publisher may put a drop cap or part of a word in a separate span.
// Find the word on the full inline run, then decorate its original nodes.
function emphasize(nodes: Text[], strength: number, takeWord: () => boolean) {
  const text = nodes.map((node) => node.data).join('');
  const prefixes: [number, number][] = [];
  tokens.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = tokens.exec(text))) {
    const word = match[0];
    if (!/^[a-z]+(?:['’][a-z]+)*$/i.test(word) || word.length < 2) continue;
    if (!takeWord()) continue;
    const letters = word.replace(/['’]/g, '').length;
    const count = prefixLength(letters, strength);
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
  'br',
  'img',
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
export function applyWordFocus(root: HTMLElement, settings: WordFocusSettings) {
  if (settings.wordFocus === 'off') return;
  const strength = focusStrength(settings);
  // Count eligible words within a paragraph, across links and footnotes.
  // A paragraph toggled on its own must match a full chapter render.
  let word = 0;
  const takeWord = () => word++ % (settings.saccadeInterval + 1) === 0;
  const run: Text[] = [];
  const flush = (reset = false) => {
    if (run.length) emphasize(run, strength, takeWord);
    run.length = 0;
    if (reset) word = 0;
  };
  const visit = (el: Element, english: boolean) => {
    if (el.matches(skip)) return flush();
    const lang = el.getAttribute('lang') ?? el.getAttribute('xml:lang');
    if (lang !== null) english = /^en(?:-|$)/i.test(lang);
    const block = el.matches(
      'address,article,aside,blockquote,caption,dd,div,dt,figcaption,figure,footer,header,hr,li,main,nav,p,section,td,th'
    );
    if (block || !english) flush(block);
    for (let child = el.firstChild; child; ) {
      const next = child.nextSibling;
      if (child.nodeType === Node.ELEMENT_NODE)
        visit(child as Element, english);
      else if (english && child.nodeType === Node.TEXT_NODE && child.nodeValue)
        run.push(child as Text);
      child = next;
    }
    if (block || !english) flush(block);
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
