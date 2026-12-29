// The same as in src/core/tunnel/nested.ts, where it is explained and tested: a fine grid inside a coarse one.
// RATIO and SHARED come from gpuTunnel.ts.

struct Nest {
  /// Sizes of both grids in their own cells.
  fine: vec2u,
  coarse: vec2u,
  /// Corner of the fine grid in coarse cells.
  place: vec2u,
  /// How many times stronger friction is in a fine cell.
  ratio: f32,
}

@group(0) @binding(0) var<uniform> nest: Nest;
@group(1) @binding(0) var<storage, read_write> fineAir: array<f32>;
@group(1) @binding(1) var<storage, read_write> coarseAir: array<f32>;

const WEIGHT = array<f32, 9>(4.0 / 9, 1.0 / 9, 1.0 / 9, 1.0 / 9, 1.0 / 9, 1.0 / 36, 1.0 / 36, 1.0 / 36, 1.0 / 36);
const CX = array<f32, 9>(0, 1, 0, -1, 0, 1, -1, -1, 1);
const CY = array<f32, 9>(0, 0, 1, 0, -1, 1, 1, -1, -1);

struct Flow {
  rho: f32,
  velocity: vec2f,
  /// Only what friction carries, without the flow itself.
  friction: vec2f,
}

fn flowOf(f: array<f32, 9>) -> Flow {
  let rho = f[0] + f[1] + f[2] + f[3] + f[4] + f[5] + f[6] + f[7] + f[8];
  let u = f[1] - f[3] + f[5] - f[6] - f[7] + f[8];
  let v = f[2] - f[4] + f[5] + f[6] - f[7] - f[8];
  let carried = vec2f(f[1] - f[2] + f[3] - f[4], f[5] - f[6] + f[7] - f[8]);
  return Flow(rho, vec2f(u, v), carried - vec2f(u * u - v * v, u * v));
}

fn part(flow: Flow, weight: f32) -> Flow {
  return Flow(weight * flow.rho, weight * flow.velocity, weight * flow.friction);
}

fn sum(a: Flow, b: Flow) -> Flow {
  return Flow(a.rho + b.rho, a.velocity + b.velocity, a.friction + b.friction);
}

fn airOf(i: u32, flow: Flow, strength: f32) -> f32 {
  let along = CX[i] * flow.velocity.x + CY[i] * flow.velocity.y;
  let friction = strength * ((CX[i] * CX[i] - CY[i] * CY[i]) * flow.friction.x + CX[i] * CY[i] * flow.friction.y);
  return WEIGHT[i] * (flow.rho + 3.0 * along + 4.5 * along * along - 1.5 * dot(flow.velocity, flow.velocity)) + friction / 4.0;
}

fn coarseAt(cell: vec2u) -> Flow {
  let count = nest.coarse.x * nest.coarse.y;
  let c = cell.y * nest.coarse.x + cell.x;
  var f: array<f32, 9>;
  for (var i = 0u; i < 9; i++) {
    f[i] = coarseAir[i * count + c];
  }
  return flowOf(f);
}

fn fineAt(cell: vec2u) -> Flow {
  let count = nest.fine.x * nest.fine.y;
  let c = cell.y * nest.fine.x + cell.x;
  var f: array<f32, 9>;
  for (var i = 0u; i < 9; i++) {
    f[i] = fineAir[i * count + c];
  }
  return flowOf(f);
}

/// Coarse cells `depth` from the edge of the fine grid, one after another. False when there are no more.
struct Spot {
  cell: vec2u,
  isThere: bool,
}

fn onRing(n: u32, depth: u32) -> Spot {
  let size = nest.fine / RATIO;
  let inner = size - 2 * depth;
  if (n < 2 * inner.x) {
    let isTop = n >= inner.x;
    return Spot(vec2u(depth + n % inner.x, select(depth, size.y - 1 - depth, isTop)), true);
  }
  let left = n - 2 * inner.x;
  return Spot(vec2u(select(depth, size.x - 1 - depth, left % 2 == 1), depth + 1 + left / 2), left < 2 * (inner.y - 2));
}

fn cubic(way: f32) -> vec4f {
  let a = way + 1.0;
  let b = way - 1.0;
  let c = way - 2.0;
  return vec4f(-way * b * c / 6.0, a * b * c / 2.0, -a * way * c / 2.0, a * way * b / 6.0);
}

const AROUND = 5u;
var<workgroup> around: array<Flow, AROUND * AROUND>;

/// One group fills the fine cells of one coarse cell. First all together read the coarse cells around.
@compute @workgroup_size(AROUND * AROUND)
fn fillEdge(@builtin(local_invocation_index) thread: u32, @builtin(workgroup_id) group: vec3u) {
  let spot = onRing(group.x, 0);
  around[thread] = coarseAt(nest.place + spot.cell + vec2u(thread % AROUND, thread / AROUND) - 2);
  workgroupBarrier();
  if (thread >= RATIO * RATIO || !spot.isThere) {
    return;
  }
  let inside = vec2u(thread % RATIO, thread / RATIO);
  let way = (vec2f(inside) + 0.5) / f32(RATIO) + 1.5;
  let from_ = vec2u(way);
  let alongs = cubic(fract(way.x));
  let ups = cubic(fract(way.y));
  var flow = Flow();
  for (var j = 0u; j < 4; j++) {
    for (var i = 0u; i < 4; i++) {
      flow = sum(flow, part(around[AROUND * (from_.y - 1 + j) + from_.x - 1 + i], ups[j] * alongs[i]));
    }
  }
  let count = nest.fine.x * nest.fine.y;
  let cell = RATIO * spot.cell + inside;
  for (var i = 0u; i < 9; i++) {
    fineAir[i * count + cell.y * nest.fine.x + cell.x] = airOf(i, flow, nest.ratio);
  }
}

/// Each coarse cell inside the fine grid is the average of the fine cells in it.
@compute @workgroup_size(64)
fn takeInside(@builtin(global_invocation_id) id: vec3u) {
  let spot = onRing(id.x, SHARED + id.y);
  if (!spot.isThere) {
    return;
  }
  var flow = Flow();
  for (var j = 0u; j < RATIO; j++) {
    for (var i = 0u; i < RATIO; i++) {
      flow = sum(flow, part(fineAt(RATIO * spot.cell + vec2u(i, j)), 1.0 / f32(RATIO * RATIO)));
    }
  }
  let count = nest.coarse.x * nest.coarse.y;
  let cell = nest.place + spot.cell;
  for (var i = 0u; i < 9; i++) {
    coarseAir[i * count + cell.y * nest.coarse.x + cell.x] = airOf(i, flow, 1.0 / nest.ratio);
  }
}
