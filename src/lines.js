// Trail renderer. Every visible segment is an instanced capsule whose corners
// are placed in screen space by the vertex shader, so line width is in pixels
// and independent of depth. The round ends come from an SDF the fragment shader
// turns into alpha, resolved by alpha-to-coverage against a multisampled target
// -- that keeps the pass opaque, so trails depth-test against each other
// without any sorting.
//
// Each step between samples is drawn as a curve, not a chord: a centripetal
// Catmull-Rom spline through the sample and its neighbours, cut into
// `subdivisions` capsules. Where the flow is fast the samples sit far apart,
// and joined by straight chords the outer loops of a system read as polygons.
// The centripetal knots are what keep it honest: they cannot overshoot into a
// loop or cusp that the trajectory never made, which uniform knots do on a
// tight turn between long steps.

import { program } from './glutil.js';
import { hasFlag } from './simulation.js';

const VERT = `#version 300 es
precision highp float;
precision highp int;

layout(location = 0) in vec2 corner;   // (0..1, 0..1)

uniform mat4 uProjView, uTransform;
uniform sampler2D uState, uLife;
uniform ivec4 uRing;      // steps, particles, head, filled
uniform float uColorCount;
uniform int uSegsPerTrail, uSub, uShadow, uBlend;
uniform int uPoints;      // 1: each instance is one sample, drawn as a dot
uniform int uHasFlag;     // 1: state w is the re-seed flag (see simulation.js)
uniform vec2 uResolution; // device pixels
uniform float uWidth, uFade, uTailFade, uColorMode, uFloorY;
uniform vec3 uColor1, uColor2, uBackground, uShadowColor;
uniform vec3 uTorus;      // (on, R, x centre), for systems with a phase clock in z

out vec3 vCapsule;   // (pixels along from A, pixels across, segment length)
out vec2 vRadius;    // radius at A and at B, pixels
out vec4 vColor;

vec3 quasirandom (float n) {
  const float g = 1.22074408460575947536;
  return fract(0.5 + n * vec3(1.0 / g, 1.0 / (g * g), 1.0 / (g * g * g))).zyx;
}

// A forced oscillator's state is (x, y, phase). Drawn as is, the phase would be
// a coordinate that wraps from 2pi back to 0 and the trail would jump across the
// box; drawn as the angle round a torus, the wrap is invisible and the picture is
// the textbook one. A 4D system is drawn by its first three coordinates.
vec3 display (vec4 s) {
  if (uTorus.x < 0.5) return s.xyz;
  float r = uTorus.y + s.x - uTorus.z;
  return vec3(r * cos(s.z), s.y, r * sin(s.z));
}

vec3 worldOf (int particle, int slot) {
  int column = (uRing.z + 1 + slot) % uRing.x;
  return (uTransform * vec4(display(texelFetch(uState, ivec2(column, particle), 0)), 1.0)).xyz;
}

vec4 clipOf (vec3 world) {
  if (uShadow == 1) world.y = uFloorY;
  return uProjView * vec4(world, 1.0);
}

// Barry-Goldman evaluation of the centripetal Catmull-Rom segment from p1 to
// p2, at u in [0, 1]. Knot spacing is the square root of chord length.
vec3 catmullRom (vec3 p0, vec3 p1, vec3 p2, vec3 p3, float u) {
  float t1 = max(sqrt(distance(p0, p1)), 1e-4);
  float t2 = t1 + max(sqrt(distance(p1, p2)), 1e-4);
  float t3 = t2 + max(sqrt(distance(p2, p3)), 1e-4);
  float t = mix(t1, t2, u);
  vec3 a1 = mix(p0, p1, t / t1);
  vec3 a2 = mix(p1, p2, (t - t1) / (t2 - t1));
  vec3 a3 = mix(p2, p3, (t - t2) / (t3 - t2));
  vec3 b1 = mix(a1, a2, t / t2);
  vec3 b2 = mix(a2, a3, (t - t1) / (t3 - t1));
  return mix(b1, b2, (t - t1) / (t2 - t1));
}

// The simulation writes w = 0 into a sample it had to re-seed rather than
// integrate, so the segment arriving at it is a jump, not a piece of trail.
bool reseeded (int particle, int slot) {
  if (uHasFlag == 0) return false;
  int column = (uRing.z + 1 + slot) % uRing.x;
  return texelFetch(uState, ivec2(column, particle), 0).w < 0.5;
}

float widthAt (float param) {
  return uWidth * exp(-3.0 * uFade * (1.0 - param));
}

void main () {
  int steps = uRing.x;
  int perTrail = uSegsPerTrail * uSub;
  int particle = gl_InstanceID / perTrail;
  int piece = gl_InstanceID - particle * perTrail;
  int slot = piece / uSub;
  int sub = piece - slot * uSub;

  // Slots older than what has actually been simulated are collapsed away.
  int oldest = steps - uRing.w;
  bool alive = slot >= oldest;
  // A map's successive iterates land anywhere on the attractor, so a line
  // between them is noise. Its trail is drawn as the samples alone: each one a
  // capsule of zero length, which is a dot, the older ones smaller and fading.
  bool points = uPoints == 1;
  if (reseeded(particle, points ? slot : slot + 1)) alive = false;

  float denom = float(steps - 1);
  float u0 = float(sub) / float(uSub);
  float u1 = float(sub + 1) / float(uSub);
  float paramA = (float(slot) + u0) / denom;
  float paramB = points ? paramA : (float(slot) + u1) / denom;
  float pn = (float(particle) + 0.5) / uColorCount;

  // A particle fizzling out pulls its tail in toward the head and thins as it
  // goes; fizzling in, the same backwards.
  float life = texelFetch(uLife, ivec2(0, particle), 0).r;
  if (life <= 0.0 || paramB < 1.0 - life) alive = false;

  // The neighbours either side shape the curve. Where there is none -- the
  // ends of the trail, or across a re-seed jump -- a phantom point is reflected
  // through the end, which carries the chord's own direction on.
  vec3 p1 = worldOf(particle, slot);
  vec3 p2 = points ? p1 : worldOf(particle, slot + 1);
  bool hasPrev = slot - 1 >= oldest && !reseeded(particle, slot);
  bool hasNext = slot + 2 < steps && !reseeded(particle, slot + 2);
  vec3 p0 = hasPrev ? worldOf(particle, slot - 1) : 2.0 * p1 - p2;
  vec3 p3 = hasNext ? worldOf(particle, slot + 2) : 2.0 * p2 - p1;

  vec4 clipA = clipOf(uSub == 1 ? p1 : catmullRom(p0, p1, p2, p3, u0));
  vec4 clipB = clipOf(uSub == 1 ? p2 : catmullRom(p0, p1, p2, p3, u1));

  if (!alive || clipA.w <= 0.0 || clipB.w <= 0.0) {
    gl_Position = vec4(0.0, 0.0, 2.0, 1.0);  // behind the far plane: clipped
    vCapsule = vec3(0.0);
    vRadius = vec2(1.0);
    vColor = vec4(0.0);
    return;
  }

  vec2 halfRes = 0.5 * uResolution;
  vec2 pxA = (clipA.xy / clipA.w) * halfRes;
  vec2 pxB = (clipB.xy / clipB.w) * halfRes;
  float zA = clipA.z / clipA.w;
  float zB = clipB.z / clipB.w;

  // Each segment is a capsule: the quad runs a radius past both ends and the
  // fragment shader rounds them off. Consecutive capsules overlap at the
  // joint at the same depth, so a bend gets a round join with no second pass.
  // (Joints used to be separate discs pushed just behind the segments, and
  // wherever another trail sat at nearly the same depth it won inside the
  // wedge, which with wide strokes read as teeth down every trail.)
  float thin = sqrt(life);
  float rA = 0.5 * widthAt(paramA) * thin;
  float rB = 0.5 * widthAt(paramB) * thin;
  float r = max(rA, rB);
  vec2 d = pxB - pxA;
  float len = length(d);
  vec2 dir = len > 1e-5 ? d / len : vec2(1.0, 0.0);
  vec2 nrm = vec2(-dir.y, dir.x);
  float along = mix(-r, len + r, corner.x);
  float across = (corner.y * 2.0 - 1.0) * r;
  vec2 px = pxA + dir * along + nrm * across;
  float t = len > 1e-5 ? clamp(along / len, 0.0, 1.0) : 0.0;
  float z = mix(zA, zB, t);
  float param = mix(paramA, paramB, t);
  vCapsule = vec3(along, across, len);
  vRadius = vec2(rA, rB);

  // Per-trail depth nudge, so trails that overlap exactly do not z-fight. It
  // has to be distinct per trail: abs(pn - 0.5) gave trails i and n-1-i the
  // same nudge, and those two then traded places from segment to segment.
  z -= 0.0001 * pn;

  gl_Position = vec4(px / halfRes, z, 1.0);

  if (uShadow == 1) {
    vColor = vec4(uShadowColor, 1.0);
  } else {
    // uColorMode weighs the particle's seed radius against its index. The
    // notebook offers the same two ends of this and nothing between; a value
    // in between is the one thing here it cannot do.
    float coord = mix(quasirandom(float(particle) + 0.5).z, min(pn, 1.0), uColorMode);
    vec3 rgb = mix(uColor1, uColor2, coord);
    // The tail fade stays in the colour rather than moving into alpha. Carrying
    // it in alpha reads better in theory and is what the notebook does, but the
    // joints here are separate discs drawn under the segments, and that only
    // hides them while the segments are opaque. A translucent stroke lets every
    // disc show through and the trail turns into a chain of beads.
    vColor = vec4(mix(rgb, uBackground, uTailFade * pow(1.0 - param, 0.7)), 1.0);
  }
}`;

const FRAG = `#version 300 es
precision highp float;
precision highp int;

in vec3 vCapsule;
in vec2 vRadius;
in vec4 vColor;

uniform int uShadow, uBlend, uPoints;
uniform float uShading, uDither;
uniform vec2 uBorderWidth;
uniform vec4 uBorderColor;

out vec4 fragColor;

float linearstep (float a, float b, float x) { return clamp((x - a) / (b - a), 0.0, 1.0); }

// Interleaved gradient noise, under half a step of 8-bit colour. The tail fade
// walks a long, low-contrast ramp into the background, and against a true-black
// ground the dark end of that ramp has very few values left, so it bands in
// visible rings. Dithering turns the step into noise below the eye's threshold.
float dither (vec2 p) {
  return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))) - 0.5;
}

void main () {
  float along = vCapsule.x, across = vCapsule.y, len = vCapsule.z;
  float r = mix(vRadius.x, vRadius.y, len > 1e-5 ? clamp(along / len, 0.0, 1.0) : 0.0);
  float beyond = max(-along, along - len);       // > 0 inside the round ends
  float sdf = length(vec2(max(beyond, 0.0), across)) / r;

  // A pixel-wide feather, resolved by alpha-to-coverage.
  float edge = linearstep(1.0, 1.0 - 1.0 / r, sdf) * vColor.a;
  // Nothing invisible should reach the depth buffer and block what is behind it.
  if (edge < 0.004) discard;

  if (uShadow == 1) {
    fragColor = vec4(vColor.rgb, edge);
    return;
  }

  // A cheap cylindrical highlight across the width of the stroke.
  float shade01 = across / r;
  float highlight = 1.0 - shade01 * shade01;
  float shade = mix(1.0, highlight, uShading);
  shade = mix(shade, 1.0, uShading * highlight * 0.7);

  vec2 threshold = 1.0 - uBorderWidth / (2.0 * r);
  float isBorder = linearstep(threshold.x, threshold.y, sdf);
  // Ink the sides only. A cap mostly lies over the neighbouring segment, and
  // inked it would draw a ring across the stroke at every sample.
  // A dot has no neighbours, so it is inked all the way round.
  float sides = uPoints == 1 ? 1.0 : 1.0 - linearstep(0.0, 0.5 * r, beyond);

  vec3 rgb = mix(vColor.rgb * shade, uBorderColor.rgb, isBorder * uBorderColor.a * sides);
  fragColor = vec4(rgb + uDither * dither(gl_FragCoord.xy) / 255.0, edge);
}`;

export class TrailRenderer {
  constructor(gl) {
    this.gl = gl;
    this.prog = program(gl, VERT, FRAG);
    this.vao = gl.createVertexArray();
    this.buf = gl.createBuffer();
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 0, 1, 1, 0, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(0, 0);
    gl.bindVertexArray(null);
  }

  // `dither`: off when drawing into the post-processing target, which dithers
  // once, at the point it actually quantises to 8 bits.
  draw(sim, camera, style, { shadow = false, dither = true } = {}) {
    const gl = this.gl;
    const { u, program: p } = this.prog;
    const dpr = style.pixelRatio;
    const width = Math.max(0.5, style.width * dpr);

    gl.useProgram(p);
    gl.bindVertexArray(this.vao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, sim.state.tex);

    gl.uniform1i(u.uState, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, sim.lifeTex);
    gl.uniform1i(u.uLife, 1);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1f(u.uColorCount, sim.colorCount);
    gl.uniformMatrix4fv(u.uProjView, false, camera.projView);
    gl.uniformMatrix4fv(u.uTransform, false, style.transform);
    gl.uniform4i(u.uRing, sim.steps, sim.capacity, sim.head, sim.filled);
    gl.uniform2f(u.uResolution, gl.drawingBufferWidth, gl.drawingBufferHeight);
    gl.uniform1f(u.uWidth, shadow ? width * 1.05 : width);
    gl.uniform1f(u.uFade, style.fade);
    gl.uniform1f(u.uTailFade, shadow ? 0 : style.tailFade);
    gl.uniform1f(u.uColorMode, style.colorBy);
    gl.uniform1i(u.uBlend, style.blend ? 1 : 0);
    gl.uniform1f(u.uFloorY, style.floorY);
    gl.uniform3fv(u.uColor1, style.color1);
    gl.uniform3fv(u.uColor2, style.color2);
    gl.uniform3fv(u.uBackground, style.background);
    gl.uniform3fv(u.uShadowColor, style.shadowColor);
    gl.uniform1i(u.uShadow, shadow ? 1 : 0);
    const torus = style.torus;
    gl.uniform3f(u.uTorus, torus ? 1 : 0, torus ? torus[0] : 0, torus ? torus[1] : 0);
    gl.uniform1f(u.uShading, style.shading);
    gl.uniform1f(u.uDither, dither ? 1 : 0);
    gl.uniform2f(u.uBorderWidth,
      2.0 * style.borderWidth * dpr + 0.75,
      2.0 * style.borderWidth * dpr - 0.75);
    gl.uniform4f(u.uBorderColor, ...style.borderColor, style.borderOpacity);

    // A map is drawn as one dot per sample rather than a capsule per step.
    const points = !!style.points;
    const sub = points ? 1 : Math.max(1, Math.round(style.subdivisions ?? 4));
    const segs = points ? sim.steps : sim.steps - 1;
    gl.uniform1i(u.uPoints, points ? 1 : 0);
    gl.uniform1i(u.uHasFlag, sim.attractor && hasFlag(sim.attractor) ? 1 : 0);
    gl.uniform1i(u.uSegsPerTrail, segs);
    gl.uniform1i(u.uSub, sub);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, sim.drawRows * segs * sub);

    gl.bindVertexArray(null);
  }

  destroy() {
    this.prog.destroy();
    this.gl.deleteVertexArray(this.vao);
    this.gl.deleteBuffer(this.buf);
  }
}
