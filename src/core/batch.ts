/**
 * Length-aware batch planning for padded-tensor embedding (ADR-021).
 *
 * transformers.js pads every item in a batch up to the longest item in that
 * batch. Document-order, fixed-size batching wastes compute padding short
 * chunks up to whatever long neighbor happens to land in the same batch.
 * Sorting by length before batching bounds the padded area per batch instead
 * of bounding only the item count — callers must scatter results back to
 * the original input order (see dense.ts) to keep behavior unchanged.
 *
 * This module is pure and model-free: it only computes an execution plan
 * (arrays of original indices) from a list of lengths.
 */

export interface BatchPlanOptions {
  /** Max allowed `batch.length * maxLengthInBatch` for a multi-item batch. */
  maxPaddedChars: number;
  /** Max items per batch, regardless of padded area. */
  maxCount: number;
}

/**
 * Plans embedding batches from item `lengths`, ordering ascending by
 * (length, original index) and greedily filling batches under a padded-area
 * budget and a count cap. A single item that alone exceeds `maxPaddedChars`
 * still gets its own one-item batch (never dropped, never split further).
 *
 * Returns arrays of ORIGINAL indices, one array per batch, in embed order.
 * The union of all returned indices is exactly `{0, ..., lengths.length-1}`,
 * each appearing once.
 */
export function planLengthAwareBatches(
  lengths: number[],
  opts: { maxPaddedChars: number; maxCount: number },
): number[][] {
  const { maxPaddedChars, maxCount } = opts;
  if (lengths.length === 0) return [];

  const order = lengths
    .map((len, idx) => ({ len, idx }))
    .sort((a, b) => (a.len - b.len) || (a.idx - b.idx));

  const batches: number[][] = [];
  let current: number[] = [];

  for (const { len, idx } of order) {
    if (current.length > 0) {
      const wouldCount = current.length + 1;
      const wouldPadded = wouldCount * len; // ascending order ⇒ len is the new max
      if (wouldCount > maxCount || wouldPadded > maxPaddedChars) {
        batches.push(current);
        current = [];
      }
    }
    current.push(idx);
  }
  if (current.length > 0) batches.push(current);

  return batches;
}
