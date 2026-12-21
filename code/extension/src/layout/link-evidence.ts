import type { CanvasItem } from '../shared/contracts';
import { sourceUrl } from '../shared/source-url';

export type LinkSource = Pick<CanvasItem, 'id' | 'title' | 'sourceUrl'> & {
  text?: string;
  headings?: string;
  references?: string[];
};

const generic = new Set(
  (
    'a an the and as at by if is in of on or to it be we do no up us my but out for with from this that what how why your you are was were its have has into ' +
    'about more read learn click here these those their our can all not new view online free ' +
    'home landing overview profile page tab account dashboard settings search results sign login ' +
    'untitled document webpage code snippet markdown pdf html index www https http com org ' +
    'archive archives store products collection collections getting started posts post news blog category categories articles article docs documentation help support ' +
    'users user author authors tags tag topics topic watch video videos guide introduction tutorial'
  ).split(' '),
);

const segmenter = new Intl.Segmenter(undefined, { granularity: 'word' });
function terms(text: string) {
  const normalized = text.normalize('NFKC').toLowerCase();
  const words =
    /[\p{Script=Han}\p{Script=Thai}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(
      normalized,
    )
      ? Array.from(segmenter.segment(normalized), (part) => part.segment)
      : (normalized.match(/[\p{L}\p{N}]+/gu) ?? []);
  return words.filter(
    (word) =>
      word.length >= 2 &&
      word.length <= 64 &&
      /\p{L}/u.test(word) &&
      !generic.has(word),
  );
}

function urlInfo(value?: string) {
  const url = sourceUrl(value);
  if (!url) return;
  const path = url.pathname
    .split('/')
    .filter(Boolean)
    .map((segment) => {
      try {
        return decodeURIComponent(segment);
      } catch {
        return segment;
      }
    });
  // Different content IDs, searches, and hash routes must remain separate.
  // A tab or view selector changes the presentation of a named resource.
  const href = url.href;
  if (path.length && terms(path.at(-1)!).length) {
    url.searchParams.delete('tab');
    url.searchParams.delete('view');
  }
  return {
    href,
    resource: url.href,
    origin: url.origin,
    path,
    routed: !!(url.search || url.hash),
    hostWords: new Set(terms(url.hostname)),
  };
}

function describe(source: LinkSource) {
  const url = urlInfo(source.sourceUrl);
  const references = new Set(source.references);
  const text = source.text ?? '';
  // Plain URLs, including Markdown destinations, work in older captures,
  // snippets and files without any HTML metadata.
  for (const match of text.matchAll(/https?:\/\/[^\s<>"'\]]+/gi)) {
    const target = sourceUrl(match[0].replace(/[.,;:!?)]+$/, ''));
    if (target) references.add(target.href);
    if (references.size >= 512) break;
  }
  const title = new Set(
    terms(source.title).filter((t) => !url?.hostWords.has(t)),
  );
  const counts = new Map<string, number>();
  const body = text.slice(0, 24000).replace(/https?:\/\/\S+/gi, ' ');
  for (const word of terms(body)) {
    counts.set(word, (counts.get(word) ?? 0) + 1);
  }
  // A heading or title is stronger evidence than a passing mention.
  for (const word of new Set(terms(source.headings?.slice(0, 4000) ?? ''))) {
    counts.set(word, (counts.get(word) ?? 0) + 4);
  }
  for (const word of title) counts.set(word, (counts.get(word) ?? 0) + 10);
  return { url, title, counts, references };
}

type Description = ReturnType<typeof describe>;

export function describeSources(sources: LinkSource[]) {
  const descriptions = sources.map(describe);
  const frequency = new Map<string, number>();
  for (const { counts } of descriptions) {
    for (const word of counts.keys())
      frequency.set(word, (frequency.get(word) ?? 0) + 1);
  }
  return descriptions.map(({ counts, ...info }) => {
    // TF-IDF downweights words repeated throughout this workspace. Bound
    // pairwise work even for a long PDF or an entire documentation site.
    const weighted = Array.from(counts, ([word, count]) => {
      const idf =
        Math.log((sources.length + 1) / (frequency.get(word)! + 1)) + 0.5;
      return [word, Math.log1p(count) * idf] as const;
    })
      .sort((a, b) => b[1] - a[1])
      .slice(0, 40);
    const norm = Math.hypot(...weighted.map(([, weight]) => weight));
    return {
      ...info,
      weights: new Map(weighted.map(([word, weight]) => [word, weight / norm])),
    };
  });
}

type Evidence = Omit<Description, 'counts'> & { weights: Map<string, number> };

function sharedPath(
  left: NonNullable<Description['url']>,
  right: NonNullable<Description['url']>,
) {
  if (left.origin !== right.origin || left.routed || right.routed) return;
  let n = 0;
  while (n < left.path.length && left.path[n] === right.path[n]) n++;
  if (!n) return;
  const shared = left.path.slice(0, n);
  // Require a named parent or a specific nested branch. A hostname,
  // shallow category or date directory is insufficient.
  const parent = n === Math.min(left.path.length, right.path.length);
  if (!parent && n < 2) return;
  if (!terms(shared[n - 1]).length) return;
  if (!parent && !shared.slice(0, -1).some((part) => terms(part).length))
    return;
  return 'Shared section · /' + shared.join('/');
}

export function directMatch(a: Evidence, b: Evidence) {
  if (
    (a.url && b.references.has(a.url.href)) ||
    (b.url && a.references.has(b.url.href))
  ) {
    return 'One source links to the other';
  }
  if (a.url && b.url) {
    if (a.url.resource === b.url.resource) return 'Same source URL';
    const path = sharedPath(a.url, b.url);
    if (path) return path;
  }
  if (!a.title.size || a.title.size !== b.title.size) return;
  for (const word of a.title) if (!b.title.has(word)) return;
  if (a.title.size === 1) {
    const [word] = a.title;
    // Confirm a single name against its URL where possible, to avoid
    // treating a repeated site label as a connection.
    if (word.length < 8) return;
    const named = [a.url, b.url].some((url) =>
      url?.path.some((part) => terms(part).includes(word)),
    );
    if ((a.url || b.url) && !named) return;
  }
  return 'Matching title terms';
}

export function termMatch(a: Evidence, b: Evidence) {
  let cosine = 0,
    inTitles = 0;
  const shared: string[] = [];
  for (const [word, weight] of a.weights) {
    const other = b.weights.get(word);
    if (!other) continue;
    cosine += weight * other;
    if (a.title.has(word) && b.title.has(word)) inTitles++;
    if (shared.length < 3) shared.push(word);
  }
  if (shared.length < 2) return;
  const titles =
    inTitles >= 2 ? inTitles / Math.sqrt(a.title.size * b.title.size) : 0;
  return { overlap: Math.max(cosine, titles), shared };
}
