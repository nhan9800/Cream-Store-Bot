// Cenar 3D studio: every shop emoji is modelled here as a gold-rimmed enamel pin. Runs in a browser page opened by build-media.mjs.
import * as THREE from 'three';
import { SVGLoader } from 'three/addons/loaders/SVGLoader.js';
import { FontLoader } from 'three/addons/loaders/FontLoader.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';

const { PI, sin, cos, abs, min, max, floor } = Math, TAU = PI * 2;
const MINT = '#2be8ae', DEEP = '#0a5a45', CORAL = '#ff5640', CREAM = '#fffaf0', SUN = '#ffc61a', SKY = '#2b9bff', VIOLET = '#8058ff';

// ── Materials ─────────────────────────────────────────────────────────────
const enamel = (color, more = {}) => new THREE.MeshPhysicalMaterial({ color, roughness: 0.24, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.05, vertexColors: true, ...more });
const gold = new THREE.MeshPhysicalMaterial({ color: '#ffc648', metalness: 1, roughness: 0.22, clearcoat: 0.6, clearcoatRoughness: 0.1 });
const glass = (color, opacity = 0.42) => new THREE.MeshPhysicalMaterial({ color, roughness: 0.04, clearcoat: 1, transparent: true, opacity, side: THREE.DoubleSide, depthWrite: false });
const lamp = color => new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 0.75, roughness: 0.4 });

// ── Modelling helpers. Icons live inside a box from -1 to 1. ─────────────────
const pts = (points, map) => points.map(map).filter((p, i, all) => !i || p.distanceTo(all[i - 1]) > 1e-4);
function remap(shape, map, detail = 20) {
  const { shape: outer, holes } = shape.extractPoints(detail), result = new THREE.Shape(pts(outer, map));
  result.holes = holes.map(hole => new THREE.Path(pts(hole, map)));
  return result;
}
const parse = svg => new SVGLoader().parse(svg).paths.flatMap(path => SVGLoader.createShapes(path));
/** Path data on a 24×24 grid (y down), as used by most icon sets. */
const S = (d, cx = 12, cy = 12, unit = 11) => parse(`<svg xmlns="http://www.w3.org/2000/svg"><path d="${d}"/></svg>`).map(shape => remap(shape, p => new THREE.Vector2((p.x - cx) / unit, (cy - p.y) / unit)));
/** Enamel is lighter towards the top, like light pooling in a real pin. */
function shade(geometry) {
  if (geometry.getAttribute('color')) return;
  geometry.computeBoundingBox();
  const { min: low, max: high } = geometry.boundingBox, position = geometry.getAttribute('position'), colors = new Float32Array(position.count * 3);
  for (let i = 0; i < position.count; i++) colors.fill(0.66 + 0.5 * (position.getY(i) - low.y) / (high.y - low.y || 1), i * 3, i * 3 + 3);
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
}
const mesh = (geometry, material, x = 0, y = 0, z = 0) => { if (material.vertexColors) shade(geometry); const m = new THREE.Mesh(geometry, material); m.position.set(x, y, z); m.castShadow = m.receiveShadow = !material.transparent; return m; };
const group = (...children) => { const g = new THREE.Group(); g.add(...children); return g; };
const at = (object, x = 0, y = 0, z = 0) => { object.position.set(x, y, z); return object; };
function solid(shapes, depth, rim, material, z = 0, inset = 0) {
  const geometry = new THREE.ExtrudeGeometry(shapes, { depth, bevelEnabled: true, bevelSize: rim, bevelOffset: -inset, bevelThickness: rim, bevelSegments: 5, curveSegments: 24 });
  geometry.translate(0, 0, -depth / 2);
  const smooth = toCreasedNormals(geometry, 0.6), position = smooth.getAttribute('position'), normal = smooth.getAttribute('normal');
  // Rounded edges stay smooth, but the large flat faces must reflect as flat enamel.
  for (let i = 0; i < position.count; i += 3) {
    const level = position.getZ(i);
    if (abs(level) > depth / 2 + rim * 0.98 && level === position.getZ(i + 1) && level === position.getZ(i + 2)) for (let k = 0; k < 3; k++) normal.setXYZ(i + k, 0, 0, Math.sign(level));
  }
  return mesh(smooth, material, 0, 0, z);
}
/** The signature look: a gold body with enamel set a hair above its rim, on both sides. */
const pin = (shapes, color, { depth = 0.2, rim = 0.085, z = 0 } = {}) => {
  const g = group(solid(shapes, depth, rim, gold), solid(shapes, depth + rim * 2, 0.022, typeof color === 'string' ? enamel(color) : color, 0, 0.012));
  g.position.z = z;
  return g;
};
const ball = (r, material, x = 0, y = 0, z = 0) => mesh(new THREE.SphereGeometry(r, 40, 28), material, x, y, z);
const ring = (r, tube, material, x = 0, y = 0, z = 0) => mesh(new THREE.TorusGeometry(r, tube, 24, 72), material, x, y, z);
const block = (w, h, d, r, material, x = 0, y = 0, z = 0) => mesh(new RoundedBoxGeometry(w, h, d, 6, r), material, x, y, z);
const disc = (r, d, material, x = 0, y = 0, z = 0) => { const m = mesh(new THREE.CylinderGeometry(r, r, d, 72), material, x, y, z); m.rotation.x = PI / 2; return m; };
/** A rounded rod through the given points. */
function rod(points, r, material, z = 0) {
  const g = new THREE.Group();
  points.slice(1).forEach(([x2, y2], i) => {
    const [x1, y1] = points[i], length = Math.hypot(x2 - x1, y2 - y1), m = mesh(new THREE.CapsuleGeometry(r, length, 10, 24), material, (x1 + x2) / 2, (y1 + y2) / 2, z);
    m.rotation.z = Math.atan2(y2 - y1, x2 - x1) - PI / 2;
    g.add(m);
  });
  return g;
}
const arc = (r, from, to, tube, material) => { const m = mesh(new THREE.TorusGeometry(r, tube, 20, 64, to - from), material); m.rotation.z = from; return m; };
const star = (points, outer, inner) => new THREE.Shape(Array.from({ length: points * 2 }, (_, i) => { const a = PI / 2 + i * PI / points, r = i % 2 ? inner : outer; return new THREE.Vector2(r * cos(a), r * sin(a)); }));
const twinkle = size => [remap(new THREE.Shape().moveTo(0, 1).quadraticCurveTo(0.13, 0.13, 1, 0).quadraticCurveTo(0.13, -0.13, 0, -1).quadraticCurveTo(-0.13, -0.13, -1, 0).quadraticCurveTo(-0.13, 0.13, 0, 1), p => new THREE.Vector2(p.x * size, p.y * size))];
const lathe = (profile, material) => mesh(new THREE.LatheGeometry(profile.map(([x, y]) => new THREE.Vector2(x, y)), 56), material);
let haloTexture;
function halo(color, size) {
  if (!haloTexture) {
    const c = document.createElement('canvas'); c.width = c.height = 128;
    const x = c.getContext('2d'), g = x.createRadialGradient(64, 64, 0, 64, 64, 64);
    g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(0.35, 'rgba(255,255,255,.42)'); g.addColorStop(1, 'rgba(255,255,255,0)');
    x.fillStyle = g; x.fillRect(0, 0, 128, 128); haloTexture = new THREE.CanvasTexture(c);
  }
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: haloTexture, color, transparent: true, depthWrite: false, toneMapped: false }));
  s.scale.setScalar(size);
  return s;
}
/** Small cream glint that opens and closes once per loop. */
function glint(g, x, y, size, when, z = 0.5) {
  const s = solid(twinkle(size), 0.02, 0.01, new THREE.MeshBasicMaterial({ color: '#ffe68a', toneMapped: false })); s.position.set(x, y, z); g.add(s);
  return t => { const k = bump(t, when, 0.34); s.visible = k > 0.02; s.scale.setScalar(max(0.01, k)); s.rotation.z = k * 0.9; };
}

// ── Timing. Every motion ends where it starts, so emoji loop cleanly. ────────
const ease = x => (x < 0.5 ? 4 * x ** 3 : 1 - (-2 * x + 2) ** 3 / 2);
const clamp = x => min(1, max(0, x));
const bump = (t, from, width) => { const p = (t - from + 1) % 1; return p < width ? sin(PI * p / width) : 0; };
const spin = (t, from = 0.08, width = 0.5) => TAU * ease(clamp((t - from) / width));
const sway = (g, t, turn = 0.62, tilt = 0.13) => { g.rotation.y = turn * sin(TAU * t); g.rotation.x = tilt * cos(TAU * t) + 0.08; };
const hop = (g, t, height = 0.24) => { const up = bump(t, 0.1, 0.36), land = bump(t, 0.46, 0.16); g.position.y = height * up - 0.07 - 0.03 * land; g.scale.set(1 + 0.08 * land - 0.03 * up, 1 - 0.11 * land + 0.04 * up, 1 + 0.08 * land); };

// ── The shop logo, printed on a gold-rimmed badge ───────────────────────────
// Circles on the picture as [centre x, centre y, radius], in parts of its width.
const WHOLE = [0.5, 0.485, 0.485], LETTER = [0.522, 0.292, 0.222];
function badge(g, [x, y, r]) {
  const map = sources.logo.clone(); map.offset.set(x - r, 1 - y - r); map.repeat.set(2 * r, 2 * r); map.needsUpdate = true;
  const print = new THREE.MeshBasicMaterial({ map, toneMapped: false }), face = new THREE.CircleGeometry(0.88, 96), back = new THREE.Mesh(face, print), front = new THREE.Mesh(face, print);
  front.position.z = 0.121; back.position.z = -0.121; back.rotation.y = PI;
  g.add(disc(0.94, 0.24, gold), at(ring(0.91, 0.055, gold), 0, 0, 0.1), at(ring(0.91, 0.055, gold), 0, 0, -0.1), front, back);
  const glow = glint(g, 0.62, 0.6, 0.26, 0.05), low = glint(g, -0.66, -0.52, 0.18, 0.55);
  return t => { sway(g, t, 0.55); glow(t); low(t); };
}

/** Quantity buttons: the same medal as the check mark, with a minus or a plus. */
function step(g, plus = false) {
  const c = group(pin([remap(new THREE.Shape().absarc(0, 0, 0.8, 0, TAU), p => p.clone(), 48)], plus ? MINT : CORAL));
  for (const z of [0.24, -0.24]) { c.add(rod([[-0.36, 0], [0.36, 0]], 0.125, enamel(CREAM), z)); if (plus) c.add(rod([[0, -0.36], [0, 0.36]], 0.125, enamel(CREAM), z)); }
  g.add(c);
  return t => { c.rotation.set(0.06, 0.42 * sin(TAU * t), plus ? PI / 2 * ease(clamp((t - 0.2) / 0.4)) : 0); c.scale.setScalar(1 + 0.1 * bump(t, 0.2, 0.4)); };
}

// ── Icons: each returns its update(t) for one loop. ──────────────────────────
const ICONS = {
  logo: g => badge(g, LETTER),
  spark(g) {
    const items = [[0.12, -0.06, 0.8, MINT, 0], [-0.68, 0.62, 0.3, CORAL, 0.2], [-0.62, -0.68, 0.25, SUN, 0.45]].map(([x, y, size, color, late]) => { const s = at(pin(twinkle(size), color, { rim: 0.05, depth: 0.12 }), x, y); g.add(s); return { s, late }; });
    return t => items.forEach(({ s, late }, i) => { s.rotation.y = spin((t + 1 - late) % 1, 0.05, 0.55); s.scale.setScalar(1 + 0.14 * sin(TAU * (t + late)) * (i ? 1.4 : 0.6)); });
  },
  cart(g) {
    const basket = pin(S('M5.6 7H22L19.9 15.6H7.6Z'), MINT, { depth: 0.34, rim: 0.075 }), all = group(basket);
    all.add(rod([[-0.98, 0.72], [-0.7, 0.72], [-0.38, -0.55], [0.72, -0.55]], 0.07, gold));
    for (const x of [-0.05, 0.3, 0.62]) all.add(rod([[x - 0.05, 0.26], [x - 0.07, -0.14]], 0.035, enamel(DEEP), 0.29));
    const wheels = [-0.24, 0.6].map(x => { const w = group(disc(0.17, 0.26, enamel(CORAL)), disc(0.07, 0.3, gold)); w.position.set(x, -0.82, 0); all.add(w); return w; });
    const parcel = block(0.42, 0.42, 0.42, 0.07, enamel(CORAL)), gem = pin(twinkle(0.3), SUN, { rim: 0.035, depth: 0.08 }); all.add(parcel, gem); g.add(all);
    return t => {
      const drop = (from) => clamp((t - from) / 0.2), out = 1 - clamp((t - 0.9) / 0.08), hit = bump(t, 0.24, 0.16) + bump(t, 0.52, 0.16);
      parcel.visible = t > 0.05; parcel.position.set(0.02, 1.35 - 0.92 * drop(0.05) ** 2, 0); parcel.rotation.z = 0.5 * (1 - drop(0.05)); parcel.scale.setScalar(max(0.01, out));
      gem.visible = t > 0.33; gem.position.set(0.5, 1.4 - 0.9 * drop(0.33) ** 2, 0.05); gem.rotation.y = spin(t, 0.33, 0.4); gem.scale.setScalar(max(0.01, out));
      all.scale.set(1 + 0.04 * hit, 1 - 0.07 * hit, 1); all.position.y = -0.03 * hit; g.rotation.set(0.12, -0.38 + 0.16 * sin(TAU * t), 0); wheels.forEach(w => { w.rotation.z = -TAU * ease(t); });
    };
  },
  package(g) {
    const box = group(block(1.16, 1.02, 1.16, 0.09, enamel('#ffc07a')), block(0.28, 1.06, 1.2, 0.03, enamel(MINT)), block(0.36, 1.045, 1.18, 0.03, gold));
    for (const s of [-1, 1]) box.add(block(0.04, 0.34, 0.44, 0.015, enamel(CREAM), s * 0.59, -0.18, 0.22), at(block(0.05, 0.07, 0.3, 0.015, enamel(CORAL)), s * 0.6, -0.18, 0.22));
    const tilt = group(box); tilt.rotation.x = 0.5; g.add(tilt);
    return t => { box.rotation.y = -PI / 4 + PI * ease(clamp((t - 0.08) / 0.42)); hop(g, t, 0.2); };
  },
  search(g) {
    const lens = group(ring(0.54, 0.11, gold), disc(0.52, 0.06, glass('#6fe9ff', 0.5)), rod([[0.46, -0.46], [0.86, -0.86]], 0.145, enamel(CORAL)), rod([[0.4, -0.4], [0.5, -0.5]], 0.17, gold)); lens.position.set(-0.14, 0.14, 0);
    const shine = glint(lens, -0.16, 0.18, 0.3, 0.3, 0.2); g.add(lens);
    return t => { g.position.set(0.1 * sin(TAU * t), 0.1 * cos(TAU * t), 0); sway(g, t, 0.4); shine(t); };
  },
  receipt(g) {
    const paper = pin(S('M4.6 2.4H19.4V21.4L17 19.6L14.5 21.4L12 19.6L9.5 21.4L7 19.6L4.6 21.4Z'), CREAM, { depth: 0.1, rim: 0.06 }); g.add(paper);
    const rows = [[0.56, 0.42, MINT], [0.28, 0.42, MINT], [0, 0.26, MINT], [-0.34, 0.42, CORAL]].map(([y, half, color]) => { const r = rod([[-half, y], [half, y]], 0.062, enamel(color), 0.14); paper.add(r); return r; });
    return t => { sway(g, t, 0.5); rows.forEach((r, i) => { r.scale.x = 0.35 + 0.65 * (1 - bump(t, 0.1 + i * 0.1, 0.3)); }); };
  },
  shield(g) {
    const s = group(pin(S('M12 1.9L20.6 5V11.5C20.6 17 17 20.7 12 22.6C7 20.7 3.4 17 3.4 11.5V5Z'), MINT)); s.add(solid(S('M12 4L18.8 6.4V11.5C18.8 15.9 16 18.9 12 20.5Z'), 0.4, 0.01, enamel(DEEP)));
    for (const z of [0.24, -0.24]) s.add(rod([[-0.36, 0], [-0.08, -0.3], [0.4, 0.32]], 0.09, gold, z)); g.add(s);
    const shine = glint(g, 0.56, 0.66, 0.24, 0.6);
    return t => { s.rotation.y = 0.22 * sin(TAU * t) + spin(t); s.scale.setScalar(1 + 0.06 * bump(t, 0.05, 0.5)); shine(t); };
  },
  support(g) {
    const bubble = pin(S('M12 3C18 3 22.4 6.7 22.4 11.3C22.4 15.9 18 19.6 12 19.6C11 19.6 10 19.5 9.1 19.3L4.4 22L5.1 17.6C2.9 16.1 1.6 13.8 1.6 11.3C1.6 6.7 6 3 12 3Z'), MINT); g.add(bubble);
    const dots = [-0.44, 0, 0.44].map((x, i) => { const d = ball(0.135, enamel([CREAM, SUN, CORAL][i]), x, 0.06, 0.24); g.add(d); return d; });
    return t => { sway(g, t, 0.42); dots.forEach((d, i) => { d.position.y = 0.06 + 0.2 * bump((t * 2) % 1, i * 0.14, 0.42); }); };
  },
  home(g) {
    const h = group(pin(S('M5 10.6L12 4.8L19 10.6V21.4H5Z'), CREAM, { depth: 0.34 }), pin(S('M12 1.8L22.6 10.9L20.7 13L12 5.6L3.3 13L1.4 10.9Z'), CORAL, { depth: 0.5, rim: 0.05 }), pin(S('M9.6 21.2V15.4A2.4 2.4 0 0 1 14.4 15.4V21.2Z'), MINT, { depth: 0.52, rim: 0.03 }), ball(0.055, gold, 0.11, -0.52, 0.33), pin([remap(new THREE.Shape().absarc(0, 0.3, 0.13, 0, TAU), p => p.clone(), 24)], SKY, { depth: 0.5, rim: 0.04 })); g.add(h);
    return t => { hop(g, t, 0.16); h.rotation.y = -0.4 + 0.3 * sin(TAU * t); h.scale.setScalar(0.93); };
  },
  back: g => arrow(g, -1), next: g => arrow(g, 1),
  clock(g) {
    const face = group(disc(0.86, 0.26, gold), disc(0.74, 0.32, enamel(CREAM)), ring(0.8, 0.09, enamel(MINT), 0, 0, 0.08)); g.add(face);
    for (let i = 0; i < 4; i++) face.add(ball(0.06, gold, 0.58 * cos(i * PI / 2), 0.58 * sin(i * PI / 2), 0.17));
    const hour = rod([[0, 0], [0, 0.3]], 0.075, enamel(DEEP), 0.22), minute = rod([[0, 0], [0, 0.5]], 0.055, enamel(CORAL), 0.28); face.add(hour, minute, ball(0.1, gold, 0, 0, 0.28));
    const bells = [-1, 1].map(s => { const b = ball(0.27, enamel(CORAL), s * 0.62, 0.72, 0); b.scale.y = 0.8; b.rotation.z = -s * 0.7; g.add(b); return b; }); g.add(face);
    return t => { minute.rotation.z = -TAU * t; hour.rotation.z = -1.05 - TAU * ease(t); const ringing = bump(t, 0.72, 0.24); g.rotation.set(0.05, 0.42 * sin(TAU * t), 0.09 * sin(TAU * t * 12) * ringing); g.position.y = -0.06 + 0.06 * ringing; bells.forEach(b => b.scale.setScalar(1 + 0.08 * ringing)); };
  },
  price(g) {
    const coin = group(disc(0.92, 0.24, gold), ring(0.83, 0.09, gold, 0, 0, 0.06), ring(0.83, 0.09, gold, 0, 0, -0.06), disc(0.72, 0.28, enamel(MINT)));
    for (const z of [0.19, -0.19]) { const flip = z < 0 ? -1 : 1; coin.add(ring(0.24, 0.085, gold, -0.06 * flip, -0.14, z), rod([[0.22 * flip, 0.5], [0.22 * flip, -0.38]], 0.082, gold, z), rod([[0.02 * flip, 0.3], [0.42 * flip, 0.3]], 0.06, gold, z), rod([[-0.32, -0.56], [0.32, -0.56]], 0.055, gold, z)); }
    g.add(coin); const a = glint(g, 0.68, 0.62, 0.28, 0.62), b = glint(g, -0.7, -0.5, 0.2, 0.74);
    return t => { coin.rotation.y = 0.3 * sin(TAU * t) + spin(t, 0.05, 0.55); g.position.y = 0.09 * bump(t, 0.05, 0.55); a(t); b(t); };
  },
  qr(g) {
    const phone = group(pin(S('M7.6 1.6H16.4A2.6 2.6 0 0 1 19 4.2V19.8A2.6 2.6 0 0 1 16.4 22.4H7.6A2.6 2.6 0 0 1 5 19.8V4.2A2.6 2.6 0 0 1 7.6 1.6Z'), DEEP, { depth: 0.12 }), block(1.02, 1.3, 0.05, 0.02, enamel(CREAM), 0, 0.08, 0.2), ball(0.06, gold, 0, -0.76, 0.2)); g.add(phone);
    const ink = enamel('#0d2b22'), dot = (x, y, s) => phone.add(block(s, s, 0.05, 0.015, ink, x, y, 0.235));
    for (const [x, y] of [[-0.28, 0.48], [0.28, 0.48], [-0.28, -0.28]]) { dot(x, y, 0.34); phone.add(block(0.18, 0.18, 0.05, 0.01, enamel(CREAM), x, y, 0.25), block(0.1, 0.1, 0.05, 0.01, ink, x, y, 0.27)); }
    for (const [x, y] of [[0, 0.56], [0, 0.4], [-0.38, 0.13], [-0.2, 0.05], [0, 0.18], [0.17, 0.08], [0.37, 0.15], [0.02, -0.06], [0.2, -0.2], [0.38, -0.08], [0.02, -0.34], [0.25, -0.42], [0.4, -0.3]]) dot(x, y, 0.12);
    const beam = rod([[-0.66, 0], [0.66, 0]], 0.05, lamp(CORAL), 0.36), light = mesh(new THREE.PlaneGeometry(1.1, 0.4), new THREE.MeshBasicMaterial({ color: CORAL, transparent: true, opacity: 0.26, depthWrite: false }), 0, 0, 0.32); phone.add(beam, light);
    return t => { const y = 0.08 + 0.56 * cos(TAU * t); beam.position.y = y; light.position.y = y + 0.19 * sin(TAU * t); light.scale.y = max(0.05, abs(sin(TAU * t))); sway(g, t, 0.4, 0.06); };
  },
  card(g) {
    const c = group(pin(S('M3.6 5H20.4A2 2 0 0 1 22.4 7V17A2 2 0 0 1 20.4 19H3.6A2 2 0 0 1 1.6 17V7A2 2 0 0 1 3.6 5Z'), MINT, { depth: 0.06, rim: 0.055 }), block(1.94, 0.24, 0.2, 0.02, enamel(DEEP), 0, 0.3, 0), block(0.38, 0.28, 0.06, 0.04, gold, -0.6, -0.1, 0.12), disc(0.17, 0.24, enamel(CORAL), 0.5, -0.32, 0), disc(0.17, 0.25, enamel(SUN), 0.7, -0.32, 0), rod([[-0.72, -0.43], [-0.1, -0.43]], 0.04, enamel(CREAM), 0.12)); g.add(c);
    const shine = glint(g, -0.8, 0.52, 0.26, 0.6);
    return t => { c.rotation.set(0.16 + 0.12 * cos(TAU * t), 0.75 * sin(TAU * t), 0.12); g.position.y = 0.05 * sin(TAU * 2 * t); shine(t); };
  },
  check(g) {
    const c = group(pin([remap(new THREE.Shape().absarc(0, 0, 0.8, 0, TAU), p => p.clone(), 48)], MINT)); for (const z of [0.24, -0.24]) c.add(rod([[-0.38, 0.02], [-0.1, -0.27], [0.4, 0.3]], 0.125, enamel(CREAM), z)); g.add(c);
    const lights = [glint(g, 0.74, 0.68, 0.3, 0.5), glint(g, -0.78, 0.5, 0.2, 0.58), glint(g, 0.7, -0.68, 0.2, 0.66)];
    return t => { c.rotation.y = 0.2 * sin(TAU * t) + spin(t, 0, 0.46); c.scale.setScalar(1 + 0.14 * bump(t, 0.34, 0.22)); lights.forEach(f => f(t)); };
  },
  cross(g) {
    // Cream, because Telegram's own danger button is red.
    const c = group(pin([remap(new THREE.Shape().absarc(0, 0, 0.8, 0, TAU), p => p.clone(), 48)], CREAM)); for (const z of [0.24, -0.24]) c.add(rod([[-0.32, -0.32], [0.32, 0.32]], 0.13, enamel('#f0263c'), z), rod([[-0.32, 0.32], [0.32, -0.32]], 0.13, enamel('#f0263c'), z)); g.add(c);
    return t => { const k = sin(PI * clamp(t / 0.6)); c.rotation.set(0.06, 0.5 * sin(TAU * t), 0.24 * sin(TAU * t * 5) * k * (t < 0.6 ? 1 : 0)); };
  },
  minus: g => step(g), plus: g => step(g, true),
  like(g) {
    const hand = group(pin(S('M8.4 10.4L11.8 2.8C13.9 2.6 15.2 3.9 15.2 5.8V9H19.4C21.1 9 22.3 10.5 22 12.1L20.6 19.2C20.3 20.7 19.2 21.6 17.8 21.6H8.4Z'), MINT, { depth: 0.24 }), pin(S('M2 10.4H5.9V21.6H2Z'), CORAL, { depth: 0.32 })); g.add(hand);
    const lights = [glint(g, 0.78, 0.7, 0.3, 0.42), glint(g, -0.62, 0.66, 0.2, 0.5)];
    return t => { const up = bump(t, 0.08, 0.42); hand.rotation.set(0.08, 0.36 * sin(TAU * t), 0.3 * up); hand.position.y = 0.14 * up - 0.04; hand.scale.setScalar(0.94 + 0.1 * up); lights.forEach(f => f(t)); };
  },
  loading(g) {
    const h = new THREE.Group(), cap = y => h.add(at(mesh(new THREE.CylinderGeometry(0.6, 0.6, 0.18, 56), enamel(MINT)), 0, y), at(mesh(new THREE.CylinderGeometry(0.66, 0.66, 0.07, 56), gold), 0, y - Math.sign(y) * 0.1)); cap(0.84); cap(-0.84);
    for (const a of [0.6, 2.7, 4.8]) h.add(at(mesh(new THREE.CylinderGeometry(0.045, 0.045, 1.6, 16), gold), 0.54 * cos(a), 0, 0.54 * sin(a)));
    const sand = enamel(CORAL), upper = lathe([[0.001, 0.05], [0.07, 0.08], [0.36, 0.42], [0.36, 0.5], [0.001, 0.5]], sand), lower = lathe([[0.4, -0.7], [0.38, -0.55], [0.001, -0.2], [0.001, -0.7]], sand), stream = at(mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.62, 12), sand), 0, -0.3); h.add(upper, lower, stream);
    h.add(lathe([[0.42, 0.72], [0.43, 0.45], [0.09, 0.03], [0.09, -0.03], [0.43, -0.45], [0.42, -0.72]], glass('#c9fff0', 0.34))); g.add(h);
    // The full lower half becomes the upper half after the turn, so the loop is seamless.
    return t => { const run = clamp(t / 0.72), left = 1 - run; upper.scale.set(0.35 + 0.65 * left ** 0.5, max(0.01, left), 0.35 + 0.65 * left ** 0.5); upper.visible = left > 0.02; lower.scale.set(1, max(0.01, run), 1); lower.position.y = -0.7 * (1 - max(0.01, run)); stream.visible = run > 0.01 && run < 0.98; h.rotation.set(0.1, 0.3 * sin(TAU * t), PI * ease(clamp((t - 0.74) / 0.25))); };
  },
  gift(g) {
    const base = group(block(1.2, 0.86, 1.2, 0.09, enamel(MINT), 0, -0.4), block(0.26, 0.89, 1.24, 0.04, gold, 0, -0.4), block(1.24, 0.89, 0.26, 0.04, gold, 0, -0.4)), lid = group(block(1.38, 0.32, 1.38, 0.09, enamel(CORAL)), block(0.28, 0.35, 1.42, 0.05, gold), block(1.42, 0.35, 0.28, 0.05, gold));
    for (const s of [-1, 1]) { const loop = ring(0.22, 0.085, gold, s * 0.25, 0.32, 0); loop.scale.x = 1.25; loop.rotation.z = s * 0.45; lid.add(loop); } lid.add(ball(0.12, gold, 0, 0.22, 0));
    const inner = halo('#ffe39a', 1.5), gem = pin(twinkle(0.34), SUN, { rim: 0.04, depth: 0.08 }), tilt = group(base, lid, gem); inner.position.y = 0.15; tilt.add(inner); tilt.rotation.x = 0.36; tilt.scale.setScalar(0.92); g.add(tilt);
    return t => { const open = bump(t, 0.3, 0.42); base.rotation.y = lid.rotation.y = 0.6 + 0.2 * sin(TAU * t); lid.position.y = 0.16 + 0.42 * open; lid.rotation.z = 0.3 * open; gem.position.set(0, 0.05 + 0.32 * open, 0.2); gem.rotation.y = spin(t, 0.3, 0.42); gem.scale.setScalar(max(0.01, open)); inner.material.opacity = 0.8 * open; tilt.rotation.z = 0.07 * sin(TAU * t * 8) * bump(t, 0.05, 0.26); tilt.position.y = -0.1 - 0.12 * open; };
  },
  key(g) {
    const k = group(pin([remap(new THREE.Shape().absarc(-0.48, 0, 0.42, 0, TAU), p => p.clone(), 40)], MINT, { depth: 0.12, rim: 0.09 }), pin(twinkle(0.2), CREAM, { depth: 0.3, rim: 0.025 }), rod([[0, 0], [0.92, 0]], 0.11, gold), rod([[0.58, -0.02], [0.58, -0.34]], 0.09, gold), rod([[0.86, -0.02], [0.86, -0.26]], 0.09, gold)); k.children[1].position.x = -0.48; k.rotation.z = PI / 4; k.position.set(-0.02, -0.04, 0);
    const holder = group(k); holder.scale.setScalar(1.14); g.add(holder); const shine = glint(g, 0.55, 0.72, 0.26, 0.62);
    return t => { holder.rotation.set(0, 0.35 * sin(TAU * t) + spin(t, 0.04, 0.5), 0.1 * sin(TAU * t)); shine(t); };
  },
  info(g) {
    const glow = halo('#ffd95a', 1.72), glassy = enamel('#ffcf3f', { emissive: '#ffb400', emissiveIntensity: 0.3 }), bulb = ball(0.6, glassy, 0, 0.24, 0); glow.position.set(0, 0.24, -0.6);
    const neck = lathe([[0.42, -0.14], [0.27, -0.42], [0.27, -0.5], [0.001, -0.5]], glassy), all = group(glow, bulb, neck, ring(0.24, 0.075, gold, 0, -0.55), ring(0.21, 0.07, enamel(MINT), 0, -0.68), ring(0.17, 0.065, gold, 0, -0.8), at(pin(S('M13.4 2L5 13.4H11L9.6 22L19 9.8H12.6Z', 12, 12, 26), CORAL, { depth: 0.05, rim: 0.03 }), 0, 0.26, 0.56)); all.children.slice(3, 6).forEach(r => { r.rotation.x = PI / 2; }); g.add(all);
    return t => { const on = 0.35 + 0.65 * (0.5 - 0.5 * cos(TAU * t)); glow.material.opacity = 0.85 * on; glassy.emissiveIntensity = 0.12 + 0.5 * on; all.rotation.set(0.08, 0.4 * sin(TAU * t), 0.1 * sin(TAU * t)); };
  },
  alert(g) {
    const s = group(pin(S('M10.3 3.4A2 2 0 0 1 13.7 3.4L22 18A2 2 0 0 1 20.3 21H3.7A2 2 0 0 1 2 18Z'), SUN), rod([[0, 0.34], [0, -0.16]], 0.105, enamel(DEEP), 0.22), ball(0.12, enamel(DEEP), 0, -0.5, 0.22)); g.add(s);
    return t => { const k = bump(t, 0.02, 0.6); s.rotation.set(0.05, 0.4 * sin(TAU * t), 0.17 * sin(TAU * t * 5) * k); s.scale.setScalar(0.94 + 0.07 * k); };
  },
  rocket(g) {
    const body = lathe([[0.001, 1.02], [0.14, 0.9], [0.28, 0.66], [0.36, 0.3], [0.35, -0.1], [0.26, -0.42], [0.001, -0.42]], enamel(CREAM)), nose = lathe([[0.001, 1.05], [0.15, 0.92], [0.27, 0.7], [0.3, 0.62], [0.001, 0.62]], enamel(CORAL)), r = group(body, nose, ring(0.315, 0.035, gold, 0, 0.6, 0), ring(0.27, 0.06, gold, 0, -0.42, 0)); nose.scale.set(1.13, 1.02, 1.13); [2, 3].forEach(i => { r.children[i].rotation.x = PI / 2; });
    r.add(ring(0.15, 0.05, gold, 0, 0.28, 0.33), disc(0.14, 0.08, enamel(SKY), 0, 0.28, 0.33));
    const fin = S('M12 9C15 10.6 16.8 14 16.8 18.8L12 15.8Z', 12, 13, 11); for (let i = 0; i < 4; i++) { const f = pin(fin, MINT, { depth: 0.04, rim: 0.04 }), holder = group(f); f.position.set(0.24, -0.16, 0); holder.rotation.y = i * PI / 2 + PI / 4; r.add(holder); }
    const flames = [[0.24, 0.66, CORAL], [0.15, 0.46, SUN]].map(([w, h, color]) => { const f = lathe([[0.001, 0], [w, -0.04], [w * 0.7, -h * 0.5], [0.001, -h]], lamp(color)); f.position.y = -0.44; r.add(f); return f; });
    const tilt = group(r); tilt.rotation.z = -PI / 4; tilt.scale.setScalar(0.92); g.add(tilt);
    return t => { r.rotation.y = 0.5 * sin(TAU * t); flames.forEach((f, i) => { f.scale.set(1, 1 + 0.28 * sin(TAU * t * (7 + i * 2)), 1); }); const up = sin(TAU * t); tilt.position.set(0.07 * up + 0.05, 0.07 * up + 0.05, 0); r.position.x = 0.012 * sin(TAU * t * 15); };
  },
  star(g) {
    const s = pin([star(5, 0.94, 0.46)], SUN, { depth: 0.16, rim: 0.075 }), core = pin([star(5, 0.42, 0.2)], CORAL, { depth: 0.36, rim: 0.02 }), all = group(s, core); g.add(all); const a = glint(g, 0.7, 0.68, 0.26, 0.58), b = glint(g, -0.72, -0.6, 0.2, 0.7);
    return t => { all.rotation.y = 0.2 * sin(TAU * t) + spin(t); all.rotation.z = 0.1 * sin(TAU * t); all.scale.setScalar(0.95 + 0.07 * bump(t, 0.08, 0.5)); a(t); b(t); };
  },
  party(g) {
    const cone = lathe([[0.001, -0.95], [0.1, -0.9], [0.5, 0.22], [0.42, 0.22], [0.001, -0.6]], enamel(MINT)), mouth = ring(0.46, 0.065, gold, 0, 0.22, 0), p = group(cone, mouth); mouth.rotation.x = PI / 2;
    for (const [y, r] of [[-0.55, 0.23], [-0.2, 0.36]]) { const band = ring(r, 0.05, enamel(CORAL), 0, y, 0); band.rotation.x = PI / 2; p.add(band); } p.rotation.z = 0.72; p.position.set(-0.3, -0.26, 0); g.add(p);
    const bits = Array.from({ length: 16 }, (_, i) => { const color = [CORAL, SUN, MINT, SKY, VIOLET][i % 5], b = i % 4 === 0 ? pin(twinkle(0.17), color, { rim: 0.03, depth: 0.05 }) : i % 4 === 1 ? ball(0.095, enamel(color)) : block(0.23, 0.13, 0.06, 0.025, enamel(color)); g.add(b); return { b, a: -0.12 + (i * 0.618 % 1) * 1.75, reach: 0.55 + (i * 0.73 % 1) * 0.95, late: (i % 4) * 0.045 }; });
    return t => { const kick = bump(t, 0.06, 0.2); p.scale.set(1 + 0.12 * kick, 1 - 0.13 * kick, 1); p.rotation.y = 0.3 * sin(TAU * t); bits.forEach(({ b, a, reach, late }, i) => { const u = clamp((t - 0.1 - late) / 0.78), d = reach * (1 - (1 - u) ** 3); b.visible = u > 0 && u < 1; b.position.set(-0.2 + d * cos(a), -0.1 + d * sin(a) - 0.75 * u * u, 0.2 * sin(i)); b.rotation.set(u * 9 + i, u * 7, u * 5); b.scale.setScalar(max(0.01, min(1, u * 8, (1 - u) * 5))); }); };
  },
  globe(g) {
    const w = group(ball(0.72, enamel(SKY))); for (let i = 0; i < 4; i++) { const m = ring(0.725, 0.034, gold); m.rotation.y = i * PI / 4; w.add(m); } for (const y of [-0.38, 0, 0.38]) { const l = ring(Math.sqrt(0.725 ** 2 - y * y), 0.034, gold, 0, y, 0); l.rotation.x = PI / 2; w.add(l); }
    const orbit = group(ring(0.96, 0.05, enamel(MINT))), moon = ball(0.13, enamel(CORAL)); orbit.add(moon); orbit.rotation.x = 1.2; orbit.rotation.y = 0.35; g.add(w, orbit); g.scale.setScalar(0.96);
    return t => { w.rotation.set(0.25, PI / 4 * t * 2, 0.2); moon.position.set(0.96 * cos(TAU * t), 0.96 * sin(TAU * t), 0); };
  },
  refresh(g) {
    const r = new THREE.Group(); for (const [from, color] of [[0.25, MINT], [0.25 + PI, CORAL]]) { const mat = enamel(color), end = from + 2.25, head = mesh(new THREE.ConeGeometry(0.33, 0.46, 40), mat); head.position.set(0.62 * cos(end + 0.18), 0.62 * sin(end + 0.18), 0); head.rotation.z = end + 0.18; r.add(arc(0.62, from, end, 0.155, mat), ball(0.155, mat, 0.62 * cos(from), 0.62 * sin(from), 0), head); }
    g.add(r); return t => { r.rotation.z = PI * 2 * ease(t); g.rotation.set(0.12, 0.45 * sin(TAU * t), 0); r.scale.setScalar(1 - 0.08 * bump(t, 0.2, 0.6)); };
  },
  tools(g) {
    const gear = (teeth, r, color) => { const s = new THREE.Shape(Array.from({ length: teeth * 4 }, (_, i) => { const a = (i + (i % 4 < 2 ? 0.18 : -0.18)) / (teeth * 4) * TAU, q = i % 4 === 1 || i % 4 === 2 ? r : r * 0.78; return new THREE.Vector2(q * cos(a), q * sin(a)); })); s.holes = [new THREE.Path().absarc(0, 0, r * 0.3, 0, TAU, true)]; return pin([s], color, { depth: 0.16, rim: r * 0.07 }); };
    const big = at(gear(8, 0.66, MINT), -0.24, 0.2), small = at(gear(6, 0.42, CORAL), 0.55, -0.52); g.add(big, small);
    return t => { big.rotation.z = TAU / 8 * 3 * t; small.rotation.z = -TAU / 6 * 3 * t + 0.3; sway(g, t, 0.42); };
  },
  book(g) {
    // A graduation cap: study and work packs.
    const board = pin([new THREE.Shape([[0, 1], [1, 0], [0, -1], [-1, 0]].map(([x, y]) => new THREE.Vector2(x * 0.92, y * 0.92)))], MINT, { depth: 0.04, rim: 0.05 }), hat = lathe([[0.001, 0], [0.5, 0], [0.53, -0.42], [0.46, -0.46], [0.001, -0.3]], enamel(DEEP)), trim = ring(0.515, 0.045, gold, 0, -0.42, 0); board.rotation.x = PI / 2; trim.rotation.x = PI / 2;
    const cord = group(rod([[0, 0], [0, -0.52]], 0.035, gold), lathe([[0.001, -0.48], [0.07, -0.5], [0.12, -0.82], [0.001, -0.82]], enamel(CORAL))); cord.position.set(0.86, 0, 0.0); const cap = group(board, hat, trim, ball(0.08, gold, 0, 0.1, 0), cord), across = rod([[0, 0.09], [0.86, 0.06]], 0.032, gold); cap.add(across); const tilt = group(cap); tilt.rotation.x = 0.55; tilt.position.y = 0.12; g.add(tilt);
    return t => { cap.rotation.y = -0.5 + 0.35 * sin(TAU * t); cord.rotation.z = 0.35 * sin(TAU * t - 0.9); tilt.position.y = 0.12 + 0.1 * sin(TAU * t); };
  },
  brain(g) {
    const head = group(block(1.44, 1.14, 0.86, 0.3, enamel(CREAM)), block(1.16, 0.66, 0.2, 0.09, enamel(DEEP), 0, 0.06, 0.4)); for (const s of [-1, 1]) head.add(at(disc(0.2, 0.16, gold), s * 0.78, 0, 0), at(disc(0.13, 0.26, enamel(CORAL)), s * 0.8, 0, 0)); head.children.slice(2).forEach(d => { d.rotation.set(0, 0, PI / 2); });
    const eyes = [-0.27, 0.27].map(x => { const e = mesh(new THREE.CapsuleGeometry(0.095, 0.1, 8, 20), lamp(MINT), x, 0.1, 0.52); head.add(e); return e; }), smile = arc(0.15, PI * 1.15, PI * 1.85, 0.034, lamp(MINT)); smile.position.set(0, -0.02, 0.53); head.add(smile, rod([[0, 0.55], [0, 0.8]], 0.05, gold)); const tip = ball(0.13, lamp(CORAL), 0, 0.86, 0); head.add(tip); head.position.y = -0.16; head.scale.setScalar(0.95); g.add(head);
    return t => { g.rotation.set(0.08 * sin(TAU * 2 * t), 0.52 * sin(TAU * t), 0.06 * sin(TAU * t)); const blink = 1 - 0.9 * (bump(t, 0.44, 0.07) + bump(t, 0.56, 0.07)); eyes.forEach(e => { e.scale.y = blink; }); tip.scale.setScalar(1 + 0.25 * sin(TAU * t * 2) ** 2); };
  },
  vpn(g) {
    const body = pin(S('M6 10.4H18A2.4 2.4 0 0 1 20.4 12.8V20A2.4 2.4 0 0 1 18 22.4H6A2.4 2.4 0 0 1 3.6 20V12.8A2.4 2.4 0 0 1 6 10.4Z'), MINT, { depth: 0.4 }), bow = group(arc(0.42, 0, PI, 0.12, gold), rod([[-0.42, 0], [-0.42, -0.42]], 0.12, gold), rod([[0.42, 0], [0.42, -0.14]], 0.12, gold)); bow.position.y = 0.42; g.add(bow, body, ball(0.13, enamel(DEEP), 0, -0.3, 0.27), rod([[0, -0.36], [0, -0.58]], 0.07, enamel(DEEP), 0.29)); const shine = glint(g, 0.66, 0.2, 0.24, 0.62);
    return t => { const open = bump(t, 0.12, 0.42); bow.position.y = 0.42 + 0.17 * open; bow.rotation.y = 0.55 * open; g.rotation.set(0.1, 0.5 * sin(TAU * t), 0); g.position.y = -0.05 - 0.04 * bump(t, 0.5, 0.12); g.scale.setScalar(0.94); shine(t); };
  },
};
function arrow(g, side) {
  const all = group(pin([remap(new THREE.Shape().absarc(0, 0, 0.8, 0, TAU), p => p.clone(), 48)], MINT)), sign = group(rod([[-0.36 * side, 0], [0.36 * side, 0]], 0.115, enamel(CREAM)), rod([[0.06 * side, 0.32], [0.38 * side, 0], [0.06 * side, -0.32]], 0.115, enamel(CREAM))); sign.position.z = 0.25; all.add(sign); g.add(all);
  return t => { const k = sin(PI * t) ** 2; g.position.x = 0.13 * side * k; all.rotation.y = 0.5 * side * k; sign.position.x = 0.12 * side * sin(TAU * 2 * t) ** 2; };
}

// ── Brand blocks and lettering ──────────────────────────────────────────────
const BRANDS = { chatgpt: ['openai', '#0fae86', '#ffffff'], claude: ['claude', '#e0734a', '#ffffff'], gemini: ['gemini', '#ffffff', '#5b7bff'], capcut: ['capcut', '#ffffff', '#15181c'], adobe: ['adobe', '#f3170f', '#ffffff'], grok: ['x', '#1b1e24', '#ffffff'], perplexity: ['perplexity', '#1c8794', '#ffffff'], discord: ['discord', '#5865f2', '#ffffff'] };
const SQUIRCLE = 'M8.4 1.8H15.6C20.2 1.8 22.2 3.8 22.2 8.4V15.6C22.2 20.2 20.2 22.2 15.6 22.2H8.4C3.8 22.2 1.8 20.2 1.8 15.6V8.4C1.8 3.8 3.8 1.8 8.4 1.8Z';
let sources = {};
for (const [slot, [file, face, ink]] of Object.entries(BRANDS)) {
  ICONS[slot] = g => {
    const svg = sources.brands[file], [x, y, w, h] = /viewBox="([\d.\s,-]+)"/.exec(svg)[1].trim().split(/[\s,]+/).map(Number), unit = max(w, h) / 1.16;
    // Gemini repeats one outline with several overlays; the first path is the shape.
    const text = file === 'gemini' ? `<svg xmlns="http://www.w3.org/2000/svg">${/<path d="[^"]+"/.exec(svg)[0]}/></svg>` : svg;
    const shapes = parse(text).map(shape => remap(shape, p => new THREE.Vector2((p.x - x - w / 2) / unit, (y + h / 2 - p.y) / unit), 10));
    const t3 = group(pin(S(SQUIRCLE, 12, 12, 12.4), face, { depth: 0.24, rim: 0.07 }), solid(shapes, 0.52, 0.012, enamel(ink), 0, 0.006)); g.add(t3); const shine = glint(g, 0.72, 0.72, 0.24, 0.12);
    return t => { sway(t3, t, 0.7, 0.16); shine(t); };
  };
}
// The shop name, one emoji per letter: CENAR in mint, STORE in coral.
[...'CENARSTORE'].forEach((letter, i) => {
  ICONS[`name_${i + 1}`] = g => {
    const color = i < 5 ? MINT : CORAL;
    const shapes = sources.font.generateShapes(letter, 1.9), box = new THREE.Box2();
    shapes.forEach(shape => shape.getPoints(8).forEach(p => box.expandByPoint(p)));
    const c = box.getCenter(new THREE.Vector2()), k = min(1.7 / (box.max.y - box.min.y), 1.72 / (box.max.x - box.min.x));
    g.add(pin(shapes.map(shape => remap(shape, p => new THREE.Vector2((p.x - c.x) * k, (p.y - c.y) * k), 14)), color, { depth: 0.24, rim: 0.085 }));
    // Each letter flips a little later than the one before it, so a wave runs along the name.
    return t => { const u = (t + 1 - i * 0.055) % 1, up = bump(u, 0.04, 0.3); g.position.y = 0.17 * up - 0.04; g.rotation.y = 0.34 * sin(TAU * t) + spin(u, 0.04, 0.34); g.rotation.x = 0.08; g.scale.setScalar(0.93); };
  };
});

// ── Stage ─────────────────────────────────────────────────────────────────
let renderer, scene, camera, environment;
function studioLight() {
  const room = new THREE.Scene(); room.background = new THREE.Color('#55625d');
  const panel = (color, power, w, h, x, y, z) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(power), side: THREE.DoubleSide })); m.position.set(x, y, z); m.lookAt(0, 0, 0); room.add(m); };
  panel('#ffffff', 9, 7, 3.5, 0, 7, 3); panel('#ffffff', 5, 2, 6, -7, 1.5, 4); panel('#ffe2c8', 6, 1.6, 6, 7, 1, 3); panel('#b8ffe8', 3, 8, 1.2, 0, -5, 5); panel('#0a1512', 1, 12, 5, 0, -7, -2); panel('#ffffff', 5, 1.1, 5, 4.2, 2.2, 8); panel('#ffffff', 3.4, 9, 2.6, 0, 6.5, 8);
  return new THREE.PMREMGenerator(renderer).fromScene(room, 0.03).texture;
}
async function init(input) {
  const logo = await new THREE.TextureLoader().loadAsync(input.logo); logo.colorSpace = THREE.SRGBColorSpace; logo.anisotropy = 8;
  sources = { brands: input.brands, logo, font: new FontLoader().parse(input.font) };
  renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true, preserveDrawingBuffer: true, premultipliedAlpha: true });
  renderer.setClearColor(0, 0); renderer.toneMapping = THREE.NeutralToneMapping; renderer.toneMappingExposure = 1.12; renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  document.body.append(renderer.domElement); environment = studioLight();
}
function stage(width, height, halfHeight, reach = 1.7) {
  renderer.setPixelRatio(1); renderer.setSize(width, height, false);
  scene = new THREE.Scene(); scene.environment = environment; scene.environmentIntensity = 0.95;
  const fov = 22; camera = new THREE.PerspectiveCamera(fov, width / height, 0.1, 100); camera.position.z = halfHeight / Math.tan(fov * PI / 360);
  const key = new THREE.DirectionalLight('#fffaf2', 2.5); key.position.set(-2.4, 4, 5); key.castShadow = true; key.shadow.mapSize.set(2048, 2048); key.shadow.radius = 5; key.shadow.bias = -0.0006; key.shadow.normalBias = 0.02; Object.assign(key.shadow.camera, { left: -reach, right: reach, top: reach, bottom: -reach, near: 0.5, far: 14 }); key.shadow.intensity = 0.55;
  const rim = new THREE.DirectionalLight('#ff9b86', 0.7); rim.position.set(4, 0.5, -1.5); scene.add(key, rim);
}
const shot = () => { renderer.render(scene, camera); return renderer.domElement.toDataURL('image/png').slice(22); };
let update;
/** Prepares one icon. Frames are then requested one at a time by position in the loop. */
function openIcon(slot, px) { stage(px, px, 1.12); const g = new THREE.Group(); update = ICONS[slot](g); scene.add(g); }

/** Banner layers: transparent, lettering and background are added by the build script. */
const SCENES = {
  home() {
    stage(1920, 1080, 2.7, 4.6); const put = (slot, scale) => { const g = new THREE.Group(), move = ICONS[slot](g), holder = group(g); holder.scale.setScalar(scale); scene.add(holder); return { holder, move }; };
    const medal = new THREE.Group(), mark = { holder: group(medal), move: badge(medal, WHOLE) }; mark.holder.scale.setScalar(1.42); scene.add(mark.holder);
    const around = ['chatgpt', 'capcut', 'discord', 'claude', 'star', 'adobe', 'book', 'rocket'].map(slot => put(slot, 0.42)), low = ['cart', 'globe', 'gift'].map((slot, i) => { const o = put(slot, 0.33); o.holder.position.set(-3.9 + i * 0.84, -2.02, 0); return o; });
    return t => { mark.holder.position.set(2.25, 0.05 + 0.06 * sin(TAU * t * 3), 0); mark.move((t * 4) % 1); around.forEach((o, i) => { const a = TAU * (i / 8 + t); o.holder.position.set(2.25 + 2.05 * cos(a), 0.05 - 0.92 * sin(a) + 0.06 * sin(TAU * (t * 3 + i / 8)), 1.5 * sin(a)); o.holder.scale.setScalar(0.4 + 0.07 * sin(a)); o.move((t * 4 + i / 8) % 1); }); low.forEach(o => o.move((t * 4) % 1)); };
  },
  work() {
    stage(1920, 1080, 2.7, 4.6); const items = ['card', 'package', 'gift'].map((slot, i) => { const g = new THREE.Group(), move = ICONS[slot](g), holder = group(g); holder.scale.setScalar(i === 1 ? 0.86 : 0.7); holder.position.set(-2.6 + i * 2.6, 0.12, 0); scene.add(holder); return move; });
    const tick = new THREE.Group(), move = ICONS.check(tick), holder = group(tick); holder.scale.setScalar(0.26); holder.position.set(-1.98, 0.68, 0.8); scene.add(holder); return t => { items.forEach(m => m((t * 2) % 1)); move((t * 2) % 1); };
  },
  done() {
    stage(1920, 1080, 2.7, 4.6); const put = (slot, scale, x, y, turn = 0) => { const g = new THREE.Group(), m = ICONS[slot](g), h = group(g); h.scale.setScalar(scale); h.position.set(x, y, 0); h.rotation.y = turn; scene.add(h); return m; };
    const moves = [put('check', 1.12, 0, 0.72), put('party', 0.95, -2.9, 0.35), put('party', 0.95, 2.9, 0.35, PI)]; return t => moves.forEach(m => m(t));
  },
  // Announcement banners: one large piece on the right with three small ones around it.
  news: () => trio(null, ['rocket', 'support', 'star']), 'news-sale': () => trio('gift', ['price', 'spark', 'party']),
  'news-new': () => trio('package', ['spark', 'cart', 'star']), 'news-note': () => trio('alert', ['clock', 'shield', 'support']),
  order() {
    stage(1920, 840, 2.1, 4.6); const put = (slot, scale, x, y, z = 0) => { const g = new THREE.Group(), m = ICONS[slot](g), h = group(g); h.scale.setScalar(scale); h.position.set(x, y, z); scene.add(h); return { h, m, y }; };
    const cart = put('cart', 1.25, 2.05, 0.1), around = [put('price', 0.42, 0.55, 0.95, -0.4), put('gift', 0.46, 3.75, -0.55, 0.6), put('star', 0.36, 3.7, 1.2, -0.4)];
    return t => { cart.m(t); around.forEach((o, i) => { o.m((t + i / 3) % 1); o.h.position.y = o.y + 0.09 * sin(TAU * (t + i / 3)); }); };
  },
};
function trio(hero, small) {
  stage(1920, 840, 2.1, 4.6); const put = (make, scale, x, y, z = 0) => { const g = new THREE.Group(), m = make(g), h = group(g); h.scale.setScalar(scale); h.position.set(x, y, z); scene.add(h); return { h, m, y }; };
  const main = put(hero ? ICONS[hero] : g => badge(g, WHOLE), hero ? 1.2 : 1.32, 2.15, 0.02), around = [[0.44, 0.35, 0.9, -0.4], [0.42, 3.9, -0.8, 0.6], [0.38, 3.85, 1.15, -0.4]].map(([scale, x, y, z], i) => put(ICONS[small[i]], scale, x, y, z));
  return t => { main.m(t); around.forEach((o, i) => { o.m((t + i / 3) % 1); o.h.position.y = o.y + 0.08 * sin(TAU * (t + i / 3)); }); };
}
function openScene(name) { update = SCENES[name](); }
function frame(t) { update(t); return shot(); }
window.studio = { init, openIcon, openScene, frame };
