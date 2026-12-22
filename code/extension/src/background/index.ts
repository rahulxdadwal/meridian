import './quick-capture';

// Open or focus Meridian tab on extension toolbar action click
chrome.action.onClicked.addListener(async () => {
  const extensionUrl = chrome.runtime.getURL('index.html');
  const tabs = await chrome.tabs.query({ url: extensionUrl });
  if (tabs.length > 0 && tabs[0].id) {
    await chrome.tabs.update(tabs[0].id, { active: true });
    if (tabs[0].windowId) await chrome.windows.update(tabs[0].windowId, { focused: true });
  } else {
    await chrome.tabs.create({ url: extensionUrl });
  }
});

// Fetch only explicitly requested web addresses from the extension.
chrome.runtime.onMessage.addListener((message: any, _sender, sendResponse) => {
  if (message.type === 'fetch-url' && typeof message.url === 'string' && /^https?:\/\//i.test(message.url)) {
    const fetchTarget = async () => {
      // If it's a Wikipedia page, prefer the REST API endpoint for cleaner HTML
      const wikiMatch = message.url.match(/^https?:\/\/([a-z0-9_-]+)\.wikipedia\.org\/wiki\/([^#?]+)/i);
      let targetUrl = message.url;
      if (wikiMatch) {
        const lang = wikiMatch[1];
        const pageTitle = wikiMatch[2];
        targetUrl = `https://${lang}.wikipedia.org/api/rest_v1/page/html/${encodeURIComponent(decodeURIComponent(pageTitle))}`;
      }

      const res = await fetch(targetUrl, {
        headers: {
          'Api-User-Agent': 'MeridianCartographer/1.0 (local academic research; mailto:meridian@local.internal)'
        }
      });
      if (!res.ok) {
        if (targetUrl !== message.url) {
          const fallbackRes = await fetch(message.url);
          if (!fallbackRes.ok) throw new Error(`HTTP ${fallbackRes.status}: ${fallbackRes.statusText}`);
          return await fallbackRes.text();
        }
        throw new Error(`HTTP ${res.status}: ${res.statusText}`);
      }
      return await res.text();
    };

    fetchTarget()
      .then((html) => sendResponse({ success: true, html }))
      .catch((err) => sendResponse({ success: false, error: err instanceof Error ? err.message : String(err) }));
    return true; // Keep async response channel open
  }
});
