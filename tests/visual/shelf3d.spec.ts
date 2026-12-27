import { test, expect } from '@playwright/test';

// Headless Chromium needs a software WebGL context for the 3D shelf.
// Keep this local to these tests so the classic 2D snapshots render as usual.
test.use({ launchOptions: { args: ['--use-angle=swiftshader'] } });

test.beforeEach(async ({ page }) => {
  await page.route('**/api/auth/me', (route) =>
    route.fulfill({ json: { user: null } })
  );
});

const book = {
  id: 1,
  uuid: 'test-book-1',
  original_title: 'Le Petit Prince',
  title: '小王子',
  author: 'Antoine de Saint-Exupéry',
  language_pair: 'fr-zh',
  book_spine_img_url: null,
  book_cover_img_url: null,
  user_id: null,
  status: 'ready',
  created_at: '2025-01-01',
  updated_at: '2025-01-01',
};

test('the default 3D shelf opens before downloading hidden covers', async ({
  page,
}) => {
  test.slow();
  await page.route('**/api/v2/books', (route) =>
    route.fulfill({
      json: [{ ...book, book_cover_img_url: '/deferred-cover.svg' }],
    })
  );
  let covers = 0;
  await page.route('**/deferred-cover.svg', (route) => {
    covers++;
    return route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="150"><rect width="100" height="150" fill="gold"/></svg>',
    });
  });
  await page.goto('/');

  const canvas = page.locator('.closet3d-root canvas');
  await expect(canvas).toBeVisible({ timeout: 15000 });
  await page.locator('.closet3d-blur-clear').waitFor({ state: 'attached' });
  expect(covers).toBe(0);
  await canvas.click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect.poll(() => covers).toBe(1);
});

test('a book with a failed spine and no cover opens with generated art', async ({
  page,
}) => {
  // Software WebGL can take a while to compile the first frame.
  test.slow();
  await page.route('**/api/v2/books', (route) =>
    route.fulfill({
      json: [{ ...book, book_spine_img_url: '/missing-spine.png' }],
    })
  );
  await page.route('**/missing-spine.png*', (route) =>
    route.fulfill({ status: 404 })
  );

  // Check the actual lettering before WebGL scales and lights the textures.
  await page.addInitScript(() => {
    const lettering: string[] = [];
    Object.assign(window, { lettering });
    const fill = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (...args) {
      lettering.push(args[0]);
      fill.apply(this, args);
    };
  });
  await page.goto('/');
  await page.locator('.closet3d-blur-clear').waitFor({ state: 'attached' });
  await page.locator('.closet3d-root canvas').click();
  await expect(
    page.getByRole('dialog').getByRole('heading', { name: book.original_title })
  ).toBeVisible();
  // The info panel and WebGL scene commit independently. Wait for both the
  // spine and the on-demand cover to have actually been painted.
  await expect
    .poll(() => page.evaluate(() => Reflect.get(window, 'lettering')))
    .toEqual(
      expect.arrayContaining([
        'FR·ZH',
        'SAINT-EXUPÉRY',
        'FR → ZH',
        book.author,
        book.original_title,
      ])
    );
});
