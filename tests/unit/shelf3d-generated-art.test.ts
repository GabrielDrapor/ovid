import { describe, it, expect } from 'vitest';
import {
  BAND_COLORS,
  SPINE_COLORS,
  SPINE_FAMILY,
  authorCandidates,
  bookPalette,
  contrastRatio,
  fitText,
  isMostlyCJK,
  languageKicker,
  shelfClothColors,
  shelfTitle,
  spineLanguageCode,
  splitTwoLines,
  wrapText,
} from '../../src/components/shelf3d/fallbackTextures';
import { layoutBooks } from '../../src/components/shelf3d/layout';

const uuids = Array.from({ length: 400 }, (_, i) => `book-${i}-${i * 7919}`);

describe('title on a generated binding', () => {
  it('uses the original title on both faces when available', () => {
    expect(
      shelfTitle({ original_title: 'The Stranger', title: '局外人' })
    ).toBe('The Stranger');
  });
  it('uses the translation when the original is empty or blank', () => {
    for (const original_title of ['', '   ']) {
      expect(shelfTitle({ original_title, title: '局外人' })).toBe('局外人');
    }
  });
});

describe('generated book colors', () => {
  it('are the same every time for the same book', () => {
    expect(bookPalette('abc')).toEqual(bookPalette('abc'));
  });

  it('come from the small palette', () => {
    for (const id of uuids) {
      const p = bookPalette(id);
      expect(SPINE_COLORS).toContain(p.bg);
      expect([...BAND_COLORS, p.fg]).toContain(p.band);
    }
  });

  it('print legibly on every cloth', () => {
    for (const bg of [...SPINE_COLORS, '#777777', '#1385a0']) {
      const p = bookPalette('sample', bg);
      expect(p.bg).toBe(bg);
      expect(contrastRatio(p.fg, p.bg)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('keep the band visible and the language code legible', () => {
    for (const id of uuids) {
      const p = bookPalette(id);
      expect(contrastRatio(p.band, p.bg)).toBeGreaterThanOrEqual(1.8);
      expect(contrastRatio(p.bandInk, p.band)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('spread a shelf across the palette', () => {
    const used = new Set(uuids.slice(0, 60).map((id) => bookPalette(id).bg));
    expect(used.size).toBeGreaterThanOrEqual(8);
  });
});

describe('language on a generated cover', () => {
  it('shows the pair', () => {
    expect(languageKicker('en-zh')).toBe('EN → ZH');
  });
  it('shows only the source when the book is not translated', () => {
    expect(languageKicker('ja-none')).toBe('JA');
  });
  it('shows nothing when unknown', () => {
    expect(languageKicker(null)).toBe('');
    expect(languageKicker('')).toBe('');
  });
});

describe('spine lettering direction', () => {
  it('stacks Chinese and Japanese upright', () => {
    expect(isMostlyCJK('异乡人')).toBe(true);
    expect(isMostlyCJK('ノルウェイの森')).toBe(true);
  });
  it('turns Latin titles on their side', () => {
    expect(isMostlyCJK('The Stranger')).toBe(false);
    expect(isMostlyCJK('')).toBe(false);
  });
});

describe('neighboring generated books', () => {
  const blues = uuids.filter(
    (id) => SPINE_FAMILY[bookPalette(id).bg] === 'blue'
  );

  it('avoids adjacent repeats and two-color alternation, even on a shelf without slots', () => {
    const layout = layoutBooks(
      blues
        .slice(0, 12)
        .map((uuid, display_order) => ({ uuid, display_order, user_id: null })),
      new Map()
    );
    expect(layout.bays).toHaveLength(0);
    const colors = shelfClothColors(layout.placements);
    const families = layout.placements.map(
      (p) => SPINE_FAMILY[colors.get(p.uuid)!]
    );
    expect(families[0]).toBe('blue');
    for (let i = 2; i < families.length; i++) {
      expect(new Set(families.slice(i - 2, i + 1)).size).toBe(3);
    }
  });

  it('uses horizontal positions within each row, leaving the source layout intact', () => {
    const [first, second, nextRow] = blues;
    const placements = [
      { uuid: second, row: 0, x: 0.6 },
      { uuid: nextRow, row: 1, x: 0 },
      { uuid: first, row: 0, x: -0.6 },
    ];
    const colors = shelfClothColors(placements);
    expect(colors.get(first)).toBe(bookPalette(first).bg);
    expect(colors.get(nextRow)).toBe(bookPalette(nextRow).bg);
    expect(SPINE_FAMILY[colors.get(second)!]).not.toBe('blue');
    expect(placements[0].uuid).toBe(second);
    expect(shelfClothColors(placements.slice().reverse())).toEqual(colors);
  });

  it('keeps the original cloth when its family is available', () => {
    const placements = uuids.map((uuid, x) => ({ uuid, row: 0, x }));
    const colors = shelfClothColors(placements);
    const recent: string[] = [];
    for (const { uuid } of placements) {
      const preferred = bookPalette(uuid).bg;
      const actual = colors.get(uuid)!;
      if (!recent.includes(SPINE_FAMILY[preferred]))
        expect(actual).toBe(preferred);
      expect(recent).not.toContain(SPINE_FAMILY[actual]);
      recent.push(SPINE_FAMILY[actual]);
      if (recent.length > 2) recent.shift();
    }
  });

  it('give every cloth a family', () => {
    for (const bg of SPINE_COLORS) expect(SPINE_FAMILY[bg]).toBeTruthy();
  });
});

describe('author on a spine', () => {
  it('falls back to the surname', () => {
    expect(authorCandidates('Antoine de Saint-Exupéry')[1]).toBe(
      'Saint-Exupéry'
    );
    expect(authorCandidates('Gabriel García Márquez')).toEqual([
      'Gabriel García Márquez',
      'Márquez',
    ]);
    expect(authorCandidates('F. Scott Fitzgerald')).toEqual([
      'F. Scott Fitzgerald',
      'Fitzgerald',
    ]);
  });
  it('skips a suffix and reads "Surname, Given"', () => {
    expect(authorCandidates('Martin Luther King Jr.')[1]).toBe('King');
    expect(authorCandidates('Doyle, Arthur Conan')[1]).toBe('Doyle');
  });
  it('leaves single names and CJK names whole', () => {
    expect(authorCandidates('Homer')).toEqual(['Homer']);
    expect(authorCandidates('村上春樹')).toEqual(['村上春樹']);
    expect(authorCandidates('  ')).toEqual([]);
  });
});

describe('title on a spine', () => {
  const measure = (t: string) => t.length * 10;
  it('splits into two even lines', () => {
    expect(
      splitTwoLines('One Hundred Years of Solitude', 200, measure)
    ).toEqual(['One Hundred', 'Years of Solitude']);
  });
  it('gives up when a line cannot fit', () => {
    expect(splitTwoLines('Supercalifragilistic', 100, measure)).toBeNull();
  });
  it('drops the space before an ellipsis', () => {
    expect(fitText('The Old Man and the Sea', 200, measure)).toBe(
      'The Old Man and the…'
    );
  });
  it('keeps supplementary characters intact when shortening a title', () => {
    expect(fitText('A𠮷B long title', 3, (t) => Array.from(t).length)).toBe(
      'A𠮷…'
    );
  });
});

describe('cover wrapping', () => {
  const ctx = {
    measureText: (t: string) =>
      ({ width: Array.from(t).length }) as TextMetrics,
  };
  it('wraps oversized words in a mixed title without losing characters', () => {
    expect(wrapText(ctx, 'Vol. 在一个非常遥远的地方', 5)).toEqual([
      'Vol.',
      '在一个非常',
      '遥远的地方',
    ]);
  });
  it('marks truncation only when some text was left out', () => {
    expect(wrapText(ctx, 'abcd efgh', 4, 2)).toEqual(['abcd', 'efgh']);
    expect(wrapText(ctx, 'abcd efgh next', 4, 2)).toEqual(['abcd', 'efg…']);
    expect(wrapText(ctx, 'abcdefghijk', 4, 2)).toEqual(['abcd', 'efg…']);
  });
});

describe('language band', () => {
  it('shows both languages compactly', () => {
    expect(spineLanguageCode('en-es')).toBe('EN·ES');
    expect(spineLanguageCode('fr-none')).toBe('FR');
    expect(spineLanguageCode(null)).toBe('');
  });
});
