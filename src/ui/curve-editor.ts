import {
  CURVE_CHANNELS, addPoint, defaultCurve, evalCurve, isIdentityPoints, movePoint, removePoint,
  type CurveChannel, type ToneCurve,
} from '../state/curve';

type OnChange = (curve: ToneCurve, label: string, key?: string) => void;

const CHANNEL_LABEL: Record<CurveChannel, string> = { rgb: 'RGB', r: 'Red', g: 'Green', b: 'Blue' };
const CHANNEL_COLOR: Record<CurveChannel, string> = { rgb: '#ffffff', r: '#ff5a5a', g: '#4cd964', b: '#5a9bff' };
const GRAB = 10; // how close (CSS pixels) the pointer must be to a point to grab it

/**
 * The tone curve editor: a square canvas where points are clicked in, dragged and double-clicked away,
 * and buttons that pick the channel. It keeps no edit state of its own, the curve comes from `render`
 * and every change goes out through `onChange`.
 */
export function createCurveEditor(root: HTMLElement, onChange: OnChange) {
  let curve: ToneCurve = defaultCurve();
  let channel: CurveChannel = 'rgb';
  let dragging = -1;

  const channels = document.createElement('div');
  channels.className = 'seg curve-channels';
  channels.setAttribute('role', 'group');
  channels.setAttribute('aria-label', 'Curve channel');
  const buttons = new Map<CurveChannel, HTMLButtonElement>();
  for (const id of CURVE_CHANNELS) {
    const button = document.createElement('button');
    button.textContent = CHANNEL_LABEL[id];
    button.addEventListener('click', () => { channel = id; draw(); });
    buttons.set(id, button);
    channels.append(button);
  }

  const canvas = document.createElement('canvas');
  canvas.className = 'curve-canvas';
  canvas.setAttribute('aria-label', 'Tone curve');
  canvas.title = 'Click to add a point, drag to move it, double-click a point to remove it';

  const reset = document.createElement('button');
  reset.textContent = 'Reset curve';
  reset.addEventListener('click', () => onChange(defaultCurve(), 'Reset curve'));
  const hint = document.createElement('p');
  hint.className = 'hint';
  hint.textContent = 'Click to add a point, drag to move it, double-click a point to remove it.';
  const actions = document.createElement('div');
  actions.className = 'actions';
  actions.append(reset);

  root.append(channels, canvas, actions, hint);

  const size = (): number => canvas.clientWidth;
  const toPixels = (x: number, y: number): { px: number; py: number } => ({ px: x * size(), py: (1 - y) * size() });

  function draw(): void {
    const side = size();
    if (side === 0) return;
    const dpr = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(side * dpr)) { canvas.width = Math.round(side * dpr); canvas.height = canvas.width; }
    const g = canvas.getContext('2d');
    if (!g) return;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, side, side);
    g.fillStyle = '#262626';
    g.fillRect(0, 0, side, side);

    g.strokeStyle = '#3c3c3c';
    g.lineWidth = 1;
    g.beginPath();
    for (let i = 1; i < 4; i++) {
      g.moveTo((side * i) / 4, 0); g.lineTo((side * i) / 4, side);
      g.moveTo(0, (side * i) / 4); g.lineTo(side, (side * i) / 4);
    }
    g.stroke();
    g.strokeStyle = '#555';
    g.beginPath(); g.moveTo(0, side); g.lineTo(side, 0); g.stroke();

    const trace = (id: CurveChannel, color: string, width: number): void => {
      g.strokeStyle = color;
      g.lineWidth = width;
      g.beginPath();
      for (let i = 0; i <= 128; i++) {
        const { px, py } = toPixels(i / 128, evalCurve(curve[id], i / 128));
        if (i === 0) g.moveTo(px, py); else g.lineTo(px, py);
      }
      g.stroke();
    };
    for (const id of CURVE_CHANNELS) if (id !== channel && !isIdentityPoints(curve[id])) trace(id, `${CHANNEL_COLOR[id]}55`, 1); // the other channels, faint
    trace(channel, CHANNEL_COLOR[channel], 2);

    g.fillStyle = '#1c1c1c';
    g.strokeStyle = CHANNEL_COLOR[channel];
    g.lineWidth = 1.5;
    curve[channel].forEach((point, index) => {
      const { px, py } = toPixels(point.x, point.y);
      g.beginPath();
      g.arc(px, py, index === dragging ? 6 : 4.5, 0, Math.PI * 2);
      g.fill();
      g.stroke();
    });
    for (const [id, button] of buttons) button.setAttribute('aria-pressed', String(id === channel));
  }

  const local = (e: PointerEvent | MouseEvent): { x: number; y: number } => {
    const box = canvas.getBoundingClientRect();
    return { x: (e.clientX - box.left) / box.width, y: 1 - (e.clientY - box.top) / box.height };
  };
  const nearestPoint = (e: MouseEvent): number => {
    const { x, y } = local(e);
    let best = -1;
    let bestDistance = GRAB;
    curve[channel].forEach((p, i) => {
      const distance = Math.hypot((p.x - x) * size(), (p.y - y) * size());
      if (distance <= bestDistance) { best = i; bestDistance = distance; }
    });
    return best;
  };
  const withPoints = (points: ToneCurve[CurveChannel]): ToneCurve => ({ ...curve, [channel]: points });

  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    canvas.setPointerCapture(e.pointerId);
    const hit = nearestPoint(e);
    if (hit >= 0) { dragging = hit; draw(); return; }
    const { x, y } = local(e);
    const added = addPoint(curve[channel], x, y);
    dragging = added.index;
    curve = withPoints(added.points);
    onChange(curve, `Curve: add point (${CHANNEL_LABEL[channel]})`);
  });

  canvas.addEventListener('pointermove', (e) => {
    if (dragging < 0) { canvas.style.cursor = nearestPoint(e) >= 0 ? 'grab' : 'crosshair'; return; }
    const { x, y } = local(e);
    curve = withPoints(movePoint(curve[channel], dragging, x, y));
    onChange(curve, `Curve: move point (${CHANNEL_LABEL[channel]})`, `curve:${channel}`);
  });

  const release = (): void => { dragging = -1; draw(); };
  canvas.addEventListener('pointerup', release);
  canvas.addEventListener('pointercancel', release);

  canvas.addEventListener('dblclick', (e) => {
    const hit = nearestPoint(e);
    if (hit < 0) return;
    const points = removePoint(curve[channel], hit);
    if (points.length === curve[channel].length) return;
    curve = withPoints(points);
    onChange(curve, `Curve: remove point (${CHANNEL_LABEL[channel]})`);
  });

  new ResizeObserver(draw).observe(canvas);

  return {
    /** Shows this curve. Call whenever the edit state changes. */
    render(next: ToneCurve): void {
      curve = next;
      draw();
    },
  };
}
