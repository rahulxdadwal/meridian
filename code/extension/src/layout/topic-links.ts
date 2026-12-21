import type { CanvasItem } from '../shared/contracts';
import { similarity } from './placement';

export interface TopicLink {
  a: string;
  b: string;
  score: number;
  // Direct relationships are independent of the body-text similarity.
  reason?: string;
}

// These are match cutoffs, not probabilities. Choose links by topic, never
// by the cards' screen positions, source types, or capture order.
export const strengths = { Broad: 0.32, Balanced: 0.45, Strong: 0.62 };
export type Strength = keyof typeof strengths;

export function canLink(item: CanvasItem) {
  if (item.status !== 'ready') return false;
  // Avoid connecting two captures just because they share a server error.
  return !(
    item.sourceType === 'webpage' &&
    /^(?:404\b|not found$|page not found$|HTTP error [45]\d\d\b)/i.test(
      item.title.trim(),
    ) &&
    /\b(?:404|not found|requested resource)\b/i.test(item.excerpt)
  );
}

export type LinkSource = Pick<CanvasItem, 'id' | 'title' | 'sourceUrl'>;

// Profile tabs can contain completely different text. Only treat a GitHub
// path as an account when at least one URL is a profile, or both identify
// the same repository. Two projects under one owner can be unrelated.
const routes = new Set([
  'dashboard',
  'explore',
  'features',
  'issues',
  'login',
  'marketplace',
  'new',
  'notifications',
  'orgs',
  'organizations',
  'pulls',
  'search',
  'settings',
  'topics',
  'trending',
  'users',
]);

function githubLocation(url?: string) {
  if (!url || !URL.canParse(url)) return;
  const { hostname, pathname } = new URL(url);
  if (hostname !== 'github.com' && hostname !== 'www.github.com') return;
  const [owner, repo] = pathname.toLowerCase().split('/').slice(1);
  if (!/^[a-z0-9][a-z0-9-]*$/.test(owner) || routes.has(owner)) return;
  return { owner, repo };
}

function titleKey(title: string) {
  const words =
    title
      .normalize('NFKC')
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? [];
  // Shared navigation labels, site names and boilerplate alone are weak evidence.
  const specific = words.filter(
    (word) =>
      word.length >= 3 &&
      !/^(the|for|and|home|overview|profile|page|new|tab|account|dashboard|settings|search|results|sign|login|untitled|document|webpage|youtube|github|google)$/.test(
        word,
      ),
  );
  if (specific.length >= 2 || (words.length >= 2 && specific[0]?.length >= 8))
    return words.join(' ');
}

function metadata(source: LinkSource) {
  return {
    github: githubLocation(source.sourceUrl),
    title: titleKey(source.title),
  };
}

function connection(
  a: ReturnType<typeof metadata>,
  b: ReturnType<typeof metadata>,
) {
  const left = a.github,
    right = b.github;
  if (left && right) {
    if (left.owner !== right.owner) return;
    if (!left.repo || !right.repo)
      return `Same GitHub account · @${left.owner}`;
    if (left.repo === right.repo)
      return `Same repository · ${left.owner}/${left.repo}`;
    return;
  }
  if (a.title && a.title === b.title) return 'Matching titles';
}

export function topicLinks(
  sources: LinkSource[],
  vectors: Map<string, Float32Array>,
): TopicLink[] {
  // Retain only the strongest three candidates per source. Merge both ends
  // so even a less central source can point to its closest match.
  const details = sources.map(metadata);
  const nearest = sources.map((): TopicLink[] => []);
  function rank(a: TopicLink, b: TopicLink) {
    return Number(!!b.reason) - Number(!!a.reason) || b.score - a.score;
  }
  function offer(list: TopicLink[], link: TopicLink) {
    if (list.length === 3 && rank(link, list[2]) >= 0) return;
    list.push(link);
    list.sort(rank);
    if (list.length > 3) list.pop();
  }
  for (let i = 0; i < sources.length; i++) {
    const a = sources[i].id;
    const vector = vectors.get(a);

    for (let j = i + 1; j < sources.length; j++) {
      const b = sources[j].id;
      const score = similarity(vector, vectors.get(b));
      const reason = connection(details[i], details[j]);
      if (!reason && score < strengths.Broad) continue;
      const link = { a, b, score, reason };
      offer(nearest[i], link);
      offer(nearest[j], link);
    }
  }
  return [...new Set(nearest.flat())].sort(rank);
}
