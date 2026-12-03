/**
 * Runs asynchronous jobs a few at a time, in the order they were added. Used for thumbnails: decoding a
 * whole folder at once would freeze the page and use a lot of memory.
 */
export function createQueue(concurrency: number) {
  const waiting: Array<() => void> = [];
  let running = 0;

  const next = (): void => {
    while (running < concurrency && waiting.length > 0) {
      running++;
      waiting.shift()?.();
    }
  };

  return {
    add<T>(job: () => Promise<T>): Promise<T> {
      return new Promise<T>((resolve, reject) => {
        waiting.push(() => {
          job().then(resolve, reject).finally(() => { running--; next(); });
        });
        next();
      });
    },
    /** Jobs that have not started yet. */
    get pending(): number { return waiting.length; },
  };
}
