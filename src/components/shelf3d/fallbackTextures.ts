import type { PlacedBook } from './layout';
import type { Book } from './types';
import { seededRandom } from './woodTexture';

// ---------------------------------------------------------------------------
// Generated book art for missing or unavailable spine and cover images.
// ---------------------------------------------------------------------------

/** Cloths from the same family blend together when seen from a distance.
 *  Keep insertion order stable since it determines the UUID-to-cloth mapping. */
export const SPINE_FAMILY: Record<string, string> = {
  '#B3202A': 'red',
  '#ECEAE4': 'paper',
  '#1A1A1A': 'black',
  '#232226': 'black',
  '#2F63A6': 'blue',
  '#383D63': 'blue',
  '#3E5A49': 'green',
  '#6B3A2E': 'brown',
  '#7A5B3A': 'brown',
  '#EFE6D2': 'paper',
};
export const SPINE_COLORS = Object.keys(SPINE_FAMILY);

/** Accent bands. One that is too close to the cloth falls back to the ink. */
export const BAND_COLORS = [
  '#F4F2ED',
  '#2A6FB5',
  '#C8372D',
  '#C6D93B',
  '#BFC6CF',
  '#C9A0B5',
  '#D9A42B',
  '#5B8FD0',
  '#6E6A2E',
  '#B23A2E',
] as const;

const LIGHT_INK = '#F4F2ED';
const DARK_INK = '#161514';

export interface BookPalette {
  /** Cloth: spine, cover and back. */
  bg: string;
  /** Ink printed on the cloth. */
  fg: string;
  /** Accent band at the head of the spine and the top of the cover. */
  band: string;
  /** Language code printed on the band. */
  bandInk: string;
}

/** FNV-1a, so the same book always gets the same colors. */
function hashString(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** WCAG relative luminance of a #rrggbb color. */
export function luminance(hex: string): number {
  const n = parseInt(hex.slice(1), 16);
  const ch = [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff].map((v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
}

export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

function inkOn(bg: string): string {
  if (contrastRatio(bg, LIGHT_INK) >= 4.5) return LIGHT_INK;
  if (contrastRatio(bg, DARK_INK) >= 4.5) return DARK_INK;
  // A sampled real spine can land between the two stock ink shades.
  return luminance(bg) > 0.18 ? '#000000' : '#FFFFFF';
}

/** A missing cover can take its cloth from a successfully loaded spine. */
export function bookPalette(seed: string, cloth?: string): BookPalette {
  const h = hashString(seed);
  const bg = cloth ?? SPINE_COLORS[h % SPINE_COLORS.length];
  const fg = inkOn(bg);
  let band: string = BAND_COLORS[(h >>> 8) % BAND_COLORS.length];
  if (contrastRatio(band, bg) < 1.8) band = fg;
  const bandInk = contrastRatio(band, bg) >= 4.5 ? bg : inkOn(band);
  return { bg, fg, band, bandInk };
}

/** Use actual positions, including legacy shelves with no physical slots.
 *  Avoid the last two families so a string of collisions can't produce ABAB. */
export function shelfClothColors(
  placements: readonly Pick<PlacedBook, 'uuid' | 'row' | 'x'>[]
): Map<string, string> {
  const out = new Map<string, string>();
  const ordered = placements.slice().sort((a, b) => a.row - b.row || a.x - b.x);
  const recent: string[] = [];
  let lastRow: number | undefined;
  for (const { uuid, row } of ordered) {
    if (row !== lastRow) recent.length = 0;
    lastRow = row;
    const h = hashString(uuid);
    let bg = SPINE_COLORS[h % SPINE_COLORS.length];
    if (recent.includes(SPINE_FAMILY[bg])) {
      const choices = SPINE_COLORS.filter(
        (c) => !recent.includes(SPINE_FAMILY[c])
      );
      // A different slice of the hash spreads collisions across all available cloths.
      bg = choices[(h >>> 24) % choices.length];
    }
    out.set(uuid, bg);
    recent.push(SPINE_FAMILY[bg]);
    if (recent.length > 2) recent.shift();
  }
  return out;
}

export function shelfTitle(
  book: Pick<Book, 'original_title' | 'title'>
): string {
  return book.original_title?.trim() || book.title;
}

/** Original-only books have "none" as their target language. */
function languageCodes(pair?: string | null): string[] {
  const [from, to] = (pair ?? '').trim().toUpperCase().split('-');
  if (!from) return [];
  return !to || to === 'NONE' ? [from] : [from, to];
}

export function languageKicker(pair?: string | null): string {
  return languageCodes(pair).join(' → ');
}

const CJK_RE = /[぀-ヿ㐀-鿿豈-﫿가-힯]/;

/** Mostly Chinese/Japanese/Korean: printed upright down the spine. */
export function isMostlyCJK(text: string): boolean {
  const chars = Array.from(text.replace(/\s/g, ''));
  if (chars.length === 0) return false;
  const cjk = chars.filter((c) => CJK_RE.test(c)).length;
  return cjk / chars.length >= 0.5;
}

/** Head-band code: "en-zh" → "EN·ZH", "ja-none" → "JA". */
export function spineLanguageCode(pair?: string | null): string {
  return languageCodes(pair)
    .map((code) => code.slice(0, 3))
    .join('·');
}

const NAME_SUFFIX_RE = /^(jr|sr|ii|iii|iv)\.?$/i;

/**
 * Ways to print an author on a spine, longest first: the full name, then
 * the surname alone, the way real spines do it when room runs out.
 */
export function authorCandidates(author: string): string[] {
  const full = author.trim().replace(/\s+/g, ' ');
  if (!full) return [];
  if (isMostlyCJK(full)) return [full];
  let surname: string;
  if (full.includes(',')) {
    surname = full.split(',')[0].trim();
  } else {
    const words = full.split(' ');
    let last = words.length - 1;
    if (last > 0 && NAME_SUFFIX_RE.test(words[last])) last--;
    surname = words[last];
  }
  return surname && surname !== full ? [full, surname] : [full];
}

/**
 * Break `text` at a space into two lines that each fit `maxWidth`, as even
 * as possible. Null when there is no such break.
 */
export function splitTwoLines(
  text: string,
  maxWidth: number,
  measure: (t: string) => number
): [string, string] | null {
  const words = text.trim().split(/\s+/);
  let best: [string, string] | null = null;
  let bestWidth = Infinity;
  for (let i = 1; i < words.length; i++) {
    const a = words.slice(0, i).join(' ');
    const firstWidth = measure(a);
    if (firstWidth > maxWidth) break;
    const b = words.slice(i).join(' ');
    const w = Math.max(firstWidth, measure(b));
    if (w <= maxWidth && w < bestWidth) {
      best = [a, b];
      bestWidth = w;
    }
  }
  return best;
}

function setTracking(ctx: CanvasRenderingContext2D, px: number) {
  const c = ctx as CanvasRenderingContext2D & { letterSpacing?: string };
  if ('letterSpacing' in c) c.letterSpacing = `${px}px`;
}

const SERIF = 'Georgia, "Songti SC", "Noto Serif CJK SC", serif';
const SANS =
  'system-ui, -apple-system, "Segoe UI", "PingFang SC", "Noto Sans CJK SC", sans-serif';
const MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';

/**
 * Print `text` along a spine, centered in the run [top, top + len].
 * Latin text is turned to read bottom-to-top; CJK is stacked upright.
 */
function drawSpineText(
  ctx: CanvasRenderingContext2D,
  candidates: string | string[],
  cx: number,
  top: number,
  len: number,
  opts: {
    sizes: number[];
    weight: number;
    family: string;
    tracking?: number;
    /** Sizes to try on two lines before anything is cut short. */
    wrapSizes?: number[];
  }
) {
  const options = (
    Array.isArray(candidates) ? candidates : [candidates]
  ).filter(Boolean);
  const text = options[0];
  if (!text || len <= 0) return;
  if (isMostlyCJK(text)) {
    const chars = Array.from(text.replace(/\s+/g, ''));
    const minSize = opts.sizes[opts.sizes.length - 1];
    const capacity = Math.max(1, Math.floor(len / (minSize * 1.08)));
    const wrapSize = chars.length > capacity ? opts.wrapSizes?.[0] : undefined;
    const columns = wrapSize ? 2 : 1;
    const rows = Math.min(capacity, Math.ceil(chars.length / columns));
    const size = Math.min(wrapSize ?? opts.sizes[0], len / (rows * 1.08));
    const step = size * 1.08;
    const shown = chars.slice(0, rows * columns);
    if (chars.length > shown.length) shown[shown.length - 1] = '…';
    ctx.font = `${opts.weight} ${size}px ${opts.family}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const start = top + (len - (rows - 1) * step) / 2;
    // Vertical columns read from right to left.
    shown.forEach((ch, i) => {
      const column = (columns - 1) / 2 - Math.floor(i / rows);
      ctx.fillText(ch, cx + column * size * 1.15, start + (i % rows) * step);
    });
    return;
  }
  ctx.save();
  ctx.translate(cx, top + len / 2);
  ctx.rotate(-Math.PI / 2);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  if (opts.tracking) setTracking(ctx, opts.tracking);
  const measure = (t: string) => ctx.measureText(t).width;
  const setSize = (size: number) => {
    ctx.font = `${opts.weight} ${size}px ${opts.family}`;
  };
  const draw = (lines: string[], size: number) => {
    const step = size * 1.12;
    lines.forEach((line, i) =>
      ctx.fillText(line, 0, (i - (lines.length - 1) / 2) * step)
    );
  };

  try {
    for (const option of options) {
      for (const size of opts.sizes) {
        setSize(size);
        if (measure(option) <= len) return draw([option], size);
      }
      for (const size of opts.wrapSizes ?? []) {
        setSize(size);
        const lines = splitTwoLines(option, len, measure);
        if (lines) return draw(lines, size);
      }
    }
    const size = opts.sizes[opts.sizes.length - 1];
    setSize(size);
    // Preserve a long surname by tightening the spaced capitals first.
    if (opts.tracking) setTracking(ctx, 1);
    const shortest = options[options.length - 1];
    const lines = opts.wrapSizes
      ? wrapText(ctx, shortest, len, 2)
      : [fitText(shortest, len, measure)];
    draw(lines, size);
  } finally {
    ctx.restore();
  }
}

/** Average color of a loaded image, darkened a touch — used as the cloth
 * color for a book's back cover and page-edge rims. */
export function averageColor(
  img: CanvasImageSource & { width: number; height: number },
  fallback = '#3a3026'
): string {
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 6;
    canvas.height = 6;
    const ctx = canvas.getContext('2d');
    if (!ctx) return fallback;
    ctx.drawImage(img, 0, 0, 6, 6);
    const d = ctx.getImageData(0, 0, 6, 6).data;
    let r = 0,
      g = 0,
      b = 0;
    for (let i = 0; i < d.length; i += 4) {
      r += d[i];
      g += d[i + 1];
      b += d[i + 2];
    }
    const n = d.length / 4;
    const dim = 0.82;
    return (
      '#' +
      [r, g, b]
        .map((v) =>
          Math.round((v / n) * dim)
            .toString(16)
            .padStart(2, '0')
        )
        .join('')
    );
  } catch {
    return fallback;
  }
}

/**
 * Page-block edge texture: cream paper with fine striations (the stacked
 * sheets) and a thin cloth-colored rim where the cover boards overhang.
 * Striations run along the canvas's vertical axis, which matches both the
 * top face (lines along depth) and the fore edge (lines along height).
 */
export function makePageEdgesCanvas(cloth: string): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;

  ctx.fillStyle = '#eee2c9';
  ctx.fillRect(0, 0, 256, 256);

  // Sheet striations
  for (let x = 0; x < 256; x += 2) {
    const a = 0.05 + Math.abs(Math.sin(x * 12.9898)) * 0.1;
    ctx.fillStyle =
      x % 6 < 2 ? `rgba(120,100,70,${a})` : `rgba(255,250,236,${a})`;
    ctx.fillRect(x, 0, 1, 256);
  }
  // Soft shading toward the rims
  const shade = ctx.createLinearGradient(0, 0, 256, 0);
  shade.addColorStop(0, 'rgba(90,70,45,0.22)');
  shade.addColorStop(0.12, 'rgba(90,70,45,0)');
  shade.addColorStop(0.88, 'rgba(90,70,45,0)');
  shade.addColorStop(1, 'rgba(90,70,45,0.22)');
  ctx.fillStyle = shade;
  ctx.fillRect(0, 0, 256, 256);

  // Cloth rim: the cover boards overhanging the page block
  ctx.strokeStyle = cloth;
  ctx.lineWidth = 18;
  ctx.strokeRect(0, 0, 256, 256);

  return canvas;
}

/**
 * Ghost spine for an empty upload slot: just a plus glyph in the shelf's
 * cream ink on a transparent background. Same 112x560 aspect as a real
 * spine so it sits in the slot undistorted.
 */
export function makeUploadGhostCanvas(): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = 112;
  canvas.height = 560;
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;

  const cx = canvas.width / 2;
  const cy = canvas.height / 2;
  const arm = 16;
  // Pure white: the mesh material's color tints this per shelf theme (cream
  // on walnut, darkened on the light themes where white would vanish).
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.92)';
  ctx.lineWidth = 6;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(cx - arm, cy);
  ctx.lineTo(cx + arm, cy);
  ctx.moveTo(cx, cy - arm);
  ctx.lineTo(cx, cy + arm);
  ctx.stroke();

  return canvas;
}

// Share a small, seamless weave across every binding. Vary the thread
// weights so the highlight doesn't read as a regular grid at shelf scale.
let clothWeave: CanvasPattern | null = null;
function paintCloth(ctx: CanvasRenderingContext2D, palette: BookPalette) {
  if (!clothWeave) {
    const tile = document.createElement('canvas');
    tile.width = tile.height = 96;
    const weave = tile.getContext('2d');
    if (weave) {
      const rand = seededRandom('book-cloth');
      for (let i = 0; i < tile.width; i++) {
        weave.fillStyle = i % 2 ? '#fff' : '#000';
        weave.globalAlpha = 0.01 + 0.04 * rand();
        weave.fillRect(i, 0, 1, tile.height);
        weave.globalAlpha = 0.015 + 0.05 * rand();
        weave.fillRect(0, i, tile.width, 1);
      }
      clothWeave = ctx.createPattern(tile, 'repeat');
    }
  }
  const { width, height } = ctx.canvas;
  const bandH = Math.round(height / 14);
  ctx.fillStyle = palette.bg;
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = palette.band;
  ctx.fillRect(0, 0, width, bandH);
  if (clothWeave) {
    ctx.fillStyle = clothWeave;
    ctx.fillRect(0, 0, width, height);
  }
  return bandH;
}

interface BookLettering {
  title: string;
  author: string;
  languagePair: string;
}

/** Cloth spine with a language band, a title and the author's name. */
export function makeSpineCanvas(
  { title, author, languagePair }: BookLettering,
  palette: BookPalette,
  hasSticker = false
): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  const W = 112;
  const H = 560;
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;

  const bandH = paintCloth(ctx, palette);
  const code = spineLanguageCode(languagePair);
  if (code) {
    ctx.fillStyle = palette.bandInk;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    setTracking(ctx, 1);
    for (const size of [17, 15, 13]) {
      ctx.font = `700 ${size}px ${MONO}`;
      if (ctx.measureText(code).width <= W - 16 || size === 13) break;
    }
    ctx.fillText(code, W / 2, bandH / 2 + 1);
    setTracking(ctx, 0);
  }

  // Author at the tail, title in the run between.
  const authorText = (author || '').trim();
  const authorLen = authorText ? (hasSticker ? 132 : 150) : 0;
  const titleTop = bandH + 22;
  // The failure sticker covers the bottom 18% plus height jitter.
  const bottom = H - (hasSticker ? 116 : 22);
  const titleLen = bottom - titleTop - (authorLen ? authorLen + 14 : 0);

  ctx.fillStyle = palette.fg;
  drawSpineText(ctx, title.trim(), W / 2, titleTop, titleLen, {
    sizes: [40, 34, 29, 25],
    weight: 600,
    family: SERIF,
    wrapSizes: [30, 26],
  });

  if (authorText) {
    ctx.globalAlpha = 0.75;
    const cjk = isMostlyCJK(authorText);
    drawSpineText(
      ctx,
      authorCandidates(authorText).map((a) => (cjk ? a : a.toUpperCase())),
      W / 2,
      bottom - authorLen,
      authorLen,
      {
        sizes: cjk ? [22, 18] : [16, 14],
        weight: 600,
        family: SANS,
        tracking: 3,
      }
    );
    ctx.globalAlpha = 1;
  }

  // Rounded-spine sheen: dark at both edges, a faint highlight left of center.
  const sheen = ctx.createLinearGradient(0, 0, W, 0);
  sheen.addColorStop(0, 'rgba(0,0,0,0.24)');
  sheen.addColorStop(0.3, 'rgba(255,255,255,0.08)');
  sheen.addColorStop(0.6, 'rgba(0,0,0,0)');
  sheen.addColorStop(1, 'rgba(0,0,0,0.2)');
  ctx.fillStyle = sheen;
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = 'rgba(255,255,255,0.16)';
  ctx.fillRect(2, 0, 2, H);
  ctx.fillStyle = 'rgba(0,0,0,0.22)';
  ctx.fillRect(W - 4, 0, 3, H);

  return canvas;
}

function clampProgress(progress: number): number {
  if (!Number.isFinite(progress)) return 0;
  return Math.max(0, Math.min(1, progress));
}

function isPlaceholderTitle(title: string): boolean {
  return title.trim().toLowerCase() === 'processing...';
}

/**
 * Title color on a spine still being prepared: dark ink while the pale fog
 * is thick, light print once the spine has darkened.
 */
export function processingTitleInk(progress: number): string {
  const p = clampProgress(progress);
  return p < 0.5
    ? 'rgba(58, 53, 45, 0.78)'
    : `rgba(255, 250, 240, ${(0.6 + 0.4 * p).toFixed(2)})`;
}

/**
 * Keep the longest prefix that fits with an ellipsis. Search by code point
 * so long metadata doesn't take one canvas measurement per character.
 */
export function fitText(
  text: string,
  maxWidth: number,
  measure: (t: string) => number
): string {
  if (measure(text) <= maxWidth) return text;
  const chars = Array.from(text);
  const prefix = (n: number) => chars.slice(0, n).join('').trimEnd() + '…';
  let lo = 1;
  let hi = chars.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (measure(prefix(mid)) <= maxWidth) lo = mid;
    else hi = mid - 1;
  }
  return prefix(lo);
}

export function makeProcessingSpineCanvas(
  title: string,
  progress: number
): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = 112;
  canvas.height = 560;
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;

  const p = clampProgress(progress);
  const fog = 0.62 * (1 - p);
  const blur = 8 * (1 - p);

  const grad = ctx.createLinearGradient(0, 0, canvas.width, 0);
  grad.addColorStop(0, '#4c4942');
  grad.addColorStop(0.45, '#777268');
  grad.addColorStop(1, '#393730');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Soft cloth grain and bands. Low progress keeps this intentionally out of
  // focus; high progress reveals a more book-like spine.
  ctx.save();
  ctx.filter = `blur(${blur}px)`;
  for (let y = 0; y < canvas.height; y += 18) {
    const alpha = 0.05 + Math.abs(Math.sin(y * 0.07)) * 0.04;
    ctx.fillStyle = `rgba(255, 246, 226, ${alpha * (0.4 + p)})`;
    ctx.fillRect(10, y, canvas.width - 20, 3);
  }
  const shine = ctx.createLinearGradient(0, 0, canvas.width, 0);
  shine.addColorStop(0, 'rgba(255,255,255,0)');
  shine.addColorStop(0.55, `rgba(255,255,255,${0.12 + p * 0.18})`);
  shine.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = shine;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  if (isPlaceholderTitle(title)) {
    ctx.fillStyle = `rgba(255, 250, 240, ${0.12 + p * 0.18})`;
    ctx.fillRect(canvas.width / 2 - 10, 90, 20, canvas.height - 180);
  }
  ctx.restore();

  ctx.fillStyle = `rgba(238, 232, 220, ${fog})`;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // The title is printed from the start, outside the blur and the fog, so
  // several books still being prepared can be told apart.
  if (!isPlaceholderTitle(title)) {
    const ink = processingTitleInk(p);
    ctx.save();
    ctx.translate(canvas.width / 2, canvas.height / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillStyle = ink;
    ctx.font = '600 38px Georgia, "Songti SC", serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const text = fitText(
      title,
      canvas.height - 70,
      (t) => ctx.measureText(t).width
    );
    ctx.fillText(text, 0, 0);
    ctx.restore();
  }

  ctx.strokeStyle = `rgba(255, 250, 240, ${0.18 + p * 0.3})`;
  ctx.lineWidth = 2;
  ctx.strokeRect(4, 5, canvas.width - 8, canvas.height - 10);

  return canvas;
}

export function makeProcessingCoverCanvas(
  title: string,
  author: string,
  progress: number
): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = 600;
  canvas.height = 880;
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;

  const p = clampProgress(progress);
  const fog = 0.58 * (1 - p);
  const blur = 10 * (1 - p);

  const grad = ctx.createLinearGradient(0, 0, canvas.width, canvas.height);
  grad.addColorStop(0, '#6f695f');
  grad.addColorStop(0.52, '#45423b');
  grad.addColorStop(1, '#898174');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  ctx.save();
  ctx.filter = `blur(${blur}px)`;
  ctx.strokeStyle = `rgba(255, 250, 240, ${0.22 + p * 0.36})`;
  ctx.lineWidth = 5;
  ctx.strokeRect(42, 42, canvas.width - 84, canvas.height - 84);

  if (!isPlaceholderTitle(title) && p > 0.45) {
    ctx.fillStyle = `rgba(255, 250, 240, ${(p - 0.45) / 0.55})`;
    ctx.textAlign = 'center';
    ctx.font = '600 50px Georgia, "Songti SC", serif';
    const lines = wrapText(ctx, title, canvas.width - 150);
    const startY = canvas.height / 2 - ((lines.length - 1) * 62) / 2 - 40;
    lines.forEach((line, i) => {
      ctx.fillText(line, canvas.width / 2, startY + i * 62);
    });
    if (author) {
      ctx.font = '400 30px Georgia, "Songti SC", serif';
      ctx.fillStyle = `rgba(255, 250, 240, ${0.35 + p * 0.35})`;
      ctx.fillText(author, canvas.width / 2, canvas.height - 130);
    }
  } else {
    ctx.fillStyle = `rgba(255, 250, 240, ${0.12 + p * 0.22})`;
    ctx.fillRect(150, 310, 300, 28);
    ctx.fillRect(190, 360, 220, 20);
    ctx.fillRect(230, 700, 140, 16);
  }
  ctx.restore();

  ctx.fillStyle = `rgba(238, 232, 220, ${fog})`;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  return canvas;
}

/**
 * Generated cover, set like a series edition: a band across the head in the
 * accent color, a small language kicker, the title large in serif, the
 * author at the foot, and a binding crease down the left edge.
 */
export function makeCoverCanvas(
  { title, author, languagePair }: BookLettering,
  palette: BookPalette
): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  const W = 600;
  const H = 880;
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;

  const bandH = paintCloth(ctx, palette);
  const padX = Math.round(W * 0.12);
  const maxW = W - padX * 2;
  ctx.fillStyle = palette.fg;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';

  let y = bandH + Math.round(H * 0.12);
  const kicker = languageKicker(languagePair);
  if (kicker) {
    ctx.globalAlpha = 0.7;
    ctx.font = `600 22px ${MONO}`;
    setTracking(ctx, 3);
    ctx.fillText(kicker, padX, y);
    setTracking(ctx, 0);
    ctx.globalAlpha = 1;
    y += 34;
  }

  // Try a smaller face before leaving one character alone on the last line.
  const authorText = (author || '').trim();
  let lines: string[] = [];
  let size = 66;
  for (const s of [66, 58, 50, 44]) {
    size = s;
    ctx.font = `400 ${s}px ${SERIF}`;
    lines = wrapText(ctx, title, maxW, 6);
    const widow =
      lines.length > 1 && Array.from(lines[lines.length - 1]).length === 1;
    if (lines.length <= 5 && !widow) break;
  }
  y += size;
  lines.forEach((line, i) => ctx.fillText(line, padX, y + i * size * 1.08));

  if (authorText) {
    ctx.globalAlpha = 0.85;
    ctx.font = `500 28px ${SANS}`;
    const authorLines = wrapText(ctx, authorText, maxW, 2);
    const base = H - Math.round(H * 0.1);
    authorLines.forEach((line, i) =>
      ctx.fillText(line, padX, base - (authorLines.length - 1 - i) * 36)
    );
    ctx.globalAlpha = 1;
  }

  // Binding crease at the hinge and shade at the fore edge.
  const crease = ctx.createLinearGradient(0, 0, W, 0);
  crease.addColorStop(0, 'rgba(0,0,0,0.28)');
  crease.addColorStop(0.03, 'rgba(255,255,255,0.08)');
  crease.addColorStop(0.048, 'rgba(0,0,0,0.16)');
  crease.addColorStop(0.057, 'rgba(255,255,255,0.06)');
  crease.addColorStop(0.1, 'rgba(0,0,0,0)');
  crease.addColorStop(0.88, 'rgba(0,0,0,0)');
  crease.addColorStop(1, 'rgba(0,0,0,0.08)');
  ctx.fillStyle = crease;
  ctx.fillRect(0, 0, W, H);

  return canvas;
}

export function wrapText(
  ctx: Pick<CanvasRenderingContext2D, 'measureText'>,
  text: string,
  maxWidth: number,
  maxLines = 4
): string[] {
  const lines: string[] = [];
  let current = '';
  const measure = (t: string) => ctx.measureText(t).width;
  // Break at spaces, then within a word only if it cannot fit on its own.
  // A title can mix space-separated words with long runs of CJK.
  for (const word of text.trim().split(/\s+/)) {
    const candidate = current ? current + ' ' + word : word;
    if (measure(candidate) <= maxWidth) {
      current = candidate;
      continue;
    }
    if (current) lines.push(current);
    current = '';
    for (const ch of Array.from(word)) {
      if (current && measure(current + ch) > maxWidth) {
        lines.push(current);
        current = '';
      }
      current += ch;
      if (lines.length === maxLines) {
        lines[maxLines - 1] = fitText(
          lines[maxLines - 1] + '…',
          maxWidth,
          measure
        );
        return lines;
      }
    }
  }
  if (current) lines.push(current);
  return lines;
}

/** Round warning sticker for a book whose translation failed. */
export function makeFailedStickerCanvas(): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;
  ctx.beginPath();
  ctx.arc(64, 64, 60, 0, Math.PI * 2);
  ctx.fillStyle = '#f6f1e6';
  ctx.fill();
  ctx.beginPath();
  ctx.arc(64, 64, 52, 0, Math.PI * 2);
  ctx.fillStyle = '#c4452f';
  ctx.fill();
  ctx.fillStyle = '#fffaf0';
  ctx.font = '900 76px Arial, Helvetica, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('!', 64, 68);
  return canvas;
}
