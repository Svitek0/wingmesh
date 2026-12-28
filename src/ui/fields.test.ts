import { describe, expect, test } from 'vitest';
import { type Design, parseDesign, serializeDesign } from '../core/design.ts';
import { flyingWing, trainer } from '../core/templates.ts';
import {
  aileronFields,
  elevatorField,
  type Field,
  finFields,
  finWeightFields,
  fuselageFields,
  motorFields,
  partFields,
  tailFields,
  tailWeightFields,
  wingFields,
  wingWeightFields,
} from './fields.ts';

const all: [string, Field][] = Object.entries({
  wing: wingFields,
  aileron: aileronFields,
  tail: tailFields,
  fin: finFields.fuselage,
  fuselage: fuselageFields,
  motor: motorFields,
  part: partFields(2),
  elevator: [elevatorField],
  'wing weight': wingWeightFields.slice(0, 1),
  'tail weight': tailWeightFields.slice(0, 1),
  'fin weight': finWeightFields.fuselage.slice(0, 1),
}).flatMap(([group, fields]) => fields.map((field): [string, Field] => [`${group}: ${field.label}`, field]));

test.each(all)('%s writes the number it reads and nothing else', (_, field) => {
  const old = field.get(trainer);
  expect(old).toBeGreaterThanOrEqual(field.range[0]);
  expect(old).toBeLessThanOrEqual(field.range[1]);
  const value = old + 0.25 * (field.range[1] - old);
  const changed = field.set(trainer, value);
  expect(field.get(changed)).toBeCloseTo(value, 12);
  // Setting the old value back gives the old design: no other field moved.
  const back = JSON.parse(serializeDesign(field.set(changed, old)), (_key, item) =>
    typeof item === 'number' ? Number(item.toFixed(9)) : item,
  );
  const original = JSON.parse(serializeDesign(trainer), (_key, item) =>
    typeof item === 'number' ? Number(item.toFixed(9)) : item,
  );
  expect(back).toEqual(original);
  // Both ends of the range survive saving and loading.
  if (field.label.includes('half span')) return; // these two also limit each other
  for (const end of field.range) expect(() => parseDesign(serializeDesign(field.set(trainer, end)))).not.toThrow();
});

describe.each([
  ['wing', wingWeightFields],
  ['tail', tailWeightFields],
  ['fin', finWeightFields.fuselage],
] as const)('weight of the %s', (part, [perArea, total]) => {
  const longer = (design: Design): Design => ({ ...design, [part]: { ...design[part]!, rootChord: 1.3 * design[part]!.rootChord } });

  test('the total one stays when the shape changes', () => {
    const design = total.set(trainer, 0.3);
    expect(total.get(design)).toBeCloseTo(0.3, 12);
    expect([perArea.follows!(design), total.follows!(design)]).toEqual([true, false]);
    expect(total.get(longer(design))).toBeCloseTo(0.3, 12);
    expect(perArea.get(longer(design))).toBeLessThan(perArea.get(design));
  });

  test('the one per area stays when it was typed last', () => {
    const design = perArea.set(total.set(trainer, 0.3), 0.7);
    expect(perArea.get(design)).toBeCloseTo(0.7, 12);
    expect([perArea.follows!(design), total.follows!(design)]).toEqual([false, true]);
    expect(perArea.get(longer(design))).toBeCloseTo(0.7, 12);
    expect(total.get(longer(design))).toBeGreaterThan(total.get(design));
  });

  test('both ends of the range survive saving and loading', () => {
    for (const mass of total.range) {
      const design = total.set(trainer, mass);
      expect(parseDesign(serializeDesign(design))).toEqual(design);
    }
  });
});

test('the moving chord is what lies behind the hinge', () => {
  const [moving] = aileronFields;
  expect(moving.get(trainer)).toBeCloseTo(0.25, 12);
  expect(moving.set(trainer, 0.3).wing.aileron!.hinge).toBeCloseTo(0.7, 12);
});

test('fins on wing tips have no rudder', () => {
  expect(finFields.wingtips.map(({ label }) => label)).not.toContain('Rudder chord');
  expect(finFields.wingtips[0].get(flyingWing)).toBeCloseTo(0.02, 12);
});
