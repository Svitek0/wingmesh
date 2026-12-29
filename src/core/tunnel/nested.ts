import { balanced, ratesFor } from './lattice.ts';
import { type Flow, friction, Tunnel, type TunnelSetup } from './tunnel.ts';
import { noWalls, SOLID, type Walls } from './walls.ts';

/**
 * A fine grid around the body inside a coarse one that goes far away.
 *
 * In a small tunnel the big swirls of a stalled airfoil lean on the walls, and that alone can double the lift.
 * The walls have to be far, but far away nothing small happens, so the cells there can be larger.
 *
 * A coarse cell is RATIO fine ones wide and a coarse step takes as long as RATIO fine ones. The wind is then the same
 * number of cells per step in both grids and the pressure as well. Only friction has to be recalculated.
 *
 * Every fine step spoils one more row of cells at the edge, because what flies in from outside is missing there. After
 * RATIO steps the spoiled rows are written again from the coarse grid, which has got to the same time in one step.
 * Nothing has to be guessed between two times.
 *
 * The coarse grid can have another one around it in the same way. Then the first one is a small window right at the
 * airfoil, where the slowed down air is thinner than anything else in the tunnel.
 *
 * Filippova and Hänel, Journal of Computational Physics 147 (1998). Lagrava et al., Journal of Computational
 * Physics 231 (2012).
 */
export const RATIO = 4;

/**
 * The coarse cells from this one on, counted from the edge of the fine grid, are taken from the fine grid. The ones
 * closer to the edge belong to both grids and each computes them by itself.
 */
export const SHARED = 2;
/** Rows of coarse cells taken over. What is deeper inside is not needed and rests. */
export const TAKEN = 2;

/** Where the corner of the fine grid is, in coarse cells. */
export interface Place {
  x: number;
  y: number;
}

/**
 * The least viscosity of a coarse cell. In thinner air the shortest waves grow, see `ratesFor`, and with NACA 0012 at
 * 20 degrees and Reynolds 100 000 the coarse grid fell apart after 68 chords. The swirls that reach it fade a bit
 * sooner because of this. The lift and drag stay the same, tried from none up to twice as much.
 */
const LEAST_VISCOSITY = 0.0005;

/** The same air in coarse cells: they are longer, and so are their steps. */
export const coarseViscosity = (fine: number, least = LEAST_VISCOSITY): number => Math.max(fine / RATIO, least);

/**
 * How many times stronger the friction kept in a fine cell is than in a coarse one, for the same flow.
 *
 * Friction is `-2/(3 shear) S` before the collision and `(1 - shear)` of it after. The rate of strain S is per step, so
 * in a fine cell it is RATIO times smaller.
 */
export function frictionRatio(fine: number, coarse: number): number {
  const kept = (viscosity: number) => 1 / ratesFor(viscosity).shear - 1;
  return kept(fine) / kept(coarse) / RATIO;
}

/** Weights of four neighbours for a point between the middle two, `part` of the way from the second to the third. */
export function cubic(part: number): [number, number, number, number] {
  const [a, b, c] = [part + 1, part - 1, part - 2];
  return [(-part * b * c) / 6, (a * b * c) / 2, (-a * part * c) / 2, (a * part * b) / 6];
}

/** What each of RATIO fine cells in a coarse one takes from five coarse cells in a row, its own is the middle one. */
const WEIGHTS = Array.from({ length: RATIO }, (_, i) => {
  // The middle of a coarse cell is in the middle of RATIO fine ones.
  const way = (i + 0.5) / RATIO + 1.5;
  const first = Math.floor(way) - 1;
  const weights = [0, 0, 0, 0, 0];
  cubic(way - Math.floor(way)).forEach((weight, n) => (weights[first + n] = weight));
  return weights;
});

/** For an average of the fine cells in a coarse one. */
const EVEN = Array.from({ length: RATIO ** 2 }, () => 1 / RATIO ** 2);

/** What is around a fine grid. */
export interface Around {
  /** The coarse grid in its own cells and steps. */
  setup: TunnelSetup;
  place: Place;
  /** And what is around that one. */
  around?: Around;
}

/** The coarse grid with a hole for the fine one. */
export function wallsAround(coarse: { width: number; height: number }, fine: { width: number; height: number }, place: Place): Walls {
  const walls = noWalls(coarse.width, coarse.height);
  const [across, up] = [fine.width / RATIO, fine.height / RATIO];
  const deep = SHARED + TAKEN;
  for (let y = deep; y < up - deep; y++) {
    walls.cells.fill(SOLID, (place.y + y) * coarse.width + place.x + deep, (place.y + y) * coarse.width + place.x + across - deep);
  }
  return walls;
}

/** The same as the graphics card does with grids inside each other, for the tests. */
export class NestedTunnel {
  readonly grid: Tunnel;
  /** The coarse grid, which may have another one around it. */
  readonly around: NestedTunnel | null;
  private readonly place: Place;
  private readonly ratio: number;
  /** Steps since the two grids met. */
  private since = 0;

  constructor(setup: TunnelSetup, walls: Walls, around?: Around) {
    if (around && (setup.width % RATIO || setup.height % RATIO)) throw new Error('The fine grid has to end where a coarse cell ends');
    this.grid = new Tunnel(setup, walls);
    this.around = around ? new NestedTunnel(around.setup, wallsAround(around.setup, setup, around.place), around.around) : null;
    this.place = around?.place ?? { x: 0, y: 0 };
    this.ratio = around ? frictionRatio(setup.viscosity, around.setup.viscosity) : 1;
  }

  /** Steps of this grid. The ones around go along. */
  step(times: number): void {
    for (let n = 0; n < times; n++) {
      this.grid.step();
      if (!this.around || ++this.since < RATIO) continue;
      this.since = 0;
      this.around.step(1);
      this.fillEdge(this.around.grid);
      this.takeInside(this.around.grid);
    }
  }

  /** The spoiled rows of the fine grid, from the coarse one. There are RATIO of them, just one row of coarse cells. */
  private fillEdge(coarse: Tunnel): void {
    const [across, up] = [this.grid.setup.width / RATIO, this.grid.setup.height / RATIO];
    for (let y = 0; y < up; y++) {
      const isRow = y === 0 || y === up - 1;
      for (let x = 0; x < across; x += isRow ? 1 : across - 1) this.fillCell(coarse, x, y);
    }
  }

  /** Fine cells inside one coarse cell, from it and 24 around. First along the rows, then across them. */
  private fillCell(coarse: Tunnel, x: number, y: number): void {
    const rows = Array.from({ length: 5 }, (_, b) => {
      const cells = Array.from({ length: 5 }, (_, a) => coarse.at(this.place.x + x - 2 + a, this.place.y + y - 2 + b));
      return WEIGHTS.map((weights) => mixed(cells, weights, true));
    });
    WEIGHTS.forEach((weights, j) =>
      WEIGHTS.forEach((_, i) => {
        const flow = mixed(rows.map((row) => row[i]), weights, false);
        this.write(this.grid, RATIO * x + i, RATIO * y + j, flow, this.ratio);
      }),
    );
  }

  /** The coarse cells inside the fine grid, each one the average of the fine cells in it. */
  private takeInside(coarse: Tunnel): void {
    const { width, height } = this.grid.setup;
    const [across, up] = [width / RATIO, height / RATIO];
    for (let y = SHARED; y < up - SHARED; y++) {
      const isRow = Math.min(y, up - 1 - y) < SHARED + TAKEN;
      for (let x = SHARED; x < across - SHARED; x++) {
        if (!isRow && x === SHARED + TAKEN) x = across - SHARED - TAKEN;
        const cells = Array.from({ length: RATIO ** 2 }, (_, n) => this.grid.at(RATIO * x + (n % RATIO), RATIO * y + Math.floor(n / RATIO)));
        this.write(coarse, this.place.x + x, this.place.y + y, mixed(cells, EVEN, true), 1 / this.ratio);
      }
    }
  }

  /** Puts a flow into a cell. Its pxx and pxy are only friction here. */
  private write({ air, setup }: Tunnel, x: number, y: number, flow: Flow, strength: number): void {
    const { u, v } = flow;
    const whole = { ...flow, pxx: u * u - v * v + strength * flow.pxx, pxy: u * v + strength * flow.pxy };
    const count = setup.width * setup.height;
    for (let i = 0; i < 9; i++) air[i * count + y * setup.width + x] = balanced(i, flow.rho, u, v) + friction(i, whole);
  }
}

/** Flows put together by weights. From whole cells it takes the friction alone in place of all the momentum carried across. */
function mixed(flows: readonly Flow[], weights: readonly number[], isWhole: boolean): Flow {
  const sum = { rho: 0, u: 0, v: 0, pxx: 0, pxy: 0 };
  for (let n = 0; n < flows.length; n++) {
    const { rho, u, v, pxx, pxy } = flows[n];
    sum.rho += weights[n] * rho;
    sum.u += weights[n] * u;
    sum.v += weights[n] * v;
    sum.pxx += weights[n] * (isWhole ? pxx - (u * u - v * v) : pxx);
    sum.pxy += weights[n] * (isWhole ? pxy - u * v : pxy);
  }
  return sum;
}
