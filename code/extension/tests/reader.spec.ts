import { chromium, expect, test } from '@playwright/test';
import { resolve } from 'node:path';
import { extractMarkdown } from '../src/extraction/markdown';
import { chunkDocument } from '../src/extraction/chunker';

test('source reader groups sections and keeps passages in document order', async () => {
  const path = resolve('dist');
  const context = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    headless: true,
    args: [`--disable-extensions-except=${path}`, `--load-extension=${path}`],
  });
  try {
    await context.setOffline(true);
    const worker =
      context.serviceWorkers()[0] ??
      (await context.waitForEvent('serviceworker'));
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(new URL('/index.html', worker.url()).href);

    const longWord = 'sample'.repeat(40);
    const doc = extractMarkdown(
      [
        '# Field notes',
        'The first survey was conducted at low tide.',
        '## Observations',
        '### North shore',
        '### South shore',
        'One heron, two gulls',
        '## ' + longWord,
        '```js',
        'const name = "' + longWord + '";',
        '```',
        '|Species|Count|',
        '|---|---|',
        '|Heron|1|',
        '## Next survey',
        'Return at high tide.',
      ].join('\n'),
    );
    const chunks = chunkDocument(doc, text => text.split(/\s+/).length);
    const item = {
      id: doc.id,
      title: doc.title,
      sourceType: doc.sourceType,
      excerpt: doc.text.slice(0, 40),
      status: 'ready',
      pinned: false,
      position: { x: 50, y: 50 },
    };
    await page.locator('input[accept^=".json"]').setInputFiles({
      name: 'notes.json',
      mimeType: 'application/json',
      buffer: Buffer.from(
        JSON.stringify({
          schemaVersion: '1.0.0',
          documents: [doc],
          canvasItems: [item],
          chunks,
        }),
      ),
    });
    await expect(page.getByTestId('capture-status')).toContainText('Restored');
    await page.getByTitle('All sources', { exact: true }).click();
    await page.locator('.row').filter({ hasText: doc.title }).click();
    const reader = page.getByRole('dialog');
    const content = reader.getByRole('region');
    await expect(content.getByRole('article')).toHaveCount(4);
    await expect(content.getByRole('listitem')).toHaveText([
      'North shore',
      'South shore',
    ]);
    await expect(content.getByRole('cell')).toHaveText([
      'Species',
      'Count',
      'Heron',
      '1',
    ]);
    await expect(content.locator('code')).toContainText(longWord);
    await expect(reader.getByRole('heading', { name: doc.title })).toHaveCount(
      1,
    );

    for (const width of [1280, 320]) {
      await page.setViewportSize({ width, height: 760 });
      expect(
        await reader.evaluate((el) => el.scrollWidth <= el.clientWidth),
      ).toBe(true);
      const numbers = content.locator('h3 span');
      expect(
        await numbers.evaluateAll((els) =>
          els.every(
            (el) =>
              el.clientHeight <=
              parseFloat(getComputedStyle(el).lineHeight) + 1,
          ),
        ),
      ).toBe(true);
    }

    await reader.getByRole('button', { name: 'Document' }).focus();
    await page.keyboard.press('Tab');
    const passages = reader.getByRole('button', { name: /Passages/ });
    await expect(passages).toBeFocused();
    await expect(passages).toHaveCSS('outline-style', 'solid');
    await page.keyboard.press('Enter');
    await expect(passages).toHaveAttribute('aria-pressed', 'true');
    const cards = content.getByRole('article');
    await expect(cards).toHaveCount(chunks.length);
    await expect(cards.nth(2)).toContainText(chunks[2].text);
    await expect(cards.nth(10)).toContainText(chunks[10].text);
    await page.keyboard.press('Escape');
    await expect(reader).toHaveCount(0);
    await expect(page.locator('.row')).toBeFocused();
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});
