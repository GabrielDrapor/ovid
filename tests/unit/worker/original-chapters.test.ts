/** @vitest-environment node */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SqliteDatabase } from '../../../server/db';
import {
  prepareOriginalChapter,
  saveOriginalParts,
} from '../../../services/translator/src/original-chapter';
import { getChapterContentV2, searchBookV2 } from '../../../src/worker/db';

let db: SqliteDatabase;

beforeEach(() => {
  db = new SqliteDatabase(':memory:');
  db.exec(readFileSync('database/schema_v2.sql', 'utf8'));
  db.exec(`
    ALTER TABLE chapters_v2 ADD COLUMN text_nodes_json TEXT;
    INSERT INTO books_v2 (id, uuid, title, language_pair)
    VALUES (1, 'test', 'Dictionary', 'zh-none');
  `);
});

afterEach(() => db.close());

const node = (text: string, orderIndex: number) => ({
  text,
  orderIndex,
  xpath: `/body[1]/p[${orderIndex + 1}]`,
  html: `<em>${text}</em>`,
});

async function store(chapter: number, html: string, texts: string[]) {
  const parts = prepareOriginalChapter(html, texts.map(node));
  await db
    .prepare(
      `INSERT INTO chapters_v2 (book_id, chapter_number, title, original_title,
                             raw_html, order_index, text_nodes_json)
     VALUES (1, ?, 'Section', 'Section', ?, ?, ?)`
    )
    .bind(chapter, parts.html, chapter, parts.nodes)
    .run();
  const adapter = {
    async run(sql: string, params: unknown[] = []) {
      await db
        .prepare(sql)
        .bind(...params)
        .run();
    },
  };
  await saveOriginalParts(adapter, 1, chapter, parts);
  return parts;
}

describe('original-only chapter storage', () => {
  it('keeps small originals inline and leaves HTML out of the search index', async () => {
    const parts = await store(1, '<p><em>辞典</em></p>', ['辞典']);
    expect(parts.htmlParts).toEqual([]);
    expect(parts.searchParts).toEqual([]);
    expect(JSON.parse(parts.nodes!)).toEqual([
      { xpath: '/body[1]/p[1]', text: '辞典', orderIndex: 0 },
    ]);
    expect((await getChapterContentV2(db, 1, 'test')).rawHtml).toBe(parts.html);
  });

  it('round-trips large original HTML and paginates across legacy and split indexes', async () => {
    const legacy = node('检索旧章', 0);
    await db
      .prepare(
        `INSERT INTO chapters_v2 (book_id, chapter_number, title, original_title,
                              raw_html, order_index, text_nodes_json)
       VALUES (1, 1, 'Old', 'Old', ?, 1, ?)`
      )
      .bind(legacy.html, JSON.stringify([legacy]))
      .run();
    const texts = ['检索' + '字'.repeat(599994) + '𠮷', '检索下一段', '末段'];
    const html = texts.map((text) => `<p>${text}</p>`).join('');
    const parts = await store(2, html, texts);
    expect(parts.html).toBeNull();
    expect(parts.nodes).toBeNull();
    expect(parts.searchParts.length).toBeGreaterThan(1);
    for (const part of [...parts.htmlParts, ...parts.searchParts]) {
      expect(Buffer.byteLength(part)).toBeLessThan(2_000_000);
      expect(Buffer.from(part).toString()).toBe(part);
    }
    expect((await getChapterContentV2(db, 2, 'test')).rawHtml).toBe(html);
    const hits = await searchBookV2(db, 'test', '%检索%', 1);
    expect(hits?.map((r) => r.chapter_number)).toEqual([1, 2]); // limit + 1
    expect(await searchBookV2(db, 'test', '%检索%', 1, 2)).toMatchObject([
      { chapter_number: 2, xpath: '/body[1]/p[2]', original_text: texts[1] },
    ]);
    await db.prepare('DELETE FROM chapters_v2 WHERE book_id = 1').run();
    expect(
      await db.prepare('SELECT 1 FROM original_chapter_parts').first()
    ).toBeNull();
  });

  it('can move just the index out of a large but readable chapter', async () => {
    const text = '文'.repeat(380_000) + '末尾';
    const parts = await store(1, `<p>${text}</p>`, [text]);
    expect(parts.htmlParts).toEqual([]);
    expect(parts.searchParts).toHaveLength(1);
    expect(await searchBookV2(db, 'test', '%末尾%', 10)).toHaveLength(1);
  });
});
