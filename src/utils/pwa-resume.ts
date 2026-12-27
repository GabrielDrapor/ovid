// The installed app starts at / after the OS discards its page. Keep only a
// pointer here. Chapter, paragraph and language already live in reading-progress.
const KEY = 'ovid_pwa_reader';

export interface LastBook {
  uuid: string;
  userId: number | null;
}

function standalone(): boolean {
  return (
    (navigator as Navigator & { standalone?: boolean }).standalone === true ||
    !!window.matchMedia?.('(display-mode: standalone)').matches
  );
}

export function launchBook(): LastBook | null {
  if (
    !standalone() ||
    location.pathname !== '/' ||
    location.search ||
    location.hash
  )
    return null;

  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const book: LastBook = JSON.parse(raw);
    if (
      typeof book?.uuid === 'string' &&
      /^[\w-]+$/.test(book.uuid) &&
      (book.userId === null || Number.isSafeInteger(book.userId))
    )
      return book;
  } catch {
    // Storage can be blocked or cleared independently of cookies.
  }
  return null;
}

export function rememberBook(uuid: string, userId: number | null): void {
  if (!standalone()) return;
  try {
    localStorage.setItem(KEY, JSON.stringify({ uuid, userId }));
  } catch {
    // Reading still works without storage.
  }
}

export function forgetBook(): void {
  if (!standalone()) return;
  try {
    localStorage.removeItem(KEY);
  } catch {
    // Best effort, as above.
  }
}
