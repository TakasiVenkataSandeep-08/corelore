import { describe, expect, it } from 'vitest';
import { rrf } from './fuse.js';

describe('rrf (oracle parity)', () => {
  it('scores 1/(60+rank) summed across lists', () => {
    // item 7 is rank 0 in both lists: 2/60 — beats item 3 at rank 1+1: 2/61.
    expect(rrf([[7, 3], [7, 3]], 2)).toEqual([7, 3]);
  });

  it('an item in both lists beats a single higher rank in one', () => {
    // item 5: 1/61 + 1/61 ≈ 0.0328 > item 9: 1/60 ≈ 0.0167 + nothing
    expect(rrf([[9, 5], [1, 5]], 3)[0]).toBe(5);
  });

  it('breaks exact ties by first-seen order (dense list first), like the oracle', () => {
    // 4 and 8 both only appear at rank 0 of one list → identical score; 4 seen first.
    expect(rrf([[4], [8]], 2)).toEqual([4, 8]);
  });

  it('truncates to topK', () => {
    expect(rrf([[1, 2, 3, 4, 5], []], 3)).toEqual([1, 2, 3]);
  });
});
