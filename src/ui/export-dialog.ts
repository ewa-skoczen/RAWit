import { exportSize, type ExportFormat } from '../export/export-size';
import { el } from '../lib/dom';

export interface ExportRequest {
  name: string;
  format: ExportFormat;
  /** JPEG quality from 0 to 1. */
  quality: number;
  longEdge: number;
}

export interface ExportDefaults {
  name: string;
  width: number;
  height: number;
  /** Largest allowed long edge: the source size, capped by the GPU texture limit. */
  maxEdge: number;
}

type ExportRunner = (request: ExportRequest, onProgress: (fraction: number) => void, signal: AbortSignal) => Promise<void>;

const MIN_EDGE = 16;
const safeFileName = (name: string): string => name.replace(/[\\/:*?"<>|]+/g, '').trim() || 'photo';

/** The export dialog: format, quality and size, with a progress bar and cancel while it runs. */
export function createExportDialog(run: ExportRunner) {
  const dialog = el<HTMLDialogElement>('exportDialog');
  const form = el<HTMLFormElement>('exportForm');
  const nameInput = el<HTMLInputElement>('exportName');
  const qualityInput = el<HTMLInputElement>('exportQuality');
  const qualityField = el('qualityField');
  const qualityOut = el('qualityOut');
  const edgeInput = el<HTMLInputElement>('exportEdge');
  const summary = el('exportSummary');
  const progress = el<HTMLProgressElement>('exportProgress');
  const startButton = el<HTMLButtonElement>('exportStart');
  let defaults: ExportDefaults | null = null;
  let controller: AbortController | null = null;

  const format = (): ExportFormat => ((form.elements.namedItem('format') as RadioNodeList).value === 'png' ? 'png' : 'jpeg');

  function longEdge(): number {
    if (!defaults) return MIN_EDGE;
    const typed = Math.round(Number(edgeInput.value));
    return Number.isFinite(typed) ? Math.min(defaults.maxEdge, Math.max(MIN_EDGE, typed)) : defaults.maxEdge;
  }

  function refresh(): void {
    qualityField.hidden = format() === 'png';
    qualityOut.textContent = qualityInput.value;
    if (!defaults) return;
    const size = exportSize(defaults.width, defaults.height, longEdge());
    summary.textContent = `${size.width} × ${size.height} px (${((size.width * size.height) / 1e6).toFixed(1)} MP)`;
  }

  function setBusy(busy: boolean): void {
    for (const input of form.querySelectorAll('input')) input.disabled = busy;
    startButton.disabled = busy;
    progress.hidden = !busy;
    progress.value = 0;
  }

  async function start(): Promise<void> {
    if (!defaults || controller) return;
    const current = new AbortController();
    controller = current;
    setBusy(true);
    try {
      await run(
        { name: safeFileName(nameInput.value), format: format(), quality: Number(qualityInput.value) / 100, longEdge: longEdge() },
        (fraction) => { progress.value = fraction; },
        current.signal,
      );
      dialog.close();
    } catch (error) {
      const cancelled = error instanceof DOMException && error.name === 'AbortError';
      if (!cancelled) {
        summary.textContent = 'Export failed. Try a smaller size.';
        console.error(error);
      }
    } finally {
      controller = null;
      setBusy(false);
    }
  }

  form.addEventListener('input', refresh);
  form.addEventListener('submit', (event) => { event.preventDefault(); void start(); });
  el('exportCancel').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => controller?.abort()); // closing or pressing Esc cancels a running export

  return {
    open(next: ExportDefaults): void {
      defaults = next;
      nameInput.value = next.name;
      edgeInput.max = String(next.maxEdge);
      edgeInput.value = String(next.maxEdge);
      setBusy(false);
      refresh();
      dialog.showModal();
    },
  };
}
