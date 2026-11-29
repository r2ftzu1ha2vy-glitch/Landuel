// Landmine Duel: 3D view, input and turn presentation on top of rules.js.
// Coordinate system: three.js / glTF, right-handed, Y up, metres.
// Camera yaw 0 looks down -Z; a model's forward (its face) is local +Z.

import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { clone as cloneModel } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { placeMines, pickLive, Game } from './rules.js';

// ---------------------------------------------------------------- config
// Everything that depends on the supplied GLB files lives here.
// Values marked "derived" are measured from the loaded files at start-up, never typed in.
const CFG = {
  areaNodeName: 'Landmine_Area',      // Map.glb node 5, the invisible placement surface (derived bounds)
  mineButtonNode: 'Landmine_2',       // Landmine.glb node that the "Pressed" clip moves
  mineClip: 'Pressed',                // Landmine.glb animation, 1.0 s, button goes down at 0.5 s then returns
  clips: { idle: 'Idle', walk: 'Walk', crouchIdle: 'Crouch Idle', crouchWalk: 'Crouch Walk', step: 'Step' }, // ThePlayer_1.glb
  torsoNode: 'Torso',                 // used to centre the avatar on its own origin (derived)
  maxWalkTop: 1.5,                    // collider boxes with a top below this are floor, above are obstacles
  mineGap: 1.0,                       // free metres between two mine plates (rules choice, not from a file)
  triggerScale: 0.9,                  // trigger radius = plate radius * this
  playerScale: 2,                     // avatar size multiplier; also scales body radius, speeds and camera distances, UNTUNED
  mineScale: 2,                       // landmine size multiplier; mine radius, placement and trigger follow it, UNTUNED
  bodyRadius: 0.5,                    // collision radius against obstacles at scale 1 (my choice)
  walkSpeed: 3.4,                     // m/s, UNTUNED
  crouchSpeed: 1.5,                   // m/s, UNTUNED
  mouseSens: 0.0025,
  spawnBack: 4,                       // metres outside the area edge; the one spawn point is centred on the area's Z
  tints: [0x4db6ff, 0xff7ab8],
  names: ['You', 'AI'],
  human: 0,                           // player index of the person at the keyboard; the other index is the AI
  minMines: 32, maxMines: 128, mineStep: 4, // slider limits; (max - min) must divide by step so 128 is reachable
  fog: { color: 0xd8bc8c, density: 0.014, gust: 0.18 }, // desert haze: FogExp2 density per metre, UNTUNED; gust = +/- share the density breathes
  aiThinkSecs: 1.0,                   // pause before the AI starts walking
  aiStuckSecs: 1.5, aiStuckDist: 0.4, // AI is wedged on an obstacle if it moved less than this in that time
  aiTargetSecs: 12,                   // AI drops a target it has not reached in this time
};
const AI = 1 - CFG.human;
const PS = CFG.playerScale;
const DIST = { walk: 5.4 * PS, step: 3.6 * PS, boom: 8.5 * PS }; // camera distances, metres
const STEP = { press: 0.9, tick1: 1.25, tick2: 1.6, resolve: 2.0, safeEnd: 3.3, handover: 1.1, endDelay: 2.6 };

const $ = (id) => document.getElementById(id);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const smooth = (t) => { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); };
const angleDelta = (a, b) => Math.atan2(Math.sin(b - a), Math.cos(b - a));

// ---------------------------------------------------------------- audio
class Sfx {
  constructor() { this.ctx = null; this.muted = false; this.noise = null; }
  ensure() {
    try {
      if (!this.ctx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return false;
        this.ctx = new AC();
        const len = this.ctx.sampleRate * 2;
        this.noise = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
        const d = this.noise.getChannelData(0);
        for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
      }
      if (this.ctx.state === 'suspended') this.ctx.resume();
      return true;
    } catch { return false; }
  }
  tone(type, f0, f1, dur, vol) {
    if (this.muted || !this.ensure()) return;
    const c = this.ctx, t = c.currentTime;
    const o = c.createOscillator(), g = c.createGain();
    o.type = type; o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(Math.max(1, f1), t + dur);
    g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(c.destination); o.start(t); o.stop(t + dur + 0.02);
  }
  burst(dur, vol, f0, f1) {
    if (this.muted || !this.ensure()) return;
    const c = this.ctx, t = c.currentTime;
    const s = c.createBufferSource(); s.buffer = this.noise;
    const lp = c.createBiquadFilter(); lp.type = 'lowpass';
    lp.frequency.setValueAtTime(f0, t); lp.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
    const g = c.createGain(); g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    s.connect(lp).connect(g).connect(c.destination); s.start(t); s.stop(t + dur + 0.05);
  }
  click() { this.tone('square', 220, 70, 0.07, 0.18); this.burst(0.05, 0.25, 6000, 1500); }
  tick() { this.tone('sine', 900, 880, 0.05, 0.08); }
  safe() { this.tone('sine', 660, 660, 0.18, 0.14); setTimeout(() => this.tone('sine', 990, 990, 0.28, 0.14), 130); }
  boom() { this.tone('sine', 90, 28, 1.2, 0.7); this.burst(2.0, 0.9, 5000, 60); }
  setMuted(m) { this.muted = m; }
}
const sfx = new Sfx();

// ---------------------------------------------------------------- loading
const b64ToBuffer = (s) => {
  const bin = atob(s);
  const u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return u.buffer;
};
const gltfLoader = new GLTFLoader();
const parseGlb = (b64, label) =>
  new Promise((ok, bad) => gltfLoader.parse(b64ToBuffer(b64), '', ok, (e) => bad(new Error(`${label}: ${e && e.message ? e.message : e}`))));

function need(cond, msg) { if (!cond) throw new Error(msg); }

// ---------------------------------------------------------------- scene
const canvas = $('view');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.85;

const scene = new THREE.Scene();
const SKY = new THREE.Color(CFG.fog.color); // sky and fog share one colour so the horizon dissolves into the haze
scene.background = SKY;
scene.fog = new THREE.FogExp2(SKY, CFG.fog.density);
scene.environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.04).texture;

const camera = new THREE.PerspectiveCamera(62, 1, 0.1, 700);
const sun = new THREE.DirectionalLight(0xffe2b0, 2.0);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.camera.left = -34; sun.shadow.camera.right = 34; sun.shadow.camera.top = 34; sun.shadow.camera.bottom = -34;
sun.shadow.camera.near = 1; sun.shadow.camera.far = 160;
sun.shadow.bias = -0.0005; sun.shadow.normalBias = 0.04;
scene.add(sun, sun.target);
scene.add(new THREE.HemisphereLight(0xf0dcb8, 0x6b5a3c, 0.35));

function resize() {
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / Math.max(1, h);
  camera.updateProjectionMatrix();
}
window.addEventListener('resize', resize);
resize();

// ---------------------------------------------------------------- world data (filled by loadWorld)
const world = {
  walkBoxes: [], obstacles: [], groundBounds: null, groundTop: 0,
  area: null, mineProto: null, mineClip: null, mineRadius: 0, triggerRadius: 0,
  playerProto: null, playerClips: new Map(), playerOffset: new THREE.Vector3(),
};

function surfaceY(x, z) {
  let y = -Infinity;
  for (const b of world.walkBoxes) {
    if (x >= b.min.x && x <= b.max.x && z >= b.min.z && z <= b.max.z && b.max.y > y) y = b.max.y;
  }
  return y === -Infinity ? world.groundTop : y;
}

function pushOutOfBox(p, b, r) {
  const cx = clamp(p.x, b.min.x, b.max.x), cz = clamp(p.z, b.min.z, b.max.z);
  const dx = p.x - cx, dz = p.z - cz, d2 = dx * dx + dz * dz;
  if (d2 > r * r) return;
  if (d2 > 1e-9) { const d = Math.sqrt(d2); p.x = cx + (dx / d) * r; p.z = cz + (dz / d) * r; return; }
  const l = p.x - b.min.x, rt = b.max.x - p.x, t = p.z - b.min.z, bt = b.max.z - p.z, m = Math.min(l, rt, t, bt);
  if (m === l) p.x = b.min.x - r; else if (m === rt) p.x = b.max.x + r; else if (m === t) p.z = b.min.z - r; else p.z = b.max.z + r;
}

function resolveWorld(p) {
  const g = world.groundBounds;
  p.x = clamp(p.x, g.min.x + 1, g.max.x - 1);
  p.z = clamp(p.z, g.min.z + 1, g.max.z - 1);
  for (const o of world.obstacles) pushOutOfBox(p, o.box, CFG.bodyRadius * PS);
}

async function loadWorld() {
  const A = window.__ASSETS;
  need(A && A.map && A.player && A.mine, 'embedded assets are missing');
  const [map, player, mine] = await Promise.all([parseGlb(A.map, 'Map.glb'), parseGlb(A.player, 'ThePlayer_1.glb'), parseGlb(A.mine, 'Landmine.glb')]);

  // map
  map.scene.updateMatrixWorld(true);
  const areaNode = map.scene.getObjectByName(CFG.areaNodeName);
  need(areaNode, `Map.glb has no node named ${CFG.areaNodeName}`);
  const ab = new THREE.Box3().setFromObject(areaNode);
  need(isFinite(ab.min.x) && ab.max.x - ab.min.x > 2 && ab.max.z - ab.min.z > 2, 'landmine area bounds are not usable');
  world.area = ab;
  const colliders = [];
  map.scene.traverse((o) => { if (o.userData && o.userData.collision === true) colliders.push({ name: o.name, box: new THREE.Box3().setFromObject(o) }); });
  need(colliders.length > 0, 'Map.glb has no collision nodes');
  for (const c of colliders) (c.box.max.y <= CFG.maxWalkTop ? world.walkBoxes : world.obstacles).push(c.box.max.y <= CFG.maxWalkTop ? c.box : c);
  need(world.walkBoxes.length > 0, 'no floor colliders found in Map.glb');
  world.groundBounds = new THREE.Box3();
  for (const b of world.walkBoxes) world.groundBounds.union(b);
  world.groundTop = Math.max(...world.walkBoxes.map((b) => b.max.y));
  map.scene.traverse((o) => {
    if (!o.isMesh) return;
    const hidden = o.material.transparent && o.material.opacity < 0.05; // authored invisible (the area plane)
    o.castShadow = !hidden; o.receiveShadow = !hidden;
    if (hidden) o.raycast = () => {};
  });
  scene.add(map.scene);

  // mine
  mine.scene.updateMatrixWorld(true);
  const mb = new THREE.Box3().setFromObject(mine.scene);
  const ms = mb.getSize(new THREE.Vector3());
  world.mineRadius = (Math.max(ms.x, ms.z) / 2) * CFG.mineScale; // measured at scale 1, then scaled
  world.triggerRadius = world.mineRadius * CFG.triggerScale;
  world.mineClip = THREE.AnimationClip.findByName(mine.animations, CFG.mineClip);
  need(world.mineClip, `Landmine.glb has no ${CFG.mineClip} animation`);
  need(mine.scene.getObjectByName(CFG.mineButtonNode), `Landmine.glb has no ${CFG.mineButtonNode} node`);
  mine.scene.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  world.mineProto = mine.scene;

  // player
  player.scene.updateMatrixWorld(true);
  const pb = new THREE.Box3().setFromObject(player.scene);
  const torso = player.scene.getObjectByName(CFG.torsoNode);
  need(torso, `ThePlayer_1.glb has no ${CFG.torsoNode} node`);
  const tp = torso.getWorldPosition(new THREE.Vector3());
  world.playerOffset.set(-tp.x, -pb.min.y, -tp.z);
  for (const name of Object.values(CFG.clips)) {
    const clip = THREE.AnimationClip.findByName(player.animations, name);
    need(clip, `ThePlayer_1.glb has no "${name}" animation`);
    world.playerClips.set(name, clip);
  }
  world.playerProto = player.scene;

  // ground tint for the area is left as authored; sky and fog share CFG.fog.color
  return { colliders: colliders.length, area: ab };
}

// ---------------------------------------------------------------- mines
class Mine {
  constructor(index, spec) {
    this.index = index;
    this.x = spec.x; this.z = spec.z;
    this.state = 'armed'; // armed | pressed | cleared | exploded
    this.root = world.mineProto.clone(true);
    this.y = surfaceY(spec.x, spec.z);
    this.root.position.set(spec.x, this.y, spec.z);
    this.root.rotation.y = spec.yaw;
    this.root.scale.setScalar(CFG.mineScale);
    this.button = this.root.getObjectByName(CFG.mineButtonNode);
    this.mixer = null; this.action = null; this.held = false; this.ownMat = false;
    scene.add(this.root);
  }
  press() {
    this.mixer = this.mixer || new THREE.AnimationMixer(this.root);
    this.action = this.mixer.clipAction(world.mineClip);
    this.action.setLoop(THREE.LoopOnce, 1);
    this.action.reset().play();
    this.held = false; this.state = 'pressed';
  }
  update(dt) {
    if (!this.mixer) return;
    this.mixer.update(dt);
    if (!this.held && this.action.time >= world.mineClip.duration * 0.5) { this.action.paused = true; this.held = true; }
  }
  glow(hex, intensity) {
    if (!this.ownMat) { this.button.material = this.button.material.clone(); this.ownMat = true; }
    this.button.material.color.set(hex);
    this.button.material.emissive.set(hex);
    this.button.material.emissiveIntensity = intensity;
  }
  dispose() { scene.remove(this.root); if (this.ownMat) this.button.material.dispose(); }
}

// ---------------------------------------------------------------- avatars
class Avatar {
  constructor(index) {
    this.index = index;
    this.group = new THREE.Group();
    this.group.rotation.order = 'YXZ';
    this.group.scale.setScalar(PS);
    this.model = cloneModel(world.playerProto);
    this.model.position.copy(world.playerOffset);
    this.group.add(this.model);
    this.model.traverse((o) => {
      if (!o.isMesh) return;
      o.castShadow = true; o.receiveShadow = true;
      o.material = o.material.clone();
      if (o.name !== 'face' && o.name !== 'Head') o.material.color.set(CFG.tints[index]);
    });
    this.mixer = new THREE.AnimationMixer(this.model);
    this.actions = {};
    for (const [name, clip] of world.playerClips) this.actions[name] = this.mixer.clipAction(clip);
    this.current = null;
    this.pos = { x: 0, z: 0 };
    this.yaw = 0;
    this.crouch = false;
    this.fly = null; // knocked out by an explosion
    scene.add(this.group);
    this.play(CFG.clips.idle, { fade: 0 });
  }
  play(name, { once = false, fade = 0.2, timeScale = 1 } = {}) {
    const next = this.actions[name];
    if (!next) return;
    if (this.current === name && !once) { next.timeScale = timeScale; return; }
    const prev = this.current ? this.actions[this.current] : null;
    next.reset();
    next.setLoop(once ? THREE.LoopOnce : THREE.LoopRepeat, Infinity);
    next.clampWhenFinished = once;
    next.timeScale = timeScale;
    if (fade > 0) next.fadeIn(fade);
    next.play();
    if (prev && prev !== next) fade > 0 ? prev.fadeOut(fade) : prev.stop();
    this.current = name;
  }
  /** Make this the one visible avatar, standing at (x, z) in a clean idle state. */
  show(x, z, yaw) {
    this.group.visible = true;
    this.mixer.timeScale = 1;
    this.crouch = false;
    this.place(x, z, yaw);
    resolveWorld(this.pos);
    this.sync(1);
    this.play(CFG.clips.idle, { fade: 0 });
  }
  hide() { this.group.visible = false; }
  place(x, z, yaw) {
    this.pos.x = x; this.pos.z = z; this.yaw = yaw; this.fly = null;
    this.group.rotation.set(0, yaw, 0);
    this.sync(1);
  }
  sync(k = 1) {
    const y = surfaceY(this.pos.x, this.pos.z) - 0.02;
    this.group.position.x = this.pos.x;
    this.group.position.z = this.pos.z;
    this.group.position.y = k >= 1 ? y : THREE.MathUtils.lerp(this.group.position.y, y, k);
  }
  knockOut(fromX, fromZ) {
    let dx = this.pos.x - fromX, dz = this.pos.z - fromZ;
    const d = Math.hypot(dx, dz) || 1; dx /= d; dz /= d;
    this.fly = { vy: 11 * Math.sqrt(PS), vx: dx * 3.5 * PS, vz: dz * 3.5 * PS, spin: 7, landed: false };
    this.mixer.timeScale = 0;
  }
  update(dt) {
    this.mixer.update(dt);
    if (this.fly && !this.fly.landed) {
      const f = this.fly, g = this.group;
      f.vy -= 24 * dt;
      g.position.x += f.vx * dt; g.position.z += f.vz * dt; g.position.y += f.vy * dt;
      g.rotation.x -= f.spin * dt;
      this.pos.x = g.position.x; this.pos.z = g.position.z;
      const floor = surfaceY(g.position.x, g.position.z);
      if (g.position.y <= floor + 0.25 * PS && f.vy < 0) { g.position.y = floor + 0.25 * PS; g.rotation.x = -Math.PI / 2; f.landed = true; }
    }
  }
}

// ---------------------------------------------------------------- explosion
function glowTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const g = c.getContext('2d');
  const r = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  r.addColorStop(0, 'rgba(255,255,255,1)'); r.addColorStop(0.35, 'rgba(255,255,255,0.7)'); r.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = r; g.fillRect(0, 0, 64, 64);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}
const GLOW = glowTexture();

class Explosion {
  constructor(x, y, z) {
    this.t = 0; this.done = false; this.fxGone = false;
    this.nFire = 150; this.nSmoke = 60;
    const K = CFG.mineScale; // explosion grows with the mine
    this.K = K;
    this.fire = this.makePoints(this.nFire, 1.25 * K, THREE.AdditiveBlending, true);
    this.smoke = this.makePoints(this.nSmoke, 4.2 * K, THREE.NormalBlending, false);
    this.smoke.points.material.color.set(0x2b2825); this.smoke.points.material.opacity = 0.6;
    for (let i = 0; i < this.nFire; i++) {
      const a = Math.random() * Math.PI * 2, e = Math.random() * 1.1, s = 3 + Math.random() * 11;
      this.fire.vel[i * 3] = Math.cos(a) * Math.cos(e) * s * 0.8;
      this.fire.vel[i * 3 + 1] = Math.sin(e) * s + 2;
      this.fire.vel[i * 3 + 2] = Math.sin(a) * Math.cos(e) * s * 0.8;
      this.fire.life[i] = 0.5 + Math.random() * 0.9;
    }
    for (let i = 0; i < this.nSmoke; i++) {
      const a = Math.random() * Math.PI * 2, s = 1 + Math.random() * 4;
      this.smoke.vel[i * 3] = Math.cos(a) * s; this.smoke.vel[i * 3 + 1] = 2 + Math.random() * 5; this.smoke.vel[i * 3 + 2] = Math.sin(a) * s;
      this.smoke.life[i] = 1.4 + Math.random() * 1.8;
    }
    for (const sys of [this.fire, this.smoke]) for (let i = 0; i < sys.vel.length; i++) sys.vel[i] *= K;
    for (const sys of [this.fire, this.smoke]) {
      const n = sys.life.length;
      for (let i = 0; i < n; i++) { sys.pos[i * 3] = x; sys.pos[i * 3 + 1] = y + 0.3; sys.pos[i * 3 + 2] = z; }
      sys.points.geometry.attributes.position.needsUpdate = true;
    }
    this.light = new THREE.PointLight(0xff9a3c, 220 * K * K, 40 * K, 2); this.light.position.set(x, y + 1.2, z);
    this.ring = new THREE.Mesh(new THREE.RingGeometry(0.6, 0.9, 64), new THREE.MeshBasicMaterial({ color: 0xffd9a0, transparent: true, side: THREE.DoubleSide, depthWrite: false }));
    this.ring.rotation.x = -Math.PI / 2; this.ring.position.set(x, y + 0.06, z);
    this.scorch = new THREE.Mesh(new THREE.CircleGeometry(1.7 * K, 40), new THREE.MeshBasicMaterial({ color: 0x0d0c0a, transparent: true, opacity: 0.85, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 }));
    this.scorch.rotation.x = -Math.PI / 2; this.scorch.position.set(x, y + 0.03, z);
    scene.add(this.light, this.ring, this.scorch);
  }
  makePoints(n, size, blending, colored) {
    const geo = new THREE.BufferGeometry();
    const pos = new Float32Array(n * 3);
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    let col = null;
    if (colored) { col = new Float32Array(n * 3); geo.setAttribute('color', new THREE.BufferAttribute(col, 3)); }
    const mat = new THREE.PointsMaterial({ size, map: GLOW, transparent: true, depthWrite: false, blending, vertexColors: colored, sizeAttenuation: true });
    const points = new THREE.Points(geo, mat); points.frustumCulled = false; scene.add(points);
    return { points, pos, col, vel: new Float32Array(n * 3), life: new Float32Array(n) };
  }
  update(dt) {
    this.t += dt;
    for (const [sys, drag, grav] of [[this.fire, 1.6, -5], [this.smoke, 0.9, 0.6]]) {
      const n = sys.life.length, k = Math.exp(-drag * dt);
      for (let i = 0; i < n; i++) {
        sys.vel[i * 3] *= k; sys.vel[i * 3 + 1] = sys.vel[i * 3 + 1] * k + grav * dt; sys.vel[i * 3 + 2] *= k;
        sys.pos[i * 3] += sys.vel[i * 3] * dt; sys.pos[i * 3 + 1] += sys.vel[i * 3 + 1] * dt; sys.pos[i * 3 + 2] += sys.vel[i * 3 + 2] * dt;
        if (sys.col) {
          const a = clamp(1 - this.t / sys.life[i], 0, 1);
          sys.col[i * 3] = a * 0.5; sys.col[i * 3 + 1] = a * a * 0.2; sys.col[i * 3 + 2] = a * a * a * 0.05;
        }
      }
      sys.points.geometry.attributes.position.needsUpdate = true;
      if (sys.col) sys.points.geometry.attributes.color.needsUpdate = true;
    }
    this.smoke.points.material.opacity = 0.6 * clamp(1 - (this.t - 0.4) / 3.0, 0, 1);
    this.light.intensity = 220 * this.K * this.K * Math.exp(-this.t * 5);
    const rs = 1 + this.t * 26;
    this.ring.scale.setScalar(rs * this.K); this.ring.material.opacity = clamp(1 - this.t / 0.7, 0, 1);
    if (this.t > 3.6) this.done = true;
  }
  /** Frees particles, light and ring. The scorch mark stays until the match is cleared. */
  disposeFx() {
    if (this.fxGone) return;
    this.fxGone = true;
    for (const sys of [this.fire, this.smoke]) { scene.remove(sys.points); sys.points.geometry.dispose(); sys.points.material.dispose(); }
    scene.remove(this.light, this.ring); this.ring.geometry.dispose(); this.ring.material.dispose();
  }
  disposeAll() { this.disposeFx(); scene.remove(this.scorch); this.scorch.geometry.dispose(); this.scorch.material.dispose(); }
}

// ---------------------------------------------------------------- camera rig
const rig = { yaw: -Math.PI / 2, pitch: 0.42, dist: DIST.walk, wantDist: DIST.walk, target: new THREE.Vector3(), shake: 0 };
const input = { keys: new Set(), dragging: false, locked: false };

function updateCamera(dt, focus) {
  rig.target.lerp(focus, 1 - Math.exp(-dt * 6));
  rig.dist += (rig.wantDist - rig.dist) * (1 - Math.exp(-dt * 4));
  const cp = Math.cos(rig.pitch);
  const off = new THREE.Vector3(Math.sin(rig.yaw) * cp, Math.sin(rig.pitch), Math.cos(rig.yaw) * cp).multiplyScalar(rig.dist);
  const look = rig.target.clone(); look.y += 1.2 * PS;
  camera.position.copy(look).add(off);
  const floor = surfaceY(camera.position.x, camera.position.z) + 0.35;
  if (camera.position.y < floor) camera.position.y = floor;
  if (rig.shake > 0.001) {
    camera.position.x += (Math.random() - 0.5) * rig.shake * 0.5;
    camera.position.y += (Math.random() - 0.5) * rig.shake * 0.5;
    rig.shake *= Math.exp(-dt * 2.6);
  }
  camera.lookAt(look);
  sun.position.set(look.x + 28, look.y + 46, look.z + 18);
  sun.target.position.copy(look);
}

// ---------------------------------------------------------------- the duel
const duel = {
  phase: 'menu', // menu | turn | step | handover | over
  game: null, mines: [], avatars: [], pres: null, t: 0, explosions: [], cfg: { count: 120, live: 6 },
  focusAv: null, // avatar the camera follows; changes only when a new turn starts
  ai: null,      // AI walking state during the AI's turn, otherwise null
};

function clearWorld() {
  for (const m of duel.mines) m.dispose();
  for (const a of duel.avatars) { scene.remove(a.group); }
  for (const e of duel.explosions) e.disposeAll();
  duel.mines = []; duel.avatars = []; duel.explosions = []; duel.pres = null; duel.focusAv = null; duel.ai = null;
}

function randomSeed() { const a = new Uint32Array(2); crypto.getRandomValues(a); return a; }

function startMatch(count, live) {
  if (!Number.isInteger(count) || count < CFG.minMines || count > CFG.maxMines) throw new RangeError(`mine count must be ${CFG.minMines} to ${CFG.maxMines}`);
  clearWorld();
  const seeds = randomSeed();
  const a = world.area;
  const specs = placeMines({
    seed: seeds[0], count, minX: a.min.x, maxX: a.max.x, minZ: a.min.z, maxZ: a.max.z,
    footprintRadius: world.mineRadius, gap: CFG.mineGap,
  });
  const liveSet = pickLive({ seed: seeds[1], count, live });
  duel.game = new Game({ mineCount: count, liveSet, firstPlayer: 0 });
  duel.mines = specs.map((s, i) => new Mine(i, s));
  duel.avatars = [0, 1].map((i) => { const av = new Avatar(i); av.hide(); return av; }); // enterTurn shows exactly one
  rig.pitch = 0.42; rig.wantDist = DIST.walk;
  $('end').hidden = true; $('menu').hidden = true; $('hud').hidden = false;
  enterTurn();
}

function active() { return duel.avatars[duel.game.turn]; }
const isAi = (p) => p === AI;

function spawnPoint() {
  const a = world.area;
  return { x: a.min.x - CFG.spawnBack, z: (a.min.z + a.max.z) / 2 };
}

/** One player on the field at a time: the other avatar is hidden, the walker starts at the spawn, the camera cuts to it. */
function enterTurn() {
  duel.phase = 'turn';
  const p = duel.game.turn;
  for (const a of duel.avatars) a.hide();
  const av = duel.avatars[p], sp = spawnPoint();
  av.show(sp.x, sp.z, Math.PI / 2);
  duel.focusAv = av;
  rig.yaw = -Math.PI / 2; rig.wantDist = DIST.walk;
  rig.target.set(av.pos.x, av.group.position.y, av.pos.z); // cut, not glide, so nothing appears to teleport
  duel.ai = isAi(p) ? { think: CFG.aiThinkSecs, target: null, targetT: 0, stuckT: 0, mark: { x: av.pos.x, z: av.pos.z } } : null;
  if (isAi(p)) banner('AI turn', 'watch it walk. you are spectating', 'turn', 1.7);
  else banner('Your turn', 'walk onto any landmine', 'turn', 1.7);
  updateHud();
}

function beginStep(mine) {
  const g = duel.game;
  const res = g.resolve(g.turn, mine.index); // throws if illegal; nothing is mutated yet
  duel.phase = 'step';
  const av = duel.avatars[res.player];
  duel.pres = { res, mine, av, t: 0, from: { x: av.pos.x, z: av.pos.z }, pressed: false, t1: false, t2: false, resolved: false, finished: false };
  av.crouch = false;
  av.play(CFG.clips.step, { once: true, fade: 0.25 });
  rig.wantDist = DIST.step;
  updateHud();
}

function updateStep(dt) {
  // P.av is the avatar that stepped. active() must not be used here: apply() flips the turn at resolve time,
  // which used to make the other player's avatar jump onto this mine.
  const P = duel.pres, av = P.av, m = P.mine;
  P.t += dt;
  const k = smooth(P.t / 0.4);
  av.pos.x = THREE.MathUtils.lerp(P.from.x, m.x, k);
  av.pos.z = THREE.MathUtils.lerp(P.from.z, m.z, k);
  av.sync(1);
  if (!P.pressed && P.t >= STEP.press) { P.pressed = true; m.press(); sfx.click(); }
  if (!P.t1 && P.t >= STEP.tick1) { P.t1 = true; sfx.tick(); }
  if (!P.t2 && P.t >= STEP.tick2) { P.t2 = true; sfx.tick(); }
  if (!P.resolved && P.t >= STEP.resolve) {
    P.resolved = true;
    const g = duel.game;
    g.apply(P.res);
    if (P.res.boom) detonate(m, P.res.player);
    else { m.state = 'cleared'; m.glow(0x39d06f, 1.6); sfx.safe(); banner('Click', 'dud. it was safe', 'safe', 1.4); updateHud(); }
  }
  if (P.resolved && !P.res.boom && P.t >= STEP.safeEnd) {
    P.finished = true;
    av.play(CFG.clips.idle, { fade: 0.35 });
    duel.pres = null;
    duel.phase = 'handover'; duel.t = 0;
    rig.wantDist = DIST.walk;
    updateHud();
  }
  if (P.resolved && P.res.boom && P.t >= STEP.resolve + STEP.endDelay) { P.finished = true; duel.pres = null; showEnd(); }
}

function detonate(m, player) {
  m.state = 'exploded';
  m.root.visible = false;
  const ex = new Explosion(m.x, m.y, m.z);
  duel.explosions.push(ex);
  duel.avatars[player].knockOut(m.x, m.z);
  rig.shake = 1.6; rig.wantDist = DIST.boom;
  sfx.boom();
  const f = $('flash'); f.style.transition = 'none'; f.style.opacity = '0.6';
  requestAnimationFrame(() => { f.style.transition = 'opacity 0.7s ease-out'; f.style.opacity = '0'; });
  banner('Boom', player === CFG.human ? 'you hit a live mine' : 'the AI hit a live mine', 'boom', 2.6);
  // reveal every other live mine so both players see what they were gambling on
  for (const i of duel.game.liveSet) {
    const o = duel.mines[i];
    if (o !== m) o.glow(0xff2a1a, 2.4);
  }
  updateHud();
}

function showEnd() {
  duel.phase = 'over';
  const g = duel.game;
  const youWon = g.winner === CFG.human;
  $('endEyebrow').textContent = 'Detonation';
  $('endWho').innerHTML = `<em style="color:${g.winner === 0 ? 'var(--p1)' : 'var(--p2)'}">${CFG.names[g.winner]}</em> ${youWon ? 'win' : 'wins'}`;
  $('endText').textContent = `${youWon ? 'The AI' : 'You'} stepped on a live mine after ${g.cleared.size} safe ${g.cleared.size === 1 ? 'click' : 'clicks'}. ${g.liveCount} of the ${g.mineCount} mines were live.`;
  $('end').hidden = false;
}

// ---------------------------------------------------------------- HUD
let bannerTimer = 0;
function banner(title, sub, kind, secs) {
  const el = $('banner');
  el.className = `${kind} show`;
  el.innerHTML = `${title}<small>${sub}</small>`;
  clearTimeout(bannerTimer);
  bannerTimer = setTimeout(() => el.classList.remove('show'), secs * 1000);
}
function setPrompt(t) { $('prompt').textContent = t; }

function updateHud() {
  const g = duel.game;
  if (!g) return;
  $('sUnpressed').textContent = String(g.unpressed);
  $('sLive').textContent = String(g.liveCount);
  $('sRisk').textContent = g.over ? '-' : `${(g.risk * 100).toFixed(1)}%`;
  // while a step is playing out, the player who stepped is still the actor even though apply() may have flipped the turn
  const actor = duel.phase === 'step' && duel.pres ? duel.pres.res.player : g.turn;
  for (const i of [0, 1]) {
    const chip = document.querySelector(`.chip[data-p="${i}"]`);
    const isTurn = !g.over && actor === i;
    chip.classList.toggle('active', isTurn);
    let role = 'Spectating';
    if (g.over) role = g.winner === i ? 'Winner' : 'Detonated';
    else if (isTurn) role = duel.phase === 'step' ? 'Stepping' : 'Walking';
    $(`role${i}`).textContent = role;
  }
  const youActor = actor === CFG.human;
  if (g.over) setPrompt(duel.phase === 'over' ? (g.winner === CFG.human ? 'You win.' : 'The AI wins.') : (g.loser === CFG.human ? 'Live mine. You are out.' : 'Live mine. The AI is out.'));
  else if (duel.phase === 'turn') setPrompt(youActor ? 'Your turn: walk onto any landmine.' : 'The AI is walking. You are spectating.');
  else if (duel.phase === 'step') setPrompt(youActor ? 'You are standing on a landmine...' : 'The AI is standing on a landmine...');
  else if (duel.phase === 'handover') setPrompt(g.turn === CFG.human ? 'Safe. You are up next.' : 'Safe. The AI is up next.');
}

// ---------------------------------------------------------------- per-frame
/** Walk `av` toward the direction (dx, dz) (any length, normalised here), animate it, return whether it moved. */
function moveAvatar(av, dx, dz, dt) {
  const len = Math.hypot(dx, dz);
  const moving = len > 0.001;
  if (moving) {
    dx /= len; dz /= len;
    const speed = (av.crouch ? CFG.crouchSpeed : CFG.walkSpeed) * PS;
    av.pos.x += dx * speed * dt; av.pos.z += dz * speed * dt;
    resolveWorld(av.pos);
    av.yaw += angleDelta(av.yaw, Math.atan2(dx, dz)) * (1 - Math.exp(-dt * 14));
  }
  av.group.rotation.y = av.yaw;
  av.sync(1);
  const name = av.crouch ? (moving ? CFG.clips.crouchWalk : CFG.clips.crouchIdle) : (moving ? CFG.clips.walk : CFG.clips.idle);
  av.play(name, { timeScale: moving ? (av.crouch ? 0.9 : 1.25) : 1 });
  return moving;
}

/** Start a step on the first armed mine whose plate the avatar's centre is on. Returns true if a step began. */
function triggerCheck(av) {
  const tr2 = world.triggerRadius * world.triggerRadius;
  for (const m of duel.mines) {
    if (m.state !== 'armed') continue;
    const ddx = m.x - av.pos.x, ddz = m.z - av.pos.z;
    if (ddx * ddx + ddz * ddz <= tr2) { beginStep(m); return true; }
  }
  return false;
}

function controlStep(dt) {
  const av = active(), keys = input.keys;
  const ix = (keys.has('KeyD') || keys.has('ArrowRight') ? 1 : 0) - (keys.has('KeyA') || keys.has('ArrowLeft') ? 1 : 0);
  const iz = (keys.has('KeyW') || keys.has('ArrowUp') ? 1 : 0) - (keys.has('KeyS') || keys.has('ArrowDown') ? 1 : 0);
  const dx = -Math.sin(rig.yaw) * iz + Math.cos(rig.yaw) * ix;
  const dz = -Math.cos(rig.yaw) * iz - Math.sin(rig.yaw) * ix;
  moveAvatar(av, dx, dz, dt);
  triggerCheck(av);
}

/** The AI is blind: it never reads liveSet. It picks a random armed mine and walks to it like a player would. */
function randomArmedMine() {
  const armed = duel.mines.filter((m) => m.state === 'armed');
  return armed.length ? armed[Math.floor(Math.random() * armed.length)] : null;
}

function aiControl(dt) {
  const av = active(), S = duel.ai;
  if (S.think > 0) { S.think -= dt; moveAvatar(av, 0, 0, dt); return; }
  S.targetT += dt; S.stuckT += dt;
  if (!S.target || S.target.state !== 'armed' || S.targetT > CFG.aiTargetSecs) {
    S.target = randomArmedMine(); S.targetT = 0; S.stuckT = 0; S.mark.x = av.pos.x; S.mark.z = av.pos.z;
    if (!S.target) return;
  }
  moveAvatar(av, S.target.x - av.pos.x, S.target.z - av.pos.z, dt);
  if (S.stuckT >= CFG.aiStuckSecs) {
    if (Math.hypot(av.pos.x - S.mark.x, av.pos.z - S.mark.z) < CFG.aiStuckDist) S.target = null; // wedged on an obstacle, choose again
    S.stuckT = 0; S.mark.x = av.pos.x; S.mark.z = av.pos.z;
  }
  triggerCheck(av);
}

let last = performance.now();
function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  if (duel.game) {
    if (duel.phase === 'turn') { if (duel.ai) aiControl(dt); else controlStep(dt); }
    else if (duel.phase === 'step') updateStep(dt);
    else if (duel.phase === 'handover') { duel.t += dt; if (duel.t >= STEP.handover) enterTurn(); }
    for (const a of duel.avatars) a.update(dt);
    for (const m of duel.mines) m.update(dt);
    for (const e of duel.explosions) { if (!e.fxGone) { e.update(dt); if (e.done) e.disposeFx(); } }
    // desert haze breathes slowly; two out-of-phase sines so it does not read as a metronome
    scene.fog.density = CFG.fog.density * (1 + CFG.fog.gust * (Math.sin(now * 0.00035) * 0.65 + Math.sin(now * 0.00091) * 0.35));
    // camera follows the one visible avatar; whoever is not walking spectates this view
    const focusAv = duel.game.over && duel.game.loser != null ? duel.avatars[duel.game.loser] : duel.focusAv;
    const focus = new THREE.Vector3(focusAv.pos.x, focusAv.group.position.y, focusAv.pos.z);
    updateCamera(dt, focus);
  } else {
    // menu backdrop: slow orbit over the map
    rig.yaw += dt * 0.08;
    updateCamera(dt, new THREE.Vector3(0, world.groundTop || 0, 0));
    rig.wantDist = 44; rig.pitch = 0.5;
  }
  renderer.render(scene, camera);
}

// ---------------------------------------------------------------- input
window.addEventListener('keydown', (e) => {
  if (e.target instanceof HTMLInputElement) return;
  if (['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) e.preventDefault();
  if (e.repeat) return;
  input.keys.add(e.code);
  if (e.code === 'KeyC' && duel.phase === 'turn' && !duel.ai) active().crouch = !active().crouch;
  if (e.code === 'KeyM') toggleMute();
});
window.addEventListener('keyup', (e) => input.keys.delete(e.code));
window.addEventListener('blur', () => { input.keys.clear(); input.dragging = false; });
canvas.addEventListener('mousedown', () => { input.dragging = true; canvas.focus(); });
window.addEventListener('mouseup', () => { input.dragging = false; });
canvas.addEventListener('click', () => {
  if (duel.phase === 'menu') return;
  try { const r = canvas.requestPointerLock(); if (r && r.catch) r.catch(() => {}); } catch { /* drag-to-look still works */ }
});
document.addEventListener('pointerlockchange', () => { input.locked = document.pointerLockElement === canvas; });
window.addEventListener('mousemove', (e) => {
  if (!(input.locked || input.dragging)) return;
  rig.yaw -= e.movementX * CFG.mouseSens;
  rig.pitch = clamp(rig.pitch + e.movementY * CFG.mouseSens, -0.15, 1.3);
});

function toggleMute() {
  sfx.setMuted(!sfx.muted);
  const b = $('btnMute');
  b.textContent = sfx.muted ? 'Sound off' : 'Sound on';
  b.setAttribute('aria-pressed', String(sfx.muted));
}

// ---------------------------------------------------------------- menu wiring
function odds() {
  const c = Number($('inCount').value), l = Number($('inLive').value);
  $('outCount').textContent = String(c); $('outLive').textContent = String(l);
  $('odds').textContent = `First step: ${l} in ${c} is live (${((l / c) * 100).toFixed(1)}%). It climbs as duds are cleared.`;
}
function syncLiveMax() {
  const c = Number($('inCount').value);
  $('inLive').max = String(Math.max(1, Math.min(30, Math.floor(c / 3))));
  if (Number($('inLive').value) > Number($('inLive').max)) $('inLive').value = $('inLive').max;
  odds();
}
$('inCount').min = String(CFG.minMines); $('inCount').max = String(CFG.maxMines); $('inCount').step = String(CFG.mineStep);
$('inCount').value = String(clamp(Number($('inCount').value), CFG.minMines, CFG.maxMines));
$('inCount').addEventListener('input', syncLiveMax);
$('inLive').addEventListener('input', odds);
syncLiveMax();

function launch() {
  sfx.ensure();
  const count = clamp(Math.round(Number($('inCount').value)), CFG.minMines, CFG.maxMines), live = Number($('inLive').value);
  duel.cfg = { count, live };
  try { startMatch(count, live); }
  catch (err) { const m = $('loadMsg'); m.className = 'err'; m.textContent = `Could not start: ${err.message}`; $('menu').hidden = false; $('hud').hidden = true; duel.game = null; }
}
$('btnStart').addEventListener('click', launch);
$('btnAgain').addEventListener('click', () => { sfx.ensure(); try { startMatch(duel.cfg.count, duel.cfg.live); } catch (err) { $('endText').textContent = err.message; } });
$('btnToMenu').addEventListener('click', toMenu);
$('btnMenu').addEventListener('click', toMenu);
$('btnMute').addEventListener('click', toggleMute);
function toMenu() {
  if (document.pointerLockElement) document.exitPointerLock();
  clearWorld(); duel.game = null; duel.phase = 'menu';
  $('end').hidden = true; $('hud').hidden = true; $('menu').hidden = false;
  rig.pitch = 0.5; rig.wantDist = 44;
}

// ---------------------------------------------------------------- boot
(async function boot() {
  const msg = $('loadMsg');
  try {
    msg.textContent = 'Reading Map, Landmine and ThePlayer_1...';
    const info = await loadWorld();
    msg.textContent = `Ready. ${info.colliders} colliders, mine plate radius ${world.mineRadius.toFixed(3)} m.`;
    $('btnStart').disabled = false; $('btnStart').textContent = 'Start duel';
    rig.pitch = 0.5; rig.wantDist = 44; rig.target.set(0, world.groundTop, 0);
  } catch (err) {
    msg.className = 'err'; msg.textContent = `Load failed: ${err.message}`;
    $('btnStart').textContent = 'Unavailable';
    console.error(err);
  }
  requestAnimationFrame(frame);
  if (new URLSearchParams(location.search).has('debug')) {
    window.__duel = {
      duel, world, rig, THREE,
      start: (c, l) => { $('inCount').value = c; syncLiveMax(); $('inLive').value = l; odds(); launch(); },
      stepOn: (i) => { const av = active(); av.pos.x = duel.mines[i].x; av.pos.z = duel.mines[i].z; },
      live: () => [...duel.game.liveSet],
    };
  }
})();
