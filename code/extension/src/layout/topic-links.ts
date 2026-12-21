import type { CanvasItem } from '../shared/contracts';
import {
  describeSources,
  directMatch,
  termMatch,
  type LinkSource,
} from './link-evidence';
import { similarity } from './placement';
export type { LinkSource } from './link-evidence';

export interface TopicLink {
  a: string;
  b: string;
  score: number;
  // Direct relationships are independent of the body-text similarity.
  reason?: string;
  shared?: string[];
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

export function topicLinks(
  sources: LinkSource[],
  vectors: Map<string, Float32Array>,
): TopicLink[] {
  // Retain only the strongest three candidates per source. Merge both ends
  // so even a less central source can point to its closest match.
  const details = describeSources(sources);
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
      const reason = directMatch(details[i], details[j]);
      const other = vectors.get(b);
      const semantic = similarity(vector, other);
      // Preserve strong semantic matches even when sources use different
      // vocabulary. Independent term evidence can rescue a weak body match.
      const terms = reason ? undefined : termMatch(details[i], details[j]);
      // Missing embeddings are unknown, not negative evidence.
      const semanticWeight =
        vector && other && vector.length === other.length ? 0.3 : 0;
      const score = terms
        ? Math.max(
            semantic,
            (1 - semanticWeight) * terms.overlap + semanticWeight * semantic,
          )
        : semantic;
      if (!reason && score < strengths.Broad) continue;
      const link = {
        a,
        b,
        score,
        reason,
        shared: score > semantic ? terms?.shared : undefined,
      };
      offer(nearest[i], link);
      offer(nearest[j], link);
    }
  }
  return [...new Set(nearest.flat())].sort(rank);
}
