import React, { useState, useEffect, useCallback, useRef } from 'react';
import BilingualReaderV2 from './components/BilingualReaderV2';
import ReaderStatus from './components/ReaderStatus';
import { useUser } from './contexts/UserContext';
import { fetchWithRetry } from './utils/fetchWithRetry';
import { ApiError, fetchApi } from './utils/api';
import {
  getLocalProgress,
  mergeProgress,
  computeReadingProgress,
  PROGRESS_KEY,
  type ReadingProgress,
  type CloudProgress,
} from './utils/reading-progress';
import { useI18n } from './i18n';
import { useToast } from './components/Dialogs';
import { createProgressSync, type ProgressBody } from './utils/progress-sync';
import { forgetBook, rememberBook } from './utils/pwa-resume';
import './App.css';

interface Chapter {
  id: number;
  chapter_number: number;
  title: string;
  original_title: string;
  order_index: number;
  text_length?: number | null;
}

interface Translation {
  xpath: string;
  original_text: string;
  original_html?: string;
  translated_text: string;
}

interface ChapterContent {
  uuid: string;
  title: string;
  originalTitle: string;
  author: string;
  ownerId: number | null;
  languagePair: string | null;
  styles: string;
  currentChapter: number;
  chapterInfo: {
    number: number;
    title: string;
    originalTitle: string;
  };
  rawHtml: string;
  translations: Translation[];
}

interface AppV2Props {
  bookUuid: string;
  onBackToShelf: () => void;
  resumed?: boolean;
}

// The API answers 404 when a book doesn't exist or this user can't open it.
class BookNotFoundError extends Error {}

// Fetch cloud progress and merge with local — cloud wins if newer
const fetchAndMergeProgress = async (uuid: string, local: ReadingProgress) => {
  try {
    const response = await fetchApi(`/api/book/${uuid}/progress`);
    const { progress } = (await response.json()) as {
      progress: (CloudProgress & { is_completed?: number }) | null;
    };
    return {
      ...mergeProgress(local, progress),
      completed: !!progress?.is_completed,
    };
  } catch {
    return { merged: local, source: 'local', completed: false };
  }
};

function AppV2({ bookUuid, onBackToShelf, resumed }: AppV2Props) {
  const { t } = useI18n();
  const [chapterContent, setChapterContent] = useState<ChapterContent | null>(
    null
  );
  const [chapters, setChapters] = useState<Chapter[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notFound, setNotFound] = useState(false);
  // Where a failed chapter load was going, so Try again repeats that load.
  const failedLoadRef = useRef<{ chapter: number; xpath?: string } | null>(
    null
  );

  // Initialize from local progress first, then merge with cloud
  const [initialProgress] = useState(() => getLocalProgress(bookUuid));
  const [currentChapter, setCurrentChapter] = useState(initialProgress.chapter);
  const [targetXpath, setTargetXpath] = useState<string | undefined>(
    initialProgress.xpath
  );
  // Undefined until cloud merge resolves — reader won't mount until then,
  // so its initial state always reflects the most recent known toggle.
  const [initialShowOriginal, setInitialShowOriginal] = useState<
    boolean | undefined
  >(initialProgress.showOriginal);

  // Track current visible xpath and intra-chapter fraction for saving
  const currentXpathRef = useRef<string | undefined>(undefined);
  // Positions to return to after following internal links (footnotes etc.)
  const [returnStack, setReturnStack] = useState<
    { chapter: number; xpath?: string }[]
  >([]);
  const chapterFractionRef = useRef<number>(0);

  // Debounce timer for progress API updates
  const progressTimerRef = useRef<NodeJS.Timeout | null>(null);

  // In-memory cache of fetched chapter content, keyed by chapter number.
  // Lets prev/next navigation hit memory instead of the network so the
  // page-turn animation runs without a fetch stall.
  const chapterCacheRef = useRef<Map<number, ChapterContent>>(new Map());
  // True once any chapter rendered successfully this session — gates the
  // unload/hide progress beacon so broken sessions never overwrite cloud state
  const hasLoadedChapterRef = useRef(false);

  // Track book completion status
  const [isCompleted, setIsCompleted] = useState(false);

  // Share state
  const [shareToken, setShareToken] = useState<string | null>(null);
  const { user, loading: userLoading, authUnavailable } = useUser();
  const accountId = user?.id ?? null;
  const isOwner = accountId !== null && accountId === chapterContent?.ownerId;
  const readerAccount = useRef<number | null>();

  useEffect(() => {
    if (userLoading || authUnavailable) return;
    const switched =
      readerAccount.current !== undefined &&
      readerAccount.current !== accountId;
    readerAccount.current = accountId;
    if (switched || notFound) {
      forgetBook();
      if (switched || resumed) onBackToShelf();
    } else if (chapterContent) {
      // Save only after the server has granted access and returned a chapter.
      rememberBook(bookUuid, accountId);
    }
  }, [
    accountId,
    userLoading,
    authUnavailable,
    bookUuid,
    chapterContent,
    notFound,
    resumed,
    onBackToShelf,
  ]);

  const [showToast, toastNode] = useToast();

  // Server-side progress sync. Signed out there is no account to save to, so
  // progress stays in localStorage only (as it always did) and nothing is
  // sent. Signed in, saves are retried until they land; a 401 means the
  // session ran out, which the reader says once instead of losing progress
  // in silence.
  const progressSyncRef = useRef<ReturnType<typeof createProgressSync> | null>(
    null
  );
  const signedIn = !!user;
  // Read at call time, so a language switch doesn't restart the sync.
  const tRef = useRef(t);
  tRef.current = t;
  useEffect(() => {
    if (!signedIn) return;
    const sync = createProgressSync(bookUuid, {
      onSignedOut: () =>
        showToast({
          tone: 'error',
          message: tRef.current.reader.progressSignedOut,
        }),
      onFailing: () =>
        showToast({
          tone: 'info',
          message: tRef.current.reader.progressRetrying,
        }),
    });
    progressSyncRef.current = sync;
    return () => {
      sync.dispose();
      if (progressSyncRef.current === sync) progressSyncRef.current = null;
    };
  }, [bookUuid, signedIn, showToast]);
  const pushProgress = useCallback((body: ProgressBody) => {
    progressSyncRef.current?.save(body);
  }, []);

  // Calculate reading progress percentage — chapters weighted by text length,
  // plus the intra-chapter fraction through the current chapter
  const calculateProgress = useCallback(
    (fraction?: number) => {
      const f = fraction ?? chapterFractionRef.current;
      return computeReadingProgress(chapters, currentChapter, f);
    },
    [currentChapter, chapters]
  );

  // Mark book as complete/incomplete and update progress
  const handleMarkComplete = useCallback(
    async (completed: boolean) => {
      try {
        const progressPercent = calculateProgress();
        const response = await fetch(`/api/book/${bookUuid}/mark-complete`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            isCompleted: completed,
            readingProgress: completed ? 100 : progressPercent,
          }),
        });

        if (response.ok) {
          const data = await response.json();
          setIsCompleted(completed);
          console.log('Book marked complete:', data);
        } else {
          const errData = await response.text();
          throw new Error(`HTTP ${response.status}: ${errData}`);
        }
      } catch (err) {
        console.error('Error marking book complete:', err);
        // BilingualReaderV2 shows this message under the switch.
        throw new Error(t.book.markReadFailed);
      }
    },
    [bookUuid, calculateProgress, t]
  );

  // Save progress to localStorage only (URL stays clean as /book/{uuid})
  const saveProgress = useCallback(
    (chapter: number, xpath?: string) => {
      try {
        const previous = getLocalProgress(bookUuid);
        const progress: ReadingProgress = {
          chapter,
          xpath:
            xpath ||
            (previous.chapter === chapter ? previous.xpath : undefined),
          showOriginal: previous.showOriginal,
          timestamp: Date.now(),
        };
        localStorage.setItem(PROGRESS_KEY(bookUuid), JSON.stringify(progress));
      } catch {
        // A storage quota or privacy setting must not block the reader.
      }
    },
    [bookUuid]
  );

  // Called by reader when the Show Translation / Show Original toggle flips.
  // Saves immediately (no debounce) so the user's choice survives a reload.
  const handleShowOriginalChange = useCallback(
    (showOriginal: boolean) => {
      // Mirror into localStorage so offline / unauth users still get persistence.
      try {
        const existing = localStorage.getItem(PROGRESS_KEY(bookUuid));
        const prev: ReadingProgress = existing
          ? JSON.parse(existing)
          : { chapter: currentChapter, timestamp: Date.now() };
        localStorage.setItem(
          PROGRESS_KEY(bookUuid),
          JSON.stringify({ ...prev, showOriginal, timestamp: Date.now() })
        );
      } catch {
        /* ignore */
      }

      const progressPercent = calculateProgress(chapterFractionRef.current);
      pushProgress({
        readingProgress: progressPercent,
        chapterNumber: currentChapter,
        paragraphXpath: currentXpathRef.current,
        showOriginal,
      });
    },
    [bookUuid, currentChapter, calculateProgress, pushProgress]
  );

  // Called by reader when visible element changes
  const handleProgressChange = useCallback(
    (xpath: string, chapterFraction: number) => {
      currentXpathRef.current = xpath;
      chapterFractionRef.current = chapterFraction;
      // Save to localStorage immediately
      saveProgress(currentChapter, xpath);

      // Debounced API update - save chapter + xpath to backend every 5 seconds
      if (progressTimerRef.current) clearTimeout(progressTimerRef.current);
      progressTimerRef.current = setTimeout(() => {
        const progressPercent = calculateProgress(chapterFraction);
        pushProgress({
          readingProgress: progressPercent,
          chapterNumber: currentChapter,
          paragraphXpath: xpath,
        });
      }, 5000);
    },
    [currentChapter, saveProgress, calculateProgress, pushProgress]
  );

  // Load chapters list
  useEffect(() => {
    const loadChapters = async () => {
      try {
        const response = await fetchWithRetry(
          `/api/v2/book/${bookUuid}/chapters`
        );
        if (response.status === 404) {
          setNotFound(true);
          return;
        }
        if (!response.ok) {
          throw new Error(`HTTP error! status: ${response.status}`);
        }
        const data = await response.json();
        setChapters(data as Chapter[]);
      } catch (err) {
        console.error('Error fetching chapters:', err);
      }
    };

    loadChapters();
  }, [bookUuid]);

  useEffect(() => {
    if (!isOwner) return;
    let active = true;
    const loadShareStatus = async () => {
      try {
        const response = await fetchApi(`/api/book/${bookUuid}/share`);
        const data = (await response.json()) as { token: string | null };
        if (active) setShareToken(data.token);
      } catch {
        // A share link is optional.
      }
    };
    void loadShareStatus();
    return () => {
      active = false;
    };
  }, [bookUuid, isOwner]);

  // Fetch a chapter payload with an in-memory cache so repeat/adjacent
  // navigation is instant. On miss, hits the API and caches the result.
  const fetchChapterData = useCallback(
    async (chapterNumber: number): Promise<ChapterContent> => {
      const cached = chapterCacheRef.current.get(chapterNumber);
      if (cached) return cached;
      const response = await fetchWithRetry(
        `/api/v2/book/${bookUuid}/chapter/${chapterNumber}`
      );
      if (response.status === 404) throw new BookNotFoundError();
      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }
      const data = (await response.json()) as ChapterContent;
      chapterCacheRef.current.set(chapterNumber, data);
      return data;
    },
    [bookUuid]
  );

  // Schedule only real neighbors, after the chapter list and the current
  // page are ready. Don't start more requests after closing the book.
  useEffect(() => {
    if (!chapterContent || !chapters.length) return;
    const run = () => {
      if (document.hidden) return;
      for (const n of [currentChapter - 1, currentChapter + 1]) {
        if (n >= 1 && n <= chapters.length) {
          fetchChapterData(n).catch(() => {});
        }
      }
    };
    if (
      typeof window.requestIdleCallback === 'function' &&
      typeof window.cancelIdleCallback === 'function'
    ) {
      const id = window.requestIdleCallback(run);
      return () => window.cancelIdleCallback(id);
    }
    const timer = window.setTimeout(run, 200);
    return () => window.clearTimeout(timer);
  }, [chapterContent, currentChapter, chapters.length, fetchChapterData]);

  // Load chapter content
  const loadChapter = async (
    chapterNumber: number,
    scrollToXpath?: string,
    preload?: Promise<ChapterContent>
  ) => {
    // Cancel any pending progress save from the previous chapter
    // to prevent stale chapter data from overwriting the new chapter
    if (progressTimerRef.current) {
      clearTimeout(progressTimerRef.current);
      progressTimerRef.current = null;
    }
    const cacheHit = chapterCacheRef.current.has(chapterNumber);
    // Skip the "Loading chapter..." flash when we already have the content —
    // this is what makes the page-turn animation feel instant.
    if (!cacheHit) setLoading(true);
    try {
      const data = await (preload ?? fetchChapterData(chapterNumber));
      // The server clamps stale chapter numbers (e.g. a cached position from
      // before a chapter-structure repair) to the nearest valid chapter and
      // reports the real number — adopt it so state and saved progress
      // re-sync instead of persisting the dead number.
      const actualChapter = data.chapterInfo?.number ?? chapterNumber;
      if (actualChapter !== chapterNumber) {
        chapterCacheRef.current.set(actualChapter, data);
      }
      currentXpathRef.current = scrollToXpath;
      setChapterContent(data);
      setCurrentChapter(actualChapter);
      hasLoadedChapterRef.current = true;
      chapterNumber = actualChapter;

      // Save the new chapter to the account (retried until it lands)
      // Use PUT progress endpoint to avoid resetting completion status
      // When entering a chapter, fraction is 0 (top of chapter)
      chapterFractionRef.current = 0;
      if (chapters.length > 0) {
        const progressPercent = computeReadingProgress(
          chapters,
          chapterNumber,
          0
        );
        pushProgress({
          readingProgress: progressPercent,
          chapterNumber: chapterNumber,
          paragraphXpath: scrollToXpath || null,
        });
      }

      // Set target xpath for scroll (or clear it for new chapter)
      setTargetXpath(scrollToXpath);

      // Only save progress with xpath when we actually have one;
      // don't overwrite good progress with empty/undefined xpath
      if (scrollToXpath) {
        saveProgress(chapterNumber, scrollToXpath);
      } else {
        // Save chapter number only, preserving any existing xpath via
        // a fresh save without xpath (the reader observer will update it soon)
        saveProgress(chapterNumber);
      }

      // If no target xpath, scroll to top
      if (!scrollToXpath) {
        setTimeout(() => {
          window.scrollTo(0, 0);
        }, 100);
      }
    } catch (err) {
      if (err instanceof BookNotFoundError) {
        setNotFound(true);
      } else {
        failedLoadRef.current = {
          chapter: chapterNumber,
          xpath: scrollToXpath,
        };
        setError(
          err instanceof ApiError || err instanceof Error
            ? err.message
            : t.book.loadChapterFailed
        );
        console.error('Error fetching chapter:', err);
      }
    } finally {
      setLoading(false);
    }
  };

  // Start the last local chapter alongside the account progress request.
  // Wait for the merge before rendering or saving either position.
  useEffect(() => {
    let active = true;
    const init = async () => {
      const local = initialProgress;
      const preload = local.timestamp
        ? fetchChapterData(local.chapter)
        : undefined;
      // The cloud may pick another chapter, leaving this promise unused.
      preload?.catch(() => {});
      const { merged, source, completed } = await fetchAndMergeProgress(
        bookUuid,
        local
      );
      if (!active) return;
      if (source === 'cloud') {
        try {
          localStorage.setItem(PROGRESS_KEY(bookUuid), JSON.stringify(merged));
        } catch {
          // A blocked local cache doesn't invalidate the cloud position.
        }
      }
      setIsCompleted(completed);
      setCurrentChapter(merged.chapter);
      setTargetXpath(merged.xpath);
      setInitialShowOriginal(merged.showOriginal);
      await loadChapter(
        merged.chapter,
        merged.xpath,
        merged.chapter === local.chapter ? preload : undefined
      );
    };
    void init();
    return () => {
      active = false;
    };
  }, [bookUuid, initialProgress]);

  // Flush current reading position to localStorage AND backend on page exit or tab hide
  useEffect(() => {
    let flushed = false;
    const flushProgress = () => {
      // A session that never successfully displayed a chapter has nothing
      // trustworthy to save — beaconing here would overwrite good cloud
      // progress with a stale/broken position (seen after a chapter
      // renumbering: the error page's unload beacon kept restoring the
      // dead chapter number).
      if (flushed || !hasLoadedChapterRef.current) return;
      if (currentXpathRef.current) {
        flushed = true;
        saveProgress(currentChapter, currentXpathRef.current);

        // Also flush to backend using sendBeacon for reliability
        const progressPercent = computeReadingProgress(
          chapters,
          currentChapter,
          chapterFractionRef.current
        );
        // sendBeacon is reliable even during page unload (sends POST);
        // it also carries a save that is still waiting to be retried.
        progressSyncRef.current?.flushWithBeacon({
          readingProgress: progressPercent,
          chapterNumber: currentChapter,
          paragraphXpath: currentXpathRef.current,
        });
      }
    };

    // Mobile browsers can fire both events for one suspension, in either order.
    const reset = () => {
      flushed = false;
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') flushProgress();
      else reset();
    };

    window.addEventListener('pagehide', flushProgress);
    window.addEventListener('pageshow', reset);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      window.removeEventListener('pagehide', flushProgress);
      window.removeEventListener('pageshow', reset);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      if (progressTimerRef.current) {
        clearTimeout(progressTimerRef.current);
      }
    };
  }, [currentChapter, saveProgress, bookUuid, chapters]);

  const handleShare = useCallback(async () => {
    const response = await fetch(`/api/book/${bookUuid}/share`, {
      method: 'POST',
    });
    if (response.ok) {
      // The reader's Share page shows the new link with a Copy button.
      const data = (await response.json()) as { token: string };
      setShareToken(data.token);
    } else {
      throw new Error(t.book.createShareFailed);
    }
  }, [bookUuid]);

  const handleRevokeShare = useCallback(async () => {
    const response = await fetch(`/api/book/${bookUuid}/share`, {
      method: 'DELETE',
    });
    if (response.ok) {
      setShareToken(null);
    } else {
      throw new Error(t.book.revokeShareFailed);
    }
  }, [bookUuid]);

  // Wrapper for manual chapter navigation (no xpath) - must be before early returns.
  // Returns the Promise so the reader can await it inside document.startViewTransition().
  // Manual navigation invalidates any pending "return to reading" position.
  const handleLoadChapter = useCallback(
    (chapterNumber: number) => {
      setReturnStack([]);
      return loadChapter(chapterNumber);
    },
    [bookUuid]
  );

  // Follow an internal link (footnote jump / cross-reference) — remembers
  // where the reader was so the floating chip can take them back.
  const handleNavigateInternal = useCallback(
    (chapterNumber: number, xpath: string) => {
      setReturnStack((stack) =>
        [
          ...stack,
          { chapter: currentChapter, xpath: currentXpathRef.current },
        ].slice(-5)
      );
      loadChapter(chapterNumber, xpath);
    },
    [bookUuid, currentChapter]
  );

  const handleReturnToReading = useCallback(() => {
    setReturnStack((stack) => {
      const top = stack[stack.length - 1];
      if (top) {
        loadChapter(top.chapter, top.xpath);
      }
      return stack.slice(0, -1);
    });
  }, [bookUuid]);

  if (notFound) {
    return (
      <ReaderStatus
        title={t.book.notFoundTitle}
        actions={
          <button
            className="reader-status-btn reader-status-btn-primary"
            onClick={onBackToShelf}
          >
            {t.reader.backToShelf}
          </button>
        }
      >
        {t.book.notFoundMessage}
      </ReaderStatus>
    );
  }

  if (error) {
    return (
      <ReaderStatus
        title={t.book.loadChapterFailed}
        detail={error !== t.book.loadChapterFailed ? error : undefined}
        actions={
          <>
            <button
              className="reader-status-btn reader-status-btn-primary"
              onClick={() => {
                const target = failedLoadRef.current ?? {
                  chapter: currentChapter,
                };
                setError(null);
                loadChapter(target.chapter, target.xpath);
              }}
            >
              {t.errors.tryAgain}
            </button>
            <button className="reader-status-btn" onClick={onBackToShelf}>
              {t.reader.backToShelf}
            </button>
          </>
        }
      >
        {t.book.loadFailedMessage}
      </ReaderStatus>
    );
  }

  if (loading && !chapterContent) {
    return <ReaderStatus>{t.book.loadingContent}</ReaderStatus>;
  }

  if (!chapterContent) return null;

  return (
    <div className="App">
      <BilingualReaderV2
        rawHtml={chapterContent.rawHtml}
        translations={chapterContent.translations}
        styles={chapterContent.styles}
        title={chapterContent.title}
        author={chapterContent.author}
        currentChapter={currentChapter}
        totalChapters={chapters.length}
        chapters={chapters}
        onLoadChapter={handleLoadChapter}
        isLoading={loading}
        bookUuid={bookUuid}
        languagePair={chapterContent.languagePair ?? undefined}
        onBackToShelf={onBackToShelf}
        // Reading status is per account; signed out there is nothing to save.
        onMarkComplete={user ? handleMarkComplete : undefined}
        isCompleted={isCompleted}
        isOwner={isOwner}
        shareToken={shareToken}
        onShare={handleShare}
        onRevokeShare={handleRevokeShare}
        initialXpath={targetXpath}
        onProgressChange={handleProgressChange}
        initialShowOriginal={initialShowOriginal ?? true}
        onShowOriginalChange={handleShowOriginalChange}
        onNavigateInternal={handleNavigateInternal}
        fetchChapter={fetchChapterData}
      />
      {toastNode}
      {returnStack.length > 0 && (
        <button className="return-chip" onClick={handleReturnToReading}>
          {t.reader.returnToReading}
        </button>
      )}
    </div>
  );
}

export default AppV2;
