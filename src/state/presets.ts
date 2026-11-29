import { defaultParams, type EditParams } from './edit-params';
import { sanitizeParams } from './serialize';
import { kvDelete, kvList, kvSet } from './storage';

export interface Preset {
  id: string;
  name: string;
  params: EditParams;
  builtIn: boolean;
}

interface StoredPreset { id: string; name: string; params: unknown; createdAt: number }

const builtIn = (id: string, name: string, params: Partial<EditParams>): Preset => ({
  id: `builtin-${id}`, name, params: { ...defaultParams(), ...params }, builtIn: true,
});

export const BUILT_IN_PRESETS: readonly Preset[] = [
  builtIn('warm-glow', 'Warm glow', { exposure: 0.2, contrast: 10, temperature: 25, saturation: 10, vignette: -20 }),
  builtIn('cool-matte', 'Cool matte', { contrast: -15, temperature: -25, saturation: -15 }),
  builtIn('punchy', 'Punchy', { exposure: 0.1, contrast: 30, highlights: -15, shadows: 15, saturation: 25, vignette: -15 }),
  builtIn('faded', 'Faded', { exposure: 0.3, contrast: -25, blacks: 30, temperature: 8, saturation: -20 }),
  builtIn('black-and-white', 'Black and white', { contrast: 20, saturation: -100 }),
];

/** Built-in presets first, then the user's own in the order they were saved. */
export async function listPresets(): Promise<Preset[]> {
  let user: Preset[] = [];
  try {
    const stored = await kvList<StoredPreset>('presets');
    user = stored
      .sort((a, b) => a.createdAt - b.createdAt)
      .map((p) => ({ id: p.id, name: String(p.name), params: sanitizeParams(p.params), builtIn: false }));
  } catch { /* storage unavailable: built-in presets still work */ }
  return [...BUILT_IN_PRESETS, ...user];
}

export async function savePreset(name: string, params: EditParams): Promise<void> {
  const createdAt = Date.now();
  const id = `user-${createdAt.toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  const stored: StoredPreset = { id, name, params, createdAt };
  await kvSet('presets', id, stored);
}

export async function deletePreset(id: string): Promise<void> {
  await kvDelete('presets', id);
}
