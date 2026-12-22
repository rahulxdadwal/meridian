import { chromium, expect, test } from '@playwright/test';
import { resolve } from 'node:path';

test('context-menu save indexes the clicked tab with the map closed or open, without stealing focus', async () => {
  const path = resolve(process.env.MERIDIAN_TEST_BUILD ?? 'dist');
  const context = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    headless: true,
    args: [`--disable-extensions-except=${path}`, `--load-extension=${path}`],
  });
  try {
    const worker =
      context.serviceWorkers()[0] ??
      (await context.waitForEvent('serviceworker'));
    const extension = new URL('/index.html', worker.url()).href;
    await context.route('https://example.org/**', (route) => {
      const title = new URL(route.request().url()).pathname.slice(1);
      return route.fulfill({
        contentType: 'text/html',
        body: `<title>${title}</title><article><h1>${title}</h1><p>Satellite instruments measure the temperature of the atmosphere over the ocean.</p></article>`,
      });
    });
    await context.setOffline(true);
    const other = context.pages()[0];
    await other.goto('https://example.org/Decoy');
    const source = await context.newPage();
    await source.goto('https://example.org/Weather');
    const save = async () => {
      await source.bringToFront();
      // Dispatch Chrome's event in the test profile. The browser's OS menu
      // itself is outside Playwright's page automation.
      await worker.evaluate(async (url) => {
        const [tab] = await chrome.tabs.query({ url });
        if (!tab?.active)
          throw new Error('Expected the source tab to be active');
        const event = chrome.contextMenus.onClicked as unknown as {
          dispatch: (
            info: Partial<chrome.contextMenus.OnClickData>,
            tab: chrome.tabs.Tab,
          ) => void;
        };
        event.dispatch(
          { menuItemId: 'meridian-capture-page', pageUrl: url },
          tab,
        );
      }, source.url());
    };
    const tabs = () =>
      worker.evaluate(async () =>
        (await chrome.tabs.query({})).map((tab) => [tab.url, tab.active]),
      );
    const status = source.locator('[data-meridian-status]').last();
    const before = await tabs();
    await save();
    await expect(status).toHaveText('Saved to your Meridian map', {
      timeout: 10000,
    });
    expect(await tabs()).toEqual(before);
    const map = await context.newPage();
    await map.goto(extension);
    const cards = map.locator('[data-card]');
    await expect(cards).toHaveCount(1);
    await expect(cards.first()).toContainText('Weather');
    await expect(cards.first()).toContainText('Satellite instruments');
    // The active page was visible throughout this capture. Verify the actual
    // file format rather than relying on the extension of the saved file.
    const preview = await map.evaluate(async (id) => {
      const root = await navigator.storage.getDirectory();
      const dir = await root.getDirectoryHandle('snapshots');
      const file = await (await dir.getFileHandle(id + '.webp')).getFile();
      return file.slice(8, 12).text();
    }, await cards.first().getAttribute('data-card'));
    expect(preview).toBe('WEBP');
    await save();
    await expect(status).toHaveText('Already on your Meridian map', {
      timeout: 5000,
    });
    await source.goto('https://example.org/Oceans');
    await save();
    await expect(status).toHaveText('Saved to your Meridian map', {
      timeout: 10000,
    });
    await expect(cards).toHaveCount(2, { timeout: 5000 });
    await expect(map.locator('.topic-lines path')).toHaveCount(1, {
      timeout: 5000,
    });
    expect(await tabs()).toContainEqual([source.url(), true]);
    expect(context.pages()).toHaveLength(3);
    await source.goto('https://example.org/Empty');
    await source.setContent(
      '<html><head><title>Empty</title></head><body></body></html>',
    );
    await save();
    await expect(status).toContainText('no readable text', { timeout: 5000 });
    await map.reload();
    await expect(cards).toHaveCount(2);
    await expect(map.locator('.topic-lines path')).toHaveCount(1, {
      timeout: 5000,
    });
    const related = map.getByRole('button', {
      name: /Related sources for Weather/,
    });
    await related.press('Enter');
    const reader = map.getByRole('dialog');
    await expect(
      reader.getByRole('button', { name: /Related/ }),
    ).toHaveAttribute('aria-pressed', 'true');
    await reader.getByRole('button', { name: /Oceans/ }).press('Enter');
    await expect(
      reader.getByRole('heading', { name: 'Oceans' }).first(),
    ).toBeVisible();
    await expect(
      reader.getByRole('button', { name: 'Document' }),
    ).toHaveAttribute('aria-pressed', 'true');
    await map.keyboard.press('Escape');
    await expect(related).toBeFocused();
    await map.getByPlaceholder(/Ask or search/).fill('Satellite instruments');
    await map.getByRole('button', { name: 'Search Intent' }).click();
    await expect(map.locator('.search-result-card')).toHaveCount(2, {
      timeout: 10000,
    });

    // A link inside the article is evidence even with unrelated body text.
    // Header navigation and ordinary section anchors must not add edges.
    await source.goto('https://example.org/Calculus');
    await source.setContent(`
      <title>Calculus</title>
      <nav><a href="/Oceans">Ocean navigation</a></nav>
      <article><p>Differentiate polynomials using the power rule.
      See the <a href="/Weather?utm_source=lesson#graph">worked example</a>.</p></article>
    `);
    await save();
    await expect(status).toHaveText('Saved to your Meridian map', {
      timeout: 10000,
    });
    await expect(map.locator('.topic-lines path[data-direct]')).toHaveCount(1, {
      timeout: 5000,
    });
    await map.reload();
    await map
      .locator('[data-card]')
      .filter({ hasText: 'Calculus' })
      .locator('.related-count')
      .click({ timeout: 5000 });
    await expect(reader.locator('.related-source')).toHaveCount(1, {
      timeout: 5000,
    });
    await expect(reader.locator('.related-source')).toContainText(
      'One source links to the other',
    );
    await expect(reader.locator('.related-source')).toContainText('Weather');
  } finally {
    await context.close();
  }
});
