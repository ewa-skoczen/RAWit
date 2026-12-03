import { isRawFile } from '../raw/is-raw';

const IMAGE_EXTENSIONS: readonly string[] = ['jpg', 'jpeg', 'png', 'webp'];

/** A photo RAWit can open: a JPG, PNG or WebP image, or a RAW file. */
export function isPhotoFile(file: { name: string }): boolean {
  if (isRawFile(file.name)) return true;
  const dot = file.name.lastIndexOf('.');
  return dot !== -1 && IMAGE_EXTENSIONS.includes(file.name.slice(dot + 1).toLowerCase());
}

/** Identifies a file across sessions: the saved edits of a photo are filed under this. */
export const fileId = (file: { name: string; size: number; lastModified: number }): string =>
  `${file.name}:${file.size}:${file.lastModified}`;

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const pathOf = (file: File): string => file.webkitRelativePath || file.name;

/** The photos among these files, in the order a file manager shows them (DSC9 before DSC10, ARW before JPG). */
export function photosIn(files: Iterable<File>): File[] {
  return [...files].filter(isPhotoFile).sort((a, b) => collator.compare(pathOf(a), pathOf(b)));
}
