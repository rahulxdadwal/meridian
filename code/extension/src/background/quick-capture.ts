import { capturePreview } from '../shared/preview';
import type { CaptureOutcome, PageCapture } from '../shared/contracts';

const menuId = 'meridian-capture-page';
const feedback: Record<CaptureOutcome, string> = {
  saved: 'Saved to your Meridian map',
  duplicate: 'Already on your Meridian map',
  empty: 'Meridian found no readable text on this page.',
  failed: 'Meridian couldn’t save this page. Try again or add its URL.',
};

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({
    id: menuId,
    title: 'Save page to Meridian map',
    contexts: [
      'page',
      'selection',
      'link',
      'image',
      'video',
      'audio',
      'action',
    ],
    documentUrlPatterns: ['http://*/*', 'https://*/*'],
  });
});

// Capture the clicked page immediately, even if the user switches tabs
// while another page is still being indexed.
let queue = Promise.resolve();
chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== menuId || tab?.id == null) return;
  const tabId = tab.id;
  const page = readPage(tabId, info.pageUrl || tab.url).catch(() => null);
  queue = queue.then(async () => {
    const captured = await page;
    if (!captured) return showResult(tabId, tab.url, 'failed');
    const outcome = await indexPage(captured).catch(() => 'failed' as const);
    await showResult(tabId, captured.url, outcome);
  });
});

async function readPage(
  tabId: number,
  expectedUrl?: string,
): Promise<PageCapture> {
  const [frame] = await chrome.scripting.executeScript({
    target: { tabId },
    func: () => {
      const root = document.documentElement.cloneNode(true) as HTMLElement;
      root
        .querySelectorAll(
          'script, style, noscript, iframe, svg, canvas, [data-meridian-status]',
        )
        .forEach((node) => node.remove());
      return {
        url: location.href,
        title: document.title,
        html: root.outerHTML,
      };
    },
  });
  const page = frame?.result;
  if (
    !page ||
    !/^https?:\/\//i.test(page.url) ||
    (expectedUrl && expectedUrl !== page.url)
  ) {
    throw new Error('The selected page changed during capture.');
  }
  const snapshotUrl = await capturePreview(tabId, page.url);
  return { type: 'index-captured-page', ...page, snapshotUrl };
}

async function indexPage(page: PageCapture): Promise<CaptureOutcome> {
  // One offscreen document per profile. Serializing requests also prevents
  // concurrent clicks from closing the document during another save.
  const url = chrome.runtime.getURL('capture.html');
  const existing = await chrome.runtime.getContexts({
    contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],
    documentUrls: [url],
  });
  if (!existing.length) {
    await chrome.offscreen.createDocument({
      url,
      reasons: ['DOM_PARSER', 'WORKERS'],
      justification:
        'Extract readable text and index it locally without opening a map tab.',
    });
  }
  try {
    return (await chrome.runtime.sendMessage(page)) ?? 'failed';
  } finally {
    await chrome.offscreen.closeDocument().catch(() => {});
  }
}

async function showResult(
  tabId: number,
  url: string | undefined,
  outcome: CaptureOutcome,
) {
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      args: [url ?? '', feedback[outcome]],
      func: (originalUrl, text) => {
        if (originalUrl !== location.href) return;
        document.querySelector('[data-meridian-status]')?.remove();
        const status = document.createElement('div');
        status.dataset.meridianStatus = '';
        status.setAttribute('role', 'status');
        status.textContent = text;
        status.style.cssText =
          'all:initial;position:fixed;bottom:24px;left:50%;transform:translateX(-50%);z-index:2147483647;background:#302c24;color:#fffefa;font:500 14px/1.5 system-ui;padding:12px 18px;border-radius:10px;pointer-events:none;max-width:80vw';
        document.documentElement.append(status);
        setTimeout(() => status.remove(), 3000);
      },
    });
  } catch {
    // Restricted pages may refuse injection. Ignore tabs closed during capture.
    await chrome.action.setBadgeText({ tabId, text: '!' }).catch(() => {});
    await chrome.action
      .setTitle({ tabId, title: feedback[outcome] })
      .catch(() => {});
  }
}
