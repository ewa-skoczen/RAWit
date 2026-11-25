import { describe, expect, it } from 'vitest';
import { EditHistory } from './edit-history';

describe('EditHistory', () => {
  it('starts with one original entry', () => {
    const history = new EditHistory(0);
    expect(history.current).toBe(0);
    expect(history.canUndo).toBe(false);
    expect(history.canRedo).toBe(false);
  });

  it('undoes and redoes', () => {
    const history = new EditHistory(0);
    history.push('a', 1);
    history.push('b', 2);
    expect(history.undo()).toBe(true);
    expect(history.current).toBe(1);
    expect(history.redo()).toBe(true);
    expect(history.current).toBe(2);
    expect(history.redo()).toBe(false);
  });

  it('drops the redo branch when a new edit is made', () => {
    const history = new EditHistory(0);
    history.push('a', 1);
    history.push('b', 2);
    history.undo();
    history.push('c', 3);
    expect(history.canRedo).toBe(false);
    expect(history.list.map((entry) => entry.state)).toEqual([0, 1, 3]);
  });

  it('merges pushes with the same key in quick succession', () => {
    const history = new EditHistory(0);
    history.push('Exposure', 1, 'exposure', 1000);
    history.push('Exposure', 2, 'exposure', 1100);
    expect(history.list).toHaveLength(2);
    expect(history.current).toBe(2);
    history.undo();
    expect(history.current).toBe(0);
  });

  it('does not merge after the time window or for a different key', () => {
    const history = new EditHistory(0);
    history.push('Exposure', 1, 'exposure', 1000);
    history.push('Exposure', 2, 'exposure', 2000);
    history.push('Contrast', 3, 'contrast', 2100);
    expect(history.list).toHaveLength(4);
  });

  it('ignores pushes that do not change the state', () => {
    const history = new EditHistory({ a: 1 });
    history.push('noop', { a: 1 });
    expect(history.list).toHaveLength(1);
  });

  it('respects the entry limit', () => {
    const history = new EditHistory(0, { limit: 3, coalesceMs: 800 });
    history.push('a', 1);
    history.push('b', 2);
    history.push('c', 3);
    expect(history.list).toHaveLength(3);
    history.undo();
    history.undo();
    expect(history.current).toBe(1);
    expect(history.canUndo).toBe(false);
  });

  it('jumps to an entry', () => {
    const history = new EditHistory(0);
    history.push('a', 1);
    history.push('b', 2);
    history.jump(0);
    expect(history.current).toBe(0);
    expect(history.canRedo).toBe(true);
  });

  it('round-trips through a snapshot', () => {
    const history = new EditHistory(0);
    history.push('a', 1);
    history.push('b', 2);
    history.undo();
    const copy = new EditHistory(99);
    copy.restore(history.snapshot());
    expect(copy.current).toBe(1);
    expect(copy.canRedo).toBe(true);
  });
});
