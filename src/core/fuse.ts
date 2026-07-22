/**
 * Reciprocal Rank Fusion, parity with the oracle: score(i) = Σ 1/(k + rank),
 * ranks 0-based, k=60. Ties resolve by first-seen order across the input lists
 * (the oracle relies on dict insertion order + Python's stable sort; JS Map
 * insertion order + stable Array.sort reproduce it).
 */
export function rrf(lists: number[][], topK: number, k = 60): number[] {
  return rrfScored(lists, k)
    .slice(0, topK)
    .map((e) => e.id);
}

/** Full fused candidate list with RRF scores, descending (no truncation). */
export function rrfScored(lists: number[][], k = 60): { id: number; score: number }[] {
  const scores = new Map<number, number>();
  for (const list of lists) {
    list.forEach((id, rank) => {
      scores.set(id, (scores.get(id) ?? 0) + 1 / (k + rank));
    });
  }
  return [...scores.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([id, score]) => ({ id, score }));
}
