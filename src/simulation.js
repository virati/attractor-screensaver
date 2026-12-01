// GPU state: one RGBA32F texture holding `steps` positions for each of
// `particles` trajectories, advanced with 4th-order Runge-Kutta -- or, for a
// discrete map, iterated.
//
// Layout: texel (column, row) = state of particle `row` at trail slot
// `column`. Columns are a ring buffer; `head` is the newest sample. A texel has
// four channels, so a system may have two, three or four dimensions; unused
// channels are held at zero, except w.
//
// w, when the system does not need it, is a flag: 1 for a sample that was
// integrated, 0 for one that was re-seeded, so the trail renderer does not draw
// a streak from where it was to where it restarted. A 4D system has no spare
// channel and goes without the flag (see `hasFlag`).
//
// The buffer always holds CAPACITY rows, all integrated, and `particles` only
// says how many are shown. That is what lets the count change mid-shot: a row
// switched on is already on the attractor with a full trail, and one switched
// off fizzles out (see `life`) instead of the whole buffer being rebuilt.

import { program, floatTarget, fullscreenTriangle, FULLSCREEN_VERT } from './glutil.js';
import { splitComponents } from './format.js';

// Which channels are state, for a system of `dim` dimensions.
const maskOf = dim => [0, 1, 2, 3].map(i => (i < dim ? 1 : 0));
const vec4 = v => `vec4(${v.map(n => n.toFixed(1)).join(', ')})`;

const QUASIRANDOM = `
// http://extremelearning.com.au/unreasonable-effectiveness-of-quasirandom-sequences/
vec3 quasirandom (float n) {
  const float g = 1.22074408460575947536;
  return fract(0.5 + n * vec3(1.0 / g, 1.0 / (g * g), 1.0 / (g * g * g))).zyx;
}
vec3 sphericalRandom (float n) {
  vec3 r = quasirandom(n);
  float u = r.x * 2.0 - 1.0;
  float theta = 6.283185307179586 * r.y;
  return vec3(sqrt(1.0 - u * u) * vec2(cos(theta), sin(theta)), u) * sqrt(r.z);
}`;

const INIT_FRAG = `#version 300 es
precision highp float;
uniform vec2 uResolution;
uniform vec4 uOrigin, uMask;
uniform float uScale, uPhase;
out vec4 fragColor;
${QUASIRANDOM}
void main () {
  // gl_FragCoord carries a half-texel offset, which is welcome here: exactly
  // zero states tend to stick to unstable axes and fly off to infinity.
  float particle = gl_FragCoord.y;
  vec4 blob = vec4(sphericalRandom(particle), 2.0 * fract(particle * 0.7548776662) - 1.0);
  fragColor = uOrigin + uScale * blob * uMask;
  // A sliver of variation along each trail so there is something to see on
  // the very first frame.
  fragColor.z -= gl_FragCoord.x / uResolution.x * 0.001 * uMask.z;
  // A forced system's clock: every starting phase is a valid initial state, and
  // starting them all at one phase sends the whole swarm round the torus in a
  // clump. Spread evenly, they fill the ring from the first frame.
  if (uPhase > 0.5) fragColor.z = 6.283185307179586 * fract(particle * 0.6180339887);
  // A free w carries the re-seed flag, and a seeded sample counts as integrated.
  if (uMask.w < 0.5) fragColor.w = 1.0;
}`;

const COPY_FRAG = `#version 300 es
precision highp float;
uniform sampler2D uSrc;
out vec4 fragColor;
void main () {
  fragColor = texelFetch(uSrc, ivec2(0, int(gl_FragCoord.y)), 0);
}`;

// The integrator is compiled per system with its shape baked in: how many
// dimensions, whether it is a flow or a map, and which coordinates wrap.
//
// `phase` systems (from dysts) carry a forcing clock in z. It is unbounded, so it
// is kept to [0, 2pi), which is safe because the equations only see it through
// sines and cosines; the renderer draws it as the angle round a torus, so the
// wrap never shows. `wrap` maps live on the 2pi torus in every coordinate.
function integrateFrag(attractor) {
  const params = attractor.params || {};
  const names = Object.keys(params);
  const decls = names.length ? names.map(n => `uniform float ${n};`).join('\n') : '';
  const dim = attractor.dim || 3;
  const parts = splitComponents(attractor.deriv);
  while (parts.length < 4) parts.push('0.0');
  const deriv = parts.map(l => '    ' + l).join(',\n');
  const isMap = attractor.kind === 'map';
  const phase = !!attractor.torus;
  // The escape test measures distance in the bounded coordinates only.
  const bounded = maskOf(dim);
  if (phase) bounded[2] = 0;
  const TAU = '6.283185307179586';
  // `respawn` (generated systems that have no bounded attractor) re-seeds a
  // particle in the starting blob once it is this far from it, so what is on
  // screen stays the field's behaviour near where it was seeded.
  const glf = v => (Number.isInteger(v) ? v.toFixed(1) : String(v));
  const respawn = attractor.respawn
    ? `if (length((p - uOrigin) * BOUNDED) > ${glf(attractor.respawn)}) {
      p = uOrigin + ${glf(attractor.initScale ?? 1)} * vec4(sphericalRandom(float(row) + 0.5 + t), 0.0) * MASK;
      fresh = 0.0;
    }`
    : '';
  return `#version 300 es
precision highp float;
uniform sampler2D uSrc;
uniform float uDt, uT, uReseed, uEscape;
uniform int uColumn, uSubsteps;
uniform vec4 uOrigin;
out vec4 fragColor;
${decls}
${QUASIRANDOM}

const vec4 MASK = ${vec4(maskOf(dim))};
const vec4 BOUNDED = ${vec4(bounded)};

vec4 derivative (float x, float y, float z, float w, float t) {
  return vec4(
${deriv}
  );
}

vec4 D (vec4 p, float t) { return derivative(p.x, p.y, p.z, p.w, t); }

vec4 reseed (float n) {
  return uOrigin + uReseed * vec4(sphericalRandom(n), 2.0 * fract(n * 0.7548776662) - 1.0) * MASK;
}

void main () {
  int row = int(gl_FragCoord.y);
  // Unused channels are zeroed, which also drops the re-seed flag from w.
  vec4 p = texelFetch(uSrc, ivec2(uColumn, row), 0) * MASK;
  float t = uT;
  float dt = uDt;
  // 0 marks a sample that was re-seeded rather than integrated, so the trail
  // renderer does not draw a streak from where it was to where it restarted.
  float fresh = 1.0;

  for (int i = 0; i < uSubsteps; i++) {
${isMap ? `    p = D(p, t) * MASK;` : `    vec4 k1 = D(p, t);
    vec4 k2 = D(p + (0.5 * dt) * k1, t + 0.5 * dt);
    vec4 k3 = D(p + (0.5 * dt) * k2, t + 0.5 * dt);
    vec4 k4 = D(p + dt * k3, t + dt);
    p += (dt / 6.0) * (k1 + k4 + 2.0 * (k2 + k3));`}
    t += dt;
${phase ? `    p.z = mod(p.z, ${TAU});\n` : ''}${attractor.wrap ? `    p = mod(p, ${TAU}) * MASK;\n` : ''}
    // Trajectories that escape get pulled back toward the origin along the
    // same ray; ones that go non-finite are re-seeded from scratch. A map has
    // no ray to pull back along -- its next iterate is anywhere -- so an
    // escaping orbit is re-seeded too.
    vec4 q = p * BOUNDED;
    float m = dot(q, q);
    if (!(m < uEscape * 1e6)) { p = reseed(float(row) + 0.5 + t); fresh = 0.0; }
    else if (m > uEscape) { ${isMap ? 'p = reseed(float(row) + 0.5 + t)' : 'p *= 0.0001'}; fresh = 0.0; }
    ${respawn}
  }
  fragColor = p;
  ${hasFlag(attractor) ? 'fragColor.w = fresh;' : ''}
}`;
}

// Whether the state's w channel is free to carry the re-seed flag.
export const hasFlag = a => (a.dim || 3) < 4;

const origin4 = a => {
  const o = a.initOrigin || [];
  return [0, 1, 2, 3].map(i => o[i] ?? 0);
};

export const CAPACITY = 4096;

// Seconds a particle takes to fizzle in or out, and the most it waits before
// starting, so a change of count is a scatter of dots going rather than a block.
const FIZZLE = 0.45;
const STAGGER = 0.7;

export class Simulation {
  constructor(gl, { particles, steps }) {
    this.gl = gl;
    this.capacity = CAPACITY;
    this.particles = Math.max(1, Math.min(CAPACITY, particles));
    this.steps = steps;
    this.head = 0;
    this.t = 0;
    this.filled = 0;

    this.state = floatTarget(gl, steps, this.capacity);
    this.tmp = floatTarget(gl, 1, this.capacity);

    // Per-particle visibility in [0, 1], read by the trail renderer. `delay`
    // counts down before a particle starts to change; each gets its own.
    this.life = new Float32Array(this.capacity);
    this.delay = new Float32Array(this.capacity);
    this.lifeTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.lifeTex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R32F, 1, this.capacity);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    this.snapLife();
    // Rows the renderer has to visit: everything up to the last one not
    // fully gone. Colours are spread over `colorCount`, which eases toward the
    // count so index-coloured trails glide to their new colours.
    this.drawRows = this.particles;
    this.colorCount = this.particles;
    this.quad = fullscreenTriangle(gl);
    this.init = program(gl, FULLSCREEN_VERT, INIT_FRAG);
    this.copy = program(gl, FULLSCREEN_VERT, COPY_FRAG);
    this.programs = new Map(); // attractor name -> compiled integrator
    this.attractor = null;
    this.params = {};
  }

  integrator(attractor) {
    let p = this.programs.get(attractor.name);
    if (!p) {
      p = program(this.gl, FULLSCREEN_VERT, integrateFrag(attractor));
      this.programs.set(attractor.name, p);
    }
    return p;
  }

  // Seed every trail slot with a quasirandom blob and reset the clock.
  reset(attractor) {
    const gl = this.gl;
    this.attractor = attractor;
    this.params = { ...(attractor.params || {}) };
    this.head = 0;
    this.t = 0;
    this.filled = 1;
    this.snapLife();

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.state.fbo);
    gl.viewport(0, 0, this.state.width, this.state.height);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.useProgram(this.init.program);
    gl.uniform2f(this.init.u.uResolution, this.state.width, this.state.height);
    gl.uniform4fv(this.init.u.uOrigin, origin4(attractor));
    gl.uniform4fv(this.init.u.uMask, maskOf(attractor.dim || 3));
    gl.uniform1f(this.init.u.uPhase, attractor.torus ? 1 : 0);
    gl.uniform1f(this.init.u.uScale, attractor.initScale ?? 1);
    gl.bindVertexArray(this.quad.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  // One advance of `substeps` internal steps, appended to the ring buffer. A
  // system may ask for more internal steps per advance than it is given here:
  // the dysts ones are paced in frames per period and then subdivided until
  // float32 RK4 holds them, so `a.substeps` multiplies.
  step(substeps = 1) {
    const gl = this.gl;
    const a = this.attractor;
    if (!a) return;
    const prog = this.integrator(a);
    substeps *= a.substeps || 1;

    // Integrate the head column into the scratch target.
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.tmp.fbo);
    gl.viewport(0, 0, 1, this.capacity);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.useProgram(prog.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.state.tex);
    gl.uniform1i(prog.u.uSrc, 0);
    gl.uniform1f(prog.u.uDt, a.dt);
    gl.uniform1f(prog.u.uT, this.t);
    gl.uniform1i(prog.u.uColumn, this.head);
    gl.uniform1i(prog.u.uSubsteps, substeps);
    gl.uniform4fv(prog.u.uOrigin, origin4(a));
    // Reusser's systems re-seed in a unit ball and pull back past |p| = 1000,
    // as the notebook does; the dysts ones carry a scale of their own.
    gl.uniform1f(prog.u.uReseed, a.dysts ? a.initScale : 1);
    gl.uniform1f(prog.u.uEscape, a.escape ?? 1e6);
    for (const [name, value] of Object.entries(this.params)) {
      if (prog.u[name]) gl.uniform1f(prog.u[name], value);
    }
    gl.bindVertexArray(this.quad.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    this.t += a.dt * substeps;
    this.head = (this.head + 1) % this.steps;
    this.filled = Math.min(this.filled + 1, this.steps);

    // Blit the scratch column back into the ring buffer.
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.state.fbo);
    gl.viewport(this.head, 0, 1, this.capacity);
    gl.useProgram(this.copy.program);
    gl.bindTexture(gl.TEXTURE_2D, this.tmp.tex);
    gl.uniform1i(this.copy.u.uSrc, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  // Run the system far enough that the transient has died and the trail is
  // full of on-attractor samples. Chunked so no single draw runs long.
  spinUp(burnIn = 600, chunk = 24) {
    const passes = Math.ceil(burnIn / chunk);
    for (let i = 0; i < passes; i++) this.step(chunk);
    for (let i = 0; i < this.steps; i++) this.step(1);
  }

  // Pull the trail buffer back to the CPU so the camera can frame the shape
  // it actually settled into, rather than the notebook's hand-tuned guess.
  //
  // `maxRows` reads only the first few trajectories. The full readback is a few
  // megabytes and costs a visible hitch, which is fine between shots but not
  // during one; --continuous mode reframes on the move and asks for a slice.
  readPositions(maxRows = this.particles) {
    const gl = this.gl;
    const rows = Math.max(1, Math.min(this.particles, Math.floor(maxRows)));
    const out = new Float32Array(this.steps * rows * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.state.fbo);
    gl.readPixels(0, 0, this.steps, rows, gl.RGBA, gl.FLOAT, out);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return out;
  }

  // Between shots: the new count takes effect at the next reset, unfaded.
  resize({ particles, steps }) {
    this.particles = Math.max(1, Math.min(this.capacity, particles));
    if (steps === this.steps) return;
    this.state.destroy();
    this.tmp.destroy();
    this.steps = steps;
    this.state = floatTarget(this.gl, steps, this.capacity);
    this.tmp = floatTarget(this.gl, 1, this.capacity);
  }

  // Mid-shot: the rows past `n` fizzle out, or the ones up to it fizzle in.
  setCount(n) {
    n = Math.max(1, Math.min(this.capacity, Math.round(n)));
    const lo = Math.min(n, this.particles), hi = Math.max(n, this.particles);
    for (let i = lo; i < hi; i++) this.delay[i] = Math.random() * STAGGER;
    this.particles = n;
  }

  snapLife() {
    for (let i = 0; i < this.capacity; i++) {
      this.life[i] = i < this.particles ? 1 : 0;
      this.delay[i] = 0;
    }
    this.drawRows = this.particles;
    this.colorCount = this.particles;
    this.uploadLife();
  }

  // Walk every changing particle toward shown or gone. Called once a frame.
  fizzle(dt) {
    const n = this.particles;
    let changed = false;
    let rows = n;
    for (let i = 0; i < this.capacity; i++) {
      const goal = i < n ? 1 : 0;
      if (this.life[i] === goal) continue;
      if (this.delay[i] > 0) this.delay[i] -= dt;
      else {
        const step = dt / FIZZLE;
        this.life[i] = goal ? Math.min(1, this.life[i] + step) : Math.max(0, this.life[i] - step);
      }
      if (this.life[i] > 0) rows = Math.max(rows, i + 1);
      changed = true;
    }
    this.drawRows = rows;
    this.colorCount += (n - this.colorCount) * Math.min(1, dt * 3);
    if (changed) this.uploadLife();
  }

  uploadLife() {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.lifeTex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 1, this.capacity, gl.RED, gl.FLOAT, this.life);
  }

  destroy() {
    this.state.destroy();
    this.tmp.destroy();
    this.quad.destroy();
    this.init.destroy();
    this.copy.destroy();
    this.gl.deleteTexture(this.lifeTex);
    for (const p of this.programs.values()) p.destroy();
    this.programs.clear();
  }
}
