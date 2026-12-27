import React, { useCallback, useEffect, useState } from 'react';
import BookShelf from './components/BookShelf';
import AppV2 from './AppV2';
import SharedBookView from './components/SharedBookView';
import ErrorBoundary from './components/ErrorBoundary';
import ReaderStatus from './components/ReaderStatus';
import { UserProvider, useUser } from './contexts/UserContext';
import { useI18n } from './i18n';
import { forgetBook, launchBook, type LastBook } from './utils/pwa-resume';
import './App.css';

type Route =
  | { kind: 'shelf' }
  | { kind: 'shared'; token: string }
  | { kind: 'book'; uuid: string; resumed?: boolean }
  | { kind: 'resume'; book: LastBook }
  | { kind: 'unknown' };

function currentRoute(): Route {
  const path = window.location.pathname;
  if (path === '/') return { kind: 'shelf' };
  const shared = path.match(/^\/shared\/([^/]+)$/);
  if (shared) return { kind: 'shared', token: shared[1] };
  const book = path.match(/^\/(?:v2\/)?book\/([^/]+)$/);
  if (book) return { kind: 'book', uuid: book[1] };
  return { kind: 'unknown' };
}

// Only the initial bare Home Screen launch may resume. Confirm the account
// before putting a saved book in history or requesting its contents.
function ResumeReader({
  book,
  onResolve,
}: {
  book: LastBook;
  onResolve: (uuid: string | null) => void;
}) {
  const { user, loading, authUnavailable, refreshUser } = useUser();
  const { t } = useI18n();
  useEffect(() => {
    if (!loading && !authUnavailable) {
      onResolve((user?.id ?? null) === book.userId ? book.uuid : null);
    }
  }, [user, loading, authUnavailable, book, onResolve]);

  if (!authUnavailable)
    return <ReaderStatus>{t.book.loadingContent}</ReaderStatus>;
  return (
    <ReaderStatus
      title={t.pwa.checkAccountFailed}
      actions={
        <>
          <button
            className="reader-status-btn reader-status-btn-primary"
            onClick={refreshUser}
          >
            {t.errors.tryAgain}
          </button>
          <button className="reader-status-btn" onClick={() => onResolve(null)}>
            {t.reader.backToShelf}
          </button>
        </>
      }
    >
      {t.book.loadFailedMessage}
    </ReaderStatus>
  );
}

function App() {
  const [route, setRoute] = useState<Route>(() => {
    const book = launchBook();
    return book ? { kind: 'resume', book } : currentRoute();
  });
  // Keep an existing shelf mounted behind the reader, but skip the whole
  // shelf (including WebGL and artwork) on a direct or resumed book launch.
  const [shelfOpened, setShelfOpened] = useState(route.kind === 'shelf');

  const syncFromUrl = useCallback(() => {
    const next = currentRoute();
    if (next.kind === 'shelf') {
      forgetBook();
      setShelfOpened(true);
    }
    setRoute(next);
  }, []);

  useEffect(() => {
    window.addEventListener('popstate', syncFromUrl);
    return () => window.removeEventListener('popstate', syncFromUrl);
  }, [syncFromUrl]);

  useEffect(() => {
    if (route.kind === 'unknown') window.location.replace('/');
  }, [route.kind]);

  const openBook = useCallback((uuid: string | null, resumed = false) => {
    if (!uuid) {
      forgetBook();
      setShelfOpened(true);
      setRoute({ kind: 'shelf' });
      return;
    }
    window.history.pushState({}, '', `/book/${uuid}`);
    setRoute({ kind: 'book', uuid, resumed });
  }, []);

  const resolveLaunch = useCallback(
    (uuid: string | null) => openBook(uuid, true),
    [openBook]
  );
  const backToShelf = useCallback(() => {
    window.history.pushState({}, '', '/');
    syncFromUrl();
  }, [syncFromUrl]);

  if (route.kind === 'shared') {
    return (
      <ErrorBoundary>
        <SharedBookView shareToken={route.token} />
      </ErrorBoundary>
    );
  }
  if (route.kind === 'unknown') return null;

  const onShelf = route.kind === 'shelf';
  return (
    <ErrorBoundary>
      <UserProvider>
        {route.kind === 'resume' && (
          <ResumeReader book={route.book} onResolve={resolveLaunch} />
        )}
        {(onShelf || shelfOpened) && (
          <div className={onShelf ? 'App' : 'App App-shelf-away'}>
            <BookShelf onSelectBook={openBook} active={onShelf} />
          </div>
        )}
        {route.kind === 'book' && (
          <AppV2
            key={route.uuid}
            bookUuid={route.uuid}
            onBackToShelf={backToShelf}
            resumed={route.resumed}
          />
        )}
      </UserProvider>
    </ErrorBoundary>
  );
}

export default App;
