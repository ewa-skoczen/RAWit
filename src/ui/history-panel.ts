import type { HistoryEntry } from '../state/edit-history';

/** Lists history entries newest first. Clicking an entry jumps to that state. */
export function createHistoryPanel(list: HTMLElement, onJump: (index: number) => void) {
  return {
    update(entries: readonly HistoryEntry<unknown>[], position: number): void {
      const items = entries.map((entry, index) => {
        const item = document.createElement('li');
        if (index > position) item.className = 'future'; // undone steps, still reachable with redo
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = entry.label;
        if (index === position) button.setAttribute('aria-current', 'true');
        button.addEventListener('click', () => onJump(index));
        item.append(button);
        return item;
      });
      list.replaceChildren(...items.reverse());
    },
  };
}
