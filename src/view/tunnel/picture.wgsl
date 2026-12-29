// Turns the air into something to look at: colors of the flow and lines of smoke.
//
// Two grids are in the picture: a large one and a fine one right around the airfoil, with cells RATIO times smaller.
// Places are in the fine cells everywhere, as if they were in the whole picture. RATIO comes from tunnelView.ts.

struct Look {
  low: vec4f,
  middle: vec4f,
  high: vec4f,
  smoke: vec4f,
  /// Size of the picture in fine cells and of the canvas in pixels.
  size: vec2f,
  pixels: vec2f,
  /// Speed of the wind in cells per step, chord in cells.
  speed: f32,
  chord: f32,
  /// 0 swirls, 1 speed, 2 pressure.
  what: f32,
  /// Steps since the last picture.
  steps: f32,
  /// Steps a piece of smoke lives, and how many lines there are.
  life: f32,
  lanes: f32,
  /// Size of a piece of smoke in pixels.
  dot: f32,
  /// Where the fine grid begins and how large it is.
  corner: vec2f,
  near: vec2f,
}

@group(0) @binding(0) var<uniform> look: Look;

// First the velocity and density of every cell go to a texture, which the card can smooth by itself.

@group(1) @binding(0) var<storage, read> air: array<f32>;
@group(1) @binding(1) var<storage, read> cells: array<u32>;
@group(1) @binding(2) var gathered: texture_storage_2d<rgba16float, write>;

@compute @workgroup_size(8, 8)
fn gather(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(gathered);
  if (any(id.xy >= size)) {
    return;
  }
  let count = size.x * size.y;
  let cell = id.y * size.x + id.x;
  var f: array<f32, 9>;
  var rho = 0.0;
  for (var i = 0u; i < 9; i++) {
    f[i] = air[i * count + cell];
    rho += f[i];
  }
  let u = f[1] - f[3] + f[5] - f[6] - f[7] + f[8];
  let v = f[2] - f[4] + f[5] + f[6] - f[7] - f[8];
  // Small numbers lose digits in half precision, so everything is in units of the wind.
  let pressure = rho / 3.0 / (0.5 * look.speed * look.speed);
  textureStore(gathered, id.xy, vec4f(u / look.speed, v / look.speed, pressure, select(0.0, 1.0, cells[cell] == 1)));
}

@group(2) @binding(0) var flow: texture_2d<f32>;
@group(2) @binding(1) var nearFlow: texture_2d<f32>;
@group(2) @binding(2) var smooth_: sampler;

/// Velocity, pressure and solid in one of the grids, at a place in its own cells.
fn flowIn(grid: texture_2d<f32>, place: vec2f) -> vec4f {
  return textureSampleLevel(grid, smooth_, (place + 0.5) / vec2f(textureDimensions(grid)), 0.0);
}

fn inLarge(place: vec2f) -> vec2f {
  return (place + 0.5) / RATIO - 0.5;
}

/// How much the fine grid counts here. At its edge both are mixed, so that no line is seen there.
/// Four large cells deep the large grid has a hole.
fn nearness(place: vec2f) -> f32 {
  let deep = min(place - look.corner, look.corner + look.near - 1.0 - place) / RATIO;
  return smoothstep(1.0, 3.0, min(deep.x, deep.y));
}

fn flowAt(place: vec2f) -> vec4f {
  let part = nearness(place);
  if (part == 0.0) {
    return flowIn(flow, inLarge(place));
  }
  let near = flowIn(nearFlow, place - look.corner);
  if (part == 1.0) {
    return near;
  }
  return mix(flowIn(flow, inLarge(place)), near, part);
}

/// How far the air turns while the wind passes one chord. `chord` is in the cells of the grid.
fn swirlIn(grid: texture_2d<f32>, place: vec2f, chord: f32) -> f32 {
  let across = flowIn(grid, place + vec2f(1, 0)).y - flowIn(grid, place - vec2f(1, 0)).y;
  let up = flowIn(grid, place + vec2f(0, 1)).x - flowIn(grid, place - vec2f(0, 1)).x;
  return 0.5 * (across - up) * chord;
}

struct Corner {
  @builtin(position) position: vec4f,
  @location(0) place: vec2f,
}

@vertex
fn wholeCanvas(@builtin(vertex_index) index: u32) -> Corner {
  // One triangle twice as large as the canvas covers all of it.
  let corner = vec2f(f32((index << 1) & 2), f32(index & 2));
  return Corner(vec4f(corner * 2.0 - 1.0, 0.0, 1.0), corner * look.size - 0.5);
}

@fragment
fn paint(at: Corner) -> @location(0) vec4f {
  let here = flowAt(at.place);
  var amount = 0.0;
  if (look.what == 0) {
    let part = nearness(at.place);
    var swirl = 0.0;
    if (part < 1.0) {
      swirl = (1.0 - part) * swirlIn(flow, inLarge(at.place), look.chord / RATIO);
    }
    if (part > 0.0) {
      swirl += part * swirlIn(nearFlow, at.place - look.corner, look.chord);
    }
    amount = swirl / (abs(swirl) + 12.0) * 1.25;
  } else if (look.what == 1) {
    amount = length(here.xy) / 1.8;
  } else {
    amount = here.z / 1.6;
  }
  amount = clamp(amount, -1.0, 1.0);
  return mix(look.middle, select(look.low, look.high, amount > 0.0), abs(amount));
}

// Smoke is made of thousands of points carried by the air: x, y, age in steps, and the line it belongs to.

@group(3) @binding(0) var<storage, read_write> smoke: array<vec4f>;

const NOZZLE = 2.0;
const HIDDEN = -100.0;
/// Steps in one jump.
const LONGEST_JUMP = 32.0;

@compute @workgroup_size(64)
fn blow(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= arrayLength(&smoke)) {
    return;
  }
  var piece = smoke[id.x];
  piece.z += look.steps;
  var going = look.steps;
  if (piece.z >= look.life) {
    piece.z -= look.life;
    going = min(piece.z, look.steps);
    piece.x = NOZZLE;
    piece.y = (piece.w + 0.5) / look.lanes * look.size.y - 0.5;
  }
  // In long jumps it would miss the turn around the nose.
  let jumps = ceil(going / LONGEST_JUMP);
  for (var n = 0.0; n < jumps && piece.x > HIDDEN; n += 1.0) {
    // Half of the jump to see where it goes, then the whole one with the wind from there.
    let way = going / jumps * look.speed;
    let half_ = piece.xy + 0.5 * way * flowAt(piece.xy).xy;
    piece.x += way * flowAt(half_).x;
    piece.y += way * flowAt(half_).y;
    if (piece.x > look.size.x - 2.0 || flowAt(piece.xy).w > 0.6) {
      piece.x = HIDDEN;
    }
  }
  smoke[id.x] = piece;
}

@group(3) @binding(1) var<storage, read> pieces: array<vec4f>;

@vertex
fn puff(@builtin(vertex_index) index: u32, @builtin(instance_index) instance: u32) -> @builtin(position) vec4f {
  let piece = pieces[instance];
  let corner = vec2f(f32(index & 1), f32(index >> 1)) - 0.5;
  let place = (piece.xy + 0.5) / look.size * 2.0 - 1.0;
  if (piece.x <= HIDDEN) {
    return vec4f(2.0, 2.0, 0.0, 1.0);
  }
  return vec4f(place + corner * look.dot * 2.0 / look.pixels, 0.0, 1.0);
}

@fragment
fn puffColor() -> @location(0) vec4f {
  return look.smoke;
}
