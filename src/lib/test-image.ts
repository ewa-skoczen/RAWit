/** Builds a 6000×4000 (24 MP) test image: gradient, 250 px grid and rings. */
export function makeTestImage(): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = 6000;
  canvas.height = 4000;
  const g = canvas.getContext('2d');
  if (!g) throw new Error('2D canvas is not available');

  const gradient = g.createLinearGradient(0, 0, 6000, 4000);
  gradient.addColorStop(0, '#1d3557');
  gradient.addColorStop(0.5, '#e07a5f');
  gradient.addColorStop(1, '#f2cc8f');
  g.fillStyle = gradient;
  g.fillRect(0, 0, 6000, 4000);

  g.strokeStyle = 'rgba(255,255,255,.35)';
  g.lineWidth = 2;
  for (let x = 0; x <= 6000; x += 250) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, 4000); g.stroke(); }
  for (let y = 0; y <= 4000; y += 250) { g.beginPath(); g.moveTo(0, y); g.lineTo(6000, y); g.stroke(); }

  g.lineWidth = 10;
  g.strokeStyle = '#fff';
  for (let r = 300; r <= 1500; r += 300) { g.beginPath(); g.arc(3000, 2000, r, 0, Math.PI * 2); g.stroke(); }

  g.fillStyle = '#fff';
  g.font = 'bold 260px sans-serif';
  g.textAlign = 'center';
  g.fillText('6000 × 4000', 3000, 2090);
  return canvas;
}
