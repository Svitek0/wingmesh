import { expect, test } from 'vitest';
import { cubic, NestedTunnel, RATIO } from './nested.ts';
import { balanced } from './lattice.ts';
import { Tunnel } from './tunnel.ts';
import { noWalls } from './walls.ts';

test('four neighbours give a cubic curve exactly', () => {
  const curve = (x: number) => 2 - x + 3 * x ** 2 - 0.5 * x ** 3;
  for (const part of [0, 0.125, 0.5, 0.875]) {
    const value = cubic(part).reduce((sum, weight, i) => sum + weight * curve(i - 1), 0);
    expect(value).toBeCloseTo(curve(part), 12);
  }
});

test('a channel with a fine grid in the middle keeps the exact parabola', () => {
  // The friction holds the parabola, so with a wrong ratio the flow would bend at the edge of the fine grid.
  const [height, speed, viscosity] = [20, 0.02, 0.24];
  const exact = (y: number) => (6 * speed * (y + 0.5) * (height - y - 0.5)) / height ** 2;
  const inflow = Float32Array.from({ length: height }, (_, y) => exact(y));
  const around = { width: 40, height, inflow, sides: 'sticky', openEnd: 'outlet', calming: 0, warmup: 0 } as const;
  const [width, up] = [14 * RATIO, 10 * RATIO];
  const tunnel = new NestedTunnel({ width, height: up }, around, { x: 12, y: 4 }, viscosity, noWalls(width, up));
  tunnel.step(4000);
  const off = (u: number, y: number) => Math.abs(u - exact(y)) / (1.5 * speed);
  for (let y = 0; y < up; y += 5) expect(off(tunnel.fine.at(width / 2, y).u, 4 + (y + 0.5) / RATIO - 0.5), `fine row ${y}`).toBeLessThan(0.005);
  for (let y = 0; y < height; y++) expect(off(tunnel.coarse.at(33, y).u, y), `row ${y} behind`).toBeLessThan(0.005);
});

test('a swirl flies out of the fine grid as if there was no edge', () => {
  const [speed, viscosity, size] = [0.08, 0.004, 14];
  const [wide, high] = [64, 32]; // coarse cells
  const fine = { width: 32 * RATIO, height: 20 * RATIO };
  const place = { x: 8, y: 6 };
  const ends = { sides: 'sliding', openEnd: 'inlet', calming: 0, warmup: 0 } as const;
  const nested = new NestedTunnel(fine, { ...ends, width: wide, height: high, inflow: new Float32Array(high).fill(speed) }, place, viscosity, noWalls(fine.width, fine.height));
  const alone = new Tunnel({ ...nested.coarse.setup });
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
  put(nested.fine, (x, y) => [place.x * RATIO + x, place.y * RATIO + y]);
  put(alone, (x, y) => [RATIO * (x + 0.5) - 0.5, RATIO * (y + 0.5) - 0.5]);
  put(nested.coarse, (x, y) => [RATIO * (x + 0.5) - 0.5, RATIO * (y + 0.5) - 0.5]);
  for (let part = 1; part <= 5; part++) {
    nested.step(60);
    whole.step(60 * RATIO);
    alone.step(60);
    let [inside, outside, rough] = [0, 0, 0];
    for (let y = 8; y < fine.height - 8; y += 3) {
      for (let x = 8; x < fine.width - 8; x += 3) {
        const [a, b] = [nested.fine.at(x, y), whole.at(place.x * RATIO + x, place.y * RATIO + y)];
        inside = Math.max(inside, Math.hypot(a.u - b.u, a.v - b.v));
      }
    }
    for (let y = 4; y < high - 4; y++) {
      for (let x = place.x + 33; x < wide - 6; x++) {
        const a = nested.coarse.at(x, y);
        const b = whole.at(RATIO * x + 1, RATIO * y + 1);
        const c = whole.at(RATIO * x + 2, RATIO * y + 2);
        const d = alone.at(x, y);
        rough = Math.max(rough, Math.hypot(d.u - (b.u + c.u) / 2, d.v - (b.v + c.v) / 2));
        outside = Math.max(outside, Math.hypot(a.u - (b.u + c.u) / 2, a.v - (b.v + c.v) / 2));
      }
    }
    expect(inside / 0.05, `part ${part} inside`).toBeLessThan(0.02);
    // Large cells blur the swirl by themselves. The edge may add only a little.
    expect((outside - rough) / 0.05, `part ${part} outside`).toBeLessThan(0.025);
  }
});
