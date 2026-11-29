import { el } from '../lib/dom';
import type { RawInfo } from '../raw/normalize';

const FIELDS: ReadonlyArray<readonly [keyof RawInfo, string]> = [
  ['camera', 'Camera'], ['lens', 'Lens'], ['iso', 'ISO'], ['shutter', 'Shutter'], ['aperture', 'Aperture'], ['focalLength', 'Focal length'],
];

/** Shows the Camera section for RAW files and hides it for everything else (pass null). */
export function showRawInfo(info: RawInfo | null, extra: ReadonlyArray<readonly [string, string]> = []): void {
  el('rawGroup').hidden = info === null;
  const rows: Array<readonly [string, string]> = [];
  if (info) {
    for (const [key, label] of FIELDS) {
      const value = info[key];
      if (value) rows.push([label, value]);
    }
    rows.push(...extra);
  }
  el('rawInfo').replaceChildren(...rows.flatMap(([label, value]) => {
    const term = document.createElement('dt');
    term.textContent = label;
    const detail = document.createElement('dd');
    detail.textContent = value;
    return [term, detail];
  }));
}
