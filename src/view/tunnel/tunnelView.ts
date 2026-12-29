import { coarseViscosity, RATIO } from '../../core/tunnel/nested.ts';
import type { Force } from '../../core/tunnel/tunnel.ts';
import { wallsOf } from '../../core/tunnel/walls.ts';
import { GpuTunnel, TOGETHER } from './gpuTunnel.ts';
import pictureCode from './picture.wgsl?raw';

type Point = readonly [x: number, y: number];

export type What = 'swirls' | 'speed' | 'pressure';
const WHATS: readonly What[] = ['swirls', 'speed', 'pressure'];

/** The part of the tunnel in the picture, in chords. The leading edge is this far from its beginning. */
export const TUNNEL = { length: 5, height: 2.5, nose: 1.25 };
/**
 * The whole tunnel, where only the coarse grid is. The last chord calms the air down. In a tunnel as small as the
 * picture a stalled airfoil had half more lift. A larger one than this does not change it any more, see docs/notes.md.
 */
const WHOLE = { length: 12, height: 10, before: 2.75, calming: 1 };
/** Airfoils turn around a quarter of the chord. */
export const PIVOT = 0.25;
/** Cells along the chord that can be chosen. */
export const GRIDS = [96, 128, 192, 288, 384] as const;
/** The first one. A card that cannot keep up gets a coarser one, unless the user has chosen. */
export const USUAL_GRID = 192;
/**
 * Speed of the wind in cells per step. Around a stalled airfoil the air is up to five times faster, and above 0.2
 * the shortest waves grow until the solution falls apart. With 0.06 that happened with NACA 0012 at 20 degrees.
 */
export const WIND = 0.04;
/** Steps in one picture: at the beginning, and the least with which it is still worth watching. */
const [FIRST_STEPS, LEAST_STEPS] = [16, 8];
/** Chords of air in a second. A fast card could do ten times more, and nobody would see anything. */
const PACE = 3.5;
/** While the wind grows or the airfoil turns, both change after this many steps at most. */
const CHANGE = 32;
/** Pictures in which both ways of stepping are measured. */
const TRIAL = 24;
/** Longest time from asking for a picture until it is done, in milliseconds and in refreshes of the screen. */
const [MOST_TIME, MOST_REFRESHES] = [20, 1.9];
/** Milliseconds with the fewest steps after which the grid is too fine for the card. */
const TOO_SLOW = 28;
/** The airfoil turns so fast that its ends move by this part of the wind. */
const TURNING = 0.15;
/** Lines of smoke and pieces in each of them. */
const SMOKE = { lanes: 44, perLane: 1100 };

export interface Colors {
  low: string;
  middle: string;
  high: string;
  smoke: string;
}

export interface Reading {
  /** Chords of air that passed since the start. */
  time: number;
  cl: number;
  cd: number;
}

export const hasTunnel = (): boolean => 'gpu' in navigator;

/** Outline of the airfoil in the grid, nose up for a positive angle. */
export function placed(outline: readonly Point[], alpha: number, chord: number): Point[] {
  const [cos, sin] = [Math.cos(alpha), Math.sin(alpha)];
  const x0 = (TUNNEL.nose + PIVOT) * chord;
  const y0 = (TUNNEL.height * chord - 1) / 2;
  return outline.map(([x, z]) => {
    const along = (x - PIVOT) * chord;
    const up = z * chord;
    return [x0 + along * cos + up * sin, y0 - along * sin + up * cos];
  });
}

/** Color from a style as four numbers from 0 to 1. */
function rgba(color: string, alpha = 1): number[] {
  const context = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true })!;
  context.fillStyle = color;
  context.fillRect(0, 0, 1, 1);
  return [...context.getImageData(0, 0, 1, 1).data.slice(0, 3)].map((value) => (value / 255) * alpha).concat(alpha);
}

/** The running tunnel on a canvas: moves the air, draws it and reads the forces. */
export class TunnelView {
  /** Degrees do not jump, the airfoil turns to this angle at a speed the air can follow. */
  wanted = 0;
  what: What = 'swirls';
  hasSmoke = true;
  isPaused = false;
  onReading: (reading: Reading) => void = () => {};
  onTurn: (alpha: number) => void = () => {};
  onProblem: (message: string) => void = () => {};
  /** The card was too slow and got a coarser grid. */
  onGrid: (chord: number) => void = () => {};

  private readonly device: GPUDevice;
  private readonly canvas: HTMLCanvasElement;
  private readonly context: GPUCanvasContext;
  private readonly pipelines: ReturnType<typeof pipelinesOf>;
  private readonly look: GPUBuffer;
  private readonly sampler: GPUSampler;
  private colors: { low: number[]; middle: number[]; high: number[]; smoke: number[] } | null = null;
  private outline: readonly Point[] = [];
  private alpha = 0;
  private reynolds = 5000;
  private chosen: number | null = null;
  /** Cells along the chord now. */
  chord: number = USUAL_GRID;
  private run: { tunnel: GpuTunnel; chord: number; steps: number; textures: GPUTexture; smoke: GPUBuffer; groups: ReturnType<typeof groupsOf> } | null = null;
  private perPicture = FIRST_STEPS;
  private slowPictures = 0;
  private trial = { pictures: 0, tiled: Infinity, plain: Infinity };
  private drawnAt = 0;
  private calledAt = 0;
  /** Milliseconds between two refreshes of the screen. */
  private refresh = 1000 / 60;
  private drawnLook = '';
  /** Pictures the card has not finished yet. */
  private waiting = 0;
  private request = 0;

  /** Null when the browser has no graphics card for this. */
  static async create(canvas: HTMLCanvasElement): Promise<TunnelView | null> {
    if (!hasTunnel()) return null;
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    const device = await adapter?.requestDevice();
    const context = canvas.getContext('webgpu');
    return device && context ? new TunnelView(device, canvas, context) : null;
  }

  private constructor(device: GPUDevice, canvas: HTMLCanvasElement, context: GPUCanvasContext) {
    this.device = device;
    this.canvas = canvas;
    this.context = context;
    const format = navigator.gpu.getPreferredCanvasFormat();
    context.configure({ device, format });
    this.pipelines = pipelinesOf(device, format);
    this.look = device.createBuffer({ size: 128, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
    void device.lost.then(({ message, reason }) => {
      if (reason === 'destroyed') return;
      this.stop();
      this.onProblem(`The graphics card stopped. ${message}`);
    });
    device.addEventListener('uncapturederror', ({ error }) => {
      if (!this.run) return; // the first error says why, the others only follow from it
      this.stop();
      this.onProblem(error.message);
    });
  }

  paint(colors: Colors): void {
    this.colors = { low: rgba(colors.low), middle: rgba(colors.middle), high: rgba(colors.high), smoke: rgba(colors.smoke, 0.55) };
  }

  /** Starts with calm air and lets the wind grow. */
  start(outline: readonly Point[], alpha: number, reynolds: number, chosen: number | null): void {
    this.outline = outline;
    this.alpha = this.wanted = alpha;
    this.reynolds = reynolds;
    if (chosen !== this.chosen) this.chord = chosen ?? USUAL_GRID;
    this.chosen = chosen;
    this.build();
    this.go();
  }

  /** Another shape in the running wind. */
  reshape(outline: readonly Point[]): void {
    this.outline = outline;
    this.putWalls(0);
  }

  stop(): void {
    cancelAnimationFrame(this.request);
    this.request = 0;
    this.run?.tunnel.destroy();
    this.run?.textures.destroy();
    this.run?.smoke.destroy();
    this.run = null;
  }

  private go(): void {
    cancelAnimationFrame(this.request);
    this.request = requestAnimationFrame(this.frame);
  }

  private build(): void {
    this.stop();
    const { chord, device } = this;
    const [width, height] = [TUNNEL.length * chord, TUNNEL.height * chord];
    const walls = wallsOf(placed(this.outline, this.alpha, chord), width, height);
    const viscosity = (WIND * chord) / this.reynolds;
    const ends = { sides: 'sliding', openEnd: 'inlet', warmup: chord / WIND } as const;
    const setup = { ...ends, width, height, viscosity, inflow: new Float32Array(height), calming: 0 };
    const large = chord / RATIO;
    const inflow = new Float32Array(WHOLE.height * large).fill(WIND);
    const whole = { ...ends, width: WHOLE.length * large, height: inflow.length, viscosity: coarseViscosity(viscosity), inflow, calming: WHOLE.calming * large, warmup: large / WIND };
    const place = { x: WHOLE.before * large, y: ((WHOLE.height - TUNNEL.height) / 2) * large };
    const tunnel = new GpuTunnel(device, setup, walls, { setup: whole, place });
    const { STORAGE_BINDING, TEXTURE_BINDING } = GPUTextureUsage;
    const textures = device.createTexture({ size: [width, height], format: 'rgba16float', usage: STORAGE_BINDING | TEXTURE_BINDING });

    // All pieces wait at the beginning. Each one starts in its own time, so the lines are even.
    const life = this.life();
    const pieces = new Float32Array(4 * SMOKE.lanes * SMOKE.perLane);
    for (let n = 0; n < SMOKE.lanes * SMOKE.perLane; n++) {
      const lane = n % SMOKE.lanes;
      const turn = Math.floor(n / SMOKE.lanes) / SMOKE.perLane;
      pieces.set([-100, 0, turn * life, lane], 4 * n);
    }
    const smoke = device.createBuffer({ size: pieces.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(smoke, 0, pieces);
    this.perPicture = FIRST_STEPS;
    this.trial = { pictures: 0, tiled: Infinity, plain: Infinity };
    this.drawnLook = '';
    this.run = { tunnel, chord, steps: 0, textures, smoke, groups: groupsOf(device, this.pipelines, { look: this.look, tunnel, textures, smoke, sampler: this.sampler }) };
    this.onTurn(this.alpha);
  }

  /** Steps in which the wind passes the tunnel, with a reserve for smoke caught behind the airfoil. */
  private life(): number {
    return (1.3 * TUNNEL.length * this.chord) / WIND;
  }

  private putWalls(rate: number): void {
    if (!this.run) return;
    const { tunnel, chord } = this.run;
    const { width, height } = tunnel.setup;
    const pivot = { x: (TUNNEL.nose + PIVOT) * chord, y: (height - 1) / 2 };
    // Nose up is clockwise here: the air flies to the right.
    tunnel.setWalls(wallsOf(placed(this.outline, this.alpha, chord), width, height), { ...pivot, rate: -rate });
    // Called from here, so that the drawn airfoil can never stay behind the one in the air.
    this.onTurn(this.alpha);
  }

  private isTurning = false;
  private turn(steps: number): void {
    const left = this.wanted - this.alpha;
    if (left === 0 && !this.isTurning) return;
    const most = ((TURNING * WIND) / ((1 - PIVOT) * this.chord)) * steps;
    const by = Math.max(-most, Math.min(most, left));
    this.alpha = Math.abs(left) <= most ? this.wanted : this.alpha + by;
    this.isTurning = by !== 0;
    this.putWalls(by / steps);
  }

  private readonly frame = (now: number): void => {
    this.request = requestAnimationFrame(this.frame);
    const { run, device } = this;
    this.refresh = Math.min(this.refresh + 0.01, Math.max(now - this.calledAt, 4));
    this.calledAt = now;
    // One picture waits while the card works on another. Without it the card would rest for a while before every
    // picture, and a card that rests slows itself down to save power: an M5 then makes a third of the steps it could.
    // A card that is too slow anyway gets one at a time, so that something is left for the page. And so does the
    // trial, or the time of one picture would contain a part of another.
    const isAlone = this.perPicture === LEAST_STEPS || this.trial.pictures < TRIAL;
    if (!run || this.waiting >= (isAlone ? 1 : 2)) return;
    const most = (PACE * Math.min(now - this.drawnAt, 50) * run.chord) / WIND / 1000;
    this.drawnAt = now;
    const steps = this.isPaused ? 0 : TOGETHER * Math.max(LEAST_STEPS / TOGETHER, Math.round(Math.min(this.perPicture, most) / TOGETHER));
    this.resize();
    const isNew = this.sendLook(steps);
    if (steps === 0 && !isNew) return;

    const started = performance.now();
    let left = steps;
    // The wind and the walls are the same for all steps sent at once, so they go in smaller pieces when they change.
    for (; left > CHANGE && (run.steps < run.chord / WIND || this.isTurning || this.wanted !== this.alpha); left -= CHANGE) {
      this.turn(CHANGE);
      const part = device.createCommandEncoder();
      run.tunnel.step(part, CHANGE);
      device.queue.submit([part.finish()]);
      run.steps += CHANGE;
    }
    if (left > 0) this.turn(left);
    const encoder = device.createCommandEncoder();
    if (left > 0) run.tunnel.step(encoder, left);
    run.steps += left;
    const answer = steps > 0 ? run.tunnel.askForce(encoder) : null;
    this.draw(encoder, run, steps);
    this.waiting++;
    device.queue.submit([encoder.finish()]);
    void device.queue.onSubmittedWorkDone().then(() => {
      this.waiting--;
      if (steps > 0 && this.run === run) this.keepPace(performance.now() - started, steps);
    });
    const time = (run.steps * WIND) / run.chord;
    void answer?.().then((force: Force | null) => {
      if (!force || this.run !== run) return;
      if (!Number.isFinite(force.x + force.y)) {
        this.stop();
        this.onProblem('The solution fell apart here. Start again, or try a smaller angle.');
        return;
      }
      const unit = 0.5 * WIND * WIND * run.chord;
      this.onReading({ time, cl: force.y / unit, cd: force.x / unit });
    });
  };

  /** The faster way of stepping, more steps for a fast card and a coarser grid for a slow one. */
  private keepPace(took: number, steps: number): void {
    const { run, trial } = this;
    if (run && trial.pictures < TRIAL) {
      // Both ways take turns with the same number of steps. The best time is the one nothing else disturbed.
      const way = run.tunnel.isTiled ? 'tiled' : 'plain';
      trial[way] = Math.min(trial[way], took / steps);
      run.tunnel.isTiled = ++trial.pictures === TRIAL ? trial.tiled <= trial.plain : !run.tunnel.isTiled;
      return;
    }
    // How much more the card could do cannot be computed from its time, because it speeds up with more work: an M5
    // needs 11 ms for 32 steps and only 15 ms for 128. So the steps are added until the time runs out.
    const isAtMost = steps < this.perPicture - TOGETHER; // the pace stops them, not the card
    const most = Math.min(MOST_TIME, MOST_REFRESHES * this.refresh);
    if (took > most) this.perPicture *= Math.max(0.8, 1 - (took / most - 1) / 4);
    else if (!isAtMost) this.perPicture *= 1.03;
    this.perPicture = Math.max(LEAST_STEPS, this.perPicture);
    this.slowPictures = took > TOO_SLOW && steps === LEAST_STEPS ? this.slowPictures + 1 : 0;
    const coarser = GRIDS.findLast((grid) => grid < this.chord);
    if (this.slowPictures > 40 && this.chosen === null && coarser) {
      this.chord = coarser;
      this.slowPictures = 0;
      this.build();
      this.go(); // building stops the last tunnel and its pictures with it
      this.onGrid(coarser);
    }
  }

  private resize(): void {
    const ratio = Math.min(devicePixelRatio, 2);
    const [width, height] = [Math.round(this.canvas.clientWidth * ratio), Math.round(this.canvas.clientHeight * ratio)];
    if (width === 0 || (this.canvas.width === width && this.canvas.height === height)) return;
    [this.canvas.width, this.canvas.height] = [width, height];
  }

  /** False when the picture would be the same as the last one. */
  private sendLook(steps: number): boolean {
    const { colors, run, canvas } = this;
    if (!colors || !run) return false;
    const { width, height } = run.tunnel.setup;
    const dot = Math.max(1.4, canvas.width / 900);
    const numbers = [width, height, canvas.width, canvas.height, WIND, run.chord, WHATS.indexOf(this.what), steps, this.life(), SMOKE.lanes, dot, 0];
    const low = this.what === 'speed' ? colors.middle : colors.low;
    // One color for speed, two for things that have a zero in the middle.
    const high = this.what === 'speed' ? colors.low : colors.high;
    const all = [...low, ...colors.middle, ...high, ...colors.smoke, ...numbers];
    this.device.queue.writeBuffer(this.look, 0, new Float32Array(all));
    const look = [...all, this.hasSmoke].join();
    const isNew = look !== this.drawnLook;
    this.drawnLook = look;
    return isNew;
  }

  private draw(encoder: GPUCommandEncoder, { tunnel, groups, smoke }: NonNullable<TunnelView['run']>, steps: number): void {
    const { gather, blow, paint, puff } = this.pipelines;
    const { width, height } = tunnel.setup;
    const gathering = encoder.beginComputePass();
    gathering.setPipeline(gather);
    gathering.setBindGroup(0, groups.look);
    gathering.setBindGroup(1, groups.air[tunnel.current]);
    gathering.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8));
    gathering.end();
    if (steps > 0) {
      const blowing = encoder.beginComputePass();
      blowing.setPipeline(blow);
      blowing.setBindGroup(0, groups.look);
      blowing.setBindGroup(1, groups.nothing);
      blowing.setBindGroup(2, groups.flow);
      blowing.setBindGroup(3, groups.smoke);
      blowing.dispatchWorkgroups(Math.ceil(smoke.size / 16 / 64));
      blowing.end();
    }
    const painting = encoder.beginRenderPass({
      colorAttachments: [{ view: this.context.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store' }],
    });
    painting.setBindGroup(0, groups.look);
    painting.setBindGroup(1, groups.nothing);
    painting.setBindGroup(2, groups.flow);
    painting.setPipeline(paint);
    painting.draw(3);
    if (this.hasSmoke) {
      painting.setPipeline(puff);
      painting.setBindGroup(3, groups.pieces);
      painting.draw(4, smoke.size / 16);
    }
    painting.end();
  }
}

function pipelinesOf(device: GPUDevice, format: GPUTextureFormat) {
  const { COMPUTE, FRAGMENT, VERTEX } = GPUShaderStage;
  const layout = (...entries: Omit<GPUBindGroupLayoutEntry, 'binding'>[]) =>
    device.createBindGroupLayout({ entries: entries.map((entry, binding) => ({ ...entry, binding })) });
  const look = layout({ visibility: COMPUTE | FRAGMENT | VERTEX, buffer: { type: 'uniform' } });
  const air = layout(
    { visibility: COMPUTE, buffer: { type: 'read-only-storage' } },
    { visibility: COMPUTE, buffer: { type: 'read-only-storage' } },
    { visibility: COMPUTE, storageTexture: { format: 'rgba16float', access: 'write-only' } },
  );
  const nothing = layout();
  const flow = layout({ visibility: COMPUTE | FRAGMENT, texture: {} }, { visibility: COMPUTE | FRAGMENT, sampler: {} });
  const smoke = layout({ visibility: COMPUTE, buffer: { type: 'storage' } });
  const pieces = device.createBindGroupLayout({ entries: [{ binding: 1, visibility: VERTEX, buffer: { type: 'read-only-storage' } }] });
  const module = device.createShaderModule({ code: pictureCode });
  const pipeline = (...bindGroupLayouts: GPUBindGroupLayout[]) => device.createPipelineLayout({ bindGroupLayouts });
  const blend = { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' } as const;
  return {
    layouts: { look, air, nothing, flow, smoke, pieces },
    gather: device.createComputePipeline({ layout: pipeline(look, air), compute: { module, entryPoint: 'gather' } }),
    blow: device.createComputePipeline({ layout: pipeline(look, nothing, flow, smoke), compute: { module, entryPoint: 'blow' } }),
    paint: device.createRenderPipeline({
      layout: pipeline(look, nothing, flow),
      vertex: { module, entryPoint: 'wholeCanvas' },
      fragment: { module, entryPoint: 'paint', targets: [{ format }] },
    }),
    puff: device.createRenderPipeline({
      layout: pipeline(look, nothing, flow, pieces),
      vertex: { module, entryPoint: 'puff' },
      fragment: { module, entryPoint: 'puffColor', targets: [{ format, blend: { color: blend, alpha: blend } }] },
      primitive: { topology: 'triangle-strip' },
    }),
  };
}

function groupsOf(
  device: GPUDevice,
  { layouts }: ReturnType<typeof pipelinesOf>,
  { look, tunnel, textures, smoke, sampler }: { look: GPUBuffer; tunnel: GpuTunnel; textures: GPUTexture; smoke: GPUBuffer; sampler: GPUSampler },
) {
  const view = textures.createView();
  const group = (layout: GPUBindGroupLayout, ...resources: GPUBindingResource[]) =>
    device.createBindGroup({ layout, entries: resources.map((resource, binding) => ({ binding, resource })) });
  const airOf = (buffer: GPUBuffer) => group(layouts.air, { buffer }, { buffer: tunnel.cells }, view);
  return {
    look: group(layouts.look, { buffer: look }),
    air: [airOf(tunnel.air[0]), airOf(tunnel.air[1])] as const,
    nothing: group(layouts.nothing),
    flow: group(layouts.flow, view, sampler),
    smoke: group(layouts.smoke, { buffer: smoke }),
    pieces: device.createBindGroup({ layout: layouts.pieces, entries: [{ binding: 1, resource: { buffer: smoke } }] }),
  };
}
