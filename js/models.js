// 3D aircraft viewers. Every <div class="viewer" data-model="..."> on a page becomes a model you can turn.
// Model axes (metres): x = right wing, y = up, nose = -z.
import * as T from 'three';
import { GLTFLoader } from './three/loaders/GLTFLoader.js';
import { toCreasedNormals } from './three/utils/BufferGeometryUtils.js';
import { MeshoptDecoder } from './three/libs/meshopt_decoder.module.js';

const still = matchMedia('(prefers-reduced-motion: reduce)');
const lite = matchMedia('(max-width: 760px), (pointer: coarse)').matches;
const XRAY = 2; // layer that holds the see-through version of SR-27
const PROP_SPEED = 30; // radians a second

// w, h = metres that must fit across and down the view; az, el = starting camera angle (az 0 looks at the nose);
// y, z = the point the camera looks at; floor, shade = height and size of the shadow.
const AIRCRAFT = {
  sr27: { load: loadSr27, w: 2.3, h: 0.95, az: -34, el: 20, y: -0.02, z: 0.14, floor: -0.3, shade: [1.7, 1] },
  y6: { load: () => loadCopter('models/y6.glb'), w: 1.62, h: 0.86, az: -30, el: 24, y: -0.07, z: 0.12, floor: -0.235, shade: [1.1, 1.1] },
  condor: { load: () => loadCopter('models/condor.glb'), w: 1.2, h: 0.7, az: -32, el: 14, y: -0.17, z: 0, floor: -0.395, shade: [0.75, 0.75] },
  graygoose: { load: () => loadCopter('models/graygoose.glb'), w: 1.42, h: 0.78, az: -28, el: 15, y: -0.11, z: 0, floor: -0.4, shade: [0.95, 0.95] }
};

async function loadGltf(url) {
  const loader = new GLTFLoader();
  loader.setMeshoptDecoder(MeshoptDecoder);
  return (await loader.loadAsync(url)).scene;
}

// Meshes named spin0_ccw..., spin1_cw... are propellers; each turns about its own centre.
async function loadCopter(url) {
  const model = await loadGltf(url);
  const parts = {};
  const spin = [];
  const box = new T.Box3();
  model.updateMatrixWorld(true);
  model.traverse(o => {
    if (!o.isMesh) return;
    const key = /^spin\d+_c?cw/.exec(o.name || o.parent.name)?.[0];
    if (key) (parts[key] ??= []).push(o);
  });
  for (const key in parts) {
    const hub = new T.Group();
    box.makeEmpty();
    parts[key].forEach(o => box.expandByObject(o, true));
    box.getCenter(hub.position);
    model.add(hub);
    hub.updateMatrixWorld(true);
    parts[key].forEach(o => hub.attach(o));
    spin.push(propeller(hub, key.endsWith('ccw') ? 1 : -1));
  }
  return { model, spin, tilt: [] };
}

// SR-27 also has tilting front rotors and an X-ray view. Phones load the smaller file.
async function loadSr27() {
  const source = await loadGltf(lite ? 'models/sr27.lite.glb' : 'models/sr27.glb');
  const model = new T.Group();
  const spin = [];
  const tilt = [];
  const inside = xrayMaterials();
  source.updateMatrixWorld(true);

  const add = (parent, name, xrayMaterial) => source.getObjectByName(name).traverse(o => {
    if (!o.isMesh) return;
    if (!xrayMaterial) {
      if (o.material.map) o.material.map.anisotropy = lite ? 2 : 8;
      else o.material.roughness = Math.max(0.3, o.material.roughness);
    }
    if (!o.geometry.attributes.normal) o.geometry = withNormals(o.geometry);
    const mesh = new T.Mesh(o.geometry, xrayMaterial || o.material);
    if (xrayMaterial) mesh.layers.set(XRAY);
    mesh.matrixAutoUpdate = false;
    mesh.matrix.copy(o.matrixWorld);
    parent.add(mesh);
  });
  const group = (parent, x, y, z) => {
    const g = new T.Group();
    g.position.set(x, y, z);
    parent.add(g);
    return g;
  };

  add(model, 'skin');
  add(model, 'hard');
  for (const name in inside) add(model, name, inside[name]);
  for (const [side, x, dir] of [['L', -0.35, 1], ['R', 0.35, -1]]) {
    const nacelle = group(model, x, -0.075, -0.325);
    const hub = group(nacelle, 0, 0, 0);
    add(nacelle, 'nacelle_' + side);
    add(nacelle, 'nacelle_' + side, inside.hard);
    add(hub, 'prop_' + side);
    add(hub, 'prop_' + side, inside.int_structure);
    tilt.push(nacelle);
    spin.push(propeller(hub, dir));
  }
  for (const [end, y, dir] of [['U', 0.0326, 1], ['L', -0.0857, -1]]) {
    const hub = group(model, 0, y, 0.6504);
    add(hub, 'rear_' + end);
    add(hub, 'rear_' + end, inside.int_structure);
    spin.push(propeller(hub, dir, true));
  }
  return { model, spin, tilt };
}

function withNormals(geometry) {
  const src = geometry.attributes.position;
  const pos = new Float32Array(src.count * 3);
  for (let i = 0; i < src.count; i++) pos.set([src.getX(i), src.getY(i), src.getZ(i)], i * 3);
  const out = new T.BufferGeometry();
  out.setAttribute('position', new T.BufferAttribute(pos, 3));
  out.setIndex(geometry.index);
  return toCreasedNormals(out, 0.7);
}

// A faint disc over each propeller makes it read as spinning fast.
const haze = new T.MeshBasicMaterial({ color: '#2b323c', transparent: true, opacity: 0.12, depthWrite: false, side: T.DoubleSide });
function propeller(hub, dir, stopsInCruise = false) {
  hub.updateWorldMatrix(true, true);
  const box = new T.Box3().setFromObject(hub, true);
  const centre = hub.worldToLocal(box.getCenter(new T.Vector3()));
  const radius = Math.max(box.max.x - box.min.x, box.max.z - box.min.z) / 2;
  const disc = new T.Mesh(new T.CircleGeometry(radius, 48), haze);
  disc.rotation.x = -Math.PI / 2;
  disc.position.set(0, centre.y, 0);
  disc.renderOrder = 2;
  hub.add(disc);
  return { hub, dir, disc, stopsInCruise };
}

// X-ray colours: batteries orange, structure sand, electronics cream; the skin turns to glass.
function xrayMaterials() {
  const solid = (color, metalness, roughness) => new T.MeshStandardMaterial({ color, metalness, roughness, side: T.DoubleSide });
  return {
    hard: solid('#8d9cb0', 0.4, 0.4),
    int_battery: solid('#ff5a14', 0.1, 0.4),
    int_structure: solid('#e8cfae', 0, 0.6),
    int_avionics: solid('#ffe9d2', 0.2, 0.35),
    int_power: solid('#ffa35c', 0.3, 0.4),
    int_servo: solid('#ffd9b8', 0.1, 0.5),
    skin: new T.ShaderMaterial({
      transparent: true, depthWrite: false, blending: T.AdditiveBlending,
      vertexShader: 'varying vec3 n,v;void main(){vec4 p=modelViewMatrix*vec4(position,1.);n=normalMatrix*normal;v=-p.xyz;gl_Position=projectionMatrix*p;}',
      fragmentShader: 'varying vec3 n,v;void main(){float f=pow(1.-abs(dot(normalize(n),normalize(v))),2.4);gl_FragColor=vec4(vec3(.5,.7,1.)*(f*1.5+.1),f*.75+.05);}'
    })
  };
}

function shadowTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const x = c.getContext('2d');
  const g = x.createRadialGradient(64, 64, 0, 64, 64, 64);
  g.addColorStop(0, 'rgba(24,28,35,.4)');
  g.addColorStop(0.5, 'rgba(24,28,35,.15)');
  g.addColorStop(1, 'rgba(24,28,35,0)');
  x.fillStyle = g;
  x.fillRect(0, 0, 128, 128);
  return new T.CanvasTexture(c);
}

// Studio lighting: long strip boxes, so black carbon reads against a light page.
function light(scene, renderer) {
  const studio = new T.Scene();
  const strip = (w, h, x, y, z, intensity) => {
    const m = new T.Mesh(new T.PlaneGeometry(w, h), new T.MeshBasicMaterial({ color: new T.Color('#fff').multiplyScalar(intensity), side: T.DoubleSide }));
    m.position.set(x, y, z);
    m.lookAt(0, 0, 0);
    studio.add(m);
  };
  studio.background = new T.Color('#343a42');
  strip(9, 3, 0, 7, 0, 3.2);
  strip(2.2, 8, -8, 2, -3, 9);
  strip(2, 8, 8, 2, 2, 6);
  strip(8, 1.4, 0, 1.5, -9, 8);
  strip(8, 2, 0, -7, 0, 1.6);
  strip(8, 1.4, 0, 2, 9, 6);
  const pmrem = new T.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(studio, 0.03).texture;
  pmrem.dispose();
  for (const [intensity, x, y, z] of [[2.6, -2, 4, -3], [1.4, 3, 1.2, 3]]) {
    const lamp = new T.DirectionalLight('#fff', intensity);
    lamp.position.set(x, y, z);
    lamp.layers.enableAll();
    scene.add(lamp);
  }
}

function start(root) {
  const craftInfo = AIRCRAFT[root.dataset.model];
  const canvas = root.querySelector('canvas');
  const status = root.querySelector('.viewer-status');
  const tiltButton = root.querySelector('[data-act="tilt"]');
  const xrayButton = root.querySelector('[data-act="xray"]');

  let renderer;
  try {
    renderer = new T.WebGLRenderer({ canvas, alpha: true, antialias: true });
  } catch {
    status.textContent = 'The 3D view needs WebGL, which is off in this browser.';
    return;
  }
  renderer.setClearColor(0, 0);
  renderer.toneMapping = T.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.3;

  const scene = new T.Scene();
  const camera = new T.PerspectiveCamera(26, 1, 0.1, 30);
  const craft = new T.Group();
  const shadow = new T.Mesh(new T.PlaneGeometry(1, 1), new T.MeshBasicMaterial({ map: shadowTexture(), transparent: true, depthWrite: false }));
  shadow.rotation.x = -Math.PI / 2;
  shadow.scale.set(...craftInfo.shade, 1);
  shadow.position.set(0, craftInfo.floor, craftInfo.z);
  scene.add(craft, shadow);
  light(scene, renderer);

  let model = null, width = 0, height = 0, visible = true, frame = 0, last = 0, clock = 0, quality = 1;
  let turn = 0, turnGoal = 0, lift = 0, liftGoal = 0, tilt = 0, tiltGoal = 0, grab = null;
  let frames = 0, frameTime = 0;
  const target = new T.Vector3();

  status.textContent = 'Loading 3D model';
  craftInfo.load().then(m => {
    model = m;
    craft.add(m.model);
    status.textContent = '';
    draw(0);
    root.classList.add('ready');
    kick();
  }, err => {
    console.error(err);
    status.textContent = 'The 3D model could not load. Refresh the page to try again.';
  });

  function kick() { if (!frame && visible) frame = requestAnimationFrame(tick); }
  function tick(now) {
    frame = 0;
    const gap = now - last;
    last = now;
    // If the first second of drawing is slow, lower the resolution once.
    if (model && gap < 250 && ++frames > 8 && frames <= 48) {
      frameTime += gap;
      if (frames === 48 && frameTime / 40 > 24) { quality = 0.7; resize(); }
    }
    draw(Math.min(0.05, gap / 1000));
    if (model && (!still.matches || Math.abs(turnGoal - turn) + Math.abs(liftGoal - lift) > 0.05 || tilt !== tiltGoal)) kick();
  }

  function draw(dt) {
    if (!width || !model) return;
    const ease = still.matches ? 1 : 1 - Math.exp(-dt * 10);
    turn += (turnGoal - turn) * ease;
    lift += (liftGoal - lift) * ease;
    tilt = still.matches ? tiltGoal : tilt + Math.sign(tiltGoal - tilt) * Math.min(Math.abs(tiltGoal - tilt), dt / 1.4);
    if (!still.matches) clock += dt;

    const az = (craftInfo.az + turn) * Math.PI / 180;
    const el = (craftInfo.el + lift) * Math.PI / 180;
    const half = Math.tan(camera.fov * Math.PI / 360);
    const dist = Math.max(craftInfo.w / (2 * half * camera.aspect), craftInfo.h / (2 * half)) + craftInfo.w * 0.05;
    target.set(0, craftInfo.y, craftInfo.z);
    camera.position.set(Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el)).multiplyScalar(dist).add(target);
    camera.lookAt(target);

    craft.position.y = Math.sin(clock * 1.1) * 0.012 * craftInfo.w;
    craft.rotation.set(Math.sin(clock * 0.8) * 0.02, 0, Math.sin(clock * 0.9 + 1) * 0.024);
    const cruise = tilt * tilt * (3 - 2 * tilt);
    for (const nacelle of model.tilt) nacelle.rotation.x = -Math.PI / 2 * cruise;
    for (const p of model.spin) {
      const rate = still.matches ? 0 : p.stopsInCruise ? Math.max(0, 1 - cruise * 1.4) : 1;
      p.disc.visible = rate > 0.3;
      if (rate > 0.02) p.hub.rotation.y += p.dir * dt * PROP_SPEED * rate;
      else if (p.stopsInCruise && cruise > 0.5) { // park the rear pair in line with the body
        p.hub.rotation.y += (Math.round(p.hub.rotation.y / Math.PI) * Math.PI - p.hub.rotation.y) * (still.matches ? 1 : Math.min(1, dt * 6));
      }
    }
    renderer.render(scene, camera);
  }

  function resize() {
    width = canvas.clientWidth;
    height = canvas.clientHeight;
    if (!width || !height) return;
    renderer.setPixelRatio(Math.min(devicePixelRatio || 1, lite ? 1.5 : 2) * quality);
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    draw(0);
    kick();
  }

  const clampLift = v => Math.max(-craftInfo.el - 25, Math.min(85 - craftInfo.el, v));
  canvas.addEventListener('pointerdown', e => {
    grab = { x: e.clientX, y: e.clientY, turn: turnGoal, lift: liftGoal };
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', e => {
    if (!grab) return;
    turnGoal = grab.turn - (e.clientX - grab.x) / Math.max(320, width) * 300;
    if (e.pointerType !== 'touch') liftGoal = clampLift(grab.lift + (e.clientY - grab.y) * 0.3); // on phones a vertical swipe scrolls the page
    kick();
  });
  for (const type of ['pointerup', 'pointercancel']) canvas.addEventListener(type, () => { grab = null; });
  canvas.addEventListener('keydown', e => {
    if (e.key === 'ArrowLeft') turnGoal += 15;
    else if (e.key === 'ArrowRight') turnGoal -= 15;
    else if (e.key === 'ArrowUp') liftGoal = clampLift(liftGoal + 10);
    else if (e.key === 'ArrowDown') liftGoal = clampLift(liftGoal - 10);
    else return;
    e.preventDefault();
    kick();
  });

  tiltButton?.addEventListener('click', () => {
    tiltGoal = tiltGoal ? 0 : 1;
    tiltButton.setAttribute('aria-pressed', String(!!tiltGoal));
    kick();
  });
  xrayButton?.addEventListener('click', () => {
    const on = xrayButton.getAttribute('aria-pressed') !== 'true';
    xrayButton.setAttribute('aria-pressed', String(on));
    root.classList.toggle('xray', on);
    camera.layers.set(on ? XRAY : 0);
    draw(0);
    kick();
  });

  new ResizeObserver(resize).observe(canvas);
  new IntersectionObserver(entries => { visible = entries[0].isIntersecting; kick(); }).observe(canvas);
  still.addEventListener('change', kick);
}

// Each model loads just before it scrolls into view.
const waiting = new IntersectionObserver(entries => {
  for (const e of entries) if (e.isIntersecting) { waiting.unobserve(e.target); start(e.target); }
}, { rootMargin: '500px 0px' });
document.querySelectorAll('.viewer').forEach(v => waiting.observe(v));
