/** M14 (v0.3.0, ADR-020): debounced, fail-safe re-indexing for `serve --watch`.
 * Pure — no fs/network here — so it's fully unit-testable with an injected
 * `build` and an injected timer. See `mcp.ts` for the `fs.watch` wiring. */

/** Injectable timer so tests can drive debounce deterministically without
 * real elapsed time; defaults to setTimeout/clearTimeout in production. */
export interface Scheduler {
  schedule(fn: () => void, ms: number): unknown;
  cancel(handle: unknown): void;
}

const realScheduler: Scheduler = {
  schedule: (fn, ms) => setTimeout(fn, ms),
  cancel: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export interface ReindexerOptions<T> {
  /** Rebuild the whole index from scratch (e.g. `() => Index.build(dir, embedder)`). */
  build: () => Promise<T>;
  /** Called with the freshly built index on success — swap it into the live holder. */
  onIndex: (idx: T) => void;
  /** Debounce window: multiple onChange() calls within this window collapse
   * into one rebuild. Default 400ms. */
  debounceMs?: number;
  /** Diagnostic sink for build failures (never thrown/rejected outward). */
  log?: (msg: string) => void;
  /** Injectable timer; defaults to real setTimeout/clearTimeout. */
  scheduler?: Scheduler;
}

export interface Reindexer {
  /** Call on every detected filesystem change. Debounced and fail-safe. */
  onChange(): void;
}

/** Debounced, in-flight-guarded, fail-safe reindexer.
 *
 * - Rapid onChange() calls within `debounceMs` collapse into one rebuild.
 * - A rebuild that is already running is never started twice; changes that
 *   arrive mid-rebuild are collapsed into exactly one follow-up rebuild once
 *   the current one settles (success or failure) — no unbounded pile-up.
 * - A build that throws/rejects is logged and the previous index is kept:
 *   `onIndex` is simply not called, and nothing throws or unhandled-rejects. */
export function makeReindexer<T>(opts: ReindexerOptions<T>): Reindexer {
  const debounceMs = opts.debounceMs ?? 400;
  const log = opts.log ?? ((): void => {});
  const scheduler = opts.scheduler ?? realScheduler;

  let timer: unknown = null;
  let building = false;
  let followUpQueued = false;

  const runBuild = (): void => {
    building = true;
    opts.build().then(
      (idx) => {
        building = false;
        opts.onIndex(idx);
        if (followUpQueued) {
          followUpQueued = false;
          runBuild();
        }
      },
      (err: unknown) => {
        building = false;
        log(
          `corelore: re-index failed, keeping the last good index: ${err instanceof Error ? err.message : String(err)}`,
        );
        if (followUpQueued) {
          followUpQueued = false;
          runBuild();
        }
      },
    );
  };

  const trigger = (): void => {
    if (building) {
      followUpQueued = true;
      return;
    }
    runBuild();
  };

  return {
    onChange(): void {
      if (timer !== null) scheduler.cancel(timer);
      timer = scheduler.schedule(() => {
        timer = null;
        trigger();
      }, debounceMs);
    },
  };
}
