export interface HistoryEntry<T> { label: string; state: T }
export interface HistorySnapshot<T> { entries: HistoryEntry<T>[]; index: number }

interface HistoryOptions { limit: number; coalesceMs: number }

/**
 * Undo/redo history made of full state snapshots. States must be immutable plain data.
 * Pushes that share a `key` in quick succession (dragging a slider) merge into one entry.
 */
export class EditHistory<T> {
  private entries: HistoryEntry<T>[];
  private index = 0;
  private lastKey: string | null = null;
  private lastTime = 0;

  constructor(initial: T, private readonly options: HistoryOptions = { limit: 100, coalesceMs: 800 }) {
    this.entries = [{ label: 'Original', state: initial }];
  }

  get current(): T { return this.entries[this.index].state; }
  get list(): readonly HistoryEntry<T>[] { return this.entries; }
  get position(): number { return this.index; }
  get canUndo(): boolean { return this.index > 0; }
  get canRedo(): boolean { return this.index < this.entries.length - 1; }

  push(label: string, state: T, key?: string, now = Date.now()): void {
    const atTip = this.index === this.entries.length - 1;
    const merge = key !== undefined && key === this.lastKey && atTip && this.index > 0
      && now - this.lastTime < this.options.coalesceMs;

    if (merge) {
      this.entries[this.index] = { label, state };
    } else {
      if (JSON.stringify(state) === JSON.stringify(this.current)) return; // nothing changed
      this.entries.splice(this.index + 1); // a new edit discards the redo branch
      this.entries.push({ label, state });
      if (this.entries.length > this.options.limit) this.entries.shift();
      this.index = this.entries.length - 1;
    }
    this.lastKey = key ?? null;
    this.lastTime = now;
  }

  undo(): boolean {
    if (!this.canUndo) return false;
    this.index--;
    this.lastKey = null;
    return true;
  }

  redo(): boolean {
    if (!this.canRedo) return false;
    this.index++;
    this.lastKey = null;
    return true;
  }

  jump(index: number): void {
    if (index < 0 || index >= this.entries.length) return;
    this.index = index;
    this.lastKey = null;
  }

  reset(initial: T): void {
    this.entries = [{ label: 'Original', state: initial }];
    this.index = 0;
    this.lastKey = null;
  }

  snapshot(): HistorySnapshot<T> {
    return { entries: this.entries.map((entry) => ({ ...entry })), index: this.index };
  }

  restore(snapshot: HistorySnapshot<T>): void {
    if (snapshot.entries.length === 0) return;
    this.entries = snapshot.entries.map((entry) => ({ ...entry }));
    this.index = Math.min(Math.max(0, snapshot.index), this.entries.length - 1);
    this.lastKey = null;
  }
}
