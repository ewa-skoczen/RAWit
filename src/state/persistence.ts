import type { EditParams } from './edit-params';
import type { HistorySnapshot } from './edit-history';
import { sanitizeParams } from './serialize';
import { kvGet, kvSet } from './storage';

/** The last opened photo, so a reload can bring it back together with its edits. */
export interface SavedSession {
  id: string;
  name: string;
  /** The photo itself, or null for the built-in test image. */
  blob: Blob | null;
  lastModified: number;
}

/* Storage is a convenience, never a requirement: every function here swallows storage errors. */

export async function saveEdits(imageId: string, snapshot: HistorySnapshot<EditParams>): Promise<void> {
  try { await kvSet('edits', imageId, snapshot); } catch { /* quota or private mode */ }
}

export async function loadEdits(imageId: string): Promise<HistorySnapshot<EditParams> | null> {
  try {
    const raw = await kvGet<HistorySnapshot<unknown>>('edits', imageId);
    if (!raw || !Array.isArray(raw.entries) || raw.entries.length === 0) return null;
    return {
      entries: raw.entries.map((entry) => ({ label: String(entry.label), state: sanitizeParams(entry.state) })),
      index: Number(raw.index) || 0,
    };
  } catch {
    return null;
  }
}

export async function saveSession(session: SavedSession): Promise<void> {
  try { await kvSet('session', 'last', session); } catch { /* quota or private mode */ }
}

export async function loadSession(): Promise<SavedSession | null> {
  try { return (await kvGet<SavedSession>('session', 'last')) ?? null; } catch { return null; }
}
