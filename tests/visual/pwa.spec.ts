import { expect, test } from '@playwright/test';

test('installed app survives a cold relaunch and a temporary session failure', async ({
  context,
  page,
}) => {
  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'standalone', { value: true });
    localStorage.setItem('ovid_onboarding_seen', '1');
    sessionStorage.setItem(
      'loads',
      String(Number(sessionStorage.getItem('loads')) + 1)
    );
  });

  let sessionFailures = 0;
  let offline = false;
  const calls: string[] = [];
  await context.route('**/api/**', (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() === 'GET') calls.push(path);
    if (offline) return route.abort('internetdisconnected');
    if (path === '/api/auth/me') {
      if (sessionFailures > 0) {
        sessionFailures--;
        return route.fulfill({ status: 503, json: {} });
      }
      return route.fulfill({ json: { user: { id: 24, name: 'Reader' } } });
    }
    if (path.endsWith('/progress')) {
      return route.fulfill({
        json: {
          progress: {
            chapter_number: 2,
            paragraph_xpath: '/body[1]/p[1]',
            show_original: 0,
            updated_at: '2026-01-02 00:00:00',
          },
        },
      });
    }
    if (path.endsWith('/chapters')) {
      return route.fulfill({
        json: [1, 2].map((chapter_number) => ({
          chapter_number,
          title: 'Chapter ' + chapter_number,
        })),
      });
    }
    if (path.includes('/chapter/')) {
      const number = Number(path.split('/').pop());
      return route.fulfill({
        json: {
          uuid: 'pwa-book',
          title: 'Reader',
          originalTitle: 'Reader',
          author: 'Test',
          ownerId: 24,
          languagePair: 'en-zh',
          chapterInfo: { number, title: 'Chapter ' + number },
          rawHtml: '<body><p>Reading chapter ' + number + '</p></body>',
          translations: [
            {
              xpath: '/body[1]/p[1]',
              original_text: 'Reading chapter ' + number,
              translated_text: '正在阅读第 ' + number + ' 章',
            },
          ],
        },
      });
    }
    return route.fulfill({ json: {} });
  });
  await context.route('https://fonts.googleapis.com/**', (route) =>
    route.fulfill({ contentType: 'text/css', body: '' })
  );
  await page.goto('/book/pwa-book');
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await expect(page.locator('.reader-content-v2')).toContainText(
    '正在阅读第 2 章'
  );
  expect(await page.evaluate(() => sessionStorage.getItem('loads'))).toBe('1');
  expect(calls.filter((p) => p.endsWith('/progress'))).toHaveLength(1);
  const urls = await page.evaluate(async () => {
    const key = (await caches.keys()).find((k) => k.startsWith('ovid-shell-'));
    if (!key) return [];
    return (await (await caches.open(key)).keys()).map(
      (r) => new URL(r.url).pathname
    );
  });
  expect(urls).toContain('/');
  expect(urls.some((p) => p.endsWith('.chunk.js'))).toBe(true);
  expect(urls.every((p) => p === '/' || p.startsWith('/static/'))).toBe(true);
  await page.close();

  // Relaunch from the Home Screen with the existing storage.
  calls.length = 0;
  sessionFailures = 1;
  const reopened = await context.newPage();
  const shell = await reopened.goto('/');
  expect(shell?.fromServiceWorker()).toBe(true);
  await expect(reopened.locator('.reader-content-v2')).toContainText(
    '正在阅读第 2 章'
  );
  await expect(reopened).toHaveURL(/\/book\/pwa-book$/);
  expect(calls.filter((p) => p === '/api/auth/me')).toHaveLength(2);
  expect(calls).not.toContain('/api/v2/books');
  expect(calls).not.toContain('/api/books');
  await reopened.close();

  offline = true;
  await context.setOffline(true);
  const reconnecting = await context.newPage();
  await reconnecting.goto('/');
  await expect(reconnecting.locator('.reader-status-actions')).toBeVisible();
  await expect(reconnecting.locator('.shelf-signin-btn')).toHaveCount(0);
  offline = false;
  await context.setOffline(false);
  await expect(reconnecting.locator('.reader-content-v2')).toContainText(
    '正在阅读第 2 章'
  );
  await reconnecting.goBack();
  await expect(reconnecting).toHaveURL(/\/$/);
  await expect(reconnecting.locator('.bookshelf-wall')).toBeVisible();
  await reconnecting.reload();
  await expect(reconnecting.locator('.bookshelf-wall')).toBeVisible();
});
