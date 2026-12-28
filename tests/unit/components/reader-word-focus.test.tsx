import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import BilingualReaderV2, {
  TYPOGRAPHY_KEY,
} from '../../../src/components/BilingualReaderV2';
import { en } from '../../../src/i18n/en';
import {
  applyWordFocus,
  clearWordFocus,
  WordFocus,
} from '../../../src/reader/wordFocus';

const starts = (el: Element) =>
  Array.from(
    el.querySelectorAll('[data-ov-focus]'),
    (node) => node.textContent
  );

describe('English word starts', () => {
  it.each([
    [1, 'C'],
    [2, 'Conv'],
    [3, 'Conver'],
    [4, 'Conversa'],
  ] as const)(
    'uses fixation strength %i without bolding a whole short word',
    (fixationStrength, prefix) => {
      const root = document.createElement('p');
      root.lang = 'en';
      root.textContent = 'Conversation at I’m';
      applyWordFocus(root, {
        wordFocus: 'light',
        saccadeInterval: 0,
        fixationStrength,
      });
      expect(starts(root)).toEqual([prefix, 'a', 'I']);
    }
  );

  it.each([
    [0, 'abcdefgh'],
    [1, 'aceg'],
    [2, 'adg'],
    [3, 'ae'],
  ] as const)(
    'skips %i eligible words at a time and restarts each paragraph',
    (saccadeInterval, initials) => {
      const root = document.createElement('div');
      root.lang = 'en';
      root.innerHTML = `<p>alpha <a href="#a">beta</a> c<em>harlie</em><sup>note</sup>
      <code>code</code> <span lang="fr">mot</span> delta<br><q>echo</q> fox<wbr>trot golf
      <strong>bold</strong> a 123 hotel</p><p>india</p>`;
      const html = root.innerHTML;
      applyWordFocus(root, {
        wordFocus: 'strong',
        saccadeInterval,
        fixationStrength: 1,
      });
      expect(starts(root)).toEqual([...initials, 'i']);
      clearWordFocus(root);
      expect(root.innerHTML).toBe(html);
    }
  );

  it('preserves spelling, inline formatting, links, and the exact text on copy', () => {
    const root = document.createElement('div');
    root.lang = 'en-US';
    root.innerHTML = `<p>“Reading <em>well</em> isn't <a href="#end">hard</a>.”
      rock-solid, she’s right. A 50% test_1 café naïve e\u0301lan 中文
      https://example.com/path me@example.com</p>`;
    const html = root.innerHTML;
    const text = root.textContent;
    const link = root.querySelector('a');
    applyWordFocus(root, { wordFocus: 'strong', saccadeInterval: 0 });
    expect(starts(root)).toEqual([
      'Read',
      'we',
      'is',
      'ha',
      'ro',
      'sol',
      'sh',
      'rig',
    ]);
    expect(root.textContent).toBe(text);
    expect(root.querySelector('a')).toBe(link);
    clearWordFocus(root);
    expect(root.innerHTML).toBe(html);
    expect(root.querySelector('a')).toBe(link);
  });

  it('treats a word split by inline formatting as one word', () => {
    const root = document.createElement('div');
    root.lang = 'en';
    root.innerHTML = '<p><span>R</span>ea<em>ding</em> in <i>rain</i>fall.</p>';
    const html = root.innerHTML;
    applyWordFocus(root, { wordFocus: 'strong', saccadeInterval: 0 });
    expect(starts(root)).toEqual(['R', 'ea', 'd', 'i', 'rain']);
    // The suffix after <i>rain</i> gets the lighter weight as well.
    expect(root.querySelector('i + [data-ov-focus-run]')).toHaveTextContent(
      'fall.'
    );
    clearWordFocus(root);
    expect(root.innerHTML).toBe(html);
  });

  it('respects language boundaries and leaves code, notes, and diagrams alone', () => {
    const root = document.createElement('div');
    root.lang = 'zh';
    root.innerHTML = `
      <p>Ovid 词典</p>
      <p lang="en">Reading <span lang="fr">un roman</span> <em xml:lang="de">Buch</em>
        <code>example</code><sup>footnote</sup><a data-ov-note>note</a>
        <strong>Important</strong><svg><text>diagram</text></svg>
      </p><pre lang="en">another example</pre>`;
    applyWordFocus(root, { wordFocus: 'light', saccadeInterval: 0 });
    expect(starts(root)).toEqual(['Re']);
    expect(root.querySelectorAll('[data-ov-focus-run]')).toHaveLength(1);
    expect(root.querySelector('[data-ov-focus-run]')).toHaveTextContent(
      'Reading'
    );
  });
});

const base = {
  rawHtml: '<p>Reading <em>well</em>.</p><p>Evening.</p>',
  translations: [
    {
      xpath: '/body[1]/p[1]',
      original_text: 'Reading well.',
      translated_text: '读好 Ovid。',
    },
    {
      xpath: '/body[1]/p[2]',
      original_text: 'Evening.',
      translated_text: '晚上。',
    },
  ],
  languagePair: 'en-zh',
  title: 'Book',
  author: 'Author',
  currentChapter: 1,
  totalChapters: 1,
  chapters: [],
  onLoadChapter: vi.fn(),
  isLoading: false,
};

const openTypography = () => {
  fireEvent.click(screen.getByRole('button', { name: en.reader.menu }));
  fireEvent.click(screen.getByRole('button', { name: en.reader.typography }));
};
const option = (level: WordFocus) =>
  within(screen.getByRole('group', { name: en.reader.wordFocus })).getByRole(
    'button',
    { name: en.reader.wordFocusLevels[level] }
  );
const ready = () => act(() => vi.advanceTimersByTime(110));
const interval = () =>
  screen.getByRole('slider', { name: en.reader.saccadeInterval });
const strength = () =>
  screen.getByRole('slider', { name: en.reader.fixationStrength });

describe('reader word focus', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        observe() {}
        disconnect() {}
      }
    );
    localStorage.clear();
    localStorage.setItem('ovid_onboarding_seen', '1');
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('starts off, persists on original-only books, and resets with typography', () => {
    const props = { ...base, translations: [], languagePair: 'en-none' };
    const view = render(<BilingualReaderV2 {...props} />);
    ready();
    openTypography();
    expect(option('off')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByRole('slider')).toBeNull();
    expect(starts(view.container)).toEqual([]);
    fireEvent.click(option('strong'));
    expect(starts(view.container)).toEqual(['Read', 'we', 'Even']);
    view.unmount();
    const again = render(<BilingualReaderV2 {...props} />);
    ready();
    expect(starts(again.container)).toEqual(['Read', 'we', 'Even']);
    openTypography();
    fireEvent.click(
      screen.getByRole('button', { name: en.reader.resetToDefault })
    );
    expect(starts(again.container)).toEqual([]);
    expect(again.container.querySelector('[data-ov-focus-run]')).toBeNull();
    expect(again.container.querySelector('em')?.innerHTML).toBe('well');
  });

  it('keeps manually tuned lengths and intervals across weights, flips and reloads', () => {
    const view = render(<BilingualReaderV2 {...base} />);
    ready();
    openTypography();
    fireEvent.click(option('light'));
    expect(interval()).toHaveValue('0');
    expect(strength()).toHaveValue('2');
    fireEvent.click(option('strong'));
    expect(strength()).toHaveValue('3');
    fireEvent.change(interval(), { target: { value: '1' } });
    expect(starts(view.container)).toEqual(['Read', 'Even']);
    const first = view.container.querySelector('.epub-content p')!;
    fireEvent.click(first);
    fireEvent.change(strength(), { target: { value: '4' } });
    fireEvent.click(option('light'));
    expect(starts(view.container)).toEqual(['Eveni']);
    expect(first).toHaveTextContent('读好 Ovid。');
    fireEvent.click(first);
    expect(starts(first)).toEqual(['Readi']);
    view.unmount();
    const again = render(<BilingualReaderV2 {...base} />);
    ready();
    expect(starts(again.container)).toEqual(['Readi', 'Eveni']);
    openTypography();
    fireEvent.click(option('off'));
    expect(screen.queryByRole('slider')).toBeNull();
    fireEvent.click(option('strong'));
    expect(interval()).toHaveValue('1');
    expect(strength()).toHaveValue('4');
    fireEvent.click(
      screen.getByRole('button', { name: en.reader.resetToDefault })
    );
    fireEvent.click(option('light'));
    expect(interval()).toHaveValue('0');
    expect(strength()).toHaveValue('2');
    expect(starts(again.container)).toEqual(['Re', 'w', 'Ev']);
  });

  it('falls back to the saved preset for invalid slider values', () => {
    localStorage.setItem(
      TYPOGRAPHY_KEY,
      JSON.stringify({
        wordFocus: 'strong',
        saccadeInterval: 1.5,
        fixationStrength: 5,
      })
    );
    const { container } = render(<BilingualReaderV2 {...base} />);
    ready();
    openTypography();
    expect(interval()).toHaveValue('0');
    expect(strength()).toHaveValue('3');
    expect(starts(container)).toEqual(['Read', 'we', 'Even']);
  });

  it.each(['fr-none', 'zh-none', 'es-zh', undefined])(
    'does not offer the setting or decorate Latin text for %s',
    (languagePair) => {
      localStorage.setItem(
        TYPOGRAPHY_KEY,
        JSON.stringify({ wordFocus: 'strong' })
      );
      const { container } = render(
        <BilingualReaderV2 {...base} languagePair={languagePair} />
      );
      ready();
      openTypography();
      expect(screen.queryByText(en.reader.wordFocus)).toBeNull();
      expect(screen.queryByRole('slider')).toBeNull();
      expect(starts(container)).toEqual([]);
    }
  );

  it('preserves individual flips through strength changes and full-chapter switches', () => {
    const { container } = render(<BilingualReaderV2 {...base} />);
    ready();
    openTypography();
    fireEvent.click(option('light'));
    const first = container.querySelector('.epub-content p')!;
    fireEvent.click(first.querySelector('[data-ov-focus]')!);
    expect(first).toHaveTextContent('读好 Ovid。');
    fireEvent.click(option('strong'));
    expect(starts(container)).toEqual(['Even']);
    fireEvent.click(first);
    expect(starts(first)).toEqual(['Read', 'we']);
    expect(first.querySelector('em')).toHaveTextContent('well');
    fireEvent.click(screen.getByRole('button', { name: en.common.back }));
    fireEvent.click(
      screen.getByRole('button', { name: en.reader.showTranslation })
    );
    expect(starts(container)).toEqual([]);
    fireEvent.click(
      screen.getByRole('button', { name: en.reader.showOriginal })
    );
    expect(starts(container)).toEqual(['Read', 'we', 'Even']);
  });

  it('also works on an English translation and ignores Latin names in the original', () => {
    localStorage.setItem(
      TYPOGRAPHY_KEY,
      JSON.stringify({ wordFocus: 'strong' })
    );
    const { container } = render(
      <BilingualReaderV2
        {...base}
        languagePair="zh-en"
        rawHtml="<p>Ovid 词典</p>"
        translations={[
          {
            xpath: '/body[1]/p[1]',
            original_text: 'Ovid 词典',
            translated_text: 'Ovid dictionary',
          },
        ]}
      />
    );
    ready();
    const first = container.querySelector('.epub-content p')!;
    expect(starts(first)).toEqual([]);
    fireEvent.click(first);
    expect(starts(first)).toEqual(['Ov', 'dicti']);
    fireEvent.click(first);
    expect(starts(first)).toEqual([]);
  });

  it('keeps a foreign paragraph unstyled and registers each toggle only once after remounting', () => {
    localStorage.setItem(
      TYPOGRAPHY_KEY,
      JSON.stringify({ wordFocus: 'light' })
    );
    const props = {
      ...base,
      rawHtml: '<p xml:lang="fr">Une promenade.</p><p>Evening.</p>',
    };
    const view = (loading: boolean) => (
      <React.StrictMode>
        <BilingualReaderV2
          {...props}
          translations={[...base.translations]}
          isLoading={loading}
        />
      </React.StrictMode>
    );
    const { container, rerender } = render(view(false));
    expect(starts(container)).toEqual(['Ev']);
    rerender(view(true));
    rerender(view(false));
    rerender(view(false));
    expect(starts(container)).toEqual(['Ev']);
    const last = container.querySelector('.epub-content p:last-child')!;
    fireEvent.click(last);
    expect(last).toHaveTextContent('晚上。');
    fireEvent.click(last);
    expect(starts(last)).toEqual(['Ev']);
    openTypography();
    fireEvent.click(option('off'));
    expect(last.innerHTML).toBe('Evening.');
  });
});
