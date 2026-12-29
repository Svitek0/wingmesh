import { expect, test } from 'vitest';
import { nacaAirfoil } from '../foil/naca.ts';
import { outlineOfContour } from '../foil/outline.ts';
import { Tunnel } from './tunnel.ts';
import { wallsOf } from './walls.ts';

// NACA 0012 at 16 degrees and Reynolds 1000, where the air tears off in regular swirls. Read from figures 10
// and 11 in https://arxiv.org/pdf/2006.10487, which agree with three other papers there within 5 %.
test('average lift and drag of a stalled airfoil', () => {
  const [chord, speed, reynolds] = [32, 0.1, 1000];
  const [width, height] = [8 * chord, 6 * chord];
  const alpha = (16 * Math.PI) / 180;
  const [cos, sin] = [Math.cos(alpha), Math.sin(alpha)];
  const outline = outlineOfContour(nacaAirfoil('0012').contour).map(
    ([x, z]) => [(2.5 + x * cos + z * sin) * chord, (height - 1) / 2 + (z * cos - x * sin) * chord] as const,
  );
  const inflow = new Float32Array(height).fill(speed);
  const setup = { width, height, viscosity: (speed * chord) / reynolds, inflow, sides: 'sliding', openEnd: 'inlet', calming: 0.6 * chord, warmup: chord / speed } as const;
  const tunnel = new Tunnel(setup, wallsOf(outline, width, height));
  tunnel.step((12 * chord) / speed);
  const [sum, times] = [{ x: 0, y: 0 }, 400];
  for (let n = 0; n < times; n++) {
    tunnel.step(10);
    sum.x += tunnel.force.x / times;
    sum.y += tunnel.force.y / times;
  }
  const unit = 0.5 * speed ** 2 * chord;
  expect(Math.abs(sum.y / unit / 0.73 - 1)).toBeLessThan(0.1);
  expect(Math.abs(sum.x / unit / 0.31 - 1)).toBeLessThan(0.1);
});
