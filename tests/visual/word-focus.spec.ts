import { expect, test } from '@playwright/test';

test('English focus follows the displayed paragraph and stays adjustable after a jump', async ({
  page,
}) => {
  await page.addInitScript(() => {
    localStorage.setItem('ovid_onboarding_seen', '1');
    localStorage.setItem('ovid-locale', 'en');
  });
  await page.route('https://fonts.googleapis.com/**', (route) =>
    route.fulfill({ contentType: 'text/css', body: '' })
  );
  await page.route('**/api/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/chapters')) {
      return route.fulfill({
        json: [1, 2].map((chapter_number) => ({
          chapter_number,
          title: 'Book',
        })),
      });
    }
    if (path.includes('/chapter/')) {
      const number = Number(path.split('/').pop());
      return route.fulfill({
        json: {
          uuid: 'focus',
          title: 'Book',
          author: 'Author',
          languagePair: 'en-zh',
          chapterInfo: { number, title: 'Book' },
          rawHtml: `<p>Reading chapter ${number}.</p>
            <p><a href="#next" data-ov-chapter="2" data-ov-xpath="/body[1]/p[1]">Continue</a></p>`,
          translations: [
            {
              xpath: '/body[1]/p[1]',
              original_text: `Reading chapter ${number}.`,
              translated_text: '阅读 Ovid。',
            },
          ],
        },
      });
    }
    return route.fulfill({ json: { user: null } });
  });

  const button = (name: string) =>
    page.getByRole('button', { name, exact: true });
  const setLevel = async (level: string) => {
    await button('Menu').click();
    await button('Typography').click();
    await button(level).click();
    await page.keyboard.press('Escape');
  };
  await page.goto('/book/focus');
  const first = page.locator('.epub-content p').first();
  const starts = first.locator('[data-ov-focus]');
  await expect(first).toHaveText('Reading chapter 1.');
  await expect(starts).toHaveCount(0);
  await setLevel('Strong');
  await expect(starts.first()).toHaveText('Read');
  await starts.first().click();
  await expect(first).toHaveText('阅读 Ovid。');
  await expect(starts).toHaveCount(0);
  await page.getByRole('link', { name: 'Continue' }).click();
  await expect(first).toHaveText('Reading chapter 2.');
  await expect(button('Return to reading')).toBeVisible();
  // On mobile the return chip used to cover the Typography menu item.
  await setLevel('Light');
  await expect(starts.first()).toHaveText('Re');
  await page.reload();
  await expect(starts.first()).toHaveText('Re');
});
