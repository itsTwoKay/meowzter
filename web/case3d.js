// Meowzter — 3D jewel cases.
// Original model, shaders and motion for Meowzter, built on three.js (MIT).
// Units are millimetres; a real jewel case is 142 × 125 × ~10 mm.
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/RoomEnvironment.js';
import { RoundedBoxGeometry } from 'three/addons/RoundedBoxGeometry.js';

const W = 142, H = 125;
/** Flat mode: a square album cover (mm), the same height as a jewel case. */
export const SQ = 125;
const DISC_R = 60, HOLE_R = 7.5, LABEL_IN = 17, LABEL_OUT = 59.2;
const DISC_X = 3.5, DISC_Z = -2.0;
const HINGE_X = -W / 2 + 2, HINGE_Z = 4.3;
export const LID_OPEN = -166 * Math.PI / 180;
/** Bump when the model changes so cached grid renders are redrawn. */
export const THUMB_VER = 5;
const KEY_LIGHT = new THREE.Vector3(-260, 380, 460);

export function webglOK() {
  try {
    const c = document.createElement('canvas'), gl = c.getContext('webgl2') || c.getContext('webgl');
    gl?.getExtension('WEBGL_lose_context')?.loseContext(); // just a test: hand the GPU context straight back
    return !!gl;
  } catch { return false; }
}
const reducedMotion = () => document.documentElement.classList.contains('less-motion');
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

/** Added light that also "paints" coverage in proportion to its brightness, so the transparent
 *  canvas shows the colour over a white page as well as over a dark one. Shaders using it must
 *  output premultiplied colour with alpha = brightness. */
function lightBlend(mat) {
  mat.blending = THREE.CustomBlending;
  mat.blendEquation = THREE.AddEquation;
  mat.blendSrc = THREE.OneFactor; mat.blendDst = THREE.OneFactor;
  mat.blendSrcAlpha = THREE.OneFactor; mat.blendDstAlpha = THREE.OneFactor;
  mat.transparent = true; mat.depthWrite = false;
  return mat;
}
/** Clear plastic is nearly invisible face-on and firms up toward its edges (Fresnel). */
function fresnelTint(mat, edge) {
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uEdge = { value: edge };
    mat.userData.shader = sh;
    sh.fragmentShader = 'uniform float uEdge;\n' + sh.fragmentShader.replace('#include <opaque_fragment>', `#include <opaque_fragment>
      float fr = pow(1.0 - abs(dot(normalize(vNormal), normalize(vViewPosition))), 2.2);
      gl_FragColor.a = clamp(gl_FragColor.a + fr * uEdge, 0.0, 1.0);`);
  };
  return mat;
}

// ------------------------------------------------------------------ shaders

/** Rainbow from the pits of a CD: a reflection grating whose grooves run around the disc. */
function diffractionMaterial(strength) {
  return lightBlend(new THREE.ShaderMaterial({
    uniforms: {
      uStrength: { value: strength },
      uL: { value: [new THREE.Vector3(-300, 340, 260), new THREE.Vector3(380, 140, 220), new THREE.Vector3(60, -360, 280)] },
      uLC: { value: [new THREE.Vector3(1, 1, 1), new THREE.Vector3(0.8, 0.85, 1), new THREE.Vector3(1, 0.9, 0.85)] },
    },
    vertexShader: /* glsl */`
      varying vec3 vWorld; varying vec3 vN; varying vec3 vT; varying vec3 vR;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorld = wp.xyz;
        mat3 m = mat3(modelMatrix);
        vN = normalize(m * normal);
        vec2 p = position.xy; float r = max(length(p), 1e-3);
        vR = normalize(m * vec3(p / r, 0.0));
        vT = normalize(m * vec3(-p.y / r, p.x / r, 0.0));
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`,
    fragmentShader: /* glsl */`
      uniform float uStrength; uniform vec3 uL[3]; uniform vec3 uLC[3];
      varying vec3 vWorld; varying vec3 vN; varying vec3 vT; varying vec3 vR;
      vec3 spectral(float w) {
        float r = smoothstep(555.0, 610.0, w) * (1.0 - smoothstep(650.0, 720.0, w)) + 0.3 * smoothstep(395.0, 425.0, w) * (1.0 - smoothstep(425.0, 465.0, w));
        float g = smoothstep(470.0, 525.0, w) * (1.0 - smoothstep(565.0, 615.0, w));
        float b = smoothstep(390.0, 435.0, w) * (1.0 - smoothstep(475.0, 515.0, w));
        return vec3(r, g, b);
      }
      void main() {
        vec3 V = normalize(cameraPosition - vWorld);
        vec3 N = normalize(vN);
        if (dot(N, V) < 0.0) N = -N;
        vec3 col = vec3(0.0);
        for (int i = 0; i < 3; i++) {
          vec3 Hh = normalize(uL[i] - vWorld) + V;
          float nrm = dot(N, Hh);
          if (nrm <= 0.0) continue;
          float u = abs(dot(normalize(vT), Hh));
          float rad = dot(normalize(vR), Hh) / nrm;
          float lobe = exp(-rad * rad * 4.0);
          for (int n = 1; n <= 3; n++) col += spectral(1600.0 * u / float(n)) * lobe * uLC[i] / float(n);
        }
        col *= uStrength;
        gl_FragColor = vec4(col, max(col.r, max(col.g, col.b)));
      }`,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  }));
}

/** A diagonal band of light that slides across the lid as the case turns. */
function sweepMaterial() {
  return lightBlend(new THREE.ShaderMaterial({
    uniforms: { uPos: { value: -2 }, uIntensity: { value: 0.0 }, uRainbow: { value: 0.6 } },
    vertexShader: /* glsl */`varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */`
      uniform float uPos; uniform float uIntensity; uniform float uRainbow; varying vec2 vUv;
      void main() {
        float d = (vUv.x * 0.78 + vUv.y * 0.62) - uPos;
        float band = exp(-d * d * 160.0) * 0.6 + exp(-(d - 0.085) * (d - 0.085) * 1600.0) * 0.5;
        vec3 rainbow = 0.55 + 0.45 * cos(6.2832 * (d * 5.0 + vec3(0.0, 0.33, 0.67)));
        vec3 col = mix(vec3(1.0), rainbow, uRainbow) * band * uIntensity;
        gl_FragColor = vec4(col, max(col.r, max(col.g, col.b)) * 0.85);
      }`,
  }));
}

/** Glitter / glints: facets that flash when their tilt lines up with the light.
 *  uTwinkle = 0 gives big glints that only fire at the right angle. */
function glitterMaterial({ twinkle = 1, sharp = 90, boost = 1 } = {}) {
  return lightBlend(new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 }, uPR: { value: 1 }, uScale: { value: 1 }, uBurst: { value: 0 }, uLight: { value: KEY_LIGHT.clone() },
      uGain: { value: 1 }, uTintMix: { value: 0.4 }, uTwinkle: { value: twinkle }, uSharp: { value: sharp }, uBoost: { value: boost },
    },
    vertexShader: /* glsl */`
      attribute float aPhase; attribute float aSize; attribute vec3 aFacet; attribute vec3 aTint;
      uniform float uTime; uniform float uPR; uniform float uScale; uniform float uBurst; uniform vec3 uLight; uniform float uGain;
      uniform float uTwinkle; uniform float uSharp; uniform float uBoost;
      varying float vB; varying vec3 vTint;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vec3 N = normalize(mat3(modelMatrix) * aFacet);
        vec3 V = normalize(cameraPosition - wp.xyz);
        vec3 L = normalize(uLight - wp.xyz);
        float facing = step(0.0, dot(N, V));
        float spec = pow(max(dot(N, normalize(L + V)), 0.0), uSharp);
        float tw = 0.5 + 0.5 * sin(uTime * (1.6 + aPhase * 2.6) + aPhase * 37.0);
        float flick = mix(1.0, 0.55 + 0.45 * tw, uTwinkle);
        vB = facing * uGain * (spec * flick * 1.6 * uBoost + uTwinkle * (uBurst * pow(tw, 5.0) + pow(tw, 60.0) * 0.35));
        vTint = aTint;
        vec4 mv = viewMatrix * wp;
        gl_PointSize = aSize * uPR * uScale * (0.3 + min(vB, 1.5)) * (420.0 / -mv.z);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */`
      uniform float uTintMix; varying float vB; varying vec3 vTint;
      void main() {
        vec2 p = gl_PointCoord * 2.0 - 1.0;
        float core = exp(-dot(p, p) * 16.0);
        float star = exp(-abs(p.x) * 22.0) * exp(-p.y * p.y * 2.5) + exp(-abs(p.y) * 22.0) * exp(-p.x * p.x * 2.5);
        float a = (core + star * 0.9) * vB;
        if (a < 0.003) discard;
        vec3 col = mix(vec3(1.0), vTint, uTintMix) * a;
        gl_FragColor = vec4(col, min(1.0, a));
      }`,
  }));
}

/** RGB-split outline: the same rim drawn three times, nudged apart in screen space. */
function chromaMaterial(color, off) {
  return lightBlend(new THREE.ShaderMaterial({
    uniforms: { uColor: { value: new THREE.Color(color) }, uOff: { value: new THREE.Vector2(...off) }, uRes: { value: new THREE.Vector2(1000, 1000) }, uAmt: { value: 0.6 } },
    vertexShader: /* glsl */`uniform vec2 uOff; uniform vec2 uRes;
      void main() { vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0); p.xy += uOff / uRes * 2.0 * p.w; gl_Position = p; }`,
    fragmentShader: /* glsl */`uniform vec3 uColor; uniform float uAmt;
      void main() { vec3 c = uColor * uAmt; gl_FragColor = vec4(c, max(c.r, max(c.g, c.b))); }`,
  }));
}

/** Soft halo behind the case, tinted by the album. */
function glowMaterial() {
  const cv = document.createElement('canvas'); cv.width = 256; cv.height = 232;
  const g = cv.getContext('2d');
  g.filter = 'blur(16px)'; g.fillStyle = '#fff';
  g.beginPath(); g.roundRect ? g.roundRect(40, 38, 176, 156, 14) : g.rect(40, 38, 176, 156); g.fill();
  const tex = new THREE.CanvasTexture(cv);
  return lightBlend(new THREE.ShaderMaterial({
    uniforms: { uMap: { value: tex }, uColor: { value: new THREE.Color(0x9fb4ff) }, uI: { value: 0.3 } },
    vertexShader: /* glsl */`varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */`uniform sampler2D uMap; uniform vec3 uColor; uniform float uI; varying vec2 vUv;
      void main() { float a = texture2D(uMap, vUv).a * uI; vec3 c = uColor * a; gl_FragColor = vec4(c, max(c.r, max(c.g, c.b))); }`,
  }));
}

function makeMaterials() {
  const tint = fresnelTint(new THREE.MeshStandardMaterial({ color: 0xe6ecfa, roughness: 0.2, metalness: 0, transparent: true, opacity: 0.03, depthWrite: false, envMapIntensity: 0.2 }), 0.42);
  const tintThick = fresnelTint(new THREE.MeshStandardMaterial({ color: 0xb9c6ea, roughness: 0.15, metalness: 0, transparent: true, opacity: 0.2, depthWrite: false, envMapIntensity: 0.4 }), 0.5);
  const tintFrost = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.6, metalness: 0, transparent: true, opacity: 0.4, depthWrite: false });
  // reflections only: Fresnel-weighted environment + crisp highlights when the angle lines up
  const shine = lightBlend(new THREE.MeshPhysicalMaterial({
    color: 0x000000, roughness: 0.035, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.02,
    iridescence: 1, iridescenceIOR: 1.3, iridescenceThicknessRange: [200, 700],
    envMapIntensity: 1.6, specularIntensity: 1, ior: 1.5,
  }));
  shine.userData.direct = { value: 2.2 }; shine.userData.face = { value: 0.03 };
  shine.onBeforeCompile = (sh) => {
    sh.uniforms.uDirect = shine.userData.direct; sh.uniforms.uFace = shine.userData.face;
    sh.fragmentShader = 'uniform float uDirect; uniform float uFace;\n' + sh.fragmentShader.replace('#include <opaque_fragment>', `#include <opaque_fragment>
      float frs = pow(1.0 - abs(dot(normalize(vNormal), normalize(vViewPosition))), 3.0);
      vec3 shineCol = (reflectedLight.directSpecular + clearcoatSpecularDirect) * uDirect
                    + (reflectedLight.indirectSpecular + clearcoatSpecularIndirect) * (uFace + frs * 1.8);
      gl_FragColor = vec4(shineCol, clamp(max(shineCol.r, max(shineCol.g, shineCol.b)), 0.0, 1.0));`);
  };
  const silver = new THREE.MeshPhysicalMaterial({ color: 0xf4f6fa, metalness: 1, roughness: 0.2, envMapIntensity: 1.3 });
  // printed paper and ink: unlit, so covers keep their real colours
  const art = new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false });
  const spine = new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false });
  const booklet = new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false });
  const liner = new THREE.MeshBasicMaterial({ color: 0xeeeeee, toneMapped: false });
  const tray = new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false });
  const sleeve = new THREE.MeshBasicMaterial({ color: 0x15171c, toneMapped: false });
  const label = new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 });
  const rim = new THREE.LineBasicMaterial({ color: 0x8a95b4, transparent: true, opacity: 0.35, depthWrite: false });
  const chroma = [chromaMaterial(0xff2a55, [0.9, -0.35]), chromaMaterial(0x2aff9a, [0, 0]), chromaMaterial(0x3a6bff, [-0.9, 0.35])];
  return {
    tint, tintThick, tintFrost, shine, silver, art, spine, booklet, liner, tray, sleeve, label, rim, chroma,
    rainbow: diffractionMaterial(1.5), rainbowSoft: diffractionMaterial(0.8), sweep: sweepMaterial(),
    glitter: glitterMaterial(), glints: glitterMaterial({ twinkle: 0, sharp: 420, boost: 2.6 }), glow: glowMaterial(),
  };
}
/** Light pages need colour in the sparkle (white on white disappears); dark pages get lighter rims. */
function themeMaterials(M, dark) {
  M.glitter.uniforms.uTintMix.value = dark ? 0.35 : 0.9;
  M.glints.uniforms.uTintMix.value = dark ? 0.15 : 0.7;
  M.sweep.uniforms.uRainbow.value = dark ? 0.55 : 0.95;
  M.rim.color.set(dark ? 0xaab3cc : 0x8a95b4); M.rim.opacity = dark ? 0.28 : 0.35;
  M.tint.color.set(dark ? 0xc8d2ee : 0xe6ecfa); M.tint.opacity = dark ? 0.025 : 0.03;
  M.tintThick.color.set(dark ? 0x8f9cc4 : 0xb9c6ea); M.tintThick.opacity = dark ? 0.16 : 0.2;
  for (const c of M.chroma) c.uniforms.uAmt.value = dark ? 0.75 : 0.55;
  M.shine.userData.face.value = dark ? 0.05 : 0.03;
  M.dark = dark;
}
function setRes(M, w, h) { for (const c of M.chroma) c.uniforms.uRes.value.set(w, h); }

// ------------------------------------------------------------------ canvas textures

function fitText(g, text, x, y, maxW) {
  let t = String(text || '');
  while (t.length > 1 && g.measureText(t).width > maxW) t = t.slice(0, -2) + '…';
  g.fillText(t, x, y);
}
function spineTexture(a) {
  const cv = document.createElement('canvas'); cv.width = 1250; cv.height = 64;
  const g = cv.getContext('2d');
  g.fillStyle = a.color; g.fillRect(0, 0, cv.width, cv.height);
  g.fillStyle = a.textColor; g.textBaseline = 'middle'; g.textAlign = 'center';
  g.font = '600 30px Inter, system-ui, sans-serif'; fitText(g, `${a.artist}   ·   ${a.title}`, cv.width / 2, 33, cv.width - 80);
  const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
function labelTexture(a) {
  const cv = document.createElement('canvas'); cv.width = cv.height = 512;
  const g = cv.getContext('2d');
  g.translate(256, 256); g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = 'rgba(20,20,30,.82)';
  g.font = '700 30px Inter, system-ui, sans-serif'; fitText(g, a.title, 0, -150, 300);
  g.font = '500 22px Inter, system-ui, sans-serif'; fitText(g, a.artist, 0, 150, 280);
  const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
/** Stand-in cover for albums without art: bold colour wedges plus the title. */
/** (v29) A missing cover: the plain record picture (grey disc on black), the same as in the page. */
export function placeholderCover(a, size = 512) {
  const cv = document.createElement('canvas'); cv.width = cv.height = size;
  const g = cv.getContext('2d'), c = size / 2, k = size / 740;
  g.fillStyle = '#000'; g.fillRect(0, 0, size, size);
  const disc = (r, col) => { g.fillStyle = col; g.beginPath(); g.arc(c, c, r * k, 0, Math.PI * 2); g.fill(); };
  disc(196.5, '#4b4b4b'); disc(71.5, '#000'); disc(7.5, '#4b4b4b');
  const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
function shadowTexture() {
  const cv = document.createElement('canvas'); cv.width = cv.height = 256;
  const g = cv.getContext('2d');
  const gr = g.createRadialGradient(128, 128, 10, 128, 128, 128);
  gr.addColorStop(0, 'rgba(10,10,25,.32)'); gr.addColorStop(0.55, 'rgba(10,10,25,.12)'); gr.addColorStop(1, 'rgba(10,10,25,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 256, 256);
  return new THREE.CanvasTexture(cv);
}
/** A vivid version of an album colour for the glow. */
function vivid(css) {
  const c = new THREE.Color(css || '#9fb4ff'), hsl = {};
  c.getHSL(hsl);
  return new THREE.Color().setHSL(hsl.h, Math.max(0.65, hsl.s), 0.62);
}

// ------------------------------------------------------------------ geometry helpers

function rbox(w, h, d, seg, r) {
  const g = new RoundedBoxGeometry(w, h, d, seg, r);
  g.userData.box = [w, h, d, r];
  return g;
}
const rimCache = new WeakMap();
function rimGeometry(geo) {
  if (!rimCache.has(geo)) {
    const [w, h, d, r] = geo.userData.box, k = r * 0.7;
    rimCache.set(geo, new THREE.EdgesGeometry(new THREE.BoxGeometry(w - k, h - k, d - k)));
  }
  return rimCache.get(geo);
}

/** A plastic part: faint tint + reflection layer + neutral rim + RGB-split rim. */
function plastic(parent, M, geo, thick, x = 0, y = 0, z = 0, hits, chroma = true) {
  const base = new THREE.Mesh(geo, thick === 'frost' ? M.tintFrost : thick ? M.tintThick : M.tint);
  base.position.set(x, y, z); base.renderOrder = 1; parent.add(base);
  const gloss = new THREE.Mesh(geo, M.shine); gloss.renderOrder = 2; base.add(gloss);
  if (geo.userData.box) {
    const rg = rimGeometry(geo);
    const l = new THREE.LineSegments(rg, M.rim); l.renderOrder = 3; base.add(l);
    if (chroma) for (const cm of M.chroma) { const c = new THREE.LineSegments(rg, cm); c.renderOrder = 4; base.add(c); }
  }
  hits?.push(base);
  return base;
}

function flakes(N, place, seed, sizeFn) {
  const pos = [], facet = [], phase = [], size = [], tint = [];
  let s = seed; const rnd = () => ((s = Math.imul(s ^ (s >>> 15), 2246822519) ^ Math.imul(s ^ (s >>> 13), 3266489917)) >>> 0) / 4294967296;
  for (let i = 0; i < N; i++) {
    const [x, y, z, f] = place(i, rnd);
    pos.push(x, y, z); facet.push(f.x, f.y, f.z); phase.push(rnd()); size.push(sizeFn(i, rnd));
    const c = new THREE.Color().setHSL(rnd(), 0.95, 0.68); tint.push(c.r, c.g, c.b);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aFacet', new THREE.Float32BufferAttribute(facet, 3));
  g.setAttribute('aPhase', new THREE.Float32BufferAttribute(phase, 1));
  g.setAttribute('aSize', new THREE.Float32BufferAttribute(size, 1));
  g.setAttribute('aTint', new THREE.Float32BufferAttribute(tint, 3));
  return g;
}

// ------------------------------------------------------------------ the full model

class CaseModel {
  constructor(mats, { fx = true, flat = false } = {}) {
    this.flat = flat;
    this.m = mats;
    this.root = new THREE.Group();
    this.hits = [];
    const M = mats, R = this.root, hits = this.hits;
    const add = (parent, geo, mat, x = 0, y = 0, z = 0, hit = true) => {
      const mesh = new THREE.Mesh(geo, mat); mesh.position.set(x, y, z); parent.add(mesh); if (hit) hits.push(mesh); return mesh;
    };

    if (fx) { // outer glow, behind everything
      this.glow = new THREE.Mesh(new THREE.PlaneGeometry(W * 1.42, H * 1.47), M.glow);
      this.glow.position.z = -8; this.glow.renderOrder = -1; R.add(this.glow);
    }
    if (flat) { this.buildFlat(M, R, hits, add, fx); this.textures = []; return; }

    // base: back plate (clear — you see the disc's silver underside from behind), walls, tray
    plastic(R, M, rbox(W, H, 1.4, 2, 0.6), false, 0, 0, -4.5, hits);
    plastic(R, M, rbox(W - 2, 1.8, 8.4, 2, 0.5), true, 0, H / 2 - 0.9, -0.9, hits);
    plastic(R, M, rbox(W - 2, 1.8, 8.4, 2, 0.5), true, 0, -H / 2 + 0.9, -0.9, hits);
    plastic(R, M, rbox(1.8, H - 3, 8.4, 2, 0.5), true, W / 2 - 0.9, 0, -0.9, hits);
    plastic(R, M, rbox(1.2, H - 3, 7.6, 2, 0.4), true, -W / 2 + 0.6, 0, -1.3, hits);
    plastic(R, M, rbox(W - 9, H - 4, 0.8, 2, 0.3), false, DISC_X, 0, -3.2, hits, false);
    plastic(R, M, new THREE.TorusGeometry(DISC_R + 1.6, 0.55, 10, 160), true, DISC_X, 0, -2.7);
    plastic(R, M, new THREE.TorusGeometry(16.2, 0.5, 10, 96), true, DISC_X, 0, -2.75);
    const tooth = new RoundedBoxGeometry(1.6, 4.2, 2.6, 1, 0.35);
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      plastic(R, M, tooth, 'frost', DISC_X + Math.cos(a) * 5.8, Math.sin(a) * 5.8, -1.7).rotation.z = a + Math.PI / 2;
    }
    for (const [sx, sy] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
      const n = plastic(R, M, new THREE.TorusGeometry(9, 0.45, 8, 48, Math.PI / 2), true, DISC_X + sx * (W / 2 - 16), sy * (H / 2 - 13), -2.75);
      n.rotation.z = Math.atan2(-sy, -sx) - Math.PI / 4;
    }
    // the tray card: a picture under the disc, only there when the album has one (see setBooklet)
    this.trayCard = add(R, new THREE.PlaneGeometry(W - 5, H - 5), M.tray, 0.4, 0, -3.72, false);
    this.trayCard.visible = false;
    // spine strips (the inlay's folded ends)
    this.spineL = add(R, new THREE.PlaneGeometry(H - 4, 6.6), M.spine, -W / 2 + 0.05, 0, -1.6, false);
    this.spineL.rotation.set(0, -Math.PI / 2, Math.PI / 2);
    this.spineR = add(R, new THREE.PlaneGeometry(H - 4, 6.6), M.spine, W / 2 - 0.05, 0, -1.6, false);
    this.spineR.rotation.set(0, Math.PI / 2, -Math.PI / 2);

    this.buildDisc(M, R, add);
    // lid on its hinge, with the cover booklet tucked inside
    this.lid = new THREE.Group(); this.lid.position.set(HINGE_X, 0, HINGE_Z); R.add(this.lid);
    const L = this.lid, lx = W / 2 - 2;
    plastic(L, M, rbox(W - 0.4, H, 1.4, 2, 0.6), false, lx - 0.2, 0, 0, hits);
    plastic(L, M, rbox(W - 12, 1.4, 3.4, 2, 0.4), true, lx + 4, H / 2 - 0.7, -1.9, hits);
    plastic(L, M, rbox(W - 12, 1.4, 3.4, 2, 0.4), true, lx + 4, -H / 2 + 0.7, -1.9, hits);
    plastic(L, M, rbox(1.4, H - 6, 3.4, 2, 0.4), true, W - 4.4, 0, -1.9, hits);
    for (const y of [H / 2 - 9, -H / 2 + 9]) plastic(L, M, new THREE.CylinderGeometry(2.3, 2.3, 13, 24), true, 0.2, y, -0.6, hits);
    for (const y of [H / 2 - 30, -H / 2 + 30]) plastic(L, M, rbox(1.4, 9, 1.6, 1, 0.3), 'frost', W - 6.5, y, -1.4, null, false);
    this.bookletFront = add(L, new THREE.PlaneGeometry(W - 10, H - 4), M.booklet, lx + 2.5, 0, -0.8, false);
    this.bookletBack = add(L, new THREE.PlaneGeometry(W - 10, H - 4), M.liner, lx + 2.5, 0, -0.85, false);
    this.bookletBack.rotation.y = Math.PI;

    if (fx) {
      this.sweep = new THREE.Mesh(new THREE.PlaneGeometry(W - 1, H - 1), M.sweep);
      this.sweep.position.set(lx - 0.2, 0, 0.75); this.sweep.renderOrder = 5; L.add(this.sweep);
      // fine glitter over the lid face and rims
      this.glitter = new THREE.Points(flakes(110, (i, rnd) => {
        let x, y;
        if (i < 46) {
          const side = i % 4, t = rnd();
          x = side < 2 ? 2 + t * (W - 6) : (side === 2 ? 1.5 + rnd() * 3 : W - 4 - rnd() * 3);
          y = side < 2 ? (side === 0 ? H / 2 - 1.5 - rnd() * 3 : -H / 2 + 1.5 + rnd() * 3) : -H / 2 + 3 + t * (H - 6);
        } else { x = 4 + rnd() * (W - 10); y = -H / 2 + 4 + rnd() * (H - 8); }
        return [x, y, 0.85, new THREE.Vector3((rnd() - 0.5) * 0.9, (rnd() - 0.5) * 0.9, 1).normalize()];
      }, 12345, (i, rnd) => (i < 46 ? 9 + rnd() * 10 : 6 + rnd() * 9)), M.glitter);
      this.glitter.renderOrder = 6; this.glitter.frustumCulled = false; L.add(this.glitter);
      // big glints on corners and edges that only fire when the case is tilted just right
      const spots = [[3, H / 2 - 3], [W - 5, H / 2 - 3], [W - 5, -H / 2 + 3], [3, -H / 2 + 3], [W / 2, H / 2 - 2], [W - 4, 10], [30, -H / 2 + 2]];
      this.glints = new THREE.Points(flakes(spots.length * 2, (i, rnd) => {
        const [x, y] = spots[i % spots.length];
        const a = (i / (spots.length * 2)) * Math.PI * 2;
        return [x, y, 0.9, new THREE.Vector3(Math.cos(a) * (0.18 + rnd() * 0.22), Math.sin(a) * (0.18 + rnd() * 0.22), 1).normalize()];
      }, 777, (i, rnd) => 34 + rnd() * 30), M.glints);
      this.glints.renderOrder = 7; this.glints.frustumCulled = false; L.add(this.glints);
    }
    this.textures = [];
  }

  /** The CD itself: printed label (or the cover art), silver, and the rainbow on both faces. */
  buildDisc(M, R, add, x = DISC_X, z = DISC_Z) {
    this.discPivot = new THREE.Group(); this.discPivot.position.set(x, 0, z); R.add(this.discPivot);
    this.disc = new THREE.Group(); this.discPivot.add(this.disc);
    const D = this.disc, top = 0.61, bot = -0.61;
    this.artMesh = add(D, new THREE.RingGeometry(LABEL_IN, LABEL_OUT, 160, 1), M.art, 0, 0, top);
    const artGloss = add(D, new THREE.RingGeometry(LABEL_IN, LABEL_OUT, 160, 1), M.shine, 0, 0, top + 0.01, false); artGloss.renderOrder = 2;
    this.rainbowTop = add(D, new THREE.RingGeometry(LABEL_IN, LABEL_OUT, 160, 1), M.rainbow, 0, 0, top + 0.01, false);
    this.labelMesh = add(D, new THREE.PlaneGeometry(2 * LABEL_OUT, 2 * LABEL_OUT), M.label, 0, 0, top + 0.02, false);
    const hubTop = add(D, new THREE.RingGeometry(HOLE_R, LABEL_IN, 96, 1), M.tint, 0, 0, top); hubTop.renderOrder = 1;
    add(D, new THREE.RingGeometry(HOLE_R + 2, LABEL_IN - 0.3, 96, 1), M.rainbowSoft, 0, 0, top + 0.01, false);
    add(D, new THREE.RingGeometry(LABEL_OUT, DISC_R, 160, 1), M.silver, 0, 0, top);
    add(D, new THREE.RingGeometry(LABEL_OUT, DISC_R, 160, 1), M.rainbowSoft, 0, 0, top + 0.01, false);
    add(D, new THREE.TorusGeometry(LABEL_IN - 0.6, 0.22, 8, 96), M.silver, 0, 0, top);
    // the playing side: mirror silver with the full rainbow
    const under = add(D, new THREE.RingGeometry(21, DISC_R - 0.4, 160, 1), M.silver, 0, 0, bot); under.rotation.x = Math.PI;
    const underBow = add(D, new THREE.RingGeometry(21, DISC_R - 0.4, 160, 1), M.rainbow, 0, 0, bot - 0.01, false); underBow.rotation.x = Math.PI;
    const underHub = add(D, new THREE.RingGeometry(HOLE_R, 21, 96, 1), M.tint, 0, 0, bot); underHub.rotation.x = Math.PI; underHub.renderOrder = 1;
    const underBowHub = add(D, new THREE.RingGeometry(HOLE_R + 2, 20.5, 96, 1), M.rainbowSoft, 0, 0, bot - 0.01, false); underBowHub.rotation.x = Math.PI;
    const edge = add(D, new THREE.CylinderGeometry(DISC_R, DISC_R, 1.2, 160, 1, true), M.silver); edge.rotation.x = Math.PI / 2;

  }
  /** Flat mode: just the album cover — a square print with a dark sleeve behind it and the CD tucked
      inside, which slides out to the side when you open it. */
  buildFlat(M, R, hits, add, fx) {
    this.buildDisc(M, R, add, 0, -1.6);
    this.lid = new THREE.Group(); R.add(this.lid);
    const L = this.lid;
    this.cover = add(L, new THREE.PlaneGeometry(SQ, SQ), M.booklet, 0, 0, 0.6);
    this.sleeve = add(L, new THREE.PlaneGeometry(SQ, SQ), M.sleeve, 0, 0, 0.55);
    this.sleeve.rotation.y = Math.PI;
    this.bookletFront = this.cover; this.bookletBack = this.sleeve;
    this.trayCard = new THREE.Object3D();
    if (fx) { this.sweep = new THREE.Mesh(new THREE.PlaneGeometry(SQ, SQ), M.sweep); this.sweep.position.z = 0.75; this.sweep.renderOrder = 5; L.add(this.sweep); }
  }
  /** Pictures for the inside of the case: the page inside the lid and the card under the disc. */
  setBooklet(b) {
    if (this.flat) return;
    const M = this.m;
    if (b?.inside) { M.liner.map = b.inside; M.liner.color.set(0xffffff); }
    else { M.liner.map = null; if (this.linerColor) M.liner.color.copy(this.linerColor); }
    M.liner.needsUpdate = true;
    this.trayCard.visible = !!b?.tray;
    M.tray.map = b?.tray || null; M.tray.needsUpdate = true;
  }

  setAlbum(a, artTex, booklet = null) {
    for (const t of this.textures) t.dispose();
    this.textures = [];
    const M = this.m;
    if (this.flat) M.sleeve.color.set(a.color || '#333').convertLinearToSRGB().lerp(new THREE.Color(0x0c0d10), 0.82).convertSRGBToLinear();
    else { const spine = spineTexture(a); this.textures.push(spine); M.spine.map = spine; M.spine.needsUpdate = true; }
    // the inside page of the booklet: a pale wash of the album colour (it's what you see through the back too)
    // (mixed in sRGB — a linear mix makes the dark-mode wash far too bright)
    M.liner.color.set(a.color || '#e9ecf3').convertLinearToSRGB().lerp(new THREE.Color(M.dark ? 0x1c1d22 : 0xffffff).convertLinearToSRGB(), M.dark ? 0.8 : 0.74).convertSRGBToLinear();
    this.linerColor = M.liner.color.clone();
    if (artTex) {
      M.art.map = artTex; M.art.color.set(0xffffff);
      this.rainbowTop.visible = false; this.labelMesh.visible = false;
      M.booklet.map = artTex;
    } else {
      M.art.map = null; M.art.color.set(0xdfe3ec);
      this.rainbowTop.visible = true; this.labelMesh.visible = true;
      const lt = labelTexture(a), pc = placeholderCover(a); this.textures.push(lt, pc);
      M.label.map = lt; M.label.needsUpdate = true;
      M.booklet.map = pc;
    }
    M.art.needsUpdate = true; M.booklet.needsUpdate = true;
    this.setBooklet(booklet);
    if (this.glow) M.glow.uniforms.uColor.value.copy(vivid(a.color));
  }
}

// ------------------------------------------------------------------ renderer setup

function setupRenderer(canvas, opts = {}) {
  const r = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, premultipliedAlpha: true, preserveDrawingBuffer: !!opts.preserve, powerPreference: 'high-performance' });
  r.setClearColor(0x000000, 0);
  r.debug.checkShaderErrors = false; // each check makes the CPU wait for the GPU's compiler
  r.outputColorSpace = THREE.SRGBColorSpace;
  r.toneMapping = THREE.NoToneMapping;
  const scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(r);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  pmrem.dispose();
  const key = new THREE.DirectionalLight(0xffffff, 2.2); key.position.copy(KEY_LIGHT); scene.add(key);
  const fill = new THREE.DirectionalLight(0xdfe8ff, 0.6); fill.position.set(320, -120, 300); scene.add(fill);
  const camera = new THREE.PerspectiveCamera(opts.fov || 26, 1, 10, 4000); camera.position.set(0, 0, 640);
  const shadow = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: shadowTexture(), transparent: true, depthWrite: false, toneMapped: false }));
  shadow.renderOrder = -2; scene.add(shadow);
  return { renderer: r, scene, camera, shadow };
}

const loader = new THREE.TextureLoader();
/** Covers are decoded off the main thread (createImageBitmap), so flipping through CDs never stutters
    while a new cover loads. Falls back to a plain image load where that isn't available. */
/** (v29) A cover for an album whose drive isn't plugged in: see-through, with a yellow edge. */
function offCover(t) {
  const img = t.image, W = 256, cv = document.createElement('canvas'); cv.width = cv.height = W;
  const g = cv.getContext('2d');
  try { g.globalAlpha = 0.28; g.drawImage(img, 0, 0, W, W); } catch { /* no picture: just the edge */ }
  g.globalAlpha = 1; g.strokeStyle = '#f5c400'; g.lineWidth = 6; g.strokeRect(3, 3, W - 6, W - 6);
  t.dispose?.();
  // drawn the way the picture came, so it keeps that texture's orientation (a pre-flipped bitmap or not)
  const flipY = t.flipY !== false;
  const out = new THREE.CanvasTexture(cv); out.colorSpace = THREE.SRGBColorSpace; out.flipY = flipY;
  return out;
}
export async function loadArt(url, anisotropy = 8) {
  if (!url) return null;
  if (typeof createImageBitmap === 'function') {
    try {
      const r = await fetch(url);
      if (!r.ok) return null;
      const bmp = await createImageBitmap(await r.blob(), { imageOrientation: 'flipY', premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
      const t = new THREE.Texture(bmp);
      t.flipY = false; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = anisotropy; t.generateMipmaps = true;
      t.minFilter = THREE.LinearMipmapLinearFilter; t.needsUpdate = true;
      return t;
    } catch { /* fall through */ }
  }
  return new Promise((res) => loader.load(url, (t) => { t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = anisotropy; res(t); }, undefined, () => res(null)));
}

class Spring {
  constructor(v, k = 120, c = 18) { this.v = v; this.t = v; this.vel = 0; this.k = k; this.c = c; }
  step(dt) { const f = -this.k * (this.v - this.t) - this.c * this.vel; this.vel += f * dt; this.v += this.vel * dt; }
  snap(v) { this.v = this.t = v; this.vel = 0; }
  get settled() { return Math.abs(this.v - this.t) < 1e-3 && Math.abs(this.vel) < 1e-3; }
}
/** Watches how fast frames really arrive while a scene animates. If a weak GPU can't hold ~45 fps for a
    couple of seconds, the canvas drops a notch of resolution (never below 1 pixel per CSS pixel). */
class Quality {
  constructor(renderer, onChange) { this.r = renderer; this.onChange = onChange; this.pr = renderer.getPixelRatio(); this.ema = 16.7; this.n = 0; this.last = 0; }
  tick(now) {
    const dt = now - this.last; this.last = now;
    if (dt <= 0 || dt > 200) { this.n = 0; return; } // a pause, not a slow frame
    this.ema += (dt - this.ema) * 0.08;
    if (this.ema > 22 && this.pr > 1) {
      if (++this.n > 120) { this.pr = Math.max(1, +(this.pr - 0.25).toFixed(2)); this.n = 0; this.ema = 16.7; this.r.setPixelRatio(this.pr); this.onChange(); }
    } else this.n = 0;
  }
  skip() { this.last = 0; }
}
const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

// ------------------------------------------------------------------ grid renders

export class CaseThumbs {
  constructor(w = 400, h = 364) {
    this.canvas = document.createElement('canvas'); this.canvas.width = w; this.canvas.height = h;
    Object.assign(this, setupRenderer(this.canvas, { preserve: true }));
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h; this.camera.updateProjectionMatrix();
    this.mats = makeMaterials(); themeMaterials(this.mats, false); setRes(this.mats, w, h);
    this.model = new CaseModel(this.mats, { fx: false });
    this.scene.add(this.model.root);
    const s = 1.62;
    this.model.root.scale.setScalar(s);
    this.model.root.rotation.set(0.06, -0.3, 0.012);
    this.shadow.scale.set(W * s * 1.25, H * s * 1.15, 1);
    this.shadow.position.set(12, -16, -90);
  }
  /** Render one case and return a WebP blob (transparent background). */
  async render(a, artUrl) {
    const art = await loadArt(artUrl, 4);
    this.model.setAlbum(a, art);
    this.renderer.render(this.scene, this.camera);
    const blob = this.canvas.convertToBlob // OffscreenCanvas, when rendering in the worker
      ? await this.canvas.convertToBlob({ type: 'image/webp', quality: 0.9 })
      : await new Promise((res) => this.canvas.toBlob(res, 'image/webp', 0.9));
    art?.dispose();
    return blob;
  }
}

// ------------------------------------------------------------------ the live stage

const REST_RY = -0.3, REST_RX = 0.08, OPEN_RY = -0.1;
const tmpV = new THREE.Vector3(), tmpN = new THREE.Vector3(), tmpQ = new THREE.Quaternion();

export class CaseStage {
  constructor(canvas, { onMiss, flat = false } = {}) {
    this.flat = flat;
    this.canvas = canvas; this.onMiss = onMiss;
    Object.assign(this, setupRenderer(canvas));
    this.renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 1.5));
    this.quality = new Quality(this.renderer, () => this.resize());
    this.lastDraw = 0; this.paused = false; this.lastHit = 0;
    this.model = new CaseModel(makeMaterials(), { flat });
    this.dims = flat ? [SQ, SQ] : [W, H];
    this.scene.add(this.model.root);
    this.sp = {
      x: new Spring(0, 230, 24), y: new Spring(0, 230, 24), s: new Spring(1, 250, 24),
      ry: new Spring(REST_RY, 95, 11.5), rx: new Spring(REST_RX, 120, 13), rz: new Spring(0, 100, 11),
      tx: new Spring(0, 90, 13), ty: new Spring(0, 90, 13),
      lid: new Spring(0, 140, 14), open: new Spring(0, 130, 17), lift: new Spring(0, 160, 14),
      spin: new Spring(0, 4, 3.6),
    };
    this.closed = { x: 0, y: 0, s: 1 }; this.openShift = { dx: 0, k: 1 };
    this.discAngle = 0; this.running = false; this.visible = false;
    this.time = 0; this.burst = 0; this.sweepT = -1; this.nextSweep = 2.5;
    this.ray = new THREE.Raycaster(); this.ptr = new THREE.Vector2();
    this.bindPointer();
    this.resize();
    addEventListener('resize', () => this.resize());
  }

  resize() {
    const r = this.canvas.getBoundingClientRect();
    this.cv = { left: r.left, top: r.top, w: r.width || innerWidth, h: r.height || innerHeight };
    const w = this.cv.w, h = this.cv.h;
    this.renderer.setSize(w, h, false);
    const b = this.renderer.getDrawingBufferSize(new THREE.Vector2()); setRes(this.model.m, b.x, b.y);
    this.camera.aspect = w / h; this.camera.updateProjectionMatrix();
    this.pxPerMm = h / (2 * this.camera.position.z * Math.tan((this.camera.fov * Math.PI) / 360));
    if (this.areaEl) this.place(this.areaEl.getBoundingClientRect(), true);
  }
  screenToWorld(px, py) { const v = this.cv; return { x: (px - v.left - v.w / 2) / this.pxPerMm, y: -(py - v.top - v.h / 2) / this.pxPerMm }; }
  /** Fit the case into a screen rectangle, closed and open. */
  place(rect, soft) {
    this.areaRect = rect;
    const c = this.screenToWorld(rect.left + rect.width / 2, rect.top + rect.height / 2);
    const [bw, bh] = this.dims;
    const s = Math.min((rect.width * 0.62) / (bw * this.pxPerMm), (rect.height * 0.64) / (bh * this.pxPerMm), 1.9);
    // open: the lid lies out to the left (or, flat, the disc slides out to the right), so the pair is
    // wider — shrink to fit and shift the other way
    const openW = this.flat ? SQ * 1.5 : W * (1 + Math.abs(Math.cos(LID_OPEN)));
    const so = Math.min(s, (rect.width * 0.86) / (openW * this.pxPerMm));
    this.closed = { x: c.x, y: c.y, s };
    this.openShift = { dx: (this.flat ? -1 : 1) * (openW - bw) / 2 * so, k: so / s };
    if (soft) { this.sp.x.t = c.x; this.sp.y.t = c.y; this.sp.s.t = s; }
  }
  rectPose(rect) {
    const c = this.screenToWorld(rect.left + rect.width / 2, rect.top + rect.height / 2);
    return { x: c.x, y: c.y, s: this.flat ? rect.width / (SQ * this.pxPerMm) : (rect.width * 0.708) / (W * this.pxPerMm) };
  }

  async setAlbum(a, artUrl) {
    this.album = a; this.loading = true;
    const art = await loadArt(artUrl);
    if (this.album !== a) { art?.dispose(); return; }
    this.loading = false;
    this.artTex?.dispose(); this.artTex = art;
    this.model.setAlbum(a, art, this.bookletOf(a));
  }
  /** Get the GPU ready before the first CD is opened: dress the case and compile all its shaders in
      the background (parallel compile), so the first open doesn't stall on the shader compiler. */
  async warm(a, artUrl) {
    if (this.album || this.warmed) return;
    this.warmed = true;
    await this.setAlbum(a, artUrl);
    try { await this.renderer.compileAsync(this.scene, this.camera); } catch { /* compiles on first draw instead */ }
  }
  bookletOf(a) { return (a && this.booklets?.get(a.id)?.tex) || null; }
  /** Load an album's booklet pictures ({inside, tray} URLs, either may be null) and dress the case. */
  async setBooklet(id, urls) {
    this.booklets ||= new Map();
    const key = JSON.stringify(urls || {}), have = this.booklets.get(id);
    if (have && have.key === key) return;
    const [inside, tray] = await Promise.all([loadArt(urls?.inside), loadArt(urls?.tray)]);
    const old = this.booklets.get(id);
    this.booklets.set(id, { key, tex: inside || tray ? { inside, tray } : null });
    if (this.album?.id === id && !this.loading) this.model.setBooklet(this.bookletOf(this.album));
    if (old?.tex) setTimeout(() => { old.tex.inside?.dispose(); old.tex.tray?.dispose(); }, 100);
    // keep only a handful of albums' pictures on the GPU
    if (this.booklets.size > 6) for (const k of this.booklets.keys()) { if (k !== this.album?.id) { const o = this.booklets.get(k); o.tex?.inside?.dispose(); o.tex?.tray?.dispose(); this.booklets.delete(k); break; } }
  }
  recolor(a) {
    if (!this.album || this.album.title !== a.title) return;
    this.album.color = a.color; this.album.textColor = a.textColor;
    if (!this.loading && !this.pendingSwap) this.model.setAlbum(this.album, this.artTex, this.bookletOf(this.album));
  }
  /** Spin the case around and swap albums while its back faces you. */
  swap(a, artUrl, dir = 1) {
    const art = loadArt(artUrl);
    this.sp.lid.t = 0; this.sp.open.t = 0;
    const base = Math.round((this.sp.ry.v - REST_RY) / (2 * Math.PI)) * 2 * Math.PI + REST_RY;
    this.sp.ry.t = base + dir * 2 * Math.PI; this.sp.ry.vel += dir * 6;
    this.sp.rz.vel += -dir * 1.2;
    this.pendingSwap = { a, art, at: base + dir * Math.PI, dir };
    this.start();
  }
  setSpinning(on) { this.sp.spin.t = on ? 1.35 : 0; this.start(); }
  setTheme(dark) { themeMaterials(this.model.m, dark); if (this.album && !this.loading) this.model.setAlbum(this.album, this.artTex, this.bookletOf(this.album)); }
  toggleLid() {
    const opening = this.sp.lid.t === 0;
    this.sp.lid.t = opening ? LID_OPEN : 0;
    this.sp.open.t = opening ? 1 : 0;
    if (opening) this.burst = Math.max(this.burst, 0.8);
    this.sp.rz.vel += opening ? 0.5 : -0.3;
    this.triggerSweep();
    this.start();
  }
  get lidOpen() { return this.sp.lid.t !== 0; }
  triggerSweep() { this.sweepT = 0; }

  show(fromRect, areaEl) {
    this.visible = true; this.areaEl = areaEl;
    this.resize();
    this.place(areaEl.getBoundingClientRect());
    const sp = this.sp, t = this.closed;
    if (fromRect) { const p = this.rectPose(fromRect); sp.x.snap(p.x); sp.y.snap(p.y); sp.s.snap(p.s); sp.ry.snap(this.flat ? 0 : -0.3); sp.rx.snap(this.flat ? 0 : 0.06); }
    else { sp.x.snap(t.x); sp.y.snap(t.y - 140); sp.s.snap(t.s * 0.6); sp.ry.snap(REST_RY - 1.6); sp.rx.snap(0.5); }
    for (const k of ['lid', 'open', 'lift', 'rz', 'tx', 'ty']) sp[k].snap(0);
    sp.x.t = t.x; sp.y.t = t.y; sp.s.t = t.s; sp.ry.t = REST_RY; sp.rx.t = REST_RX;
    sp.ry.vel -= 4.5; sp.rz.vel += 0.8; sp.s.vel += t.s * 1.5; // a little twirl and pop on the way in
    this.burst = 1; this.sweepT = -0.35;
    this.start();
  }
  hide(toRect) {
    const sp = this.sp;
    sp.lid.t = 0; sp.open.t = 0; sp.tx.t = 0; sp.ty.t = 0; sp.rz.t = 0;
    if (toRect) {
      const p = this.rectPose(toRect);
      const r0 = this.flat ? 0 : 0.3; // a flat tile lies square to the screen; a case render is turned a little
      sp.x.t = p.x; sp.y.t = p.y; sp.s.t = p.s; sp.rx.t = this.flat ? 0 : 0.06;
      sp.ry.t = Math.round((sp.ry.v + r0) / (2 * Math.PI)) * 2 * Math.PI - r0;
      sp.x.c = sp.y.c = 31; sp.s.c = 32; // land without bouncing
    } else { sp.y.t = sp.y.v - 180; sp.s.t = sp.s.v * 0.6; sp.rx.t = 0.6; }
    this.start();
    return new Promise((res) => {
      const t0 = performance.now();
      const check = () => {
        const near = Math.abs(sp.x.v - sp.x.t) < 1.5 && Math.abs(sp.y.v - sp.y.t) < 1.5 && Math.abs(sp.s.v - sp.s.t) < 0.02 && Math.abs(sp.ry.v - sp.ry.t) < 0.05 && sp.lid.v > -0.05;
        if ((toRect && near) || performance.now() - t0 > (toRect ? 750 : 320)) {
          this.visible = false; sp.x.c = sp.y.c = 24; sp.s.c = 24; res();
        } else requestAnimationFrame(check);
      };
      requestAnimationFrame(check);
    });
  }

  start() {
    if (this.running || !this.visible || this.paused) return;
    this.running = true; this.last = performance.now(); this.quality.skip();
    const loop = (now) => {
      if (!this.visible) { this.running = false; this.renderer.clear(); return; }
      if (this.paused) { this.running = false; return; }
      // something moving: every frame. Just the gentle float and sparkle: 30 frames a second is plenty.
      const busy = this.busy();
      if (busy || now - this.lastDraw >= 32) {
        this.frame(now); this.lastDraw = now;
        if (busy) this.quality.tick(now); else this.quality.skip();
      }
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }
  busy() {
    const sp = this.sp;
    if (this.dragging || this.pendingSwap || this.loading || this.burst > 0 || sp.spin.v > 0.02 || sp.spin.t > 0) return true;
    if (this.sweepT >= 0 && this.sweepT < 1.1) return true;
    for (const k in sp) if (!sp[k].settled) return true;
    return false;
  }
  /** Hidden behind something (full-screen lyrics): stop drawing altogether until it's uncovered. */
  setPaused(on) { this.paused = on; if (!on) this.start(); }
  frame(now, draw = true) {
    const dt = clamp((now - this.last) / 1000, 0, 0.033); this.last = Math.max(now, this.last);
    const sp = this.sp, calm = reducedMotion() ? 0 : 1;
    this.time += dt;
    // the disc only rises once the lid has swung clear of it
    sp.lift.t = sp.lid.t !== 0 && sp.lid.v < -1.1 ? 6 : 0;
    for (const k in sp) { if ((k === 'ry' || k === 'rx') && this.dragging) continue; sp[k].step(dt / 2); sp[k].step(dt / 2); }
    // the lid stops at the case — it can't swing through it, or past flat
    if (sp.lid.v > 0) { sp.lid.v = 0; sp.lid.vel = Math.min(0, -sp.lid.vel * 0.22); }
    if (sp.lid.v < -Math.PI * 0.985) { sp.lid.v = -Math.PI * 0.985; sp.lid.vel = Math.max(0, -sp.lid.vel * 0.22); }
    if (sp.lift.v < 0) { sp.lift.v = 0; sp.lift.vel = 0; }
    if (this.pendingSwap) {
      const p = this.pendingSwap;
      if ((p.dir > 0 && sp.ry.v >= p.at) || (p.dir < 0 && sp.ry.v <= p.at)) {
        this.pendingSwap = null; this.album = p.a; this.loading = true; this.burst = 0.7; this.sweepT = 0;
        p.art.then((art) => { if (this.album !== p.a) { art?.dispose(); return; } this.loading = false; this.artTex?.dispose(); this.artTex = art; this.model.setAlbum(p.a, art, this.bookletOf(p.a)); });
      }
    }
    const t = this.time, R = this.model.root, o = sp.open.v;
    const scale = sp.s.v * (1 + (this.openShift.k - 1) * o);
    // a flat cover stays flat: it faces you squarely, with no float, sway or tilt (the 3D jewel case
    // keeps all of that)
    const flat = this.flat;
    R.position.set(sp.x.v + this.openShift.dx * o, sp.y.v + (flat ? 0 : Math.sin(t * 1.1) * 2.4 * calm), 0);
    R.scale.setScalar(scale);
    const ry = flat ? 0 : sp.ry.v + (OPEN_RY - REST_RY) * o + sp.ty.v + Math.sin(t * 0.55) * 0.035 * calm;
    if (flat) R.rotation.set(0, 0, 0);
    else R.rotation.set(sp.rx.v + sp.tx.v + Math.sin(t * 0.8) * 0.014 * calm, ry, sp.rz.v + Math.sin(t * 0.7) * 0.012 * calm);
    this.model.lid.rotation.y = this.flat ? 0 : sp.lid.v;
    this.discAngle -= dt * sp.spin.v;
    this.model.disc.rotation.z = this.discAngle;
    if (this.flat) { this.model.discPivot.position.set(o * SQ * 0.5, 0, -1.6 - o * 0.6); } // slides out of the sleeve
    else this.model.discPivot.position.z = DISC_Z + sp.lift.v;

    // how squarely the lid faces the light — drives the glow and the sweep
    R.updateMatrixWorld();
    this.model.lid.getWorldQuaternion(tmpQ);
    tmpN.set(0, 0, 1).applyQuaternion(tmpQ);
    R.getWorldPosition(tmpV);
    const Lv = KEY_LIGHT.clone().sub(tmpV).normalize(), Vv = this.camera.position.clone().sub(tmpV).normalize();
    const facing = Math.pow(Math.max(0, tmpN.dot(Lv.add(Vv).normalize())), 14);
    const M = this.model.m;
    M.glow.uniforms.uI.value = (M.dark ? 0.32 : 0.2) + facing * (M.dark ? 0.9 : 0.6) + this.burst * 0.25;

    // shine sweep: follows the turn of the case, plus a periodic pass of light
    if (this.sweepT < 0) this.sweepT += dt;
    else if (this.sweepT < 1.1) this.sweepT += dt;
    else if ((this.nextSweep -= dt) <= 0) { this.sweepT = 0; this.nextSweep = 5 + Math.random() * 4; }
    const sweepAuto = this.sweepT >= 0 && this.sweepT < 1.1 ? -0.4 + easeInOut(this.sweepT / 1.1) * 2.4 : 9;
    const turnPos = 0.8 + (ry - REST_RY) * 1.6 + (sp.rx.v - REST_RX) * 1.2;
    const su = M.sweep.uniforms, dAuto = Math.abs(sweepAuto - 0.7) < 1.4 ? sweepAuto : null;
    su.uPos.value = dAuto ?? turnPos;
    const turning = Math.min(1, Math.abs(sp.ry.vel) * 0.25 + Math.abs(sp.tx.vel + sp.ty.vel) * 0.3);
    su.uIntensity.value = dAuto != null ? 0.8 : 0.2 + turning * 0.6 + facing * 0.4;

    this.burst = Math.max(0, this.burst - dt * 0.9);
    for (const g of [M.glitter, M.glints]) {
      const u = g.uniforms; u.uTime.value = t; u.uBurst.value = this.burst * calm; u.uPR.value = this.renderer.getPixelRatio(); u.uScale.value = scale;
    }

    const turn = Math.abs(Math.cos(R.rotation.y));
    this.shadow.scale.set(this.dims[0] * scale * (0.35 + 0.9 * turn) * (1 + o * (this.flat ? 0.45 : 0.8)) * 1.22, this.dims[1] * scale * 1.12, 1);
    this.shadow.position.set(R.position.x - this.openShift.dx * o * 0.5 + 12 * scale, sp.y.v - 16 * scale, -90);
    if (draw) this.renderer.render(this.scene, this.camera);
  }

  hitTest(e) {
    const r = this.canvas.getBoundingClientRect();
    this.ptr.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    this.ray.setFromCamera(this.ptr, this.camera);
    return this.ray.intersectObjects(this.model.hits, false).length > 0;
  }
  bindPointer() {
    const c = this.canvas, sp = this.sp;
    let sx, sy, st, ry0, rx0, lastX, lastT, vel, moved, onCase;
    c.addEventListener('pointermove', (e) => {
      if (!this.visible) return;
      if (!this.dragging) {
        // the cursor check ray-casts every part of the case: a few times a second is enough
        const now = performance.now();
        if (now - this.lastHit > 70) { this.lastHit = now; c.style.cursor = this.hitTest(e) ? (this.flat ? 'pointer' : 'grab') : 'default'; }
        if (this.flat) return; // no tilt toward the pointer for flat covers
        const v = this.cv, cx = sp.x.v * this.pxPerMm + v.left + v.w / 2, cy = -sp.y.v * this.pxPerMm + v.top + v.h / 2;
        sp.ty.t = clamp((e.clientX - cx) / (v.w * 0.5), -1, 1) * 0.18;
        sp.tx.t = clamp((e.clientY - cy) / (v.h * 0.5), -1, 1) * 0.14;
        return;
      }
      const dx = e.clientX - sx, dy = e.clientY - sy;
      if (Math.hypot(dx, dy) > 5) moved = true;
      if (this.flat) return; // a flat cover can't be turned; a click still slides the disc out
      const now = performance.now(), ddt = Math.max(1, now - lastT);
      const v = ((e.clientX - lastX) * 0.009) / ddt * 1000;
      vel = vel * 0.55 + v * 0.45; lastX = e.clientX; lastT = now;
      sp.ry.v = ry0 + dx * 0.009; sp.ry.vel = 0;
      sp.rx.v = clamp(rx0 + dy * 0.006, -0.7, 0.7); sp.rx.vel = 0;
      sp.rz.t = clamp(-vel * 0.02, -0.18, 0.18);
    });
    c.addEventListener('pointerleave', () => { if (!this.dragging) { sp.tx.t = 0; sp.ty.t = 0; } });
    c.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      onCase = this.hitTest(e); moved = false; sx = lastX = e.clientX; sy = e.clientY; st = lastT = performance.now();
      if (!onCase) return;
      c.setPointerCapture(e.pointerId);
      ry0 = sp.ry.v; rx0 = sp.rx.v; vel = 0; this.dragging = true; c.style.cursor = 'grabbing';
      sp.tx.t = 0; sp.ty.t = 0; this.start();
    });
    const end = (e) => {
      if (!this.dragging) {
        if (e.type === 'pointerup' && !onCase && Math.hypot(e.clientX - sx, e.clientY - sy) < 6) this.onMiss?.();
        return;
      }
      this.dragging = false; c.style.cursor = this.flat ? 'pointer' : 'grab'; sp.rz.t = 0;
      if (!moved && performance.now() - st < 450) { this.toggleLid(); return; }
      if (this.flat) return;
      sp.ry.vel = vel;
      const proj = sp.ry.v + vel * 0.3;
      sp.ry.t = REST_RY + Math.round((proj - REST_RY) / Math.PI) * Math.PI;
      sp.rx.t = REST_RX;
      if (Math.abs(vel) > 3) this.burst = Math.max(this.burst, 0.5);
    };
    c.addEventListener('pointerup', end); c.addEventListener('pointercancel', end);
  }
  turn(dir) { if (this.flat) return; this.sp.ry.t += dir * Math.PI; this.sp.ry.vel += dir * 2; this.start(); }
}

// ------------------------------------------------------------------ crate (rows of 3D cases)

class LiteCase {
  constructor(M, flat = false) {
    this.group = new THREE.Group();
    const G = this.group;
    if (flat) { // a flat cover with a dark back, nothing else
      this.front = new THREE.Mesh(new THREE.PlaneGeometry(SQ, SQ), new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false, transparent: true }));
      this.front.position.z = 0.5; G.add(this.front);
      this.backCard = new THREE.Mesh(new THREE.PlaneGeometry(SQ, SQ), new THREE.MeshBasicMaterial({ color: 0x15171c, toneMapped: false }));
      this.backCard.rotation.y = Math.PI; G.add(this.backCard);
      this.flat = true;
      return;
    }
    this.front = new THREE.Mesh(new THREE.PlaneGeometry(W - 12, H - 3), new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false, transparent: true }));
    this.front.position.set(4, 0, 4.4); G.add(this.front);
    this.backCard = new THREE.Mesh(new THREE.PlaneGeometry(W - 3, H - 3), new THREE.MeshBasicMaterial({ color: 0xe9ecf3, toneMapped: false }));
    this.backCard.position.z = -4.6; this.backCard.rotation.y = Math.PI; G.add(this.backCard);
    this.spineCard = new THREE.Mesh(new THREE.PlaneGeometry(6.6, H - 4), this.backCard.material);
    this.spineCard.position.set(-W / 2 + 0.2, 0, 0); this.spineCard.rotation.y = -Math.PI / 2; G.add(this.spineCard);
    // crate cases are small on screen: no RGB-split edges (3 extra draws per part, invisible at this size)
    plastic(G, M, M.geo.body, true, 0, 0, 0, null, false);
    plastic(G, M, M.geo.lid, false, 0, 0, 5, null, false);
    for (const y of [H / 2 - 9, -H / 2 + 9]) plastic(G, M, M.geo.knuckle, true, -W / 2 + 2, y, 3.6, null, false);
    // gloss and rim lines live on layer 1, which the mirror pass skips (a reflection doesn't need them)
    G.traverse((o) => { if (o.isLineSegments || o.material === M.shine) o.layers.set(1); });
  }
  setArt(tex, color) {
    this.front.material.map = tex; this.front.material.color.set(tex ? 0xffffff : 0x8a8d96); this.front.material.needsUpdate = true;
    this.backCard.material.color.set(this.flat ? 0x15171c : color || '#e9ecf3');
  }
}

const ROW_GAP = 182; // mm between crate rows
const FLOOR_Y = 18 - H / 2 - 1.5; // the crate floor the front row stands on

export class CrateScene {
  constructor(canvas, { onOpen, onChange, wheelStep, onLayout, flat = false } = {}) {
    this.canvas = canvas; this.onOpen = onOpen; this.onChange = onChange; this.wheelStep = wheelStep; this.onLayout = onLayout;
    this.flat = flat; this.dims = flat ? [SQ, SQ] : [W, H];
    Object.assign(this, setupRenderer(canvas, { fov: 30 }));
    this.renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 1.5));
    this.quality = new Quality(this.renderer, () => this.resize());
    this.scene.remove(this.shadow);
    this.camera.position.set(0, 10, 560);
    this.camera.layers.enable(1);
    this.M = { ...makeMaterials(), geo: { body: rbox(W, H, 8.6, 2, 0.6), lid: rbox(W - 0.4, H, 1.4, 2, 0.5), knuckle: new THREE.CylinderGeometry(2.2, 2.2, 13, 20) } };
    this.pool = []; this.rows = []; this.cols = []; this.tex = new Map(); this.loadingTex = new Set();
    this.row = new Spring(0, 190, 24);
    this.tilt = { x: new Spring(0, 90, 13), y: new Spring(0, 90, 13) };
    // (v29) zoom: 1 is the usual close view; less pulls the camera back to show more albums across
    // and more of the rows before this one
    this.zoom = new Spring(1, 140, 24);
    this.sens = 1; this.hiddenId = null; this.running = false; this.alive = true;
    this.focusX = 0.5; // where the front case sits across the canvas (0 = left edge, 0.5 = middle)
    this.renderer.autoClear = false;
    this.world = new THREE.Group(); this.scene.add(this.world);
    // the floor: a sheet of page colour laid over the mirror image so reflections read as a glossy floor
    this.floorScene = new THREE.Scene();
    this.floor = new THREE.Mesh(new THREE.PlaneGeometry(6000, 3000), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.6, depthTest: false, depthWrite: false, toneMapped: false }));
    this.floor.rotation.x = -Math.PI / 2; this.floor.position.set(0, FLOOR_Y, -900); this.floorScene.add(this.floor);
    this.mirrorClip = [new THREE.Plane(new THREE.Vector3(0, -1, 0), FLOOR_Y)];
    this.ray = new THREE.Raycaster(); this.ptr = new THREE.Vector2();
    this.bind();
    this.ro = new ResizeObserver(() => this.resize()); this.ro.observe(canvas);
    this.ready = false;
    this.resize();
    this.warm();
  }
  /** Compile the crate's shaders (with and without the mirror's clipping) without blocking, then start.
      (The floor's single tiny shader compiles on first draw.) */
  async warm() {
    const c = new LiteCase(this.M, this.flat); c.key = null; c.group.visible = false;
    const tex = placeholderCover({ title: '', artist: '', id: 'x' }, 64);
    c.setArt(tex, '#888'); this.pool.push(c); this.world.add(c.group);
    try {
      c.group.visible = true;
      await this.renderer.compileAsync(this.scene, this.camera);
      this.renderer.clippingPlanes = this.mirrorClip;
      await this.renderer.compileAsync(this.scene, this.camera); // the mirror pass's clipped variants
    } catch { /* falls back to compiling on first draw */ }
    this.renderer.clippingPlanes = [];
    c.group.visible = false; c.setArt(null, '#888'); c.boundTex = undefined; tex.dispose();
    this.ready = true;
    if (this.wantKick) { this.wantKick = false; this.kick(); }
  }
  resize() {
    const r = this.canvas.getBoundingClientRect();
    if (!r.width || !r.height) return;
    this.renderer.setSize(r.width, r.height, false);
    const b = this.renderer.getDrawingBufferSize(new THREE.Vector2()); setRes(this.M, b.x, b.y);
    this.camera.aspect = r.width / r.height;
    // slide the view so the front case sits left of centre, leaving the run of cases room on the right
    this.camera.setViewOffset(r.width, r.height, r.width * (0.5 - this.focusX), 0, r.width, r.height);
    this.camera.updateProjectionMatrix();
    this.canvas.parentElement?.style.setProperty('--fx', String(this.focusX));
    this.onLayout?.();
    // (v29) resizing the canvas clears it: draw again right away, so a window being resized never
    // shows an empty frame
    if (this.ready && this.alive) { try { this.frame(performance.now()); } catch { /* next frame draws */ } }
    this.kick();
  }
  /** (v29) How close the camera sits (1 = usual; smaller shows more rows and columns); glides there. */
  setZoom(z, snap) { if (snap) { this.zoom.snap(z); this.applyZoom(); this.onLayout?.(); } else this.zoom.t = z; this.kick(); }
  /** Put the camera where the zoom says (further back and a little up when zoomed out). */
  applyZoom() {
    const zv = Math.max(0.3, this.zoom.v);
    this.camera.position.z = 560 / zv; this.camera.position.y = 10 + (1 / zv - 1) * 120; this.camera.updateMatrixWorld();
    return zv;
  }
  /** rows: [{ label, items: [{ id, title, artist, art, color }] }] */
  setRows(rows, r = 0, c = 0) {
    this.rows = rows;
    r = clamp(r, 0, rows.length - 1);
    this.cols = rows.map((row, i) => new Spring(i === r ? clamp(c, 0, row.items.length - 1) : 0, 300, 33));
    this.row.snap(r);
    for (const p of this.pool) p.key = null;
    this.kick(); this.notify();
  }
  get rowIndex() { return Math.round(this.row.t); }
  get index() { return Math.round(this.cols[this.rowIndex]?.t ?? 0); }
  notify() { const r = this.rowIndex, i = this.index; if (r !== this.lastR || i !== this.lastI) { this.lastR = r; this.lastI = i; this.onChange?.(r, i); } }
  go(i, kick = 0) {
    const r = this.rowIndex, s = this.cols[r]; if (!s) return;
    s.t = clamp(Math.round(i), 0, this.rows[r].items.length - 1); if (kick) s.vel += kick;
    this.kick(); this.notify();
  }
  goRow(r, kick = 0) {
    this.row.t = clamp(Math.round(r), 0, this.rows.length - 1); if (kick) this.row.vel += kick;
    this.kick(); this.notify();
  }
  setHidden(id) { this.hiddenId = id; this.kick(); }
  setTheme(dark) { themeMaterials(this.M, dark); this.floor.material.opacity = dark ? 0.52 : 0.5; if (!this.floorSet) this.floor.material.color.set(dark ? 0x070708 : 0xffffff); this.kick(); }
  /** The floor sheen takes the page colour, so it melts into the background. */
  /** The floor follows the album colours, gliding over the same 0.9 s as the rest of the app. */
  setFloor(css) {
    const to = new THREE.Color(css), from = this.floor.material.color.clone();
    if (!this.floorSet) { this.floorSet = true; this.floor.material.color.copy(to); this.kick(); return; }
    cancelAnimationFrame(this.floorRaf);
    const t0 = performance.now();
    const step = (now) => {
      const p = Math.min(1, (now - t0) / 900), e = p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2;
      this.floor.material.color.copy(from).lerp(to, e); this.kick();
      if (p < 1) this.floorRaf = requestAnimationFrame(step);
    };
    this.floorRaf = requestAnimationFrame(step);
  }
  dispose() { this.alive = false; this.ro.disconnect(); for (const t of this.tex.values()) t.dispose(); this.renderer.dispose(); }

  texture(item) {
    // (v29) an album on a drive that isn't plugged in has its own (faded, yellow-edged) picture
    const key = item.off ? item.id + ':off' : item.id, dress = (t) => (item.off ? offCover(t) : t);
    if (this.tex.has(key)) { const t = this.tex.get(key); this.tex.delete(key); this.tex.set(key, t); return t; }
    if (!item.art) { const t = dress(placeholderCover(item, 256)); this.tex.set(key, t); return t; }
    if (!this.loadingTex.has(key)) {
      this.loadingTex.add(key);
      loadArt(item.art, 4).then((t) => {
        this.loadingTex.delete(key);
        if (!this.alive) { t?.dispose(); return; }
        this.tex.set(key, t ? dress(t) : dress(placeholderCover(item, 256)));
        const inUse = new Set(this.pool.map((c) => c.boundTex));
        for (const [k, old] of this.tex) { if (this.tex.size <= (this.texCap || 90)) break; if (!inUse.has(old)) { this.tex.delete(k); old.dispose(); } }
        this.kick();
      });
    }
    return null;
  }
  layout(d) {
    const a = Math.min(1, Math.abs(d)), s = Math.sign(d), far = Math.max(0, Math.abs(d) - 1);
    const e = a * a * (3 - 2 * a);
    // flat covers line up side by side, all facing you (no cover-flow angle)
    if (this.flat) return { x: s * (e * 150 + far * 128), z: 70 * (1 - e) - 30 * e, ry: 0 };
    return { x: s * (e * 118 + far * 40), z: 70 * (1 - e) - 30 * e - far * 2, ry: -s * e * 1.18 };
  }
  frame(now, draw = true) {
    const dt = clamp((now - (this.last || now)) / 1000, 0, 0.033); this.last = Math.max(now, this.last || now);
    if (!this.dragging) { this.row.step(dt / 2); this.row.step(dt / 2); }
    for (const s of this.cols) if (!this.dragging || s !== this.cols[this.rowIndex]) { s.step(dt / 2); s.step(dt / 2); }
    this.tilt.x.step(dt); this.tilt.y.step(dt);
    const rp = this.row.v, R = this.rows.length;
    const zMoving = !this.zoom.settled;
    this.zoom.step(dt);
    const zv = this.applyZoom(), up = 1.35 + (1 / zv - 1) * 1.2;
    if (zMoving) this.onLayout?.(); // the floor line (and its fade) moves with the camera
    let uploads = 0, busyUpload = false;
    // which (row, column) slots are on screen
    const want = [];
    for (let r = Math.max(0, Math.floor(rp - up)); r <= Math.min(R - 1, Math.ceil(rp) + 1); r++) {
      const dr = r - rp; if (dr < -up || dr > 1.35) continue;
      const p = this.cols[r].v, n = this.rows[r].items.length, span = Math.ceil((Math.abs(dr) < 0.6 ? 7 : 5) / zv);
      for (let i = Math.max(0, Math.floor(p) - span); i <= Math.min(n - 1, Math.ceil(p) + span); i++) want.push([r, i, `${r}:${i}`]);
    }
    const wantKeys = new Set(want.map((w) => w[2]));
    this.texCap = Math.max(90, want.length + 30);
    const free = [], have = new Map();
    for (const c of this.pool) { if (c.key && wantKeys.has(c.key) && !have.has(c.key)) have.set(c.key, c); else { c.key = null; free.push(c); } }
    for (const [r, i, key] of want) {
      let c = have.get(key);
      if (!c) { c = free.pop(); if (!c) { c = new LiteCase(this.M, this.flat); this.pool.push(c); this.world.add(c.group); } c.key = key; c.boundTex = undefined; have.set(key, c); }
      c.r = r; c.i = i;
      const item = this.rows[r].items[i], tex = this.texture(item);
      // at most two new covers go to the GPU per frame, so a burst of loads can't cause a hitch
      if (tex !== c.boundTex) { if (tex && uploads >= 2) busyUpload = true; else { if (tex) uploads++; c.setArt(tex, item.color); c.boundTex = tex; } }
      c.itemId = item.id;
      const dr = r - rp, adr = Math.min(1, Math.abs(dr));
      const L = this.layout(i - this.cols[r].v), center = Math.abs(dr) < 0.5 && Math.abs(i - this.cols[r].v) < 0.5;
      const k = 1 - adr * 0.16;
      c.group.visible = item.id !== this.hiddenId && dr < 0.97; // the row below stays out of sight until you move to it
      c.group.position.set(L.x * k, 18 - dr * ROW_GAP, L.z - adr * 90);
      c.group.scale.setScalar(k);
      if (this.flat) c.group.rotation.set(0, 0, 0);
      else c.group.rotation.set(center ? this.tilt.x.v : adr * 0.1 * -Math.sign(dr), L.ry + (center ? this.tilt.y.v : 0), 0);
      c.front.material.opacity = 1 - adr * 0.55;
      c.adr = adr;
    }
    for (const c of free) if (!c.key) c.group.visible = false;
    if (draw) this.draw();
    return busyUpload || this.dragging || !this.row.settled || !this.zoom.settled || this.cols.some((s) => !s.settled) || !this.tilt.x.settled || !this.tilt.y.settled || this.loadingTex.size > 0;
  }
  /** Mirror pass (the front row flipped about the floor, so reflections move with every case), floor sheen, then the cases. */
  draw() {
    const r = this.renderer, shown = [];
    r.setClearColor(0x000000, 0); r.clear();
    for (const c of this.pool) if (c.group.visible && c.adr > 0.55) { c.group.visible = false; shown.push(c); }
    this.world.scale.y = -1; this.world.position.y = 2 * FLOOR_Y;
    r.clippingPlanes = this.mirrorClip;
    this.camera.layers.disable(1);
    r.render(this.scene, this.camera);
    this.camera.layers.enable(1);
    r.clippingPlanes = [];
    this.world.scale.y = 1; this.world.position.y = 0;
    for (const c of shown) c.group.visible = true;
    r.render(this.floorScene, this.camera);
    r.clearDepth();
    r.render(this.scene, this.camera);
  }
  kick() {
    if (!this.ready) { this.wantKick = true; return; }
    if (this.running || !this.alive) return;
    this.running = true; this.last = performance.now(); this.quality.skip();
    let idle = 0;
    const loop = (now) => {
      if (!this.alive) { this.running = false; return; }
      idle = this.frame(now) ? 0 : idle + 1;
      this.quality.tick(now);
      if (idle > 8) { this.running = false; return; } // stop drawing when nothing moves
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }
  project(x, y, z) {
    const r = this.canvas.getBoundingClientRect(), v = new THREE.Vector3(x, y, z).project(this.camera);
    return [(v.x + 1) / 2 * r.width + r.left, (1 - v.y) / 2 * r.height + r.top];
  }
  /** Screen rectangle of the front case's cover, for the open animation. */
  centerRect() {
    const L = this.layout(0);
    const [w, h] = this.dims, z = L.z + (this.flat ? 0.5 : 4);
    const a = this.project(-w / 2, h / 2 + 18, z), b = this.project(w / 2, -h / 2 + 18, z);
    return { left: a[0], top: a[1], width: b[0] - a[0], height: b[1] - a[1] };
  }
  /** y of the floor line on screen, relative to the canvas (for the CSS fade under the reflections). */
  floorY() { return this.project(0, FLOOR_Y, 70)[1] - this.canvas.getBoundingClientRect().top; }
  pick(e) {
    const r = this.canvas.getBoundingClientRect();
    this.ptr.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    this.ray.setFromCamera(this.ptr, this.camera);
    const fronts = this.pool.filter((c) => c.key && c.group.visible).map((c) => { c.front.userData.ri = [c.r, c.i]; return c.front; });
    const hit = this.ray.intersectObjects(fronts, false)[0];
    return hit ? hit.object.userData.ri : null;
  }
  /** The middle column (over the front case) scrolls rows; the rest of the band scrolls albums. */
  /** The bands above and below the row of cases (the row peeking above, the reflections below) scroll rows;
      anywhere over the cases flips through albums. */
  inRowBand(e) { const c = this.centerRect(); return e.clientY < c.top - 4 || e.clientY > c.top + c.height + 4; }
  bind() {
    const c = this.canvas;
    let sx, sy, p0, r0, lastX, lastY, lastT, vel, moved, axis;
    c.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      c.setPointerCapture(e.pointerId);
      sx = lastX = e.clientX; sy = lastY = e.clientY; lastT = performance.now(); p0 = this.cols[this.rowIndex]?.v ?? 0; r0 = this.row.v;
      vel = 0; moved = false; axis = null; this.dragging = true; this.kick();
    });
    c.addEventListener('pointermove', (e) => {
      if (!this.dragging) {
        const r = c.getBoundingClientRect();
        if (!this.flat) {
          this.tilt.y.t = ((e.clientX - r.left) / r.width - 0.5) * 0.35;
          this.tilt.x.t = ((e.clientY - r.top) / r.height - 0.5) * 0.25;
        }
        c.style.cursor = this.pick(e) ? 'pointer' : 'default';
        this.kick(); return;
      }
      const dx = e.clientX - sx, dy = e.clientY - sy;
      if (!axis && Math.hypot(dx, dy) > 6) { axis = Math.abs(dy) > Math.abs(dx) ? 'y' : 'x'; moved = true; }
      const now = performance.now(), dtt = Math.max(1, now - lastT);
      if (axis === 'x') {
        vel = vel * 0.5 + (-(e.clientX - lastX) / 90 / dtt * 1000) * 0.5;
        const s = this.cols[this.rowIndex]; s.v = clamp(p0 - dx / 90, -0.4, this.rows[this.rowIndex].items.length - 0.6); s.vel = 0;
      } else if (axis === 'y') {
        vel = vel * 0.5 + (-(e.clientY - lastY) / 160 / dtt * 1000) * 0.5;
        this.row.v = clamp(r0 - dy / 160, -0.3, this.rows.length - 0.7); this.row.vel = 0;
      }
      lastX = e.clientX; lastY = e.clientY; lastT = now;
    });
    c.addEventListener('pointerleave', () => { this.tilt.x.t = 0; this.tilt.y.t = 0; this.kick(); });
    const end = (e) => {
      if (!this.dragging) return;
      this.dragging = false;
      if (!moved) {
        const hit = this.pick(e);
        if (!hit) return;
        const [r, i] = hit;
        // any album you click opens: one off to the side (or in another row) glides to the middle first
        if (r === this.rowIndex && i === this.index && Math.abs(this.cols[r].v - i) < 0.3) return this.onOpen?.(r, i, this.centerRect());
        if (r !== this.rowIndex) this.goRow(r);
        this.go(i);
        clearTimeout(this.openT);
        this.openT = setTimeout(() => { if (this.rowIndex === r && this.index === i) this.onOpen?.(r, i, this.centerRect()); }, 420);
        return;
      }
      if (axis === 'x') { const s = this.cols[this.rowIndex]; s.vel = vel; this.go(s.v + vel * 0.35); }
      else { this.row.vel = vel; this.goRow(this.row.v + vel * 0.15); }
    };
    c.addEventListener('pointerup', end); c.addEventListener('pointercancel', end);
    // one album (or one row) per wheel notch; the app supplies the stepper (sensitivity lives there)
    let zone = null, zoneT = 0;
    c.addEventListener('wheel', (e) => {
      e.preventDefault();
      const now = performance.now();
      // keep the zone for the length of a gesture so a stroke doesn't flip between rows and albums
      if (now - zoneT > 300) zone = this.inRowBand(e) && Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? 'y' : 'x';
      zoneT = now;
      const d = zone === 'y' ? e.deltaY : Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      const n = this.wheelStep ? this.wheelStep(e, d) : Math.sign(d);
      if (!n) return;
      if (zone === 'y') this.goRow(this.rowIndex + n, n * 0.6);
      else {
        // never let the target run far ahead of what's on screen: spinning fast stays under your
        // hand and stops when you stop, instead of coasting on through a backlog of steps
        const s = this.cols[this.rowIndex], to = clamp(this.index + n, Math.round(s.v) - 3, Math.round(s.v) + 3);
        this.go(to, n * 1.2);
      }
    }, { passive: false });
  }
}
