import { ratesFor } from '../../core/tunnel/lattice.ts';
import { type Around, frictionRatio, RATIO, SHARED, TAKEN, wallsAround } from '../../core/tunnel/nested.ts';
import { type Force, pullsOf, THICKEST, type TunnelSetup, type Turning, windAfter } from '../../core/tunnel/tunnel.ts';
import type { Walls } from '../../core/tunnel/walls.ts';
import exchangeCode from './exchange.wgsl?raw';
import stepCode from './step.wgsl?raw';

/** Room for cells next to a wall. A body of 256 cells has about a thousand. */
const MOST_WALLS = 8192;
/** Forces on their way back. The card answers a few frames later and nothing may wait for it. */
const ANSWERS = 4;

/** Bytes of `Params` in the shader, rounded up to 16. */
const PARAMS = 64;
const WORKGROUP = 64;
/** Cells along the side of a tile. Every card can do 16 × 16 threads in one group. */
const TILE = 16;
/**
 * Steps a tile makes before it goes back to the memory. More would compute the overlap too many times.
 * Measured on an M5 with 192 cells along the chord: 1.6 billion cells per second one by one, 4.2 with three
 * and 4.8 with four. It has to be a part of RATIO, so that both grids meet after every tile.
 */
export const TOGETHER = RATIO;

interface Stepping {
  pipeline: GPUComputePipeline;
  /** Steps done at once, and the side of the square of cells that comes out of each tile. */
  together: number;
  inner: number;
}

/**
 * The wind tunnel on the graphics card. A shader is a small program that the card runs for every cell
 * at once. Two buffers with the air take turns: some steps read from the first and write to the second.
 */
export class GpuTunnel {
  readonly setup: TunnelSetup;
  /** The two buffers with the air. `current` tells which one holds the last state. */
  readonly air: readonly [GPUBuffer, GPUBuffer];
  current: 0 | 1 = 0;
  readonly cells: GPUBuffer;
  private readonly device: GPUDevice;
  private readonly params: GPUBuffer;
  private readonly links: GPUBuffer;
  private readonly beside: GPUBuffer;
  private readonly pushes: GPUBuffer;
  private readonly answers: { buffer: GPUBuffer; isBusy: boolean }[];
  /** The same steps, several in one tile or one by one. */
  private readonly tiled: Stepping;
  private readonly plain: Stepping;
  /** A card whose groups have no fast memory of their own is better without tiles. */
  isTiled = true;
  private readonly feeling: GPUComputePipeline;
  private readonly sharedGroup: GPUBindGroup;
  private readonly airGroups: readonly [GPUBindGroup, GPUBindGroup];
  private readonly pushGroup: GPUBindGroup;
  private walls: Walls;
  private turning: Turning = { x: 0, y: 0, rate: 0 };
  private steps = 0;
  /** The coarse grid around this one, which may have another one around it. */
  private readonly around: { tunnel: GpuTunnel; exchange: Exchange } | null = null;
  /** Steps since both met. */
  private since = 0;
  /** After this many steps all grids are at the same time. */
  readonly meeting: number;

  constructor(device: GPUDevice, setup: TunnelSetup, walls: Walls, around?: Around) {
    this.device = device;
    this.setup = setup;
    this.walls = walls;
    const count = setup.width * setup.height;
    const buffer = (size: number, usage: number) => device.createBuffer({ size, usage: usage | GPUBufferUsage.COPY_DST });
    const { STORAGE, UNIFORM, COPY_SRC, MAP_READ } = GPUBufferUsage;
    this.params = buffer(PARAMS, UNIFORM);
    const inflow = buffer(4 * setup.height, STORAGE);
    this.cells = buffer(4 * count, STORAGE);
    this.links = buffer(4 * 8 * MOST_WALLS, STORAGE);
    this.beside = buffer(4 * MOST_WALLS, STORAGE);
    this.pushes = buffer(8 * MOST_WALLS, STORAGE | COPY_SRC);
    this.air = [buffer(36 * count, STORAGE | COPY_SRC), buffer(36 * count, STORAGE | COPY_SRC)];
    this.answers = Array.from({ length: ANSWERS }, () => ({ buffer: buffer(8 * MOST_WALLS, MAP_READ), isBusy: false }));
    device.queue.writeBuffer(inflow, 0, Float32Array.from(setup.inflow));

    const { COMPUTE } = GPUShaderStage;
    const layoutOf = (...types: GPUBufferBindingType[]) =>
      device.createBindGroupLayout({ entries: types.map((type, binding) => ({ binding, visibility: COMPUTE, buffer: { type } })) });
    const shared = layoutOf('uniform', 'read-only-storage', 'read-only-storage', 'read-only-storage', 'read-only-storage');
    const airs = layoutOf('read-only-storage', 'storage');
    const push = layoutOf('storage');
    const group = (layout: GPUBindGroupLayout, ...buffers: GPUBuffer[]) =>
      device.createBindGroup({ layout, entries: buffers.map((buffer, binding) => ({ binding, resource: { buffer } })) });
    this.sharedGroup = group(shared, this.params, inflow, this.cells, this.links, this.beside);
    this.airGroups = [group(airs, this.air[0], this.air[1]), group(airs, this.air[1], this.air[0])];
    this.pushGroup = group(push, this.pushes);

    const layout = device.createPipelineLayout({ bindGroupLayouts: [shared, airs, push] });
    const moduleOf = (together: number) =>
      device.createShaderModule({ code: `const TILE = ${TILE}u;\nconst TOGETHER = ${together}u;\n${stepCode}` });
    const stepping = (together: number): Stepping => ({
      together,
      inner: TILE - 2 * (together - 1),
      pipeline: device.createComputePipeline({ layout, compute: { module: moduleOf(together), entryPoint: 'step' } }),
    });
    this.tiled = stepping(TOGETHER);
    this.plain = stepping(1);
    this.feeling = device.createComputePipeline({ layout, compute: { module: moduleOf(1), entryPoint: 'feel' } });

    device.queue.writeBuffer(this.cells, 0, walls.cells as Uint32Array<ArrayBuffer>);
    this.sendWalls();
    if (around) {
      const tunnel = new GpuTunnel(device, around.setup, wallsAround(around.setup, setup, around.place), around.around);
      this.around = { tunnel, exchange: new Exchange(device, this, tunnel, around) };
    }
    this.meeting = this.around ? RATIO * this.around.tunnel.meeting : 1;
  }

  /** The grid around this one. */
  get outer(): GpuTunnel | null {
    return this.around?.tunnel ?? null;
  }

  /** Puts another body into the running tunnel, or the same one turned. */
  setWalls(walls: Walls, turning: Turning): void {
    const { width } = this.setup;
    const first = width * Math.min(walls.rows[0], this.walls.rows[0]);
    const end = width * Math.max(walls.rows[1], this.walls.rows[1]);
    this.walls = walls;
    this.turning = turning;
    this.device.queue.writeBuffer(this.cells, 4 * first, walls.cells as Uint32Array<ArrayBuffer>, first, end - first);
    this.sendWalls();
  }

  private sendWalls(): void {
    const { beside, links } = this.walls;
    if (beside.length > MOST_WALLS) throw new Error('The body is too long for the tunnel');
    this.device.queue.writeBuffer(this.beside, 0, beside as Uint32Array<ArrayBuffer>);
    this.device.queue.writeBuffer(this.links, 0, links as Float32Array<ArrayBuffer>);
  }

  /** Adds steps to the work for the card. The wind and the turning stay the same during all of them. */
  step(encoder: GPUCommandEncoder, times: number): void {
    if (times % this.meeting) throw new Error(`Only ${this.meeting} steps at once, the largest cells make one meanwhile`);
    this.prepare(times);
    const pass = encoder.beginComputePass();
    this.go(pass, times);
    pass.end();
  }

  /** Steps of this grid and of all around it. */
  private go(pass: GPUComputePassEncoder, times: number): void {
    const { around } = this;
    for (let left = times; left > 0; ) {
      const now = Math.min(left, TOGETHER - this.since);
      this.advance(pass, now);
      left -= now;
      this.since = (this.since + now) % RATIO;
      if (!around || this.since > 0) continue;
      around.tunnel.go(pass, 1);
      around.exchange.run(pass, this.current, around.tunnel.current);
    }
  }

  /** Tells the card what holds during the next steps. */
  private prepare(times: number): void {
    this.around?.tunnel.prepare(times / RATIO);
    const { setup, turning } = this;
    const pulls = pullsOf(setup);
    const { bulk, odd } = ratesFor(setup.viscosity);
    const data = new ArrayBuffer(PARAMS);
    new Uint32Array(data).set([setup.width, setup.height, setup.sides === 'sticky' ? 1 : 0, pulls.inlet === 1 ? 1 : 0]);
    this.steps += times;
    const wind = windAfter(this.steps, setup.warmup);
    new Float32Array(data, 16).set([setup.viscosity, bulk, odd, pulls.inlet, turning.x, turning.y, turning.rate, wind, pulls.outlet, setup.calming, THICKEST]);
    this.device.queue.writeBuffer(this.params, 0, data);
  }

  /** At most TOGETHER steps. */
  private advance(pass: GPUComputePassEncoder, times: number): void {
    const { width, height } = this.setup;
    pass.setBindGroup(0, this.sharedGroup);
    pass.setBindGroup(2, this.pushGroup);
    const { pipeline, together, inner } = this.isTiled && times === TOGETHER ? this.tiled : this.plain;
    pass.setPipeline(pipeline);
    for (let left = times; left > 0; left -= together) {
      pass.setBindGroup(1, this.airGroups[this.current]);
      pass.dispatchWorkgroups(Math.ceil(width / inner), Math.ceil(height / inner));
      this.current = this.current === 0 ? 1 : 0;
    }
  }

  /**
   * Asks what the body feels now. Add it to the work, submit it and then call the answer.
   * Null when too many questions are waiting. The answer is null when the tunnel ended in the meantime.
   */
  askForce(encoder: GPUCommandEncoder): (() => Promise<Force | null>) | null {
    const answer = this.answers.find(({ isBusy }) => !isBusy);
    const count = this.walls.beside.length;
    if (!answer || count === 0) return null;
    answer.isBusy = true;
    const pass = encoder.beginComputePass();
    pass.setPipeline(this.feeling);
    pass.setBindGroup(0, this.sharedGroup);
    pass.setBindGroup(1, this.airGroups[this.current]);
    pass.setBindGroup(2, this.pushGroup);
    pass.dispatchWorkgroups(Math.ceil(count / WORKGROUP));
    pass.end();
    encoder.copyBufferToBuffer(this.pushes, 0, answer.buffer, 0, 8 * count);
    return async () => {
      let pushes: Float32Array;
      try {
        await answer.buffer.mapAsync(GPUMapMode.READ, 0, 8 * count);
        pushes = new Float32Array(answer.buffer.getMappedRange(0, 8 * count));
      } catch {
        return null;
      }
      const force = { x: 0, y: 0 };
      for (let n = 0; n < count; n++) {
        force.x += pushes[2 * n];
        force.y += pushes[2 * n + 1];
      }
      answer.buffer.unmap();
      answer.isBusy = false;
      return force;
    };
  }

  /** Brings the whole air back, for comparing with the plain version. */
  async readAir(): Promise<Float32Array> {
    const { size } = this.air[0];
    const buffer = this.device.createBuffer({ size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const encoder = this.device.createCommandEncoder();
    encoder.copyBufferToBuffer(this.air[this.current], 0, buffer, 0, size);
    this.device.queue.submit([encoder.finish()]);
    await buffer.mapAsync(GPUMapMode.READ);
    const air = new Float32Array(buffer.getMappedRange().slice(0));
    buffer.destroy();
    return air;
  }

  destroy(): void {
    this.around?.tunnel.destroy();
    this.around?.exchange.destroy();
    for (const buffer of [...this.air, this.cells, this.params, this.links, this.beside, this.pushes, ...this.answers.map(({ buffer }) => buffer)]) buffer.destroy();
  }
}

/** Passes the flow between two grids, see `src/core/tunnel/nested.ts`. */
class Exchange {
  private readonly fillEdge: GPUComputePipeline;
  private readonly takeInside: GPUComputePipeline;
  private readonly nest: GPUBuffer;
  private readonly nestGroup: GPUBindGroup;
  /** For each buffer the fine grid can be in and each one of the coarse. */
  private readonly airGroups: readonly (readonly GPUBindGroup[])[];
  private readonly cellsAtEdge: number;

  constructor(device: GPUDevice, fine: GpuTunnel, coarse: GpuTunnel, { place }: Around) {
    const ratio = frictionRatio(fine.setup.viscosity, coarse.setup.viscosity);
    const data = new ArrayBuffer(32);
    new Uint32Array(data).set([fine.setup.width, fine.setup.height, coarse.setup.width, coarse.setup.height, place.x, place.y]);
    new Float32Array(data, 24).set([ratio]);
    this.nest = device.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(this.nest, 0, data);
    this.cellsAtEdge = (2 * (fine.setup.width + fine.setup.height)) / RATIO - 4;

    const layoutOf = (...types: GPUBufferBindingType[]) =>
      device.createBindGroupLayout({ entries: types.map((type, binding) => ({ binding, visibility: GPUShaderStage.COMPUTE, buffer: { type } })) });
    const nest = layoutOf('uniform');
    const airs = layoutOf('storage', 'storage');
    this.nestGroup = device.createBindGroup({ layout: nest, entries: [{ binding: 0, resource: { buffer: this.nest } }] });
    this.airGroups = fine.air.map((inside) =>
      coarse.air.map((outside) =>
        device.createBindGroup({ layout: airs, entries: [inside, outside].map((buffer, binding) => ({ binding, resource: { buffer } })) }),
      ),
    );
    const layout = device.createPipelineLayout({ bindGroupLayouts: [nest, airs] });
    const module = device.createShaderModule({ code: `const RATIO = ${RATIO}u;\nconst SHARED = ${SHARED}u;\n${exchangeCode}` });
    this.fillEdge = device.createComputePipeline({ layout, compute: { module, entryPoint: 'fillEdge' } });
    this.takeInside = device.createComputePipeline({ layout, compute: { module, entryPoint: 'takeInside' } });
  }

  run(pass: GPUComputePassEncoder, fine: 0 | 1, coarse: 0 | 1): void {
    pass.setBindGroup(0, this.nestGroup);
    pass.setBindGroup(1, this.airGroups[fine][coarse]);
    pass.setPipeline(this.fillEdge);
    pass.dispatchWorkgroups(this.cellsAtEdge);
    pass.setPipeline(this.takeInside);
    pass.dispatchWorkgroups(Math.ceil(this.cellsAtEdge / WORKGROUP), TAKEN);
  }

  destroy(): void {
    this.nest.destroy();
  }
}
