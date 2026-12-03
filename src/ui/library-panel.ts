import { fileId } from '../library/files';
import { createQueue } from '../library/queue';
import { createThumbnail } from '../library/thumbnails';

/** Long edge of the thumbnails, in pixels. Shown at about half that size, so they stay sharp on dense screens. */
const THUMB_EDGE = 256;

interface Item {
  file: File;
  id: string;
  tile: HTMLButtonElement;
  picture: HTMLCanvasElement;
}

/**
 * The photo library: a grid of thumbnails of the opened photos. Thumbnails are made when a tile
 * scrolls into view, a few at a time, so a folder with hundreds of photos opens at once.
 */
export function createLibraryPanel(root: HTMLElement, onOpen: (file: File) => void) {
  const grid = root.querySelector<HTMLElement>('#libraryGrid');
  const count = root.querySelector<HTMLElement>('#libraryCount');
  const empty = root.querySelector<HTMLElement>('#libraryEmpty');
  if (!grid || !count || !empty) throw new Error('The library markup is incomplete.');

  const queue = createQueue(3);
  let items: Item[] = [];
  let selected = -1;
  let generation = 0; // a new list makes the thumbnail jobs of the old one stale

  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      observer.unobserve(entry.target);
      const item = items.find((candidate) => candidate.tile === entry.target);
      if (item) void makeThumbnail(item, generation);
    }
  }, { root: grid, rootMargin: '300px' });

  async function makeThumbnail(item: Item, forGeneration: number): Promise<void> {
    const bitmap = await queue.add(() => (forGeneration === generation ? createThumbnail(item.file, THUMB_EDGE) : Promise.resolve(null)));
    if (forGeneration !== generation) { bitmap?.close(); return; }
    if (!bitmap) { item.tile.classList.add('no-preview'); return; }
    item.picture.width = bitmap.width;
    item.picture.height = bitmap.height;
    item.picture.getContext('2d')?.drawImage(bitmap, 0, 0);
    bitmap.close();
    item.tile.classList.add('ready');
  }

  function buildTile(file: File, index: number): Item {
    const tile = document.createElement('button');
    tile.type = 'button';
    tile.className = 'thumb';
    tile.title = file.webkitRelativePath || file.name;
    tile.setAttribute('aria-label', file.name);
    const picture = document.createElement('canvas');
    const name = document.createElement('span');
    name.textContent = file.name;
    tile.append(picture, name);
    tile.addEventListener('click', () => { selected = index; mark(); onOpen(file); });
    return { file, id: fileId(file), tile, picture };
  }

  function mark(): void {
    items.forEach((item, i) => item.tile.setAttribute('aria-pressed', String(i === selected)));
    if (selected >= 0) items[selected].tile.scrollIntoView({ block: 'nearest' });
  }

  return {
    get size(): number { return items.length; },

    /** Shows these photos, replacing the current list. */
    setItems(files: readonly File[]): void {
      generation++;
      observer.disconnect();
      items = files.map(buildTile);
      selected = -1;
      grid.replaceChildren(...items.map((item) => item.tile));
      count.textContent = items.length ? `(${items.length})` : '';
      empty.hidden = items.length > 0;
      items.forEach((item) => observer.observe(item.tile));
    },

    /** Highlights the photo with this id, or nothing for null or a photo that is not in the library. */
    select(id: string | null): void {
      selected = id === null ? -1 : items.findIndex((item) => item.id === id);
      mark();
    },

    /** The photo before (-1) or after (1) the selected one, or null at the ends or when nothing is selected. */
    neighbor(direction: -1 | 1): File | null {
      if (selected < 0) return null;
      return items[selected + direction]?.file ?? null;
    },
  };
}
