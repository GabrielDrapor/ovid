import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import App from '../../../src/App';
import { launchBook, rememberBook } from '../../../src/utils/pwa-resume';
import { PROGRESS_KEY } from '../../../src/utils/reading-progress';

vi.mock('../../../src/components/BookShelf', () => ({
  default: () => <div>Library</div>,
}));
vi.mock('../../../src/components/SharedBookView', () => ({
  default: () => <div>Shared</div>,
}));
vi.mock('../../../src/components/BilingualReaderV2', () => ({
  default: ({
    currentChapter,
    initialXpath,
    initialShowOriginal,
    onBackToShelf,
    onProgressChange,
  }: any) => (
    <div>
      <span>
        {currentChapter} {initialXpath}{' '}
        {initialShowOriginal ? 'original' : 'translation'}
      </span>
      <button onClick={() => onProgressChange('/next', 0.5)}>Scroll</button>
      <button onClick={onBackToShelf}>Close</button>
    </div>
  ),
}));

const id = 'sample-1';
let user: number | null;
let cloud: unknown;
let missing: boolean;
const requests: string[] = [];
const start = (path = '/') => {
  history.replaceState(null, '', path);
  return render(<App />);
};

beforeEach(() => {
  requests.length = 0;
  user = 7;
  missing = false;
  cloud = null;
  localStorage.clear();
  vi.stubGlobal('matchMedia', (q: string) => ({
    matches: q === '(display-mode: standalone)',
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  vi.stubGlobal('fetch', async (input: string) => {
    requests.push(input);
    const reply = (data: unknown, status = 200) =>
      new Response(JSON.stringify(data), { status });
    if (input.endsWith('/me'))
      return reply({ user: user ? { id: user } : null });
    if (input.endsWith('/progress')) return reply({ progress: cloud });
    if (input.endsWith('/chapters')) {
      const chapters = [1, 2, 3].map((chapter_number) => ({ chapter_number }));
      return reply(missing ? {} : chapters, missing ? 404 : 200);
    }
    if (input.includes('/chapter/')) {
      const number = Number(input.split('/').pop());
      return reply(
        { uuid: id, chapterInfo: { number }, rawHtml: '<body>Text</body>' },
        missing ? 404 : 200
      );
    }
    return reply({});
  });
  localStorage.setItem(
    PROGRESS_KEY(id),
    JSON.stringify({
      chapter: 2,
      xpath: '/para',
      showOriginal: false,
      timestamp: 1000,
    })
  );
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  history.replaceState(null, '', '/');
  localStorage.clear();
});

describe('Home Screen launch', () => {
  it('cancels queued chapter downloads when the user returns to the shelf', async () => {
    const schedule = vi.fn(() => 42);
    const cancel = vi.fn();
    vi.stubGlobal('requestIdleCallback', schedule);
    vi.stubGlobal('cancelIdleCallback', cancel);
    rememberBook(id, 7);
    start();
    await screen.findByText('2 /para translation');
    expect(schedule).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByText('Close'));
    expect(cancel).toHaveBeenCalledWith(42);
    expect(requests.filter((url) => url.includes('/chapter/'))).toEqual([
      '/api/v2/book/' + id + '/chapter/2',
    ]);
  });

  it('saves once per suspension even when pagehide and visibilitychange both fire', async () => {
    const sendBeacon = vi.fn(() => true);
    vi.stubGlobal('navigator', { onLine: true, language: 'en', sendBeacon });
    const visibility = vi.spyOn(document, 'visibilityState', 'get');
    start('/book/' + id);
    await screen.findByText('2 /para translation');
    fireEvent.click(screen.getByText('Scroll'));
    visibility.mockReturnValue('hidden');
    fireEvent(document, new Event('visibilitychange'));
    fireEvent(window, new Event('pagehide'));
    expect(sendBeacon).toHaveBeenCalledTimes(1);
    expect(JSON.parse(localStorage.getItem(PROGRESS_KEY(id))!)).toMatchObject({
      chapter: 2,
      xpath: '/next',
      showOriginal: false,
    });
    visibility.mockReturnValue('visible');
    fireEvent(window, new Event('pageshow'));
    fireEvent(window, new Event('pagehide'));
    expect(sendBeacon).toHaveBeenCalledTimes(2);
  });

  it('reopens the last successful chapter, paragraph and language without loading the shelf', async () => {
    const first = start('/book/' + id);
    await screen.findByText('2 /para translation');
    fireEvent.click(screen.getByText('Scroll'));
    first.unmount();
    requests.length = 0;
    start();
    expect(screen.queryByText('Library')).toBeNull();
    await screen.findByText('2 /next translation');
    expect(location.pathname).toBe('/book/' + id);
    expect(requests.filter((p) => p.endsWith('/progress'))).toHaveLength(1);
    expect(requests).not.toContain('/api/books');
    fireEvent.click(screen.getByText('Close'));
    expect(location.pathname).toBe('/');
    expect(launchBook()).toBeNull();
  });

  it('merges newer cloud progress before showing a locally prefetched chapter', async () => {
    rememberBook(id, 7);
    cloud = {
      chapter_number: 3,
      paragraph_xpath: '/new',
      show_original: 1,
      updated_at: '2026-06-01 00:00:00',
    };
    start();
    await screen.findByText('3 /new original');
    expect(requests).toContain('/api/v2/book/' + id + '/chapter/2');
    expect(JSON.parse(localStorage.getItem(PROGRESS_KEY(id))!)).toMatchObject({
      chapter: 3,
      xpath: '/new',
      showOriginal: true,
    });
  });

  it.each([null, 8])(
    'does not open the previous account’s book for user %s',
    async (other) => {
      rememberBook(id, 7);
      user = other;
      start();
      await screen.findByText('Library');
      expect(requests.some((u) => u.includes(id))).toBe(false);
      expect(launchBook()).toBeNull();
    }
  );

  it('forgets a removed book after one unsuccessful automatic restore', async () => {
    rememberBook(id, 7);
    missing = true;
    start();
    await screen.findByText('Library');
    expect(launchBook()).toBeNull();
    expect(location.pathname).toBe('/');
  });

  it('leaves payment returns, share links, and regular browser visits alone', async () => {
    rememberBook(id, 7);
    const pay = start('/?payment=cancelled');
    await screen.findByText('Library');
    pay.unmount();
    const shared = start('/shared/abc');
    expect(screen.getByText('Shared')).toBeInTheDocument();
    shared.unmount();
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    start();
    await waitFor(() =>
      expect(screen.getByText('Library')).toBeInTheDocument()
    );
    expect(requests.some((u) => u.includes(id))).toBe(false);
  });
});
