import { sanitizeState, type EditState } from '../state/edit-state';
import type { HistorySnapshot } from '../state/edit-history';

/**
 * A RAWit project is one file that holds everything needed to continue later: the photo as it was opened (RAW
 * files stay RAW), the whole edit history, and the pictures of added layers.
 *
 * Layout: the 8 bytes "RAWITPRJ", the length of the header as a 32-bit little-endian number, the header as
 * UTF-8 JSON, then the pictures one after the other. The header lists their sizes, so reading never has to
 * load the whole file into memory.
 */
export const PROJECT_EXTENSION = 'rawit';
export const isProjectFile = (name: string): boolean => name.toLowerCase().endsWith(`.${PROJECT_EXTENSION}`);

const MAGIC = 'RAWITPRJ';
const FORMAT = 1;

export interface ProjectPicture { id: string; blob: Blob }

export interface Project {
  /** The photo's file name, such as `DSC0123.ARW`. */
  name: string;
  lastModified: number;
  /** The photo as it was opened, or null for the built-in test image. */
  photo: Blob | null;
  history: HistorySnapshot<EditState>;
  /** Pictures of added layers, by picture id. */
  pictures: ProjectPicture[];
}

interface Header {
  format: number;
  name: string;
  lastModified: number;
  photo: { size: number; type: string } | null;
  history: unknown;
  pictures: Array<{ id: string; size: number; type: string }>;
}

export function writeProject(project: Project): Blob {
  const header: Header = {
    format: FORMAT,
    name: project.name,
    lastModified: project.lastModified,
    photo: project.photo ? { size: project.photo.size, type: project.photo.type } : null,
    history: project.history,
    pictures: project.pictures.map(({ id, blob }) => ({ id, size: blob.size, type: blob.type })),
  };
  const json = new TextEncoder().encode(JSON.stringify(header));
  const length = new Uint8Array(4);
  new DataView(length.buffer).setUint32(0, json.length, true);
  const parts: BlobPart[] = [MAGIC, length, json];
  if (project.photo) parts.push(project.photo);
  for (const { blob } of project.pictures) parts.push(blob);
  return new Blob(parts, { type: 'application/x-rawit-project' });
}

/** Reads a project file. Returns null when the file is not a RAWit project, or is damaged or from a newer version. */
export async function readProject(file: Blob): Promise<Project | null> {
  try {
    const start = MAGIC.length + 4;
    if (file.size < start) return null;
    const head = new Uint8Array(await file.slice(0, start).arrayBuffer());
    if (new TextDecoder().decode(head.subarray(0, MAGIC.length)) !== MAGIC) return null;
    const headerLength = new DataView(head.buffer).getUint32(MAGIC.length, true);
    if (start + headerLength > file.size) return null;
    const header = JSON.parse(await file.slice(start, start + headerLength).text()) as Header;
    if (header.format !== FORMAT || typeof header.name !== 'string') return null;

    let offset = start + headerLength;
    const next = (size: number, type: string): Blob => {
      if (!Number.isFinite(size) || size < 0 || offset + size > file.size) throw new Error('The file is shorter than its header says.');
      const blob = file.slice(offset, offset + size, type);
      offset += size;
      return blob;
    };
    const photo = header.photo ? next(header.photo.size, String(header.photo.type)) : null;
    const pictures = (Array.isArray(header.pictures) ? header.pictures : []).map((p) => ({ id: String(p.id), blob: next(p.size, String(p.type)) }));

    const raw = header.history as HistorySnapshot<unknown> | undefined;
    if (!raw || !Array.isArray(raw.entries) || raw.entries.length === 0) return null;
    const history: HistorySnapshot<EditState> = {
      entries: raw.entries.map((entry) => ({ label: String(entry.label), state: sanitizeState(entry.state) })),
      index: Number(raw.index) || 0,
    };
    return { name: header.name, lastModified: Number(header.lastModified) || 0, photo, history, pictures };
  } catch {
    return null;
  }
}
