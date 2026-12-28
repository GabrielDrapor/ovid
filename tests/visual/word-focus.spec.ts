import { expect, test } from '@playwright/test';

test('Bold word starts follows the English text and stays adjustable after a jump', async ({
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
    const options = page.getByRole('group', { name: 'Bold word starts' });
    await options.getByRole('button', { name: level }).click();
    await page.keyboard.press('Escape');
  };
  await page.goto('/book/focus');
  const first = page.locator('.epub-content p').first();
  const body = first.locator('[data-ov-focus-run]').first();
  const starts = first.locator('[data-ov-focus]');
  await expect(first).toHaveText('Reading chapter 1.');
  await expect(first).toHaveCSS('font-weight', '450');
  await expect(starts).toHaveCount(0);
  await setLevel('Strong');
  await expect(starts.first()).toHaveText('Read');
  await expect(body).toHaveCSS('font-weight', '350');
  await expect(starts.first()).toHaveCSS('font-weight', '625');
  await starts.first().click();
  await expect(first).toHaveText('阅读 Ovid。');
  await expect(first).toHaveCSS('font-weight', '450');
  await expect(body).toHaveCount(0);
  await expect(starts).toHaveCount(0);
  await page.getByRole('link', { name: 'Continue' }).click();
  await expect(first).toHaveText('Reading chapter 2.');
  await expect(button('Return to reading')).toBeVisible();
  // On mobile the return chip used to cover the Typography menu item.
  await setLevel('Light');
  await expect(starts.first()).toHaveText('Re');
  await expect(body).toHaveCSS('font-weight', '350');
  await expect(starts.first()).toHaveCSS('font-weight', '550');
  await page.reload();
  await expect(starts.first()).toHaveText('Re');

  await button('Menu').click();
  await button('Typography').click();
  const interval = page.getByRole('slider', { name: 'Saccade interval' });
  const strength = page.getByRole('slider', { name: 'Fixation strength' });
  await expect(interval).toHaveValue('0');
  await expect(strength).toHaveValue('2');
  await interval.press('ArrowRight');
  await expect(interval).toHaveAttribute('aria-valuetext', '1 · Skip 1 word');
  await expect(starts).toHaveText(['Re']);
  await strength.press('End');
  await expect(starts).toHaveText(['Readi']);
  await expect(starts.first()).toHaveCSS('font-weight', '550');
  await expect(first).toHaveText('Reading chapter 2.');
  await page.reload();
  await expect(starts).toHaveText(['Readi']);
  await setLevel('Off');
  await expect(body).toHaveCount(0);
  await expect(first).toHaveCSS('font-weight', '450');
});
