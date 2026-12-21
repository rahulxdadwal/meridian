// Preserve identifiers in queries and hash routes. Tracking parameters and
// anchors within the same document don't change the destination.
export function sourceUrl(value?: string, base?: string): URL | undefined {
  if (!value) return;
  try {
    const url = new URL(value, base || undefined);
    if (!/^https?:$/.test(url.protocol) || url.username || url.password) return;
    if (!/^#!?\//.test(url.hash)) url.hash = '';
    for (const key of Array.from(url.searchParams.keys())) {
      if (/^(?:utm_.*|gclid|fbclid|msclkid)$/i.test(key))
        url.searchParams.delete(key);
    }
    url.searchParams.sort();
    url.pathname = url.pathname.replace(/\/+$/, '') || '/';
    return url;
  } catch {
    return;
  }
}

// Store only a lookup key for outbound article links, never an extra list of
// browsing destinations or query strings in the workspace.
export async function referenceKey(url: string) {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(url),
  );
  return Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('');
}
