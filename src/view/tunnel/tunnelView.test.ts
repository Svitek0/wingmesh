import { expect, test } from 'vitest';
import { airfoilIds, contourOf } from '../../core/airfoils.ts';
import { nacaAirfoil } from '../../core/foil/naca.ts';
import { outlineOfContour } from '../../core/foil/outline.ts';
import { reshape } from '../../core/foil/shape.ts';
import { degToRad } from '../../core/units.ts';
import { GRIDS, setupOf, usualGrid, wallsNear } from './tunnelView.ts';

test('every airfoil fits into the fine grid at both ends of the slider', () => {
  // The last one is the thickest and most curved that the sliders in Airfoils can make.
  const extreme = reshape(nacaAirfoil('4412').contour, { thickness: 0.24, thicknessAt: 0.3, camber: 0.09, camberAt: 0.4 });
  for (const contour of [...airfoilIds.map(contourOf), extreme]) {
    for (const degrees of [-10, 20]) {
      expect(wallsNear(outlineOfContour(contour), degToRad(degrees), GRIDS[0]).beside.length).toBeGreaterThan(300);
    }
  }
});

test.each(GRIDS)('grid %i has a whole number of cells everywhere', (chord) => {
  const { setup, around } = setupOf(chord, 5000);
  const numbers = [around, around.around!].flatMap(({ setup, place }) => [setup.width, setup.height, setup.calming, place.x, place.y]);
  for (const cells of [setup.width / 4, setup.height / 4, around.setup.width / 4, around.setup.height / 4, ...numbers]) expect(cells % 1).toBe(0);
});

test('higher Reynolds numbers get a finer grid', () => {
  expect([5000, 20_000, 50_000, 100_000].map(usualGrid)).toEqual([256, 256, 384, 384]);
});
