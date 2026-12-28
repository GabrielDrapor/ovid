import React, {
  useState,
  useEffect,
  useLayoutEffect,
  useRef,
  useCallback,
} from 'react';
import { getMessages, useI18n } from '../i18n';
import { READER_THEMES, themeCssVars } from '../reader/themes';
import { READER_FONTS, DEFAULT_FONT_ID, fontStack } from '../reader/fonts';
import { useReaderTheme } from '../reader/useReaderTheme';
import {
  applyWordFocus,
  clearWordFocus,
  WORD_FOCUS_LEVELS,
  WordFocus,
} from '../reader/wordFocus';
import { Icon, Spinner } from './Icon';
import {
  hasOpenLayer,
  useConfirm,
  useEscapeLayer,
  useFocusReturn,
  useScrollLock,
} from './Dialogs';
import ReaderShare from './ReaderShare';
import './BilingualReader.css';

type MenuPage = 'main' | 'typography' | 'share';

interface Chapter {
  id: number;
  chapter_number: number;
  title: string;
  original_title: string;
  order_index: number;
}

interface Translation {
  xpath: string;
  original_text: string;
  original_html?: string; // Preserves formatting (em, i, strong, etc.)
  translated_text: string;
}

interface BilingualReaderV2Props {
  rawHtml: string;
  translations: Translation[];
  styles?: string;
  title: string;
  author: string;
  currentChapter: number;
  totalChapters: number;
  chapters: Chapter[];
  onLoadChapter: (chapterNumber: number) => void | Promise<void>;
  isLoading: boolean;
  bookUuid?: string;
  /** e.g. 'en-zh' — used to set lang attributes for hyphenation/rendering */
  languagePair?: string;
  onBackToShelf?: () => void;
  // Reading status
  onMarkComplete?: (isCompleted: boolean) => Promise<void>;
  isCompleted?: boolean;
  // Sharing
  isOwner?: boolean;
  shareToken?: string | null;
  onShare?: () => Promise<void>;
  onRevokeShare?: () => Promise<void>;
  // Granular progress tracking
  initialXpath?: string; // XPath to scroll to on initial load
  onProgressChange?: (xpath: string, chapterFraction: number) => void; // Called when visible element changes; chapterFraction is 0–1
  // Show translation / show original toggle persistence
  initialShowOriginal?: boolean;
  onShowOriginalChange?: (showOriginal: boolean) => void;
  // Internal links (footnotes / cross-references rewritten by the parser to
  // a[data-ov-chapter][data-ov-xpath], optionally [data-ov-note])
  onNavigateInternal?: (chapterNumber: number, xpath: string) => void;
  fetchChapter?: (
    chapterNumber: number
  ) => Promise<{ translations: Translation[] } | null>;
}

interface SearchResult {
  chapter: number;
  chapterTitle: string;
  xpath: string;
  field: 'original' | 'translated';
  snippet: string;
}

/** Wrap every case-insensitive occurrence of `query` in <mark>. */
export function renderHighlightedSnippet(
  snippet: string,
  query: string
): React.ReactNode[] {
  if (!query) return [snippet];
  const nodes: React.ReactNode[] = [];
  const lower = snippet.toLowerCase();
  const q = query.toLowerCase();
  let pos = 0;
  for (let i = lower.indexOf(q); i !== -1; i = lower.indexOf(q, pos)) {
    if (i > pos) nodes.push(snippet.slice(pos, i));
    nodes.push(<mark key={i}>{snippet.slice(i, i + query.length)}</mark>);
    pos = i + query.length;
  }
  if (pos < snippet.length) nodes.push(snippet.slice(pos));
  return nodes;
}

interface NotePopoverState {
  label: string;
  chapter: number;
  xpath: string;
  originalHtml?: string;
  translated?: string;
  loading: boolean;
  missing?: boolean;
}

/**
 * Scope EPUB CSS rules under .epub-content to prevent them from
 * leaking to the reader's own layout elements (nav buttons, menus, etc.)
 *
 * `body`/`html` rules are dropped: EPUBs often inline per-page <style> blocks
 * (e.g. titlepage.xhtml's `body { text-align: center }`) into individual xhtml
 * files. The book parser concatenates all of them into one stylesheet, so a
 * single titlepage rule would otherwise center every paragraph in the book.
 *
 * Color declarations (`color`, `background-color`, colored `background`
 * shorthands) are stripped: the reader's theme owns text/page colors, and a
 * publisher's hardcoded dark-on-light palette would render dark-on-dark under
 * the dark theme (and clash with sepia/green). `background` shorthands that
 * reference an image are kept — dropping those would lose decorative artwork.
 */
export function scopeEpubStyles(css: string): string {
  // Filter declarations inside each innermost block. @media wrappers only
  // contain nested rule blocks, so matching innermost `{...}` covers all
  // declaration lists.
  const withoutColors = css.replace(
    /\{([^{}]*)\}/g,
    (_m, decls: string) =>
      `{${decls
        .split(';')
        .filter((decl) => {
          const prop = decl.split(':')[0]?.trim().toLowerCase();
          if (prop === 'color' || prop === 'background-color') return false;
          if (prop === 'background' && !/url\s*\(/i.test(decl)) return false;
          return true;
        })
        .join(';')}}`
  );

  return withoutColors.replace(/([^{}@]+)\{/g, (match, selectors: string) => {
    // Don't scope @-rules (media queries, keyframes, etc.)
    if (selectors.trim().startsWith('@')) return match;
    const scoped = selectors
      .split(',')
      .map((s: string) => {
        s = s.trim();
        if (!s) return null;
        if (/^(body|html)$/i.test(s)) return null;
        return `.epub-content ${s}`;
      })
      .filter((s): s is string => s !== null)
      .join(', ');
    // If every selector was dropped, neutralize the rule with a no-match
    // selector so the declaration block is still syntactically valid.
    if (!scoped) return '.epub-content :not(*) {';
    return `${scoped} {`;
  });
}

const blockTags = new Set([
  'p',
  'div',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'li',
  'blockquote',
  'pre',
  'td',
  'th',
  'dt',
  'dd',
  'figcaption',
  'article',
  'section',
  'aside',
  'header',
  'footer',
]);

// Number siblings once per parent, using the same tag-relative indices as
// the EPUB parser. Walking back over preceding siblings for every paragraph
// can take seconds on a long dictionary chapter.
function walkReaderBlocks(
  root: HTMLElement,
  visit: (element: HTMLElement, xpath: string) => boolean
) {
  function walk(parent: Element, path: string) {
    const counts = new Map<string, number>();
    for (let el = parent.firstElementChild; el; el = el.nextElementSibling) {
      const tag = el.tagName.toLowerCase();
      if (tag === 'script' || tag === 'style') continue;
      const index = (counts.get(tag) ?? 0) + 1;
      counts.set(tag, index);
      const xpath = path + '/' + tag + '[' + index + ']';
      if (blockTags.has(tag) && visit(el as HTMLElement, xpath)) continue;
      if (el.firstElementChild) walk(el, xpath);
    }
  }
  walk(root.querySelector('body') || root, '/body[1]');
}

export const TYPOGRAPHY_KEY = 'ovid_typography';

// An EPUB can mark a foreign passage on the paragraph or a containing
// section, using either HTML lang or XML xml:lang.
function passageLanguage(element: HTMLElement, root: HTMLElement | null) {
  let current: HTMLElement | null = element;
  while (current && current !== root) {
    const lang = current.lang || current.getAttribute('xml:lang');
    if (lang) return lang;
    current = current.parentElement;
  }
  return undefined;
}

export interface TypographySettings {
  paragraphSpacing?: number;
  lineHeight?: number;
  letterSpacing?: number;
  wordSpacing?: number;
  fontWeight?: number;
  fontSize?: number;
  indentParagraphs?: number;
  wordFocus?: WordFocus;
  fontFamily?: string;
}

export function loadTypographyDefaults(): TypographySettings {
  try {
    const saved = localStorage.getItem(TYPOGRAPHY_KEY);
    if (saved) return JSON.parse(saved);
  } catch {}
  return {};
}

interface StepSpec {
  def: number;
  step: number;
  min: number;
  max: number;
}

// Range and step of each typography − / + setting. Limits sit on the step
// grid, so the value shown never repeats at the ends.
export const TYPOGRAPHY_STEPS: Record<
  | 'fontSize'
  | 'paragraphSpacing'
  | 'lineHeight'
  | 'letterSpacing'
  | 'wordSpacing'
  | 'fontWeight',
  StepSpec
> = {
  fontSize: { def: 19, step: 1, min: 14, max: 32 },
  paragraphSpacing: { def: 0, step: 5, min: 0, max: 50 },
  // 1.75 default: CJK body text conventionally runs looser (1.6–2.0) than
  // Latin; measured peers: Douban Read 2.0, WeRead ~1.9, clreq range 1.5–2.0.
  lineHeight: { def: 1.75, step: 0.1, min: 1.05, max: 2.95 },
  letterSpacing: { def: -0.03, step: 0.01, min: -0.1, max: 0.3 },
  // 0.05em is about one pixel per space: the smallest step you can see.
  wordSpacing: { def: 0, step: 0.05, min: -0.2, max: 0.3 },
  fontWeight: { def: 450, step: 10, min: 200, max: 900 },
};

/** How many steps a setting sits from its default (0 = default). */
export function stepsFromDefault(value: number, spec: StepSpec): number {
  return Math.round((value - spec.def) / spec.step);
}

/** Move a setting one step, snapping it onto the grid inside its range. A
 *  value saved with an older step size lands back on the grid this way. */
function stepValue(value: number, spec: StepSpec, direction: 1 | -1): number {
  const steps = stepsFromDefault(value, spec) + direction;
  const next = Math.round((spec.def + steps * spec.step) * 1000) / 1000;
  return Math.min(spec.max, Math.max(spec.min, next));
}

/**
 * BilingualReaderV2 - XPath-based bilingual reader
 *
 * This component renders the original EPUB HTML and patches text nodes
 * to enable toggle between original and translated text.
 */
const BilingualReaderV2: React.FC<BilingualReaderV2Props> = ({
  rawHtml,
  translations,
  styles,
  title,
  author,
  currentChapter,
  totalChapters,
  chapters,
  onLoadChapter,
  isLoading,
  bookUuid,
  languagePair,
  onBackToShelf,
  onMarkComplete,
  isCompleted,
  isOwner,
  shareToken,
  onShare,
  onRevokeShare,
  initialXpath,
  onProgressChange,
  initialShowOriginal,
  onShowOriginalChange,
  onNavigateInternal,
  fetchChapter,
}) => {
  const { t, locale } = useI18n();
  const { theme, themePref, setThemePref } = useReaderTheme();
  const contentRef = useRef<HTMLDivElement>(null);

  // Source/target language codes for lang attributes (hyphenation, CJK
  // rendering). Kept in a ref so DOM-mutating helpers can read them without
  // being re-created.
  const langsRef = useRef<{ src?: string; tgt?: string }>({});
  {
    const [src, tgt] = (languagePair ?? '').split('-');
    langsRef.current.src = src || undefined;
    langsRef.current.tgt = tgt && tgt !== 'none' ? tgt : undefined;
  }
  const [showOriginal, setShowOriginal] = useState(initialShowOriginal ?? true);
  const showOriginalRef = useRef(showOriginal);
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [isChaptersOpen, setIsChaptersOpen] = useState(false);
  const [typographyDefaults] = useState(loadTypographyDefaults);
  const [wordFocus, setWordFocus] = useState<WordFocus>(
    typographyDefaults.wordFocus === 'strong' ||
      typographyDefaults.wordFocus === 'light'
      ? typographyDefaults.wordFocus
      : 'off'
  );
  const hasEnglish =
    langsRef.current.src === 'en' || langsRef.current.tgt === 'en';
  const activeFocus = hasEnglish ? wordFocus : 'off';
  const focusRef = useRef(activeFocus);
  focusRef.current = activeFocus;
  const topParagraph = useRef<Element | undefined>(undefined);
  const focusAnchor = useRef<{ element: Element; top: number } | null>(null);
  const changeWordFocus = (next: WordFocus) => {
    if (next === wordFocus) return;
    const element = topParagraph.current;
    if (element)
      focusAnchor.current = {
        element,
        top: element.getBoundingClientRect().top,
      };
    setWordFocus(next);
  };
  const [paragraphSpacing, setParagraphSpacing] = useState(
    typographyDefaults.paragraphSpacing ?? TYPOGRAPHY_STEPS.paragraphSpacing.def
  );
  const [lineHeight, setLineHeight] = useState(
    typographyDefaults.lineHeight ?? TYPOGRAPHY_STEPS.lineHeight.def
  );
  const [letterSpacing, setLetterSpacing] = useState(
    typographyDefaults.letterSpacing ?? TYPOGRAPHY_STEPS.letterSpacing.def
  );
  const [wordSpacing, setWordSpacing] = useState(
    typographyDefaults.wordSpacing ?? TYPOGRAPHY_STEPS.wordSpacing.def
  );
  const [fontWeight, setFontWeight] = useState(
    typographyDefaults.fontWeight ?? TYPOGRAPHY_STEPS.fontWeight.def
  );
  // Light text on a dark page appears heavier. Apply the same correction
  // to both parts of a word without changing the saved type setting.
  const textWeight = theme.dark ? Math.max(300, fontWeight - 25) : fontWeight;
  const focusBodyWeight = Math.max(
    TYPOGRAPHY_STEPS.fontWeight.min,
    textWeight - 100
  );
  const focusStartWeight = Math.min(
    TYPOGRAPHY_STEPS.fontWeight.max,
    textWeight + (activeFocus === 'strong' ? 175 : 100)
  );
  const [fontSize, setFontSize] = useState(
    typographyDefaults.fontSize ?? TYPOGRAPHY_STEPS.fontSize.def
  );
  const [fontFamily, setFontFamily] = useState(
    typographyDefaults.fontFamily ?? DEFAULT_FONT_ID
  );
  // Traditional CJK paragraph mode: 2em first-line indent, no gap (stored as
  // 0/1 alongside the numeric typography settings).
  const [indentParagraphs, setIndentParagraphs] = useState(
    (typographyDefaults.indentParagraphs ?? 0) === 1
  );
  const [isMarkingComplete, setIsMarkingComplete] = useState(false);
  const [markCompleteError, setMarkCompleteError] = useState<string | null>(
    null
  );
  // The menu shows its main list, or one page that replaces it.
  const [menuPage, setMenuPage] = useState<MenuPage>('main');
  // Going back from a page removes the focused back button; focus then
  // returns to the item that opened the page.
  const pageToggleRefs = useRef<Partial<Record<MenuPage, HTMLElement | null>>>(
    {}
  );
  const backFromPageRef = useRef<MenuPage | null>(null);
  useEffect(() => {
    if (menuPage !== 'main' || !backFromPageRef.current) return;
    pageToggleRefs.current[backFromPageRef.current]?.focus();
    backFromPageRef.current = null;
  }, [menuPage]);
  const [confirm, confirmDialog] = useConfirm();

  // In-book full-text search (original + translation)
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<SearchResult[]>([]);
  const [searchHasMore, setSearchHasMore] = useState(false);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchLoadingMore, setSearchLoadingMore] = useState(false);
  // Which request failed: the search itself, or the next page of results.
  const [searchError, setSearchError] = useState<'search' | 'more' | null>(
    null
  );
  // Bumped by "Try again" to run the same search once more.
  const [searchAttempt, setSearchAttempt] = useState(0);
  // Query string the current results answer — '' means "nothing searched yet"
  const [searchedFor, setSearchedFor] = useState('');
  // Guards against parallel page fetches (scrolling and the button)
  const searchLoadingMoreRef = useRef(false);
  // When a search-result jump lands, force the target paragraph to show the
  // language the match was found in. Keyed by xpath so a stale entry can't
  // affect an unrelated later jump (footnotes etc.).
  const pendingLandingShowRef = useRef<{
    xpath: string;
    field: 'original' | 'translated';
  } | null>(null);

  const fetchSearchPage = useCallback(
    async (q: string, offset: number, signal?: AbortSignal) => {
      const res = await fetch(
        `/api/book/${bookUuid}/search?q=${encodeURIComponent(q)}&offset=${offset}`,
        { signal }
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return (await res.json()) as {
        query: string;
        results: SearchResult[];
        hasMore: boolean;
      };
    },
    [bookUuid]
  );

  useEffect(() => {
    if (!isSearchOpen || !bookUuid) return;
    const q = searchQuery.trim();
    setSearchError(null);
    if (!q) {
      setSearchResults([]);
      setSearchHasMore(false);
      setSearchedFor('');
      setSearchLoading(false);
      return;
    }
    setSearchLoading(true);
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const data = await fetchSearchPage(q, 0, controller.signal);
        setSearchResults(data.results);
        setSearchHasMore(data.hasMore);
        setSearchedFor(q);
        setSearchLoading(false);
      } catch (err) {
        // Aborted requests are expected when typing continues; anything else
        // ends the loading state and says so, with a way to try again.
        if (!(err instanceof DOMException && err.name === 'AbortError')) {
          console.error('Search failed:', err);
          setSearchResults([]);
          setSearchHasMore(false);
          setSearchError('search');
          setSearchLoading(false);
        }
      }
    }, 350);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [isSearchOpen, searchQuery, bookUuid, fetchSearchPage, searchAttempt]);

  const loadMoreSearchResults = useCallback(async () => {
    if (!searchHasMore || searchLoadingMoreRef.current || !searchedFor) return;
    searchLoadingMoreRef.current = true;
    setSearchLoadingMore(true);
    setSearchError(null);
    try {
      const data = await fetchSearchPage(searchedFor, searchResults.length);
      setSearchResults((prev) => [...prev, ...data.results]);
      setSearchHasMore(data.hasMore);
    } catch (err) {
      console.error('Search load-more failed:', err);
      setSearchError('more');
    } finally {
      searchLoadingMoreRef.current = false;
      setSearchLoadingMore(false);
    }
  }, [searchHasMore, searchedFor, searchResults.length, fetchSearchPage]);

  // Lazy-load the next page when the results list scrolls near its bottom;
  // the "Show more results" button does the same for keyboards and lists
  // too short to scroll. After a failed page, only the button retries.
  const handleSearchListScroll = useCallback(
    (e: React.UIEvent<HTMLDivElement>) => {
      const el = e.currentTarget;
      if (el.scrollTop + el.clientHeight < el.scrollHeight - 200) return;
      if (searchError === 'more') return;
      loadMoreSearchResults();
    },
    [loadMoreSearchResults, searchError]
  );

  useEffect(() => {
    try {
      localStorage.setItem(
        TYPOGRAPHY_KEY,
        JSON.stringify({
          paragraphSpacing,
          lineHeight,
          letterSpacing,
          wordSpacing,
          fontWeight,
          fontSize,
          indentParagraphs: indentParagraphs ? 1 : 0,
          wordFocus,
          fontFamily,
        })
      );
    } catch {}
  }, [
    indentParagraphs,
    wordFocus,
    paragraphSpacing,
    lineHeight,
    letterSpacing,
    wordSpacing,
    fontWeight,
    fontSize,
    fontFamily,
  ]);
  const [showOnboardingTooltip, setShowOnboardingTooltip] = useState(false);

  // Store element references for toggling
  // originalHtml preserves formatting (innerHTML), translated is plain text
  // showingOriginal tracks the current state to avoid innerHTML comparison issues
  // noteRefChunks: serialized footnote-reference markers (a[data-ov-note], with
  // their <sup> wrapper when present) re-appended after translated text so the
  // notes stay reachable in translated view
  const elementsRef = useRef<
    Map<
      string,
      {
        element: HTMLElement;
        originalHtml: string;
        originalLang?: string;
        translated: string;
        showingOriginal: boolean;
        noteRefChunks: string[];
      }
    >
  >(new Map());

  // Footnote/endnote popover (opened by tapping an a[data-ov-note] marker)
  const [notePopover, setNotePopover] = useState<NotePopoverState | null>(null);

  const progressCallbackRef = useRef(onProgressChange);
  progressCallbackRef.current = onProgressChange;

  const [translationsReady, setTranslationsReady] = useState(0);

  /**
   * Serialize the footnote-reference markers inside an element (while it
   * still shows original content) so they can be re-appended after the
   * plain-text translation replaces innerHTML.
   */
  const collectNoteRefChunks = (el: HTMLElement): string[] => {
    const seen = new Set<Element>();
    const chunks: string[] = [];
    el.querySelectorAll('a[data-ov-note]').forEach((a) => {
      const sup = a.closest('sup');
      const chunk = sup && el.contains(sup) && sup !== el ? sup : a;
      if (!seen.has(chunk)) {
        seen.add(chunk);
        chunks.push(chunk.outerHTML);
      }
    });
    return chunks;
  };

  /** Swap an element to its translated text, keeping note markers tappable. */
  const renderTranslated = (data: {
    element: HTMLElement;
    translated: string;
    noteRefChunks: string[];
  }) => {
    data.element.textContent = data.translated;
    if (data.noteRefChunks.length > 0) {
      data.element.insertAdjacentHTML(
        'beforeend',
        ' ' + data.noteRefChunks.join('')
      );
    }
  };

  /**
   * Apply translations to the rendered HTML
   * Now works with element-level XPaths (e.g., /body[1]/p[1]) instead of text nodes
   */
  const applyTranslations = useCallback(
    (signal: AbortSignal) => {
      if (!contentRef.current || translations.length === 0) return;

      const previous = elementsRef.current;
      elementsRef.current = new Map();

      // Build translation map
      const translationMap = new Map<string, Translation>();
      for (const t of translations) {
        translationMap.set(t.xpath, t);
      }

      const register = (el: HTMLElement, xpath: string, annotated = false) => {
        const translation = translationMap.get(xpath);
        if (!translation) return false;
        const old = previous.get(xpath);
        const sameNode = old?.element === el;
        elementsRef.current.set(xpath, {
          element: el,
          originalHtml: annotated
            ? translation.original_html || translation.original_text
            : sameNode
              ? old.originalHtml
              : el.innerHTML,
          originalLang: sameNode
            ? old.originalLang
            : passageLanguage(el, contentRef.current),
          translated: translation.translated_text,
          showingOriginal: true,
          noteRefChunks: sameNode
            ? old.noteRefChunks
            : collectNoteRefChunks(el),
        });
        el.setAttribute('data-bilingual', 'true');
        el.style.cursor = 'pointer';
        el.addEventListener(
          'click',
          (e) => {
            e.stopPropagation();
            toggleElement(xpath);
          },
          { signal }
        );
        return true;
      };

      // Reconstructed markup carries canonical XPaths. Original EPUBs need a walk.
      const annotated =
        contentRef.current.querySelectorAll<HTMLElement>('[data-xpath]');
      if (annotated.length) {
        annotated.forEach((el) => {
          const xpath = el.getAttribute('data-xpath');
          if (xpath) register(el, xpath, true);
        });
      } else {
        walkReaderBlocks(contentRef.current, register);
      }

      // Initialize elements to match the current showOriginal state
      updateAllElements(showOriginalRef.current);
    },
    [translations]
  );

  /**
   * Toggle text in a specific element by xpath
   * Uses innerHTML for original (preserves formatting) and textContent for translated
   */
  const toggleElement = (xpath: string) => {
    const data = elementsRef.current.get(xpath);
    if (!data) return;

    // Use tracked state instead of comparing innerHTML (browser normalizes HTML differently)
    if (data.showingOriginal) {
      // Switch to translated (plain text + re-appended note markers)
      renderTranslated(data);
      data.showingOriginal = false;
    } else {
      // Switch to original (with HTML formatting)
      data.element.innerHTML = data.originalHtml;
      data.showingOriginal = true;
    }
    applyElementLang(data.element, data.showingOriginal, data.originalLang);
    applyWordFocus(data.element, focusRef.current);
  };

  /** Keep the element's lang attribute in sync with the text it shows, so
   *  hyphenation and CJK-aware rendering apply to the right language. */
  const applyElementLang = (
    el: HTMLElement,
    showingOriginal: boolean,
    originalLang?: string
  ) => {
    const lang = showingOriginal
      ? originalLang || langsRef.current.src
      : langsRef.current.tgt;
    if (lang) el.lang = lang;
    else el.removeAttribute('lang');
  };

  /**
   * Update all elements to show original or translated
   * Uses innerHTML for original (preserves em, i, strong, etc.) and textContent for translated
   */
  const updateAllElements = useCallback((showOrig: boolean) => {
    elementsRef.current.forEach((data) => {
      if (showOrig) {
        data.element.innerHTML = data.originalHtml;
      } else {
        renderTranslated(data);
      }
      data.showingOriginal = showOrig;
      applyElementLang(data.element, showOrig, data.originalLang);
    });
  }, []);

  /**
   * Open the footnote popover for a note reference. Same-chapter notes read
   * from the already-loaded translations/DOM; cross-chapter notes fetch the
   * target chapter (cached upstream by AppV2).
   */
  const openNotePopover = useCallback(
    (chapter: number, xpath: string, label: string) => {
      const base: NotePopoverState = { label, chapter, xpath, loading: false };

      const fromTranslations = (list: Translation[]) => {
        const t = list.find((x) => x.xpath === xpath);
        if (!t) return null;
        return {
          originalHtml: t.original_html || t.original_text,
          translated: t.translated_text,
        };
      };

      if (chapter === currentChapter) {
        const found = fromTranslations(translations);
        if (found) {
          setNotePopover({ ...base, ...found });
          return;
        }
        // Untranslated book — pull the raw block from the rendered DOM
        const el = elementsRef.current.get(xpath);
        if (el) {
          setNotePopover({
            ...base,
            originalHtml: el.originalHtml || el.element.innerHTML,
          });
          return;
        }
        setNotePopover({ ...base, missing: true });
        return;
      }

      if (!fetchChapter) {
        // No fetcher — fall back to jumping
        onNavigateInternal?.(chapter, xpath);
        return;
      }

      setNotePopover({ ...base, loading: true });
      fetchChapter(chapter)
        .then((data) => {
          const found = data ? fromTranslations(data.translations) : null;
          setNotePopover((cur) => {
            // A newer popover/close superseded this fetch
            if (!cur || cur.xpath !== xpath || cur.chapter !== chapter)
              return cur;
            return found
              ? { ...cur, ...found, loading: false }
              : { ...cur, loading: false, missing: true };
          });
        })
        .catch(() => {
          setNotePopover((cur) =>
            cur && cur.xpath === xpath && cur.chapter === chapter
              ? { ...cur, loading: false, missing: true }
              : cur
          );
        });
    },
    [currentChapter, translations, fetchChapter, onNavigateInternal]
  );

  /**
   * Activate an internal link (parser-resolved a[data-ov-chapter]):
   * note refs open the popover, everything else jumps via AppV2.
   * Returns true when the event was handled.
   */
  const activateInternalLink = useCallback(
    (target: HTMLElement): boolean => {
      const link = target.closest('a[data-ov-chapter]') as HTMLElement | null;
      if (!link) return false;

      const chapter = parseInt(link.getAttribute('data-ov-chapter') || '', 10);
      const xpath = link.getAttribute('data-ov-xpath') || '';
      if (!chapter || !xpath) return true; // malformed — swallow the click

      if (link.hasAttribute('data-ov-note')) {
        openNotePopover(chapter, xpath, (link.textContent || '').trim());
      } else {
        onNavigateInternal?.(chapter, xpath);
      }
      return true;
    },
    [openNotePopover, onNavigateInternal]
  );

  // Intercept clicks on links in the content area (capture phase, so the
  // paragraph-level bilingual toggle underneath never fires for link taps).
  // Resolved internal links navigate in-app; legacy unresolved internal
  // links (old imports) are still blocked from navigating away.
  useEffect(() => {
    const container = contentRef.current;
    if (!container) return;

    const handleLinkClick = (e: MouseEvent) => {
      if (activateInternalLink(e.target as HTMLElement)) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }

      const target = (e.target as HTMLElement).closest('a');
      if (!target) return;
      const href = target.getAttribute('href');
      if (!href) return;
      // Allow external links (http/https) to open normally
      if (href.startsWith('http://') || href.startsWith('https://')) return;
      // Block all remaining internal links (legacy content)
      e.preventDefault();
      e.stopPropagation();
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const target = e.target as HTMLElement;
      if (!target?.matches?.('a[data-ov-chapter]')) return;
      if (activateInternalLink(target)) {
        e.preventDefault();
        e.stopPropagation();
      }
    };

    container.addEventListener('click', handleLinkClick, true);
    container.addEventListener('keydown', handleKeyDown, true);
    return () => {
      container.removeEventListener('click', handleLinkClick, true);
      container.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [rawHtml, isLoading, activateInternalLink]);

  // Close the note popover when the chapter changes
  useEffect(() => {
    setNotePopover(null);
  }, [currentChapter]);

  /**
   * Register block-level elements for scroll tracking, without bilingual toggle
   * behavior. Used for books uploaded with "Import without translation" — the
   * IntersectionObserver still needs elementsRef populated to compute the
   * current xpath, otherwise reading progress never gets saved.
   *
   * Registers only leaf block elements (block tags with no block descendants)
   * to match the paragraph-level granularity that translated books get
   * naturally via translation-matched walks.
   */
  const registerElementsForTracking = useCallback(() => {
    if (!contentRef.current) return;
    elementsRef.current.clear();

    const hasBlockDescendant = (el: Element): boolean => {
      for (const child of Array.from(el.children)) {
        if (blockTags.has(child.tagName.toLowerCase())) return true;
        if (hasBlockDescendant(child)) return true;
      }
      return false;
    };

    // data-xpath fast path: reconstructed HTML annotates elements with their
    // canonical xpath, so we don't need to compute it.
    const annotated = contentRef.current.querySelectorAll('[data-xpath]');
    if (annotated.length > 0) {
      annotated.forEach((el) => {
        const xpath = el.getAttribute('data-xpath');
        if (!xpath) return;
        elementsRef.current.set(xpath, {
          element: el as HTMLElement,
          originalHtml: '',
          translated: '',
          showingOriginal: true,
          noteRefChunks: [],
        });
      });
      return;
    }

    walkReaderBlocks(contentRef.current, (el, xpath) => {
      if (hasBlockDescendant(el)) return false;
      elementsRef.current.set(xpath, {
        element: el,
        originalHtml: '',
        translated: '',
        showingOriginal: true,
        noteRefChunks: [],
      });
      return true;
    });
  }, []);

  // Capture the original markup before focus styling. A chapter can be
  // re-mounted with identical HTML after loading, or with new translations.
  useLayoutEffect(() => {
    if (!rawHtml || !contentRef.current) return;
    const controller = new AbortController();
    if (translations.length > 0) {
      applyTranslations(controller.signal);
    } else {
      registerElementsForTracking();
    }
    setTranslationsReady((c) => c + 1);
    return () => controller.abort();
  }, [
    rawHtml,
    isLoading,
    translations,
    applyTranslations,
    registerElementsForTracking,
  ]);

  useLayoutEffect(() => {
    if (showOriginalRef.current === showOriginal) return;
    showOriginalRef.current = showOriginal;
    updateAllElements(showOriginal);
  }, [showOriginal, updateAllElements]);

  // Decorate only the displayed text, after the original markup has been
  // captured. Changing strength must preserve individual paragraph flips.
  useLayoutEffect(() => {
    const root = contentRef.current;
    if (!translationsReady || !root) return;
    applyWordFocus(root, activeFocus);
    const anchor = focusAnchor.current;
    focusAnchor.current = null;
    if (anchor && root.contains(anchor.element)) {
      const delta = anchor.element.getBoundingClientRect().top - anchor.top;
      if (Math.abs(delta) > 1) window.scrollBy(0, delta);
    }
    if (activeFocus !== 'off') return () => clearWordFocus(root);
  }, [activeFocus, translationsReady, showOriginal]);

  // Set up IntersectionObserver to track visible elements (after translations applied)
  useEffect(() => {
    if (!translationsReady || elementsRef.current.size === 0) return;

    // Each observer owns its chapter's lookup. The first callback can
    // contain thousands of entries, including every off-screen paragraph.
    const locations = new Map<Element, { xpath: string; index: number }>();
    const visible = new Set<Element>();
    let lastXpath: string | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach(({ target, isIntersecting }) => {
          if (isIntersecting) visible.add(target);
          else visible.delete(target);
        });

        let topmost: Element | undefined;
        let top = Infinity;
        visible.forEach((element) => {
          const rect = element.getBoundingClientRect();
          if (rect.top < top && rect.top >= -rect.height / 2) {
            top = rect.top;
            topmost = element;
          }
        });
        topParagraph.current = topmost;
        const location = topmost && locations.get(topmost);
        if (!location || location.xpath === lastXpath) return;
        lastXpath = location.xpath;
        const fraction =
          locations.size > 1 ? location.index / (locations.size - 1) : 0;
        clearTimeout(timer);
        timer = setTimeout(() => {
          progressCallbackRef.current?.(location.xpath, fraction);
        }, 1000);
      },
      {
        root: null, // viewport
        rootMargin: '0px',
        threshold: [0, 0.25, 0.5, 0.75, 1.0],
      }
    );

    elementsRef.current.forEach(({ element }, xpath) => {
      locations.set(element, { xpath, index: locations.size });
      observer.observe(element);
    });

    return () => {
      observer.disconnect();
      topParagraph.current = undefined;
      clearTimeout(timer);
    };
  }, [translationsReady]);

  // Show onboarding tooltip for first-time users, next to the first
  // paragraph: in the left margin when it has room (desktop), otherwise just
  // below the paragraph, so it never runs off a phone screen.
  const [tooltipPos, setTooltipPos] = useState<
    | { placement: 'left'; top: number; right: number }
    | { placement: 'below'; top: number; left: number }
    | null
  >(null);
  useEffect(() => {
    if (!translationsReady || elementsRef.current.size === 0) return;
    const seen = localStorage.getItem('ovid_onboarding_seen');
    if (seen) return;
    // Small delay so the content is rendered and laid out
    const timer = setTimeout(() => {
      // Find the first paragraph element
      const firstEntry = elementsRef.current.values().next().value;
      if (firstEntry?.element) {
        const rect = firstEntry.element.getBoundingClientRect();
        const scrollTop = window.scrollY || document.documentElement.scrollTop;
        // The tooltip is about 210px wide, plus a 12px gap to the paragraph.
        if (rect.left >= 240) {
          setTooltipPos({
            placement: 'left',
            top: rect.top + scrollTop + rect.height / 2,
            right: window.innerWidth - rect.left + 12,
          });
        } else {
          setTooltipPos({
            placement: 'below',
            top: rect.bottom + scrollTop + 12,
            left: rect.left + rect.width / 2,
          });
        }
      }
      setShowOnboardingTooltip(true);
    }, 500);
    return () => clearTimeout(timer);
  }, [translationsReady]);

  const dismissOnboarding = useCallback(() => {
    setShowOnboardingTooltip(false);
    localStorage.setItem('ovid_onboarding_seen', '1');
  }, []);

  // Dismiss onboarding on any click (acts as a global listener when tooltip is visible)
  useEffect(() => {
    if (!showOnboardingTooltip) return;
    const handler = () => dismissOnboarding();
    // Delay attaching so the current click doesn't immediately dismiss
    const timer = setTimeout(
      () => document.addEventListener('click', handler),
      100
    );
    return () => {
      clearTimeout(timer);
      document.removeEventListener('click', handler);
    };
  }, [showOnboardingTooltip, dismissOnboarding]);

  // Scroll to initial xpath after translations are applied
  useEffect(() => {
    if (!translationsReady || !initialXpath || elementsRef.current.size === 0)
      return;

    const data = elementsRef.current.get(initialXpath);
    // A cross-chapter jump can run this effect once with the OLD chapter's
    // element map (generic xpaths like /body[1]/p[3] exist in most chapters,
    // but those elements are already detached). Bail without consuming the
    // pending landing state — the effect re-runs when the new chapter's
    // translations are applied.
    if (!data?.element || !document.contains(data.element)) return;

    // A search-result jump specifies which language the match was found in;
    // make sure the landing paragraph shows that language.
    const pending = pendingLandingShowRef.current;
    if (pending && pending.xpath === initialXpath) {
      pendingLandingShowRef.current = null;
      const wantOriginal = pending.field === 'original';
      if (data.showingOriginal !== wantOriginal) {
        toggleElement(initialXpath);
      }
    }

    const el = data.element;
    const doScroll = () => {
      el.scrollIntoView({ behavior: 'auto', block: 'start' });
      window.scrollBy(0, -20);
    };

    // First attempt after initial layout settles
    const t1 = setTimeout(doScroll, 200);
    // Second attempt handles books where images/web-fonts shift layout after the first scroll
    const t2 = setTimeout(() => {
      if (Math.abs(el.getBoundingClientRect().top) > 100) {
        doScroll();
      }
    }, 1000);
    // Briefly highlight the target so jumps (footnotes, cross-references)
    // land with a visible anchor point
    el.classList.add('ov-jump-flash');
    const t3 = setTimeout(() => el.classList.remove('ov-jump-flash'), 3700);
    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
      clearTimeout(t3);
      el.classList.remove('ov-jump-flash');
    };
  }, [translationsReady, initialXpath]);

  // Closing the menu also leaves any page of it, so it reopens on the main
  // list.
  const closeMenu = () => {
    setIsMenuOpen(false);
    setMenuPage('main');
  };
  // Where the reader is, measured when the menu opens: which chapter, and
  // how far through the book. Chapters count as equal parts, and the
  // scroll position gives the part of the current one already read.
  const [menuPosition, setMenuPosition] = useState<{
    index: number;
    total: number;
    percent: number;
  } | null>(null);
  const openMenu = () => {
    const found = chapters.findIndex(
      (c) => c.chapter_number === currentChapter
    );
    const index = found >= 0 ? found + 1 : currentChapter;
    const total = Math.max(chapters.length || totalChapters, index, 1);
    const root = document.documentElement;
    const scrollable = root.scrollHeight - window.innerHeight;
    const inChapter =
      scrollable > 0
        ? Math.min(1, Math.max(0, window.scrollY / scrollable))
        : 0;
    setMenuPosition({
      index,
      total,
      percent: Math.round(((index - 1 + inChapter) / total) * 100),
    });
    setIsMenuOpen(true);
  };
  const toggleMenu = () => (isMenuOpen ? closeMenu() : openMenu());
  const currentChapterInfo = chapters.find(
    (c) => c.chapter_number === currentChapter
  );
  const currentChapterTitle = currentChapterInfo
    ? showOriginal
      ? currentChapterInfo.original_title || currentChapterInfo.title
      : currentChapterInfo.title || currentChapterInfo.original_title
    : '';

  // Escape closes the newest open layer only (a confirm over the menu, the
  // note popover, the contents or search panel, the menu).
  useEscapeLayer(closeMenu, isMenuOpen);
  useEscapeLayer(() => setIsChaptersOpen(false), isChaptersOpen);
  useEscapeLayer(() => setIsSearchOpen(false), isSearchOpen);
  useEscapeLayer(() => setNotePopover(null), notePopover !== null);

  // Focus moves into each layer when it opens and back when it closes. The
  // contents and search panels and the note popover are modal: Tab stays
  // inside, and the page behind them doesn't scroll.
  const fabRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const chaptersPanelRef = useRef<HTMLDivElement>(null);
  const searchPanelRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const notePopoverRef = useRef<HTMLDivElement>(null);
  const backToFab = () => fabRef.current;
  useFocusReturn(menuRef, isMenuOpen, { fallback: backToFab });
  useFocusReturn(chaptersPanelRef, isChaptersOpen, {
    initial: () =>
      chaptersPanelRef.current?.querySelector<HTMLElement>(
        '.chapter-item.active'
      ),
    fallback: backToFab,
    trap: true,
  });
  useFocusReturn(searchPanelRef, isSearchOpen, {
    initial: () => searchInputRef.current,
    fallback: backToFab,
    trap: true,
  });
  useFocusReturn(notePopoverRef, notePopover !== null, { trap: true });
  useScrollLock(isChaptersOpen || isSearchOpen || notePopover !== null);

  // The contents panel opens scrolled to the current chapter.
  useEffect(() => {
    const list = chaptersPanelRef.current?.querySelector('.chapters-list');
    const active = list?.querySelector('.chapter-item.active');
    if (!isChaptersOpen || !list || !active) return;
    const listBox = list.getBoundingClientRect();
    const itemBox = active.getBoundingClientRect();
    list.scrollTop +=
      itemBox.top - listBox.top - (listBox.height - itemBox.height) / 2;
  }, [isChaptersOpen]);

  const resetTypography = () => {
    changeWordFocus('off');
    setFontSize(TYPOGRAPHY_STEPS.fontSize.def);
    setParagraphSpacing(TYPOGRAPHY_STEPS.paragraphSpacing.def);
    setLineHeight(TYPOGRAPHY_STEPS.lineHeight.def);
    setLetterSpacing(TYPOGRAPHY_STEPS.letterSpacing.def);
    setWordSpacing(TYPOGRAPHY_STEPS.wordSpacing.def);
    setFontWeight(TYPOGRAPHY_STEPS.fontWeight.def);
    setIndentParagraphs(false);
    setFontFamily(DEFAULT_FONT_ID);
  };

  // The − / + rows of the typography page. Font size shows its pixel value;
  // the others show how many steps they sit from the default, since raw em
  // and weight values mean nothing to most readers.
  const typographySteppers: {
    label: string;
    value: number;
    set: React.Dispatch<React.SetStateAction<number>>;
    spec: StepSpec;
    showRaw?: boolean;
  }[] = [
    {
      label: t.reader.fontSize,
      value: fontSize,
      set: setFontSize,
      spec: TYPOGRAPHY_STEPS.fontSize,
      showRaw: true,
    },
    {
      label: t.reader.paragraphGap,
      value: paragraphSpacing,
      set: setParagraphSpacing,
      spec: TYPOGRAPHY_STEPS.paragraphSpacing,
    },
    {
      label: t.reader.lineHeight,
      value: lineHeight,
      set: setLineHeight,
      spec: TYPOGRAPHY_STEPS.lineHeight,
    },
    {
      label: t.reader.letterSpacing,
      value: letterSpacing,
      set: setLetterSpacing,
      spec: TYPOGRAPHY_STEPS.letterSpacing,
    },
    {
      label: t.reader.wordSpacing,
      value: wordSpacing,
      set: setWordSpacing,
      spec: TYPOGRAPHY_STEPS.wordSpacing,
    },
    {
      label: t.reader.fontWeight,
      value: fontWeight,
      set: setFontWeight,
      spec: TYPOGRAPHY_STEPS.fontWeight,
    },
  ];

  const formatSteps = (steps: number) =>
    steps === 0
      ? t.reader.defaultValue
      : steps > 0
        ? `+${steps}`
        : `−${-steps}`;

  // View-transition wrapper: crossfades chapters using the browser's View
  // Transitions API when available, falling back to a plain load otherwise.
  const navigateWithTransition = useCallback(
    (chapterNumber: number) => {
      const run = () => onLoadChapter(chapterNumber);
      const doc = document as Document & {
        startViewTransition?: (cb: () => void | Promise<void>) => {
          finished: Promise<void>;
        };
      };
      const reduced = window.matchMedia(
        '(prefers-reduced-motion: reduce)'
      ).matches;
      if (typeof doc.startViewTransition !== 'function' || reduced) {
        run();
        return;
      }
      doc.startViewTransition(() => Promise.resolve(run()));
    },
    [onLoadChapter]
  );

  const goToPreviousChapter = useCallback(() => {
    if (currentChapter > 1 && !isLoading) {
      navigateWithTransition(currentChapter - 1);
    }
  }, [currentChapter, isLoading, navigateWithTransition]);

  const goToNextChapter = useCallback(() => {
    if (currentChapter < totalChapters && !isLoading) {
      navigateWithTransition(currentChapter + 1);
    }
  }, [currentChapter, isLoading, totalChapters, navigateWithTransition]);

  const scrollToChapter = (chapterNumber: number) => {
    navigateWithTransition(chapterNumber);
    setIsChaptersOpen(false);
    setIsMenuOpen(false);
  };

  // Keyboard navigation: ArrowLeft = previous chapter, ArrowRight = next chapter.
  // Skip while a menu, panel, popover or dialog is open, or focus is on an
  // editable field.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (hasOpenLayer()) return;
      const target = e.target as HTMLElement | null;
      if (target) {
        const tag = target.tagName;
        if (
          tag === 'INPUT' ||
          tag === 'TEXTAREA' ||
          tag === 'SELECT' ||
          target.isContentEditable
        ) {
          return;
        }
      }
      e.preventDefault();
      if (e.key === 'ArrowLeft') goToPreviousChapter();
      else goToNextChapter();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [goToPreviousChapter, goToNextChapter]);

  // iOS Safari standalone PWA: position:fixed anchors to the layout viewport, so when the
  // visual viewport shifts during scroll (toolbar show/hide, rubber-band overscroll) the FAB
  // appears to drift. Track the gap between the two and expose it as a CSS var.
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const update = () => {
      const offset = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
      document.documentElement.style.setProperty(
        '--fab-vv-offset',
        `${offset}px`
      );
    };
    update();
    vv.addEventListener('resize', update);
    vv.addEventListener('scroll', update);
    return () => {
      vv.removeEventListener('resize', update);
      vv.removeEventListener('scroll', update);
    };
  }, []);

  // Header of a menu page: back to the main list, and the page's title.
  const menuPageHeader = (page: MenuPage, title: string) => (
    <div className="fab-page-header">
      <button
        type="button"
        className="fab-page-back"
        aria-label={t.common.back}
        autoFocus
        onClick={() => {
          backFromPageRef.current = page;
          setMenuPage('main');
        }}
      >
        <Icon name="chevron-left" size={18} />
      </button>
      <span className="fab-page-title">{title}</span>
    </div>
  );

  return (
    <div
      className="bilingual-reader"
      style={themeCssVars(theme) as React.CSSProperties}
    >
      {/* Inject EPUB CSS styles — scoped to .epub-content to prevent leaking */}
      {styles && (
        <style dangerouslySetInnerHTML={{ __html: scopeEpubStyles(styles) }} />
      )}

      {/* Custom styles for V2 reader */}
      <style
        dangerouslySetInnerHTML={{
          __html: `
        .reader-content-v2,
        .reader-content-v2 * {
          font-family: ${fontStack(fontFamily)} !important;
          -webkit-font-smoothing: antialiased;
          -moz-osx-font-smoothing: grayscale;
          text-rendering: optimizeLegibility;
          font-optical-sizing: auto;
        }
        .reader-content-v2 {
          line-height: 1.8;
          text-align: justify;
          -webkit-hyphens: auto;
          hyphens: auto;
          overflow-wrap: break-word;
          word-break: break-word;
          /* CJK/Latin mixed-script spacing (clreq); ignored where unsupported */
          text-autospace: normal;
        }
        @media (max-width: 768px) {
          .reader-content-v2 {
            text-align: left;
          }
        }
        .reader-content-v2 [data-bilingual] {
          cursor: pointer;
          transition: background-color 0.2s;
        }
        .epub-content span[data-ov-focus-run] {
          all: unset;
          font-weight: ${focusBodyWeight} !important;
        }
        .epub-content span[data-ov-focus] {
          all: unset;
          font-weight: ${focusStartWeight} !important;
        }
        /* Hover tint only where there is a real pointer: on touch screens
           it would stick to the last tapped paragraph. */
        @media (hover: hover) {
          .reader-content-v2 [data-bilingual]:hover {
            background-color: var(--rt-hover, rgba(0, 0, 0, 0.02));
          }
        }
        ${
          theme.dark
            ? `/* Dark theme: inline publisher colors (style="color:…") would
               render dark-on-dark — force theme colors for those elements. */
        .epub-content [style*="color"] {
          color: inherit !important;
          background-color: transparent !important;
        }`
            : ''
        }
        .reader-content-v2 p {
          /* Two paragraph modes: western (gap, no indent) and traditional
             CJK (2em first-line indent, no gap). The gap slider offsets
             either base. */
          margin: 0 0 ${
            indentParagraphs
              ? `${Math.max(0, paragraphSpacing)}px`
              : `calc(0.8em + ${paragraphSpacing}px)`
          } 0;
          text-indent: ${indentParagraphs ? '2em' : '0'};
        }
        .reader-content-v2 h1,
        .reader-content-v2 h2,
        .reader-content-v2 h3,
        .reader-content-v2 h4 {
          text-indent: 0 !important;
          margin-left: 0 !important;
          text-align: left !important;
        }
        .reader-content-v2 * {
          line-height: inherit !important;
        }
        .reader-content-v2 ol,
        .reader-content-v2 ul {
          list-style-position: inside;
          padding-left: 0;
          margin-left: 0;
        }
        .reader-content-v2 img,
        .reader-content-v2 svg {
          max-width: 100%;
          height: auto;
        }

        /* Sequential fade between chapters via View Transitions API:
           old fades out, then new fades in — no overlap, so no ghosting. */
        .epub-content {
          view-transition-name: epub-page;
        }
        @keyframes page-fade-out {
          from { opacity: 1; }
          to   { opacity: 0; }
        }
        @keyframes page-fade-in {
          from { opacity: 0; }
          to   { opacity: 1; }
        }
        ::view-transition-old(epub-page) {
          animation: page-fade-out 200ms ease-out both;
        }
        ::view-transition-new(epub-page) {
          animation: page-fade-in 240ms ease-in 200ms both;
        }
        @media (prefers-reduced-motion: reduce) {
          ::view-transition-old(epub-page),
          ::view-transition-new(epub-page) {
            animation-duration: 1ms;
            animation-delay: 0s;
          }
        }
      `,
        }}
      />

      <main
        className="reader-content reader-content-v2"
        style={{
          fontSize: `${fontSize}px`,
          lineHeight: lineHeight,
          letterSpacing: `${letterSpacing}em`,
          wordSpacing: `${wordSpacing}em`,
          fontWeight: textWeight,
        }}
      >
        {isLoading && (
          <div className="reader-loading-chapter">
            {t.reader.loadingChapter}
          </div>
        )}

        {/* Previous Chapter Button */}
        {!isLoading && currentChapter > 1 && (
          <div className="chapter-navigation-top">
            <button
              className="nav-button prev-button"
              onClick={goToPreviousChapter}
              title={t.reader.prevChapter}
              aria-label={t.reader.prevChapter}
            >
              ↶
            </button>
          </div>
        )}

        {/* Render the raw HTML */}
        {!isLoading && rawHtml && (
          <div
            className="epub-content"
            ref={contentRef}
            lang={langsRef.current.src}
            dangerouslySetInnerHTML={{ __html: rawHtml }}
          />
        )}

        {/* Onboarding tooltip for first-time users */}
        {showOnboardingTooltip && (
          <div
            className={`onboarding-tooltip ${
              tooltipPos?.placement === 'below'
                ? 'onboarding-tooltip-below'
                : ''
            }`}
            onClick={dismissOnboarding}
            style={
              tooltipPos?.placement === 'left'
                ? { top: tooltipPos.top, right: tooltipPos.right }
                : tooltipPos?.placement === 'below'
                  ? { top: tooltipPos.top, left: tooltipPos.left }
                  : undefined
            }
          >
            <div className="onboarding-tooltip-arrow" />
            <span>{t.reader.tapToToggle}</span>
            <span className="onboarding-tooltip-en">
              {getMessages(locale === 'zh' ? 'en' : 'zh').reader.tapToToggle}
            </span>
          </div>
        )}

        {/* Next Chapter Button */}
        {!isLoading && currentChapter < totalChapters && (
          <div className="chapter-navigation-bottom">
            <button
              className="nav-button next-button"
              onClick={goToNextChapter}
              title={t.reader.nextChapter}
              aria-label={t.reader.nextChapter}
            >
              ↷
            </button>
          </div>
        )}
      </main>

      {/* Footnote / endnote popover */}
      {notePopover && (
        <>
          <div
            className="note-popover-backdrop"
            onClick={() => setNotePopover(null)}
          />
          <div
            ref={notePopoverRef}
            className="note-popover"
            role="dialog"
            aria-modal="true"
            aria-label={`${t.reader.note} ${notePopover.label}`}
          >
            <div className="note-popover-header">
              <span className="note-popover-title">
                {t.reader.note} {notePopover.label}
              </span>
              <button
                className="note-popover-close"
                aria-label={t.common.close}
                onClick={() => setNotePopover(null)}
              >
                <Icon name="close" size={18} />
              </button>
            </div>
            <div className="note-popover-body">
              {notePopover.loading ? (
                <p className="note-popover-status">
                  <Spinner />
                </p>
              ) : notePopover.missing ? (
                <p className="note-popover-status">{t.reader.noteNotFound}</p>
              ) : (
                <>
                  {notePopover.originalHtml && (
                    <div
                      className="note-popover-original"
                      onClickCapture={(e) => {
                        const link = (e.target as HTMLElement).closest(
                          'a[data-ov-chapter]'
                        );
                        if (!link) return;
                        e.preventDefault();
                        e.stopPropagation();
                        const chapter = parseInt(
                          link.getAttribute('data-ov-chapter') || '',
                          10
                        );
                        const xpath = link.getAttribute('data-ov-xpath') || '';
                        if (!chapter || !xpath) return;
                        if (link.hasAttribute('data-ov-note')) {
                          openNotePopover(
                            chapter,
                            xpath,
                            (link.textContent || '').trim()
                          );
                        } else {
                          setNotePopover(null);
                          onNavigateInternal?.(chapter, xpath);
                        }
                      }}
                      dangerouslySetInnerHTML={{
                        __html: notePopover.originalHtml,
                      }}
                    />
                  )}
                  {notePopover.translated && (
                    <div className="note-popover-translated">
                      {notePopover.translated}
                    </div>
                  )}
                </>
              )}
            </div>
            <button
              className="note-popover-goto"
              onClick={() => {
                const { chapter, xpath } = notePopover;
                setNotePopover(null);
                onNavigateInternal?.(chapter, xpath);
              }}
            >
              {t.reader.viewInContext}
              <Icon name="arrow-right" />
            </button>
          </div>
        </>
      )}

      <div className="fab-container">
        {/* Backdrop for mobile bottom sheet */}
        {isMenuOpen && <div className="fab-backdrop" onClick={closeMenu} />}
        <button
          ref={fabRef}
          className="fab"
          onClick={toggleMenu}
          aria-label={t.reader.menu}
          aria-expanded={isMenuOpen}
        >
          <span className="fab-dots"></span>
        </button>
        {isMenuOpen && (
          <div className="fab-menu" ref={menuRef}>
            {menuPage === 'typography' ? (
              /* Typography page: replaces the main list instead of growing
                 it, so every setting fits without scrolling the menu. */
              <>
                {menuPageHeader('typography', t.reader.typography)}
                <div className="fab-typography-panel">
                  <div className="fab-typo-row">
                    <span className="fab-typo-label">{t.reader.font}</span>
                    <div className="fab-font-options">
                      {READER_FONTS.map((f) => (
                        <button
                          type="button"
                          key={f.id}
                          className={`fab-font-btn ${
                            fontFamily === f.id ? 'active' : ''
                          }`}
                          style={{ fontFamily: f.stack }}
                          aria-pressed={fontFamily === f.id}
                          onClick={() => setFontFamily(f.id)}
                        >
                          {t.reader.fontNames[f.id] || f.id}
                        </button>
                      ))}
                    </div>
                  </div>
                  {hasEnglish && (
                    <div className="fab-typo-row">
                      <span className="fab-typo-label" id="fab-word-focus">
                        {t.reader.wordFocus}
                      </span>
                      <div
                        className="fab-font-options fab-focus-options"
                        role="group"
                        aria-labelledby="fab-word-focus"
                      >
                        {WORD_FOCUS_LEVELS.map((level) => (
                          <button
                            key={level}
                            type="button"
                            className={`fab-font-btn ${wordFocus === level ? 'active' : ''}`}
                            aria-pressed={wordFocus === level}
                            onClick={() => changeWordFocus(level)}
                          >
                            {t.reader.wordFocusLevels[level]}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                  {typographySteppers.map(
                    ({ label, value, set, spec, showRaw }) => (
                      <div className="fab-typo-row" key={label}>
                        <span className="fab-typo-label">{label}</span>
                        <div className="fab-menu-controls">
                          <button
                            type="button"
                            className="fab-control-btn"
                            aria-label={t.reader.decrease(label)}
                            disabled={value <= spec.min}
                            onClick={() => set((v) => stepValue(v, spec, -1))}
                          >
                            <Icon name="minus" />
                          </button>
                          <span className="fab-typo-value">
                            {showRaw
                              ? value
                              : formatSteps(stepsFromDefault(value, spec))}
                          </span>
                          <button
                            type="button"
                            className="fab-control-btn"
                            aria-label={t.reader.increase(label)}
                            disabled={value >= spec.max}
                            onClick={() => set((v) => stepValue(v, spec, 1))}
                          >
                            <Icon name="plus" />
                          </button>
                        </div>
                      </div>
                    )
                  )}
                  <div className="fab-typo-row">
                    <span className="fab-typo-label" id="fab-indent-label">
                      {t.reader.firstLineIndent}
                    </span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={indentParagraphs}
                      aria-labelledby="fab-indent-label"
                      className={`fab-switch ${indentParagraphs ? 'on' : ''}`}
                      onClick={() => setIndentParagraphs((v) => !v)}
                    >
                      <span className="fab-switch-knob" />
                    </button>
                  </div>
                  <button className="fab-reset-btn" onClick={resetTypography}>
                    {t.reader.resetToDefault}
                  </button>
                </div>
              </>
            ) : menuPage === 'share' && onShare && onRevokeShare ? (
              <>
                {menuPageHeader('share', t.reader.share)}
                <ReaderShare
                  url={
                    shareToken
                      ? `${window.location.origin}/shared/${shareToken}`
                      : null
                  }
                  onCreate={onShare}
                  onStop={onRevokeShare}
                  confirm={confirm}
                />
              </>
            ) : (
              <>
                {menuPosition && (
                  <div className="fab-menu-position">
                    {currentChapterTitle && (
                      <span className="fab-menu-position-title">
                        {currentChapterTitle}
                      </span>
                    )}
                    <span className="fab-menu-position-meta">
                      {t.reader.chapterOf(
                        menuPosition.index,
                        menuPosition.total
                      )}
                      {' · '}
                      {t.reader.bookPercent(menuPosition.percent)}
                    </span>
                  </div>
                )}
                {/* Primary actions */}
                {onBackToShelf && (
                  <button className="fab-menu-item" onClick={onBackToShelf}>
                    {t.reader.backToShelf}
                  </button>
                )}
                {translations.length > 0 && (
                  <button
                    className="fab-menu-item"
                    onClick={() => {
                      const next = !showOriginal;
                      setShowOriginal(next);
                      onShowOriginalChange?.(next);
                    }}
                  >
                    {showOriginal
                      ? t.reader.showTranslation
                      : t.reader.showOriginal}
                  </button>
                )}
                <button
                  className="fab-menu-item"
                  onClick={() => {
                    setIsChaptersOpen(true);
                    closeMenu();
                  }}
                >
                  {t.reader.chapters}
                </button>
                {bookUuid && onNavigateInternal && (
                  <button
                    className="fab-menu-item"
                    onClick={() => {
                      setIsSearchOpen(true);
                      closeMenu();
                    }}
                  >
                    {t.reader.search}
                  </button>
                )}
                {onMarkComplete && (
                  /* A switch, so it's clear that tapping again undoes it. */
                  <button
                    type="button"
                    role="switch"
                    aria-checked={!!isCompleted}
                    className="fab-menu-item"
                    onClick={async () => {
                      setIsMarkingComplete(true);
                      setMarkCompleteError(null);
                      try {
                        await onMarkComplete(!isCompleted);
                      } catch (err) {
                        const errorMsg =
                          err instanceof Error ? err.message : String(err);
                        setMarkCompleteError(errorMsg);
                      } finally {
                        setIsMarkingComplete(false);
                      }
                    }}
                    disabled={isMarkingComplete}
                  >
                    <span>{t.reader.markAsRead}</span>
                    {isMarkingComplete ? (
                      <Spinner />
                    ) : (
                      <span
                        className={`fab-switch ${isCompleted ? 'on' : ''}`}
                        aria-hidden="true"
                      >
                        <span className="fab-switch-knob" />
                      </span>
                    )}
                  </button>
                )}
                {markCompleteError && (
                  <div className="fab-error">{markCompleteError}</div>
                )}

                {/* Share (owner only): opens the Share page */}
                {isOwner && onShare && onRevokeShare && (
                  <button
                    ref={(el) => {
                      pageToggleRefs.current.share = el;
                    }}
                    className="fab-menu-item"
                    onClick={() => setMenuPage('share')}
                  >
                    <span>{t.reader.share}</span>
                    <span className="fab-chevron">
                      {shareToken && (
                        <span className="fab-menu-meta">
                          {t.reader.shareOn}
                        </span>
                      )}
                      <Icon name="chevron-right" />
                    </span>
                  </button>
                )}

                {/* Divider */}
                <div className="fab-divider" />

                {/* Theme swatches, each with its name: Auto (follow system)
                    + each defined theme. */}
                <div className="fab-theme-row">
                  <span className="fab-typo-label">{t.reader.theme}</span>
                  <div className="fab-theme-options">
                    <button
                      type="button"
                      className={`fab-theme-option ${
                        themePref === 'auto' ? 'active' : ''
                      }`}
                      title={t.reader.themeAuto}
                      aria-pressed={themePref === 'auto'}
                      onClick={() => setThemePref('auto')}
                    >
                      <span className="fab-theme-swatch fab-theme-swatch-auto">
                        <Icon name="theme-auto" />
                      </span>
                      <span className="fab-theme-name">
                        {t.reader.themeAutoShort}
                      </span>
                    </button>
                    {READER_THEMES.map((th) => (
                      <button
                        type="button"
                        key={th.id}
                        className={`fab-theme-option ${
                          themePref === th.id ? 'active' : ''
                        }`}
                        aria-pressed={themePref === th.id}
                        onClick={() => setThemePref(th.id)}
                      >
                        <span
                          className="fab-theme-swatch"
                          style={{ backgroundColor: th.colors.bg }}
                        />
                        <span className="fab-theme-name">
                          {t.reader.themeNames[th.id] || th.id}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>

                <button
                  ref={(el) => {
                    pageToggleRefs.current.typography = el;
                  }}
                  className="fab-menu-item"
                  onClick={() => setMenuPage('typography')}
                >
                  <span>{t.reader.typography}</span>
                  <span className="fab-chevron">
                    <Icon name="chevron-right" />
                  </span>
                </button>
              </>
            )}
          </div>
        )}

        {/* Contents panel */}
        {isChaptersOpen && (
          <div className="chapters-modal">
            <div
              ref={chaptersPanelRef}
              className="chapters-content"
              role="dialog"
              aria-modal="true"
              aria-labelledby="reader-contents-title"
            >
              <div className="chapters-header">
                <h3 id="reader-contents-title">{t.reader.contents}</h3>
                <button
                  className="chapters-close"
                  aria-label={t.common.close}
                  onClick={() => setIsChaptersOpen(false)}
                >
                  <Icon name="close" size={18} />
                </button>
              </div>
              <div className="chapters-list">
                {chapters.map((chapter) => (
                  <button
                    key={chapter.id}
                    className={`chapter-item ${currentChapter === chapter.chapter_number ? 'active' : ''}`}
                    aria-current={
                      currentChapter === chapter.chapter_number
                        ? 'true'
                        : undefined
                    }
                    onClick={() => scrollToChapter(chapter.chapter_number)}
                  >
                    <div className="chapter-number">
                      {chapter.chapter_number}
                    </div>
                    <div className="chapter-titles">
                      <div className="chapter-title-original">
                        {chapter.original_title}
                      </div>
                      <div className="chapter-title-translated">
                        {chapter.title}
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            </div>
            <div
              className="chapters-backdrop"
              onClick={() => setIsChaptersOpen(false)}
            />
          </div>
        )}

        {isSearchOpen && (
          <div className="chapters-modal">
            <div
              ref={searchPanelRef}
              className="chapters-content"
              role="dialog"
              aria-modal="true"
              aria-labelledby="reader-search-title"
            >
              <div className="chapters-header">
                <h3 id="reader-search-title">{t.reader.search}</h3>
                <button
                  className="chapters-close"
                  aria-label={t.common.close}
                  onClick={() => setIsSearchOpen(false)}
                >
                  <Icon name="close" size={18} />
                </button>
              </div>
              <div className="search-input-row">
                <input
                  ref={searchInputRef}
                  type="search"
                  className="search-input"
                  value={searchQuery}
                  placeholder={t.reader.searchPlaceholder}
                  aria-label={t.reader.search}
                  onChange={(e) => setSearchQuery(e.target.value)}
                />
              </div>
              <div
                className="chapters-list search-results"
                onScroll={handleSearchListScroll}
              >
                {searchLoading && (
                  <div className="search-status" role="status">
                    {t.reader.searching}
                  </div>
                )}
                {!searchLoading && searchError === 'search' && (
                  <div className="search-status search-status-error">
                    <span role="alert">{t.reader.searchFailed}</span>
                    <button
                      type="button"
                      className="search-action"
                      onClick={() => setSearchAttempt((n) => n + 1)}
                    >
                      {t.errors.tryAgain}
                    </button>
                  </div>
                )}
                {!searchLoading &&
                  !searchError &&
                  searchedFor &&
                  searchResults.length === 0 && (
                    <div className="search-status" role="status">
                      {t.reader.searchNoResults}
                    </div>
                  )}
                {!searchLoading && searchResults.length > 0 && (
                  <div className="search-count" role="status">
                    {t.reader.searchResultCount(
                      searchResults.length,
                      searchHasMore
                    )}
                  </div>
                )}
                {searchResults.map((r, i) => (
                  <button
                    key={`${r.chapter}-${r.xpath}-${i}`}
                    className="search-result-item"
                    onClick={() => {
                      setIsSearchOpen(false);
                      pendingLandingShowRef.current = {
                        xpath: r.xpath,
                        field: r.field,
                      };
                      onNavigateInternal?.(r.chapter, r.xpath);
                    }}
                  >
                    <div className="search-result-chapter">
                      {r.chapterTitle || `#${r.chapter}`}
                    </div>
                    <div className="search-result-snippet">
                      {renderHighlightedSnippet(r.snippet, searchedFor)}
                    </div>
                  </button>
                ))}
                {searchHasMore &&
                  !searchLoading &&
                  (searchLoadingMore ? (
                    <div className="search-status" role="status">
                      {t.reader.searching}
                    </div>
                  ) : searchError === 'more' ? (
                    <div className="search-status search-status-error">
                      <span role="alert">{t.reader.searchMoreFailed}</span>
                      <button
                        type="button"
                        className="search-action"
                        onClick={loadMoreSearchResults}
                      >
                        {t.errors.tryAgain}
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="search-more"
                      onClick={loadMoreSearchResults}
                    >
                      {t.reader.showMoreResults}
                    </button>
                  ))}
              </div>
            </div>
            <div
              className="chapters-backdrop"
              onClick={() => setIsSearchOpen(false)}
            />
          </div>
        )}
      </div>
      {confirmDialog}
    </div>
  );
};

export default BilingualReaderV2;
