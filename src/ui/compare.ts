import { clamp } from '../lib/math';
import { el } from '../lib/dom';

export type CompareMode = 'off' | 'before' | 'split';

/**
 * Before/after comparison. "before" shows the original, "split" shows the original
 * left of a draggable divider and the edit on the right. Clicking an active mode turns it off.
 * `split` is the value the renderer expects: -1 for off, otherwise the fraction (0 to 1) of
 * the preview width that shows the original.
 */
export function createCompare(canCompare: () => boolean, onChange: () => void) {
  const stage = el('stage');
  const divider = el('divider');
  const beforeTag = el('beforeTag');
  let mode: CompareMode = 'off';
  let position = 0.5;

  function refresh(): void {
    divider.hidden = mode !== 'split';
    beforeTag.hidden = mode !== 'before';
    divider.style.left = `${position * 100}%`;
    el('before').setAttribute('aria-pressed', String(mode === 'before'));
    el('split').setAttribute('aria-pressed', String(mode === 'split'));
  }

  divider.addEventListener('pointerdown', (e) => divider.setPointerCapture(e.pointerId));
  divider.addEventListener('pointermove', (e) => {
    if (!divider.hasPointerCapture(e.pointerId)) return;
    const rect = stage.getBoundingClientRect();
    position = clamp((e.clientX - rect.left) / rect.width, 0.02, 0.98);
    refresh();
    onChange();
  });

  refresh();
  return {
    toggle(next: Exclude<CompareMode, 'off'>): void {
      if (!canCompare()) return;
      mode = mode === next ? 'off' : next;
      refresh();
      onChange();
    },
    get split(): number {
      return mode === 'off' ? -1 : mode === 'before' ? 1 : position;
    },
  };
}
