import { useEffect, useMemo, useState } from 'react';
import { ChevronDown, Network } from 'lucide-react';
import type { CanvasItem } from '../shared/contracts';
import {
  canLink,
  strengths,
  type Strength,
  type LinkSource,
  type TopicLink,
} from '../layout/topic-links';

const preference = 'meridian-topic-strength';
export function useTopicLinks(items: CanvasItem[], revision: number) {
  const [strength, setStrength] = useState<Strength>(() => {
    const saved = localStorage.getItem(preference);
    return saved === 'Broad' || saved === 'Strong' ? saved : 'Balanced';
  });
  // Moving, pinning and zooming do not change the graph. Imports can
  // replace the indexed text under the same IDs, hence the revision.
  const key = useMemo(
    () =>
      JSON.stringify([
        revision,
        items
          .filter(canLink)
          .map(({ id, title, sourceUrl }) => ({ id, title, sourceUrl }))
          .sort((a, b) => a.id.localeCompare(b.id)),
      ]),
    [revision, items],
  );
  const eligible = useMemo<LinkSource[]>(() => JSON.parse(key)[1], [key]);
  const [result, setResult] = useState<{
    key: string;
    links: TopicLink[] | null;
  }>();
  useEffect(() => {
    if (eligible.length < 2) return;
    const worker = new Worker(
      new URL('../workers/links.worker.ts', import.meta.url),
      { type: 'module' },
    );
    worker.onmessage = ({ data }) => {
      setResult({ key, links: data });
      worker.terminate();
    };
    worker.onerror = () => {
      setResult({ key, links: null });
      worker.terminate();
    };
    worker.postMessage(eligible);
    return () => worker.terminate();
  }, [eligible, key]);
  const candidates = result?.key === key ? result.links : undefined;
  const links = useMemo(
    () =>
      candidates?.filter((l) => l.reason || l.score >= strengths[strength]) ??
      [],
    [candidates, strength],
  );
  const related = useMemo(() => {
    const byId = new Map(items.map((item) => [item.id, item]));
    const neighbours = new Map<
      string,
      { item: CanvasItem; explanation: string }[]
    >();
    function add(id: string, item: CanvasItem, explanation: string) {
      if (!neighbours.has(id)) neighbours.set(id, []);
      neighbours.get(id)!.push({ item, explanation });
    }
    for (const { a, b, score, reason, shared } of links) {
      const explanation =
        reason ??
        (shared
          ? `Shared terms · ${shared.join(', ')}`
          : `Topic similarity ${score.toFixed(2)}`);
      add(a, byId.get(b)!, explanation);
      add(b, byId.get(a)!, explanation);
    }
    return neighbours;
  }, [items, links]);
  return {
    links,
    related,
    strength,
    hasBroaderMatches: !!candidates?.length && !links.length,
    checking: eligible.length >= 2 && candidates === undefined,
    failed: candidates === null,
    choose(value: Strength) {
      setStrength(value);
      localStorage.setItem(preference, value);
    },
  };
}

export function TopicControls({ graph }: { graph: TopicGraph }) {
  const { links, strength, choose, checking, failed } = graph;
  const label = checking
    ? 'Finding links…'
    : failed
      ? 'Links unavailable'
      : links.length + (links.length === 1 ? ' link' : ' links');
  return (
    <>
      <button
        className="topic-count"
        popoverTarget="topic-settings"
        aria-label={'Topic links, ' + label}
      >
        <Network />
        <span aria-live="polite">{label}</span>
        <ChevronDown />
      </button>
      <div id="topic-settings" popover="auto">
        <h3>Topic links</h3>
        <p>
          {failed
            ? 'Reload the map to check for links again.'
            : checking
              ? 'Comparing saved sources on this device…'
              : links.length
                ? 'Open Related on a card to see why it connects. Adjust how closely topics must match. Direct references and matching pages stay visible.'
                : graph.hasBroaderMatches
                  ? 'No close matches yet at this setting. Choose Broad to see weaker connections.'
                  : 'No close matches yet. Save another source about the same topic to see how it connects.'}
        </p>
        <div role="group" aria-label="Topic similarity">
          {(Object.keys(strengths) as Strength[]).map((option) => (
            <button
              key={option}
              aria-pressed={option === strength}
              onClick={() => choose(option)}
            >
              {option}
            </button>
          ))}
        </div>
      </div>
    </>
  );
}

export type TopicGraph = ReturnType<typeof useTopicLinks>;
