import { expect, test } from 'vitest';
import { nacaAirfoil } from '../foil/naca.ts';
import { outlineOfContour } from '../foil/outline.ts';
import { NestedTunnel, RATIO } from './nested.ts';
import { wallsOf } from './walls.ts';

// NACA 0012 at 16 degrees and Reynolds 1000, where the air tears off in regular swirls. Read from figures 10
// and 11 in https://arxiv.org/pdf/2006.10487, which agree with three other papers there within 5 %.
// Both grids are smaller than in the app to save time. The fine one ends half a chord behind the airfoil.
test('average lift and drag of a stalled airfoil', () => {
  const [chord, speed, reynolds] = [64, 0.1, 1000];
  const [width, height] = [2.25 * chord, 1.25 * chord];
  const alpha = (16 * Math.PI) / 180;
  const [cos, sin] = [Math.cos(alpha), Math.sin(alpha)];
  const outline = outlineOfContour(nacaAirfoil('0012').contour).map(
    ([x, z]) => [(0.75 + x * cos + z * sin) * chord, (height - 1) / 2 + (0.1 + z * cos - x * sin) * chord] as const,
  );
  const large = chord / RATIO;
  const inflow = new Float32Array(6 * large).fill(speed);
  const around = { width: 8 * large, height: 6 * large, inflow, sides: 'sliding', openEnd: 'inlet', calming: large, warmup: large / speed } as const;
  const place = { x: 2.25 * large, y: 2.375 * large };
  const tunnel = new NestedTunnel({ width, height }, around, place, (speed * chord) / reynolds, wallsOf(outline, width, height));
  // It takes this long until all swirls are the same.
  tunnel.step((35 * large) / speed);
  const [sum, times] = [{ x: 0, y: 0 }, (8 * large) / speed];
  for (let n = 0; n < times; n++) {
    tunnel.step(1);
    sum.x += tunnel.fine.force.x / times;
    sum.y += tunnel.fine.force.y / times;
  }
  const unit = 0.5 * speed ** 2 * chord;
  const [lift, drag] = [sum.y / unit, sum.x / unit];
  expect(Math.abs(lift / 0.73 - 1), `lift ${lift}`).toBeLessThan(0.1);
  expect(Math.abs(drag / 0.31 - 1), `drag ${drag}`).toBeLessThan(0.1);
});
