import { expect, test } from '@playwright/test';
import { topicLinks } from '../src/layout/topic-links';

test('topic links reject weak, missing and incompatible vectors and bound dense graphs', () => {
  const source = (id: string) => ({ id, title: id });
  const vector = Float32Array.of(1, 0);
  const vectors = new Map([
    ['a', vector],
    ['b', vector],
    ['other', Float32Array.of(0, 1)],
    ['old', Float32Array.of(1)],
  ]);
  expect(
    topicLinks([...vectors.keys(), 'missing'].map(source), vectors),
  ).toEqual([{ a: 'a', b: 'b', score: 1 }]);
  const many = Array.from({ length: 32 }, (_, i) => String(i));
  const edges = topicLinks(
    many.map(source),
    new Map(many.map((id) => [id, vector])),
  );
  expect(edges.length).toBeLessThanOrEqual(3 * many.length);
  expect(new Set(edges.flatMap(({ a, b }) => [a, b])).size).toBe(many.length);
  expect(new Set(edges.map(({ a, b }) => [a, b].sort().join('/'))).size).toBe(
    edges.length,
  );
});
