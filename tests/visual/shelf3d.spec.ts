import { test, expect } from '@playwright/test';

// Headless Chromium needs a software WebGL context for the 3D shelf.
// Keep this local to these tests so the classic 2D snapshots render as usual.
test.use({ launchOptions: { args: ['--use-angle=swiftshader'] } });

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

test('3d closet view renders a WebGL canvas by default', async ({ page }) => {
  await page.route('**/api/v2/books', (route) =>
    route.fulfill({ json: [book] })
  );
  await page.goto('/');

  // The closet is lazy-loaded; wait for its canvas to appear.
  await expect(page.locator('.closet3d-root canvas')).toBeVisible({
    timeout: 15000,
  });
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
  const lettering = await page.evaluate(() => Reflect.get(window, 'lettering'));
  expect(lettering).toEqual(
    expect.arrayContaining([
      'FR·ZH',
      'SAINT-EXUPÉRY',
      'FR → ZH',
      book.author,
      book.original_title,
    ])
  );
});
