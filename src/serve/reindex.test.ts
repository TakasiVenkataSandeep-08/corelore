import { describe, expect, it, vi } from 'vitest';
import { makeReindexer } from './reindex.js';

/** Deterministic fake of the injectable scheduler: `schedule` records the
 * callback instead of arming a real timer; tests fire it explicitly with
 * `fire()` to simulate the debounce window elapsing. `cancel` drops it,
 * exactly mirroring clearTimeout semantics for a not-yet-fired handle. */
function makeFakeScheduler() {
  let seq = 0;
  let pending: { id: number; fn: () => void } | null = null;
  return {
    scheduler: {
      schedule: (fn: () => void, _ms: number): number => {
        seq += 1;
        pending = { id: seq, fn };
        return seq;
      },
      cancel: (handle: number): void => {
        if (pending && pending.id === handle) pending = null;
      },
    },
    fire(): void {
      const p = pending;
      pending = null;
      p?.fn();
    },
    hasPending(): boolean {
      return pending !== null;
    },
  };
}

/** Flush a handful of microtask turns so chained `.then()` callbacks inside
 * makeReindexer's build pipeline settle before assertions run. */
const flush = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

describe('makeReindexer', () => {
  it('collapses N rapid onChange() calls within the debounce window into exactly one build', async () => {
    const { scheduler, fire } = makeFakeScheduler();
    let resolveBuild: (v: string) => void = () => {};
    const build = vi.fn(() => new Promise<string>((res) => (resolveBuild = res)));
    const onIndex = vi.fn();

    const reindexer = makeReindexer<string>({ build, onIndex, scheduler, debounceMs: 400 });

    reindexer.onChange();
    reindexer.onChange();
    reindexer.onChange();
    reindexer.onChange();
    expect(build).not.toHaveBeenCalled(); // still debouncing

    fire(); // debounce window elapses once
    expect(build).toHaveBeenCalledTimes(1);

    resolveBuild('idx-A');
    await flush();
    expect(onIndex).toHaveBeenCalledExactlyOnceWith('idx-A');
  });

  it('a rejected build does not call onIndex, never throws/unhandled-rejects, and a later successful onChange still swaps', async () => {
    const { scheduler, fire } = makeFakeScheduler();
    let rejectBuild: (e: Error) => void = () => {};
    let resolveBuild: (v: string) => void = () => {};
    const build = vi
      .fn()
      .mockImplementationOnce(() => new Promise((_res, rej) => (rejectBuild = rej)))
      .mockImplementationOnce(() => new Promise((res) => (resolveBuild = res)));
    const onIndex = vi.fn();
    const log = vi.fn();

    const reindexer = makeReindexer<string>({ build, onIndex, scheduler, log, debounceMs: 400 });

    reindexer.onChange();
    fire();
    expect(build).toHaveBeenCalledTimes(1);

    rejectBuild(new Error('boom: parse failure'));
    await flush();
    expect(onIndex).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith(expect.stringContaining('boom: parse failure'));

    // reindexer still usable: a later change rebuilds and swaps successfully
    reindexer.onChange();
    fire();
    expect(build).toHaveBeenCalledTimes(2);

    resolveBuild('idx-good');
    await flush();
    expect(onIndex).toHaveBeenCalledExactlyOnceWith('idx-good');
  });

  it('changes that arrive while a rebuild is in flight collapse into exactly one follow-up rebuild (no pile-up)', async () => {
    const { scheduler, fire } = makeFakeScheduler();
    const resolvers: Array<(v: string) => void> = [];
    const build = vi.fn(() => new Promise<string>((res) => resolvers.push(res)));
    const onIndex = vi.fn();

    const reindexer = makeReindexer<string>({ build, onIndex, scheduler, debounceMs: 400 });

    reindexer.onChange();
    fire();
    expect(build).toHaveBeenCalledTimes(1); // build #1 now in flight, unresolved

    // Several more changes arrive (each debounced) while build #1 is still running.
    reindexer.onChange();
    fire();
    reindexer.onChange();
    fire();
    reindexer.onChange();
    fire();
    expect(build).toHaveBeenCalledTimes(1); // in-flight guard: no new build started yet

    resolvers[0]?.('idx-1');
    await flush();
    expect(build).toHaveBeenCalledTimes(2); // exactly one follow-up rebuild
    expect(onIndex).toHaveBeenCalledExactlyOnceWith('idx-1');

    resolvers[1]?.('idx-2');
    await flush();
    expect(build).toHaveBeenCalledTimes(2); // still no pile-up
    expect(onIndex).toHaveBeenNthCalledWith(2, 'idx-2');
  });
});
