import { expect, test } from 'vitest';
import { balanced } from './lattice.ts';
import { type Around, coarseViscosity, cubic, NestedTunnel, RATIO } from './nested.ts';
import { Tunnel, type TunnelSetup } from './tunnel.ts';
import { noWalls } from './walls.ts';

test('four neighbours give a cubic curve exactly', () => {
  const curve = (x: number) => 2 - x + 3 * x ** 2 - 0.5 * x ** 3;
  for (const part of [0, 0.125, 0.5, 0.875]) {
    const value = cubic(part).reduce((sum, weight, i) => sum + weight * curve(i - 1), 0);
    expect(value).toBeCloseTo(curve(part), 12);
  }
});

/** A grid whose edge is written from the one around it, so its own ends do nothing. */
const inside = (width: number, height: number, viscosity: number): TunnelSetup => ({
  width, height, viscosity, inflow: new Float32Array(height), sides: 'sliding', openEnd: 'inlet', calming: 0, warmup: 0,
});

test('a channel with a fine grid in the middle keeps the exact parabola', () => {
  // The friction holds the parabola, so with a wrong ratio the flow would bend at the edge of the fine grid.
  const [height, speed, viscosity] = [20, 0.02, 0.24];
  const exact = (y: number) => (6 * speed * (y + 0.5) * (height - y - 0.5)) / height ** 2;
  const inflow = Float32Array.from({ length: height }, (_, y) => exact(y));
  const whole = { width: 40, height, viscosity: coarseViscosity(viscosity), inflow, sides: 'sticky', openEnd: 'outlet', calming: 0, warmup: 0 } as const;
  const [width, up] = [14 * RATIO, 10 * RATIO];
  const tunnel = new NestedTunnel(inside(width, up, viscosity), noWalls(width, up), { setup: whole, place: { x: 12, y: 4 } });
  tunnel.step(4000 * RATIO);
  const off = (u: number, y: number) => Math.abs(u - exact(y)) / (1.5 * speed);
  for (let y = 0; y < up; y += 5) expect(off(tunnel.grid.at(width / 2, y).u, 4 + (y + 0.5) / RATIO - 0.5), `fine row ${y}`).toBeLessThan(0.005);
  for (let y = 0; y < height; y++) expect(off(tunnel.around!.grid.at(33, y).u, y), `row ${y} behind`).toBeLessThan(0.005);
});

test.each([2, 3])('a swirl flies out of %i grids as if there was no edge', (grids) => {
  const [speed, viscosity, size] = [0.08, 0.004, 14];
  const [wide, high] = [64, 32]; // coarse cells
  const [width, height] = [32 * RATIO, 20 * RATIO];
  const place = { x: 8, y: 6 };
  const ends = { sides: 'sliding', openEnd: 'inlet', calming: 0, warmup: 0 } as const;
  const far = { ...ends, width: wide, height: high, viscosity: coarseViscosity(viscosity), inflow: new Float32Array(high).fill(speed) };
  const around: Around = { setup: far, place };
  // The third one is small and right around the swirl. Its corner is in the cells of the second.
  const [corner, small] = [{ x: 56, y: 18 }, 48 * RATIO];
  const second = inside(width, height, viscosity);
  const nested =
    grids === 2
      ? new NestedTunnel(second, noWalls(width, height), around)
      : new NestedTunnel(inside(small, small, viscosity * RATIO), noWalls(small, small), { setup: second, place: corner, around });
  const [fine, coarse] = grids === 2 ? [nested.grid, nested.around!.grid] : [nested.around!.grid, nested.around!.around!.grid];
  const alone = new Tunnel(far);
  const whole = new Tunnel({ ...ends, width: wide * RATIO, height: high * RATIO, viscosity, inflow: new Float32Array(high * RATIO).fill(speed) });
  // The same swirl into all grids, in fine cells of the whole one.
  const middle = [(place.x + 20) * RATIO, (place.y + 10) * RATIO + 3];
  const put = (tunnel: Tunnel, toWhole: (x: number, y: number) => [number, number]) => {
    const { width, height } = tunnel.setup;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const [px, py] = toWhole(x, y);
        const [dx, dy] = [px - middle[0], py - middle[1]];
        const turn = (0.05 / size) * Math.exp(0.5 - (dx * dx + dy * dy) / (2 * size * size));
        const rho = -1.5 * (turn * size) ** 2; // the middle of a swirl sucks
        for (let i = 0; i < 9; i++) tunnel.air[i * width * height + y * width + x] = balanced(i, rho, speed - turn * dy, turn * dx);
      }
    }
  };
  put(whole, (x, y) => [x, y]);
  put(fine, (x, y) => [place.x * RATIO + x, place.y * RATIO + y]);
  put(alone, (x, y) => [RATIO * (x + 0.5) - 0.5, RATIO * (y + 0.5) - 0.5]);
  put(coarse, (x, y) => [RATIO * (x + 0.5) - 0.5, RATIO * (y + 0.5) - 0.5]);
  if (grids === 3) put(nested.grid, (x, y) => [place.x * RATIO + corner.x + (x + 0.5) / RATIO - 0.5, place.y * RATIO + corner.y + (y + 0.5) / RATIO - 0.5]);
  /** The third grid covers a part of the second, which then has nothing of its own there. */
  const isCovered = (x: number, y: number) => grids === 3 && x >= corner.x && y >= corner.y && x < corner.x + 48 && y < corner.y + 48;
  for (let part = 1; part <= 5; part++) {
    nested.step(60 * RATIO ** (grids - 1));
    whole.step(60 * RATIO);
    alone.step(60);
    let [near, inside, outside, rough] = [0, 0, 0, 0];
    for (let y = 8; y < height - 8; y += 3) {
      for (let x = 8; x < width - 8; x += 3) {
        if (isCovered(x, y)) continue;
        const [a, b] = [fine.at(x, y), whole.at(place.x * RATIO + x, place.y * RATIO + y)];
        inside = Math.max(inside, Math.hypot(a.u - b.u, a.v - b.v));
      }
    }
    for (let y = 0; grids === 3 && y < 48; y += 3) {
      for (let x = 0; x < 48; x += 3) {
        // The middle of a cell of the whole grid is between four of the third one.
        const four = [[1, 1], [2, 1], [1, 2], [2, 2]].map(([i, j]) => nested.grid.at(RATIO * x + i, RATIO * y + j));
        const mean = (what: 'u' | 'v') => four.reduce((sum, flow) => sum + flow[what] / 4, 0);
        const b = whole.at(place.x * RATIO + corner.x + x, place.y * RATIO + corner.y + y);
        near = Math.max(near, Math.hypot(mean('u') - b.u, mean('v') - b.v));
      }
    }
    for (let y = 4; y < high - 4; y++) {
      for (let x = place.x + 33; x < wide - 6; x++) {
        const a = coarse.at(x, y);
        const b = whole.at(RATIO * x + 1, RATIO * y + 1);
        const c = whole.at(RATIO * x + 2, RATIO * y + 2);
        const d = alone.at(x, y);
        rough = Math.max(rough, Math.hypot(d.u - (b.u + c.u) / 2, d.v - (b.v + c.v) / 2));
        outside = Math.max(outside, Math.hypot(a.u - (b.u + c.u) / 2, a.v - (b.v + c.v) / 2));
      }
    }
    expect(near / 0.05, `part ${part} in the third`).toBeLessThan(0.02);
    expect(inside / 0.05, `part ${part} inside`).toBeLessThan(0.02);
    // Large cells blur the swirl by themselves. The edge may add only a little.
    expect((outside - rough) / 0.05, `part ${part} outside`).toBeLessThan(0.025);
  }
});
