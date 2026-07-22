/** Oracle-matching tokenizer (ADR-004): lowercase, matches of /[a-z0-9]+/g. */
export function tokenize(s: string): string[] {
  return s.toLowerCase().match(/[a-z0-9]+/g) ?? [];
}

/**
 * Okapi BM25 replicating rank_bm25's BM25Okapi exactly (k1=1.5, b=0.75,
 * epsilon=0.25), including the negative-IDF floor at epsilon * average IDF.
 */
export class BM25 {
  private readonly docFreqs: Map<string, number>[] = [];
  private readonly idf = new Map<string, number>();
  private readonly docLen: number[] = [];
  private readonly avgdl: number;

  constructor(
    corpusTokens: string[][],
    private readonly k1 = 1.5,
    private readonly b = 0.75,
    epsilon = 0.25,
  ) {
    const nd = new Map<string, number>();
    let totalLen = 0;
    for (const tokens of corpusTokens) {
      this.docLen.push(tokens.length);
      totalLen += tokens.length;
      const freq = new Map<string, number>();
      for (const t of tokens) freq.set(t, (freq.get(t) ?? 0) + 1);
      this.docFreqs.push(freq);
      for (const t of freq.keys()) nd.set(t, (nd.get(t) ?? 0) + 1);
    }
    const n = corpusTokens.length;
    this.avgdl = totalLen / n;
    let idfSum = 0;
    const negative: string[] = [];
    for (const [word, freq] of nd) {
      const idf = Math.log(n - freq + 0.5) - Math.log(freq + 0.5);
      this.idf.set(word, idf);
      idfSum += idf;
      if (idf < 0) negative.push(word);
    }
    const eps = epsilon * (idfSum / this.idf.size);
    for (const w of negative) this.idf.set(w, eps);
  }

  scores(queryTokens: string[]): number[] {
    const s: number[] = new Array<number>(this.docFreqs.length).fill(0);
    for (const q of queryTokens) {
      const idf = this.idf.get(q) ?? 0;
      if (idf === 0) continue;
      for (let i = 0; i < s.length; i++) {
        const f = this.docFreqs[i]?.get(q) ?? 0;
        if (f === 0) continue;
        const dl = this.docLen[i] ?? 0;
        s[i] =
          (s[i] ?? 0) +
          (idf * (f * (this.k1 + 1))) / (f + this.k1 * (1 - this.b + (this.b * dl) / this.avgdl));
      }
    }
    return s;
  }
}

/** Indices of the top-n scores, descending; ties broken by lower index (stable). */
export function topN(scores: ArrayLike<number>, n: number): number[] {
  const idx = Array.from({ length: scores.length }, (_, i) => i);
  idx.sort((a, b) => (scores[b] ?? 0) - (scores[a] ?? 0) || a - b);
  return idx.slice(0, n);
}
