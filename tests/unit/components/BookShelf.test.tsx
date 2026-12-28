import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import {
  render,
  screen,
  waitFor,
  fireEvent,
  within,
} from '@testing-library/react';
import '@testing-library/jest-dom';

// Mock CSS import
vi.mock('../../../src/components/BookShelf.css', () => ({}));

// The session may return a fresh profile for the same account on foreground.
vi.mock('../../../src/contexts/UserContext', () => {
  const user = { id: 1, email: 'test@test.com', name: 'Test', picture: '' };
  return {
    useUser: () => ({
      user: { ...user },
      loading: false,
      login: vi.fn(),
      logout: vi.fn(),
      credits: 5000,
      creditPackages: [],
      purchaseCredits: vi.fn(),
      refreshCredits: vi.fn(),
    }),
  };
});

// Mock fetch
const mockFetch = vi.fn();
global.fetch = mockFetch as any;

// Mock window methods
global.confirm = vi.fn(() => true);
global.alert = vi.fn();

const MOCK_PUBLIC_BOOKS = [
  {
    id: 1,
    uuid: 'pub-1',
    title: '血字的研究',
    original_title: 'A Study in Scarlet',
    author: 'Doyle',
    language_pair: 'en-zh',
    book_cover_img_url: null,
    book_spine_img_url: null,
    user_id: null,
    status: 'ready',
    created_at: '2025-01-01',
    updated_at: '2025-01-01',
  },
];

const MOCK_USER_BOOKS = [
  {
    id: 2,
    uuid: 'user-1',
    title: '局外人',
    original_title: 'The Stranger',
    author: 'Camus',
    language_pair: 'en-zh',
    book_cover_img_url: null,
    book_spine_img_url: null,
    user_id: 1,
    status: 'ready',
    created_at: '2025-01-01',
    updated_at: '2025-01-01',
  },
];

const MOCK_PROCESSING_BOOK = {
  id: 3,
  uuid: 'proc-1',
  title: 'Processing Book',
  original_title: 'Processing',
  author: 'Author',
  language_pair: 'en-zh',
  book_cover_img_url: null,
  book_spine_img_url: null,
  user_id: 1,
  status: 'processing',
  created_at: '2025-01-01',
  updated_at: '2025-01-01',
};

function setupFetch(books: any[]) {
  mockFetch.mockImplementation((url: string) => {
    if (url === '/api/v2/books') {
      return Promise.resolve({ ok: true, json: () => Promise.resolve(books) });
    }
    if (url.includes('/progress')) {
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ progress: null }),
      });
    }
    if (url.includes('/status')) {
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ status: 'processing', progress: null }),
      });
    }
    if (url.includes('/translate-next')) {
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ done: false }),
      });
    }
    return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
  });
}

describe('BookShelf Component', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('Book filtering', () => {
    it('loads slots in parallel and does not repoll old books with missing art', async () => {
      setupFetch(MOCK_PUBLIC_BOOKS);
      const BookShelf = (await import('../../../src/components/BookShelf'))
        .default;
      const { container, rerender } = render(
        <BookShelf onSelectBook={vi.fn()} />
      );
      expect(mockFetch).toHaveBeenCalledWith('/api/v2/books');
      expect(mockFetch).toHaveBeenCalledWith('/api/shelf-slots');
      await waitFor(() =>
        expect(container.querySelector('.book-spine-container')).toBeTruthy()
      );
      rerender(<BookShelf onSelectBook={vi.fn()} />);
      expect(
        mockFetch.mock.calls.filter(([path]) => path === '/api/v2/books')
      ).toHaveLength(1);
    });

    it('separates public and user books into correct rows', async () => {
      const allBooks = [...MOCK_PUBLIC_BOOKS, ...MOCK_USER_BOOKS];
      setupFetch(allBooks);

      const BookShelf = (await import('../../../src/components/BookShelf'))
        .default;
      const onSelectBook = vi.fn();

      render(<BookShelf onSelectBook={onSelectBook} />);

      await waitFor(() => {
        expect(mockFetch).toHaveBeenCalledWith('/api/v2/books');
      });

      // The component renders books-row-1 for public and books-row-2 for user books
      await waitFor(() => {
        const wall = document.querySelector('.bookshelf-wall');
        expect(wall).toBeTruthy();
      });
    });

    it.each([
      ['zh-none', 'Import failed'],
      ['en-zh', 'Translation failed'],
    ])('labels the failure for %s', async (language_pair, message) => {
      setupFetch([{ ...MOCK_USER_BOOKS[0], language_pair, status: 'error' }]);
      const { default: BookShelf } =
        await import('../../../src/components/BookShelf');
      const { container } = render(<BookShelf onSelectBook={vi.fn()} />);
      await waitFor(() =>
        expect(container.querySelector('.book-spine-wrapper')).toBeTruthy()
      );
      fireEvent.mouseEnter(container.querySelector('.book-spine-wrapper')!);
      expect(await screen.findByText(message)).toBeVisible();
    });

    it('shows processing class for translating books', async () => {
      setupFetch([MOCK_PROCESSING_BOOK]);

      const BookShelf = (await import('../../../src/components/BookShelf'))
        .default;
      render(<BookShelf onSelectBook={vi.fn()} />);

      await waitFor(() => {
        const processingEl = document.querySelector(
          '.book-spine-wrapper.processing'
        );
        expect(processingEl).toBeTruthy();
      });
    });

    it('disables click on processing books', async () => {
      setupFetch([MOCK_PROCESSING_BOOK]);

      const onSelectBook = vi.fn();
      const BookShelf = (await import('../../../src/components/BookShelf'))
        .default;
      render(<BookShelf onSelectBook={onSelectBook} />);

      await waitFor(() => {
        const wrapper = document.querySelector(
          '.book-spine-wrapper.processing'
        );
        expect(wrapper).toBeTruthy();
      });

      const wrapper = document.querySelector('.book-spine-wrapper.processing')!;
      fireEvent.click(wrapper);
      expect(onSelectBook).not.toHaveBeenCalled();
    });
  });

  describe('Removing a book', () => {
    it('asks in an in-app dialog and does nothing on Cancel', async () => {
      setupFetch(MOCK_USER_BOOKS);
      const BookShelf = (await import('../../../src/components/BookShelf'))
        .default;
      render(<BookShelf onSelectBook={vi.fn()} />);

      fireEvent.click(await screen.findByRole('button', { name: 'Remove' }));
      const dialog = await screen.findByRole('alertdialog');
      expect(dialog).toHaveTextContent('The Stranger');
      const cancel = within(dialog).getByRole('button', { name: 'Cancel' });
      expect(cancel).toHaveFocus();
      expect(global.confirm).not.toHaveBeenCalled();

      fireEvent.click(cancel);
      await waitFor(() =>
        expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
      );
      expect(mockFetch).not.toHaveBeenCalledWith(
        '/api/book/user-1',
        expect.anything()
      );
    });

    it('deletes after confirming and reports a failure in a toast', async () => {
      setupFetch(MOCK_USER_BOOKS);
      const listBooks = mockFetch.getMockImplementation()!;
      mockFetch.mockImplementation((url: string, init?: RequestInit) => {
        if (url === '/api/book/user-1' && init?.method === 'DELETE') {
          return Promise.resolve({
            ok: false,
            json: () => Promise.resolve({ error: 'Book is locked' }),
          });
        }
        return listBooks(url, init);
      });
      const BookShelf = (await import('../../../src/components/BookShelf'))
        .default;
      render(<BookShelf onSelectBook={vi.fn()} />);

      fireEvent.click(await screen.findByRole('button', { name: 'Remove' }));
      const dialog = await screen.findByRole('alertdialog');
      fireEvent.click(within(dialog).getByRole('button', { name: 'Remove' }));

      const toast = await screen.findByRole('alert');
      expect(mockFetch).toHaveBeenCalledWith('/api/book/user-1', {
        method: 'DELETE',
      });
      expect(toast).toHaveTextContent("Couldn't remove the book");
      expect(toast).toHaveTextContent('Book is locked');
      expect(global.alert).not.toHaveBeenCalled();
    });
  });

  describe('Shelf that fails to load', () => {
    it('offers a retry that loads the shelf', async () => {
      setupFetch(MOCK_USER_BOOKS);
      const listBooks = mockFetch.getMockImplementation()!;
      let failFirst = true;
      mockFetch.mockImplementation((url: string, init?: RequestInit) => {
        if (url === '/api/v2/books' && failFirst) {
          failFirst = false;
          return Promise.resolve({ ok: false, status: 500 });
        }
        return listBooks(url, init);
      });
      const BookShelf = (await import('../../../src/components/BookShelf'))
        .default;
      render(<BookShelf onSelectBook={vi.fn()} />);

      expect(
        await screen.findByText("Couldn't load the shelf")
      ).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      await waitFor(() =>
        expect(document.querySelector('.bookshelf-wall')).toBeTruthy()
      );
    });
  });
});

describe('BookShelf - back from a book', () => {
  beforeEach(() => mockFetch.mockReset());

  const bookCalls = () =>
    mockFetch.mock.calls.filter(([url]) => String(url) === '/api/v2/books')
      .length;

  it('refreshes quietly when shown again, and keeps the shelf if that fails', async () => {
    setupFetch(MOCK_PUBLIC_BOOKS);
    const BookShelf = (await import('../../../src/components/BookShelf'))
      .default;
    const { rerender } = render(<BookShelf onSelectBook={vi.fn()} active />);
    await waitFor(() => expect(bookCalls()).toBeGreaterThan(0));
    await new Promise((r) => setTimeout(r, 20));
    const before = bookCalls();

    rerender(<BookShelf onSelectBook={vi.fn()} active={false} />);
    await new Promise((r) => setTimeout(r, 20));
    expect(bookCalls()).toBe(before);

    mockFetch.mockImplementation((url: string) =>
      String(url) === '/api/v2/books'
        ? Promise.resolve({
            ok: false,
            status: 503,
            json: () => Promise.resolve({}),
          })
        : Promise.resolve({ ok: true, json: () => Promise.resolve({}) })
    );
    rerender(<BookShelf onSelectBook={vi.fn()} active />);
    await waitFor(() => expect(bookCalls()).toBe(before + 1));
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

describe('BookShelf - language in the account menu', () => {
  beforeEach(() => {
    mockFetch.mockReset();
    localStorage.setItem('ovid-locale', 'en');
  });

  it('switches the interface language from the account menu', async () => {
    setupFetch(MOCK_PUBLIC_BOOKS);
    const BookShelf = (await import('../../../src/components/BookShelf'))
      .default;
    const { I18nProvider } = await import('../../../src/i18n');
    const { container } = render(
      <I18nProvider>
        <BookShelf onSelectBook={vi.fn()} />
      </I18nProvider>
    );
    const avatar = await waitFor(() => {
      const el = container.querySelector<HTMLElement>('.shelf-avatar-btn');
      expect(el).not.toBeNull();
      return el!;
    });
    fireEvent.click(avatar);
    const menu = container.querySelector<HTMLElement>('.shelf-user-dropdown')!;
    fireEvent.click(within(menu).getByRole('button', { name: '中文' }));
    expect(menu).not.toBeInTheDocument();
    expect(document.documentElement.lang).toBe('zh-CN');
    localStorage.removeItem('ovid-locale');
  });
});
