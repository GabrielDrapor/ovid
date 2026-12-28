import type { ContentItemV2 } from './book-parser.js';
import type { D1Client } from './d1-client.js';

// Leave space for titles, keys and SQLite row overhead under D1's 2 MB limit.
const ROW_BYTES = 1_800_000;

function* pieces(text: string, length: number) {
  let start = 0;
  while (start < text.length) {
    let end = Math.min(text.length, start + length);
    if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1])) end--;
    yield text.slice(start, end);
    start = end;
  }
}

// Search needs the text and its location, never a second copy of the HTML.
// Keep each array independently searchable with json_each, in reading order.
export function* searchParts(nodes: ContentItemV2[]) {
  let entries: string[] = [];
  let bytes = 2;
  for (const { xpath, text, orderIndex } of nodes) {
    const entry = JSON.stringify({ xpath, text, orderIndex });
    const size = Buffer.byteLength(entry);
    if (bytes + size > ROW_BYTES && entries.length) {
      yield '[' + entries.join(',') + ']';
      entries = [];
      bytes = 2;
    }
    if (size + 2 > ROW_BYTES) {
      // Even one unbroken paragraph can exceed a row. Split its index only,
      // allowing six bytes for each escaped control character in JSON.
      for (const part of pieces(text, 250_000)) {
        yield JSON.stringify([{ xpath, text: part, orderIndex }]);
      }
    } else {
      entries.push(entry);
      bytes += size + 1;
    }
  }
  if (entries.length) yield '[' + entries.join(',') + ']';
}

export function prepareOriginalChapter(html: string, nodes: ContentItemV2[]) {
  const htmlBytes = Buffer.byteLength(html);
  const search = Array.from(searchParts(nodes));
  const inline =
    search.length <= 1 &&
    htmlBytes + Buffer.byteLength(search[0] || '[]') <= ROW_BYTES;
  const splitHtml = htmlBytes > ROW_BYTES;
  return {
    html: splitHtml ? null : html,
    nodes: inline ? search[0] || '[]' : null,
    // Preserve a single logical chapter and all of its original XPaths.
    htmlParts: splitHtml ? Array.from(pieces(html, 600_000)) : [],
    searchParts: inline ? [] : search,
  };
}

export async function saveOriginalParts(
  db: Pick<D1Client, 'run'>,
  bookId: number,
  chapter: number,
  parts: ReturnType<typeof prepareOriginalChapter>
) {
  for (const kind of ['html', 'search'] as const) {
    const chunks = kind === 'html' ? parts.htmlParts : parts.searchParts;
    for (const [index, content] of chunks.entries()) {
      await db.run(
        `INSERT INTO original_chapter_parts (chapter_id, kind, part_index, content)
         SELECT id, ?, ?, ? FROM chapters_v2 WHERE book_id = ? AND chapter_number = ?
         ON CONFLICT (chapter_id, kind, part_index) DO UPDATE SET content = excluded.content`,
        [kind, index, content, bookId, chapter]
      );
    }
  }
}
