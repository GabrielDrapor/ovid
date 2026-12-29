import { expect, test } from '@playwright/test';
import { PREVIEW_HTML } from '../../services/translator/src/cover-preview';

test('cover preview displays EPUB metadata as text and clears stale results', async ({
  page,
}) => {
  const title = 'Exploring <canvas> & <svg>';
  const author = 'Sam <Lee>';
  const rgb = { r: 220, g: 10, b: 20 };
  const key = 'cloth <red>';
  let hasCover = true;
  await page.route('**/preview', (route) => {
    if (route.request().method() === 'GET') {
      return route.fulfill({ contentType: 'text/html', body: PREVIEW_HTML });
    }
    return route.fulfill({
      json: {
        title,
        author,
        spineTitle: '<canvas>',
        spineThickness: 1,
        chosenColor: hasCover ? key : 'gray',
        dominant: hasCover ? rgb : null,
        candidates: hasCover ? [{ key, rgb, distance: 12 }] : [],
        originalCover: hasCover ? 'data:,' : null,
        spine: 'data:,',
        spineTinted: hasCover ? 'data:,' : null,
        tint: hasCover ? rgb : null,
      },
    });
  });
  await page.goto('/preview');
  await page.locator('input[type=file]').setInputFiles({
    name: 'sample.epub',
    mimeType: 'application/epub+zip',
    buffer: Buffer.from('mocked EPUB'),
  });
  const compose = page.getByRole('button', { name: 'Compose' });
  await compose.click();
  await expect(page.locator('#status')).toContainText('Composed');
  const meta = page.locator('#meta');
  await expect(meta).toContainText(title);
  await expect(meta).toContainText(author);
  await expect(meta).toContainText('spine title: <canvas>');
  await expect(meta.locator('canvas, svg, lee')).toHaveCount(0);
  await expect(page.locator('tr.chosen')).toContainText(key);
  await expect(page.locator('#results img')).toHaveCount(3);
  hasCover = false;
  await compose.click();
  await expect(meta).toContainText('No embedded cover');
  await expect(page.locator('#candidates table')).toHaveCount(0);
  await expect(page.locator('#results img')).toHaveCount(1);
});
