export interface StampBrush {
  /** Brush diameter as a fraction of the image's long edge. */
  size: number;
  flow: number;
}

/**
 * Turns a brush path into evenly spaced stamps. It remembers where the last stamp was, so a stroke
 * fed in pieces (as pointer events arrive) comes out exactly like the same stroke fed at once.
 * Pure geometry with no WebGL, which keeps it testable.
 */
export class StampWalker {
  private last: { x: number; y: number; radius: number } | null = null;
  private carry = 0; // distance travelled since the last stamp
  private readonly baseRadius: number;

  constructor(private readonly width: number, private readonly height: number, private readonly brush: StampBrush) {
    this.baseRadius = Math.max(0.5, (brush.size * Math.max(width, height)) / 2);
  }

  /**
   * Moves the brush to a point (normalized 0 to 1) and returns the stamps to draw on the way, as groups
   * of four numbers: x and y in mask pixels, radius in mask pixels, and flow.
   */
  add(nx: number, ny: number, pressure = 1): number[] {
    const x = nx * this.width;
    const y = ny * this.height;
    const radius = this.baseRadius * Math.max(0.2, Math.min(1, pressure));
    const stamps: number[] = [];
    if (!this.last) {
      stamps.push(x, y, radius, this.brush.flow);
      this.last = { x, y, radius };
      this.carry = 0;
      return stamps;
    }
    const dx = x - this.last.x;
    const dy = y - this.last.y;
    const distance = Math.hypot(dx, dy);
    if (distance === 0) return stamps;

    const spacing = Math.max(1, 0.3 * radius);
    let next = spacing - this.carry; // distance along this segment to the next stamp
    while (next <= distance) {
      const t = next / distance;
      stamps.push(this.last.x + dx * t, this.last.y + dy * t, this.last.radius + (radius - this.last.radius) * t, this.brush.flow);
      next += spacing;
    }
    this.carry = distance - (next - spacing);
    this.last = { x, y, radius };
    return stamps;
  }
}
