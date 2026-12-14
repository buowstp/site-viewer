import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { parseModel, extOf, isSupported, SUPPORTED, NOT_SUPPORTED } from './formats.js';
import { computeBoundsTree, disposeBoundsTree, acceleratedRaycast } from 'three-mesh-bvh';
import * as db from './db.js';
import './style.css';

// ---------------------------------------------------------------- helpers
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const el = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; };
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let toastTimer;
function toast(msg, ms = 2200) {
  const t = $('#toast'); t.textContent = msg; t.classList.remove('hidden');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.add('hidden'), ms);
}
const fmtSize = (b) => (b > 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB');
const fmtDate = (d) => new Date(d).toLocaleString('th-TH', { dateStyle: 'medium', timeStyle: 'short' });

// fast raycasting for big models (measure snapping, label occlusion)
THREE.BufferGeometry.prototype.computeBoundsTree = computeBoundsTree;
THREE.BufferGeometry.prototype.disposeBoundsTree = disposeBoundsTree;
THREE.Mesh.prototype.raycast = acceleratedRaycast;

// ---------------------------------------------------------------- renderer
const canvas = $('#gl');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.setClearColor(0xf4f5f7, 1);
renderer.outputColorSpace = THREE.SRGBColorSpace;

const scene = new THREE.Scene();
const hemi = new THREE.HemisphereLight(0xffffff, 0xaeb3bb, 1.7);
scene.add(hemi);
const sun = new THREE.DirectionalLight(0xffffff, 1.4);
scene.add(sun, sun.target);

const persp = new THREE.PerspectiveCamera(40, 1, 0.01, 5000);
const ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, -10000, 10000);
let camera = persp;
let orthoHeight = 10;

const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
controls.dampingFactor = 0.12;
controls.zoomToCursor = true;
controls.screenSpacePanning = true;
controls.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };
controls.addEventListener('change', () => { dirty = true; });
controls.addEventListener('start', () => { setSceneLabel(''); });

let dirty = true;
let modelRoot = null;
let meta = null;
let modelBox = new THREE.Box3();
let nodes = []; // {obj, tags, kind}
const tagState = new Map();
let edgesOn = true;
let xray = false;
let units = (() => { try { return localStorage.getItem('sv_units') || 'mm'; } catch (e) { return 'mm'; } })();
let currentModel = null; // {id, name}

function resize() {
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setSize(w, h, false);
  persp.aspect = w / h; persp.updateProjectionMatrix();
  updateOrtho();
  ink.resize();
  dirty = true;
}
function updateOrtho() {
  const a = window.innerWidth / window.innerHeight;
  ortho.top = orthoHeight / 2; ortho.bottom = -orthoHeight / 2;
  ortho.left = -orthoHeight / 2 * a; ortho.right = orthoHeight / 2 * a;
  ortho.updateProjectionMatrix();
}

function useCamera(cam) {
  if (camera === cam) return;
  cam.position.copy(camera.position);
  cam.quaternion.copy(camera.quaternion);
  camera = cam;
  controls.object = cam;
  dirty = true;
}

// ---------------------------------------------------------------- loop
let tween = null;
function loop(t) {
  requestAnimationFrame(loop);
  if (tween) {
    const k = Math.min(1, (t - tween.t0) / tween.dur);
    const e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
    camera.position.lerpVectors(tween.p0, tween.p1, e);
    controls.target.lerpVectors(tween.c0, tween.c1, e);
    if (tween.z0 != null) { camera.zoom = tween.z0 + (tween.z1 - tween.z0) * e; camera.updateProjectionMatrix(); }
    camera.lookAt(controls.target);
    dirty = true;
    if (k >= 1) tween = null;
  }
  if (controls.enabled && !tween && controls.update()) dirty = true;
  if (dirty) { render(); dirty = false; }
}
function render() {
  // light follows the camera (headlight, slightly above)
  const off = new THREE.Vector3(0.3, 0.6, 0.2).applyQuaternion(camera.quaternion);
  sun.position.copy(camera.position).add(off);
  sun.target.position.copy(controls.target);
  renderer.render(scene, camera);
  dims.updateLabels();
  measure.updateLabels();
}

// ---------------------------------------------------------------- loading
const mats = (o) => (Array.isArray(o.material) ? o.material : [o.material]);
async function loadModel(buffer, info) {
  $('#loading').classList.remove('hidden');
  await new Promise((r) => setTimeout(r, 30));
  try {
    const ext = info.ext || 'glb';
    const parsed = await parseModel(buffer, ext, info.name);
    if (modelRoot) { scene.remove(modelRoot); disposeTree(modelRoot); }
    measure.clearAll();
    ink.clear();
    modelRoot = parsed.root;
    meta = parsed.meta;
    nodes = [];
    modelRoot.traverse((o) => {
      const tags = (o.userData && o.userData.tags) || [];
      if (o.isMesh) {
        for (const m of mats(o)) {
          m.polygonOffset = true; m.polygonOffsetFactor = 1; m.polygonOffsetUnits = 1;
          m.side = THREE.DoubleSide;
          m.userData.baseOpacity = m.opacity; m.userData.baseTransparent = m.transparent;
        }
        o.geometry.computeBoundsTree();
        nodes.push({ obj: o, tags, kind: 'faces' });
      } else if (o.isLine || o.isLineSegments) {
        o.material = new THREE.LineBasicMaterial({ color: 0x24282e, transparent: true, opacity: 0.85 });
        nodes.push({ obj: o, tags, kind: 'edges' });
      }
    });
    scene.add(modelRoot);
    modelBox.setFromObject(modelRoot);
    const size = modelBox.getSize(new THREE.Vector3());
    const r = Math.max(size.length() / 2, 0.1);
    persp.near = Math.max(0.002, r / 3000); persp.far = r * 400; persp.updateProjectionMatrix();
    ortho.near = -r * 400; ortho.far = r * 400; ortho.updateProjectionMatrix();

    tagState.clear();
    (meta.tags || []).forEach((t) => tagState.set(t.name, t.visible !== false));
    sections.init(meta.sections || []);
    dims.build(meta.dims || [], meta.texts || []);
    grid.build(meta.guides || []);
    setUnits(units);
    applyVisibility();
    applyXray();

    currentModel = info;
    $('#modelName').textContent = meta.title || info.name;
    setSceneLabel('');
    closePanel();
    fitAll(false);
    $('#library').classList.add('hidden');
    $('#libraryClose').classList.remove('hidden');
    setTool('orbit');
    dirty = true;
    setTimeout(() => saveThumb(info.id), 400);
    if (parsed.note) toast(parsed.note, 3500);
  } catch (err) {
    console.error(err);
    toast('เปิดไฟล์ไม่ได้: ' + (err.message || err), 4000);
  } finally {
    $('#loading').classList.add('hidden');
  }
}
function disposeTree(root) {
  root.traverse((o) => {
    if (o.geometry) { if (o.geometry.boundsTree) o.geometry.disposeBoundsTree(); o.geometry.dispose(); }
    if (o.material) mats(o).forEach((m) => m.dispose());
  });
}

// ---------------------------------------------------------------- visibility / tags
function applyVisibility() {
  for (const n of nodes) {
    const tagsOk = n.tags.every((t) => tagState.get(t) !== false);
    n.obj.visible = tagsOk && (n.kind !== 'edges' || edgesOn);
  }
  dims.applyVisibility();
  grid.applyVisibility();
  dirty = true;
}
function applyXray() {
  for (const n of nodes) {
    if (n.kind !== 'faces') continue;
    for (const m of mats(n.obj)) {
      if (xray) { m.transparent = true; m.opacity = Math.min(m.userData.baseOpacity, 0.22); m.depthWrite = false; }
      else { m.transparent = m.userData.baseTransparent; m.opacity = m.userData.baseOpacity; m.depthWrite = true; }
      m.needsUpdate = true;
    }
  }
  $('#btnXray').classList.toggle('on', xray);
  dirty = true;
}

// ---------------------------------------------------------------- views
function fitAll(animate = true) {
  if (modelBox.isEmpty()) return;
  useCamera(persp);
  const c = modelBox.getCenter(new THREE.Vector3());
  const r = modelBox.getBoundingSphere(new THREE.Sphere()).radius;
  const dist = r / Math.sin(THREE.MathUtils.degToRad(persp.fov / 2)) * 0.85;
  const dir = new THREE.Vector3(1, 0.75, 1.1).normalize();
  flyTo(c.clone().add(dir.multiplyScalar(dist)), c, animate);
}
function flyTo(pos, target, animate = true, zoom = null) {
  if (!animate) {
    camera.position.copy(pos); controls.target.copy(target);
    if (zoom != null) { camera.zoom = zoom; camera.updateProjectionMatrix(); }
    camera.lookAt(target); controls.update(); dirty = true; return;
  }
  tween = { t0: performance.now(), dur: 650, p0: camera.position.clone(), p1: pos.clone(), c0: controls.target.clone(), c1: target.clone(),
    z0: zoom != null ? camera.zoom : null, z1: zoom };
}
function applySceneCamera(c) {
  const eye = new THREE.Vector3(...c.eye), target = new THREE.Vector3(...c.target);
  const up = new THREE.Vector3(...(c.up || [0, 1, 0]));
  const dir = target.clone().sub(eye);
  const dist = dir.length();
  // Looking straight up/down: nudge the eye so the scene's "up" ends at the top of the screen.
  if (Math.abs(dir.clone().normalize().y) > 0.999) {
    const h = new THREE.Vector3(up.x, 0, up.z);
    if (h.lengthSq() < 1e-6) h.set(0, 0, -1);
    h.normalize();
    eye.addScaledVector(h, -dist * 0.002 * Math.sign(-dir.y || 1));
  }
  if (c.perspective) {
    const wasOrtho = camera === ortho;
    useCamera(persp);
    if (c.fov) { persp.fov = c.fov; persp.updateProjectionMatrix(); }
    flyTo(eye, target, !wasOrtho);
  } else {
    useCamera(ortho);
    orthoHeight = c.height || 10;
    updateOrtho();
    flyTo(eye, target, false, 1);
  }
}

// ---------------------------------------------------------------- sections
const sections = {
  saved: [], activeSaved: -1, flipSaved: false,
  cut: { axis: null, t: 0.5, flip: false },
  init(list) {
    this.saved = list.map((s) => ({ name: s.name, id: s.id, symbol: s.symbol, normal: new THREE.Vector3(...s.normal), point: new THREE.Vector3(...s.point) }));
    this.activeSaved = -1; this.flipSaved = false;
    this.cut = { axis: null, t: 0.5, flip: false };
    this.apply();
  },
  planes() {
    const out = [];
    if (this.activeSaved >= 0) {
      const s = this.saved[this.activeSaved];
      const n = s.normal.clone(); if (this.flipSaved) n.negate();
      out.push(new THREE.Plane().setFromNormalAndCoplanarPoint(n, s.point));
    }
    if (this.cut.axis) {
      const ax = { x: [1, 0, 0], y: [0, 0, -1], z: [0, 1, 0] }[this.cut.axis];
      const n = new THREE.Vector3(...ax);
      // default keeps the lower part for a horizontal cut (plan view), the near part otherwise
      n.negate();
      if (this.cut.flip) n.negate();
      const p = this.cutPoint();
      out.push(new THREE.Plane().setFromNormalAndCoplanarPoint(n, p));
    }
    return out;
  },
  cutRange() {
    const a = this.cut.axis; const b = modelBox;
    if (a === 'x') return [b.min.x, b.max.x];
    if (a === 'y') return [-b.max.z, -b.min.z];
    return [b.min.y, b.max.y];
  },
  cutPoint() {
    const [lo, hi] = this.cutRange(); const v = lo + (hi - lo) * this.cut.t;
    const c = modelBox.getCenter(new THREE.Vector3());
    if (this.cut.axis === 'x') c.x = v; else if (this.cut.axis === 'y') c.z = -v; else c.y = v;
    return c;
  },
  apply() { renderer.clippingPlanes = this.planes(); dirty = true; },
  isClipped(p) { return renderer.clippingPlanes.some((pl) => pl.distanceToPoint(p) < -1e-6); },
};

// ---------------------------------------------------------------- panels
let openPanelName = null;
function openPanel(name) {
  if (openPanelName === name) return closePanel();
  openPanelName = name;
  $$('.panelbtn').forEach((b) => b.classList.toggle('on', b.dataset.panel === name));
  $('#panel').classList.remove('hidden');
  renderPanel();
}
function closePanel() {
  openPanelName = null;
  $$('.panelbtn').forEach((b) => b.classList.remove('on'));
  $('#panel').classList.add('hidden');
}
function renderPanel() {
  const body = $('#panelBody'); body.innerHTML = '';
  const title = $('#panelTitle');
  if (!meta) { body.append(el('div', 'empty', 'ยังไม่ได้เปิดโมเดล')); return; }
  if (openPanelName === 'tags') {
    title.textContent = 'Tags / Layers';
    const row = el('div', 'row');
    const all = el('button', 'pill', 'แสดงทั้งหมด'); all.onclick = () => { tagState.forEach((_, k) => tagState.set(k, true)); applyVisibility(); renderPanel(); };
    const none = el('button', 'pill', 'ซ่อนทั้งหมด'); none.onclick = () => { tagState.forEach((_, k) => tagState.set(k, false)); applyVisibility(); renderPanel(); };
    row.append(all, none); body.append(row);
    if (!meta.tags.length) body.append(el('div', 'empty', 'โมเดลนี้ไม่มี Tag'));
    meta.tags.forEach((t) => {
      const on = tagState.get(t.name) !== false;
      const it = el('div', 'item');
      const chip = el('span', 'chip'); chip.style.background = `rgb(${(t.color || [200, 200, 200]).join(',')})`;
      const nm = el('span', 'name', esc(t.name));
      const only = el('button', 'pill', 'เฉพาะ'); only.style.padding = '5px 10px'; only.style.fontSize = '12.5px';
      only.onclick = (e) => { e.stopPropagation(); tagState.forEach((_, k) => tagState.set(k, k === t.name)); applyVisibility(); renderPanel(); };
      const sw = el('span', 'switch' + (on ? ' on' : ''));
      it.append(chip, nm, only, sw);
      it.onclick = () => { tagState.set(t.name, !(tagState.get(t.name) !== false)); applyVisibility(); renderPanel(); };
      body.append(it);
    });
  } else if (openPanelName === 'scenes') {
    title.textContent = 'Scenes';
    if (!meta.scenes.length) body.append(el('div', 'empty', 'โมเดลนี้ไม่มี Scene ที่บันทึกไว้'));
    meta.scenes.forEach((s, i) => {
      const it = el('button', 'item');
      const kind = s.camera ? (s.camera.perspective ? 'Perspective' : 'Parallel (2D)') : '';
      it.innerHTML = `<span class="name">${esc(s.name)}<br><span class="sub">${kind}${s.section != null ? ' · Section' : ''}</span></span>`;
      it.onclick = () => goScene(i);
      body.append(it);
    });
  } else if (openPanelName === 'section') {
    title.textContent = 'Section';
    body.append(el('div', 'group-label', 'Section ที่ตั้งไว้ใน SketchUp'));
    if (!sections.saved.length) body.append(el('div', 'empty', 'ไม่มี Section Plane ในโมเดลนี้ ใช้ "ตัดด่วน" ด้านล่างแทนได้'));
    sections.saved.forEach((s, i) => {
      const it = el('button', 'item' + (sections.activeSaved === i ? ' on' : ''));
      it.innerHTML = `<span class="name">${esc(s.name)}${s.symbol ? ` <span class="sub">(${esc(s.symbol)})</span>` : ''}</span><span class="switch${sections.activeSaved === i ? ' on' : ''}"></span>`;
      it.onclick = () => { sections.activeSaved = sections.activeSaved === i ? -1 : i; sections.apply(); renderPanel(); };
      body.append(it);
    });
    if (sections.activeSaved >= 0) {
      const r = el('div', 'row');
      const f = el('button', 'pill', 'กลับด้าน'); f.onclick = () => { sections.flipSaved = !sections.flipSaved; sections.apply(); };
      const v = el('button', 'pill', 'มองตั้งฉาก'); v.onclick = () => lookAtPlane(sections.saved[sections.activeSaved].normal, sections.flipSaved);
      r.append(f, v); body.append(r);
    }
    body.append(el('div', 'group-label', 'ตัดด่วน'));
    const seg = el('div', 'seg small'); seg.style.margin = '4px 8px';
    [['', 'ปิด'], ['z', 'แนวราบ'], ['x', 'แกนแดง'], ['y', 'แกนเขียว']].forEach(([a, label]) => {
      const b = el('button', (sections.cut.axis || '') === a ? 'on' : '', label);
      b.onclick = () => { sections.cut.axis = a || null; sections.cut.t = 0.5; sections.apply(); renderPanel(); };
      seg.append(b);
    });
    body.append(seg);
    if (sections.cut.axis) {
      const [lo, hi] = sections.cutRange();
      const lab = el('div', 'row between');
      const val = el('span', 'sub');
      const upd = () => { val.textContent = 'ตำแหน่ง ' + fmtLen(lo + (hi - lo) * sections.cut.t, true); };
      upd();
      lab.append(el('span', 'sub', sections.cut.axis === 'z' ? 'ความสูงที่ตัด' : 'ตำแหน่งที่ตัด'), val);
      const rng = el('input'); rng.type = 'range'; rng.min = 0; rng.max = 1000; rng.value = Math.round(sections.cut.t * 1000);
      rng.oninput = () => { sections.cut.t = rng.value / 1000; sections.apply(); upd(); };
      const wrap = el('div', 'row'); wrap.append(rng);
      const r2 = el('div', 'row');
      const f = el('button', 'pill', 'กลับด้าน'); f.onclick = () => { sections.cut.flip = !sections.cut.flip; sections.apply(); };
      const v = el('button', 'pill', 'มองตั้งฉาก');
      v.onclick = () => { const p = sections.planes(); lookAtPlane(p[p.length - 1].normal.clone().negate(), false); };
      r2.append(f, v);
      body.append(lab, wrap, r2);
    }
  }
}
function lookAtPlane(normal, flipped) {
  // view the cut face: camera on the removed side looking along the kept normal
  const n = normal.clone(); if (flipped) n.negate();
  const c = modelBox.getCenter(new THREE.Vector3());
  const planes = sections.planes();
  if (planes.length) planes[planes.length - 1].projectPoint(c, c);
  const r = modelBox.getBoundingSphere(new THREE.Sphere()).radius;
  const eye = c.clone().addScaledVector(n, -r * 3);
  const isVertical = Math.abs(n.y) > 0.999;
  useCamera(ortho);
  orthoHeight = r * 1.6; updateOrtho();
  if (isVertical) eye.z += r * 0.006;
  flyTo(eye, c, false, 1);
}
function goScene(i) {
  const s = meta.scenes[i];
  if (s.hiddenTags) {
    tagState.forEach((_, k) => tagState.set(k, !s.hiddenTags.includes(k)));
    applyVisibility();
  }
  const idx = s.section != null ? sections.saved.findIndex((x) => x.id === s.section) : -1;
  sections.activeSaved = idx; sections.flipSaved = false; sections.apply();
  if (s.camera) applySceneCamera(s.camera);
  setSceneLabel(s.name);
  if (window.innerWidth < 900) closePanel(); else renderPanel();
}
function setSceneLabel(name) { $('#sceneName').textContent = name; }

// ---------------------------------------------------------------- units
function setUnits(u) {
  units = u;
  try { localStorage.setItem('sv_units', u); } catch (e) { /* ignore */ }
  dims.refreshText();
  $$('#unitToggle button').forEach((b) => b.classList.toggle('on', b.dataset.u === u));
  dirty = true;
  if (openPanelName === 'section') renderPanel();
}
function fmtLen(m, signed = false) {
  const v = signed ? m : Math.abs(m);
  if (units === 'm') return v.toFixed(3) + ' m';
  if (units === 'cm') return (v * 100).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + ' cm';
  if (units === 'ft') return fmtFtIn(v);
  return Math.round(v * 1000).toLocaleString('en-US') + ' mm';
}
function fmtFtIn(m) {
  const neg = m < 0; let inch = Math.abs(m) / 0.0254;
  let ft = Math.floor(inch / 12); inch -= ft * 12;
  let n16 = Math.round(inch * 16);
  if (n16 >= 192) { ft += 1; n16 -= 192; }
  const whole = Math.floor(n16 / 16); let frac = n16 % 16; let den = 16;
  while (frac && frac % 2 === 0) { frac /= 2; den /= 2; }
  const ins = `${whole}${frac ? ` ${frac}/${den}` : ''}"`;
  return (neg ? '-' : '') + (ft ? `${ft}'-${ins}` : ins);
}

// ---------------------------------------------------------------- picking
const raycaster = new THREE.Raycaster();
function pixelWorldSize(point) {
  const h = canvas.clientHeight;
  if (camera.isOrthographicCamera) return (camera.top - camera.bottom) / camera.zoom / h;
  const d = camera.position.distanceTo(point);
  return (2 * d * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))) / h;
}
function toScreen(v) {
  const p = v.clone().project(camera);
  return { x: (p.x + 1) / 2 * canvas.clientWidth, y: (1 - p.y) / 2 * canvas.clientHeight, behind: p.z > 1 };
}
function pick(x, y, snap = true) {
  if (!modelRoot) return null;
  const ndc = new THREE.Vector2(x / canvas.clientWidth * 2 - 1, -(y / canvas.clientHeight) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
  const meshes = nodes.filter((n) => n.kind === 'faces' && n.obj.visible).map((n) => n.obj);
  const hits = raycaster.intersectObjects(meshes, false).filter((h) => !sections.isClipped(h.point));
  const hit = hits[0];
  let best = null;
  if (hit) best = { point: hit.point.clone(), type: 'face', dist: hit.distance };
  if (!snap) return best;
  const VERT_PX = 18, EDGE_PX = 11;
  // edges (real SketchUp edges)
  const ref = hit ? hit.point : raycaster.ray.at(camera.position.distanceTo(controls.target), new THREE.Vector3());
  const px = pixelWorldSize(ref);
  raycaster.params.Line.threshold = px * EDGE_PX;
  const lines = nodes.filter((n) => n.kind === 'edges' && n.obj.visible).map((n) => n.obj);
  const lhits = raycaster.intersectObjects(lines, false).filter((h) => !sections.isClipped(h.pointOnLine || h.point));
  const tol = px * 20;
  let vertexCand = null, edgeCand = null;
  const consider = (pt, kind) => {
    const s = toScreen(pt);
    const dpx = Math.hypot(s.x - x, s.y - y);
    if (kind === 'vertex' && dpx <= VERT_PX && (!vertexCand || dpx < vertexCand.d)) vertexCand = { point: pt.clone(), d: dpx };
    if (kind === 'edge' && dpx <= EDGE_PX && (!edgeCand || dpx < edgeCand.d)) edgeCand = { point: pt.clone(), d: dpx };
  };
  for (const lh of lhits) {
    const p = lh.pointOnLine || lh.point;
    const along = raycaster.ray.origin.distanceTo(p);
    if (hit && along > hit.distance + tol) continue; // hidden behind a face
    const pos = lh.object.geometry.attributes.position;
    const idx = lh.object.geometry.index;
    const i0 = idx ? idx.getX(lh.index) : lh.index, i1 = idx ? idx.getX(lh.index + 1) : lh.index + 1;
    const a = new THREE.Vector3().fromBufferAttribute(pos, i0).applyMatrix4(lh.object.matrixWorld);
    const b = new THREE.Vector3().fromBufferAttribute(pos, i1).applyMatrix4(lh.object.matrixWorld);
    consider(a, 'vertex'); consider(b, 'vertex');
    // midpoint snap
    consider(a.clone().add(b).multiplyScalar(0.5), 'vertex');
    consider(p, 'edge');
  }
  if (hit && hit.face) {
    const pos = hit.object.geometry.attributes.position;
    for (const i of [hit.face.a, hit.face.b, hit.face.c]) consider(new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(hit.object.matrixWorld), 'vertex');
  }
  if (vertexCand) return { point: vertexCand.point, type: 'vertex' };
  if (edgeCand) return { point: edgeCand.point, type: 'edge' };
  return best;
}


// ---------------------------------------------------------------- dimensions (from SketchUp)
const occRay = new THREE.Raycaster(); occRay.firstHitOnly = true;
const dims = {
  on: true, textsOn: true, items: [], group: new THREE.Group(),
  mat: new THREE.LineBasicMaterial({ color: 0x0b5cad }),
  tmat: new THREE.LineBasicMaterial({ color: 0x3a4049 }),
  init() { scene.add(this.group); },
  clear() {
    this.items.forEach((d) => { d.obj.geometry.dispose(); d.label.remove(); });
    this.group.clear(); this.items = [];
  },
  build(list, texts) {
    this.clear();
    for (const d of list || []) {
      const segs = [];
      let p1, p2;
      if (d.type === 'linear') {
        const a = new THREE.Vector3(...d.a), b = new THREE.Vector3(...d.b), off = new THREE.Vector3(...d.off);
        p1 = a.clone().add(off); p2 = b.clone().add(off);
        const len = p1.distanceTo(p2);
        if (len < 1e-6) continue;
        const dir = p2.clone().sub(p1).normalize();
        const offLen = off.length();
        const oDir = offLen > 1e-6 ? off.clone().divideScalar(offLen) : new THREE.Vector3(0, 1, 0);
        const over = Math.min(0.08, Math.max(0.02, len * 0.03));
        // extension lines (small gap at the measured point, small overshoot past the dim line)
        if (offLen > 1e-6) {
          const gap = Math.min(offLen * 0.15, 0.03);
          segs.push(a.clone().addScaledVector(oDir, gap), p1.clone().addScaledVector(oDir, over));
          segs.push(b.clone().addScaledVector(oDir, gap), p2.clone().addScaledVector(oDir, over));
        }
        // dimension line with slight overshoot
        segs.push(p1.clone().addScaledVector(dir, -over), p2.clone().addScaledVector(dir, over));
        // architectural ticks
        const tick = dir.clone().add(oDir).normalize().multiplyScalar(Math.min(0.1, Math.max(0.025, len * 0.025)));
        for (const p of [p1, p2]) segs.push(p.clone().sub(tick), p.clone().add(tick));
      } else if (d.type === 'radial' && d.leader && d.leader.length >= 2) {
        const pts = d.leader.map((q) => new THREE.Vector3(...q));
        for (let i = 0; i < pts.length - 1; i++) segs.push(pts[i], pts[i + 1]);
        p1 = pts[0]; p2 = pts[1];
      } else continue;
      const obj = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(segs), this.mat);
      this.group.add(obj);
      const label = el('div', 'dlabel'); $('#labels').append(label);
      this.items.push({ kind: 'dim', obj, label, tags: d.tags || [], p1, p2, mid: p1.clone().add(p2).multiplyScalar(0.5),
        raw: d.text, len: d.auto && d.len ? d.len : null, text: d.text, w: 0 });
    }
    // leader text / callouts
    for (const t of texts || []) {
      const p = new THREE.Vector3(...t.point), q = p.clone().add(new THREE.Vector3(...t.vec));
      const segs = t.leader === false ? [p, p] : [p, q];
      const obj = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(segs), this.tmat);
      this.group.add(obj);
      const label = el('div', 'tlabel'); label.textContent = t.text; $('#labels').append(label);
      this.items.push({ kind: 'text', obj, label, tags: t.tags || [], anchor: p, at: q, text: t.text, w: 0 });
    }
    const nd = this.items.filter((d) => d.kind === 'dim').length, nt = this.items.length - nd;
    $('#btnDims').classList.toggle('hidden', !nd);
    $('#btnTexts').classList.toggle('hidden', !nt);
    this.refreshText();
    this.applyVisibility();
  },
  refreshText() {
    for (const d of this.items) {
      if (d.kind !== 'dim') continue;
      d.text = d.len ? fmtLen(d.len) : d.raw;
      d.label.textContent = d.text; d.w = 0;
    }
    dirty = true;
  },
  applyVisibility() {
    for (const d of this.items) {
      const on = d.kind === 'dim' ? this.on : this.textsOn;
      d.obj.visible = on && d.tags.every((t) => tagState.get(t) !== false);
    }
    $('#btnDims').classList.toggle('on', this.on);
    $('#btnTexts').classList.toggle('on', this.textsOn);
    dirty = true;
  },
  occluded(p) {
    // is a face between the camera and this point?
    const ndc = p.clone().project(camera);
    occRay.setFromCamera(new THREE.Vector2(ndc.x, ndc.y), camera);
    const target = occRay.ray.origin.distanceTo(p);
    const hit = occRay.intersectObjects(this.meshes, false)[0];
    if (!hit || sections.isClipped(hit.point)) return false;
    return hit.distance < target - Math.max(0.05, target * 0.004);
  },
  updateLabels() {
    const placed = [];
    const W = canvas.clientWidth, H = canvas.clientHeight;
    const offscreen = (m) => m.behind || m.x < -50 || m.y < -50 || m.x > W + 50 || m.y > H + 50;
    this.meshes = nodes.filter((n) => n.kind === 'faces' && n.obj.visible).map((n) => n.obj);
    // callouts first: they are few and usually important
    const order = this.items.filter((d) => d.kind === 'text').concat(this.items.filter((d) => d.kind === 'dim'));
    for (const d of order) {
      let show = d.obj.visible;
      if (d.kind === 'text') {
        if (show && sections.isClipped(d.anchor)) show = false;
        let m;
        if (show) { m = toScreen(d.at); if (offscreen(m)) show = false; }
        if (show && !xray && this.occluded(d.anchor)) show = false;
        if (show) {
          if (!d.w) d.w = Math.min(220, d.text.length * 6.5 + 14);
          const r = d.w / 2 + 6;
          if (placed.some((q) => Math.hypot(q.x - m.x, q.y - m.y) < (q.r + r) * 0.5)) show = false;
          else {
            placed.push({ x: m.x, y: m.y, r });
            d.label.style.transform = `translate(${m.x}px, ${m.y}px) translate(-50%, -50%)`;
            d.screen = m;
          }
        }
        d.shown = show; d.label.style.display = show ? '' : 'none';
        continue;
      }
      if (show && sections.isClipped(d.mid)) show = false;
      let s1, s2, m;
      if (show) {
        s1 = toScreen(d.p1); s2 = toScreen(d.p2); m = toScreen(d.mid);
        if (offscreen(m)) show = false;
      }
      if (show) {
        if (!d.w) d.w = d.text.length * 7 + 10;
        const sl = Math.hypot(s2.x - s1.x, s2.y - s1.y);
        if (sl < d.w * 0.9) show = false; // too small on screen to read
        else if (!xray && this.occluded(d.mid)) show = false; // behind a solid face
        else {
          let ang = Math.atan2(s2.y - s1.y, s2.x - s1.x);
          if (ang > Math.PI / 2) ang -= Math.PI; else if (ang <= -Math.PI / 2) ang += Math.PI;
          // simple de-clutter: skip labels overlapping one already placed
          const r = 9 + d.w / 2;
          if (placed.some((q) => Math.hypot(q.x - m.x, q.y - m.y) < (q.r + r) * 0.55)) show = false;
          else {
            placed.push({ x: m.x, y: m.y, r });
            d.label.style.transform = `translate(${m.x}px, ${m.y}px) translate(-50%, -50%) rotate(${ang}rad)`;
            d.ang = ang; d.screen = m;
          }
        }
      }
      d.shown = show;
      d.label.style.display = show ? '' : 'none';
    }
  },
};
dims.init();

// ---------------------------------------------------------------- grid (ground grid + SketchUp guide lines)
const grid = {
  on: false, group: new THREE.Group(), guides: [], step: 1,
  init() { scene.add(this.group); },
  build(guides) {
    this.group.traverse((o) => { if (o.geometry) o.geometry.dispose(); });
    this.group.clear(); this.guides = [];
    if (modelBox.isEmpty()) return;
    const size = modelBox.getSize(new THREE.Vector3());
    const span = Math.max(size.x, size.z);
    // "nice" spacing so there are roughly 10-25 cells across the model
    const raw = span / 15, pow = Math.pow(10, Math.floor(Math.log10(raw)));
    const step = [1, 2, 5, 10].map((k) => k * pow).find((v) => v >= raw) || pow * 10;
    this.step = step;
    const y = modelBox.min.y <= 0 && modelBox.max.y >= 0 ? 0 : modelBox.min.y; // SketchUp ground (Z=0) when inside the model
    const pad = step * 2;
    const x0 = Math.floor((modelBox.min.x - pad) / step) * step, x1 = Math.ceil((modelBox.max.x + pad) / step) * step;
    const z0 = Math.floor((modelBox.min.z - pad) / step) * step, z1 = Math.ceil((modelBox.max.z + pad) / step) * step;
    const minor = [], major = [];
    for (let x = x0, i = Math.round(x0 / step); x <= x1 + 1e-9; x += step, i++) (i % 5 === 0 ? major : minor).push(x, y, z0, x, y, z1);
    for (let z = z0, i = Math.round(z0 / step); z <= z1 + 1e-9; z += step, i++) (i % 5 === 0 ? major : minor).push(x0, y, z, x1, y, z);
    const mk = (arr, color, opacity) => {
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(arr, 3));
      return new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color, transparent: true, opacity, depthWrite: false }));
    };
    this.group.add(mk(minor, 0x8a93a0, 0.35), mk(major, 0x5b6573, 0.7));
    // SketchUp guide lines (often used as structural grid lines)
    const L = modelBox.getBoundingSphere(new THREE.Sphere()).radius * 1.2;
    for (const gd of guides) {
      const p = new THREE.Vector3(...gd.point), dir = new THREE.Vector3(...gd.dir).normalize();
      const a = gd.start ? new THREE.Vector3(...gd.start) : p.clone().addScaledVector(dir, -L);
      const b = gd.end ? new THREE.Vector3(...gd.end) : p.clone().addScaledVector(dir, L);
      const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([a, b]),
        new THREE.LineDashedMaterial({ color: 0xd9480f, dashSize: step * 0.25, gapSize: step * 0.12, transparent: true, opacity: 0.9 }));
      line.computeLineDistances();
      line.userData.tags = gd.tags || [];
      this.group.add(line); this.guides.push(line);
    }
    this.applyVisibility();
  },
  applyVisibility() {
    this.group.visible = this.on;
    for (const g of this.guides) g.visible = g.userData.tags.every((t) => tagState.get(t) !== false);
    $('#btnGrid').classList.toggle('on', this.on);
    dirty = true;
  },
};
grid.init();

// ---------------------------------------------------------------- measure tool
const measure = {
  items: [], pending: null, snap: true,
  group: new THREE.Group(),
  init() { this.group.renderOrder = 999; scene.add(this.group); },
  matLine: new THREE.LineBasicMaterial({ color: 0x1f6feb, depthTest: false, transparent: true }),
  matPt: new THREE.PointsMaterial({ color: 0x1f6feb, size: 9, sizeAttenuation: false, depthTest: false, transparent: true }),
  addPoint(p) {
    if (!this.pending) {
      this.pending = { a: p.clone(), pts: this.makePoints([p]) };
      $('#measureHint').textContent = 'แตะจุดที่สอง';
    } else {
      const a = this.pending.a, b = p.clone();
      this.group.remove(this.pending.pts);
      const geo = new THREE.BufferGeometry().setFromPoints([a, b]);
      const line = new THREE.Line(geo, this.matLine); line.renderOrder = 999;
      const pts = this.makePoints([a, b]);
      this.group.add(line);
      const label = el('div', 'mlabel'); $('#labels').append(label);
      this.items.push({ a, b, line, pts, label });
      this.pending = null;
      $('#measureHint').textContent = 'แตะจุดแรกของระยะถัดไป';
    }
    dirty = true;
  },
  makePoints(arr) {
    const p = new THREE.Points(new THREE.BufferGeometry().setFromPoints(arr), this.matPt); p.renderOrder = 1000;
    this.group.add(p); return p;
  },
  undo() {
    if (this.pending) { this.group.remove(this.pending.pts); this.pending = null; }
    else { const it = this.items.pop(); if (it) this.removeItem(it); }
    $('#measureHint').textContent = 'แตะจุดแรกบนโมเดล';
    dirty = true;
  },
  removeItem(it) { this.group.remove(it.line, it.pts); it.line.geometry.dispose(); it.pts.geometry.dispose(); it.label.remove(); },
  clearAll() {
    this.items.forEach((it) => this.removeItem(it)); this.items = [];
    if (this.pending) this.group.remove(this.pending.pts); this.pending = null;
    $('#measureHint').textContent = 'แตะจุดแรกบนโมเดล';
    dirty = true;
  },
  text(it) {
    const d = it.a.distanceTo(it.b);
    const dx = Math.abs(it.b.x - it.a.x), dy = Math.abs(it.b.z - it.a.z), dz = Math.abs(it.b.y - it.a.y);
    return { main: fmtLen(d), sub: `X ${fmtLen(dx)} · Y ${fmtLen(dy)} · Z ${fmtLen(dz)}` };
  },
  updateLabels() {
    for (const it of this.items) {
      const mid = it.a.clone().add(it.b).multiplyScalar(0.5);
      const s = toScreen(mid);
      const t = this.text(it);
      it.label.innerHTML = `${t.main}<small>${t.sub}</small>`;
      it.label.style.left = s.x + 'px'; it.label.style.top = s.y + 'px';
      it.label.style.display = s.behind ? 'none' : '';
      it.screen = s; it.txt = t;
    }
  },
};
measure.init();

// ---------------------------------------------------------------- ink (pen markup)
const ink = {
  c: $('#ink'), ctx: null, strokes: [], cur: null, color: '#e5262a', size: 4, kind: 'pen', sawPen: false,
  resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.c.width = Math.round(window.innerWidth * dpr); this.c.height = Math.round(window.innerHeight * dpr);
    this.ctx = this.c.getContext('2d'); this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.redraw();
  },
  clear() { this.strokes = []; this.cur = null; this.redraw(); },
  undo() { this.strokes.pop(); this.redraw(); },
  drawStroke(ctx, s) {
    const pts = s.pts; if (!pts.length) return;
    ctx.save();
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.strokeStyle = s.color; ctx.fillStyle = s.color;
    if (s.kind === 'hl') {
      ctx.globalAlpha = 0.35; ctx.lineWidth = s.size * 5;
      ctx.beginPath(); ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
      if (pts.length === 1) ctx.lineTo(pts[0].x + 0.1, pts[0].y);
      ctx.stroke();
    } else {
      if (pts.length === 1) { ctx.beginPath(); ctx.arc(pts[0].x, pts[0].y, s.size * 0.6, 0, Math.PI * 2); ctx.fill(); }
      for (let i = 1; i < pts.length; i++) {
        const p0 = pts[i - 1], p1 = pts[i];
        ctx.lineWidth = s.size * (0.45 + (p0.p + p1.p) * 0.55);
        ctx.beginPath(); ctx.moveTo(p0.x, p0.y); ctx.lineTo(p1.x, p1.y); ctx.stroke();
      }
    }
    ctx.restore();
  },
  redraw() {
    if (!this.ctx) return;
    this.ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
    for (const s of this.strokes) this.drawStroke(this.ctx, s);
  },
  bind() {
    const c = this.c;
    const P = (e) => ({ x: e.offsetX, y: e.offsetY, p: e.pointerType === 'pen' ? (e.pressure || 0.5) : 0.5 });
    c.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'pen') this.sawPen = true;
      else if (e.pointerType === 'touch' && this.sawPen) return; // palm rejection once a Pencil is used
      c.setPointerCapture(e.pointerId);
      this.cur = { color: this.color, size: this.size, kind: this.kind, pts: [P(e)], id: e.pointerId };
      this.strokes.push(this.cur);
      this.redraw();
      e.preventDefault();
    });
    c.addEventListener('pointermove', (e) => {
      if (!this.cur || e.pointerId !== this.cur.id) return;
      const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
      for (const ce of evs) this.cur.pts.push(P(ce));
      this.redraw();
      e.preventDefault();
    });
    const end = (e) => { if (this.cur && e.pointerId === this.cur.id) this.cur = null; };
    c.addEventListener('pointerup', end); c.addEventListener('pointercancel', end);
  },
};
ink.bind();

async function saveMarkup() {
  if (!modelRoot) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = canvas.width, h = canvas.height;
  const footer = Math.round(44 * dpr);
  const out = document.createElement('canvas'); out.width = w; out.height = h + footer;
  const ctx = out.getContext('2d');
  render();
  ctx.drawImage(canvas, 0, 0);
  // measurements
  ctx.save(); ctx.scale(dpr, dpr);
  ctx.font = '600 11.5px -apple-system, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  for (const d of dims.items) {
    if (!d.shown) continue;
    const r = d.label.getBoundingClientRect();
    const tw = Math.max(ctx.measureText(d.text).width + 8, d.kind === 'text' ? r.width : 0);
    ctx.save(); ctx.translate(d.screen.x, d.screen.y); ctx.rotate(d.ang || 0);
    ctx.fillStyle = 'rgba(255,255,255,0.92)'; roundRect(ctx, -tw / 2, -9, tw, 18, 4); ctx.fill();
    ctx.fillStyle = d.kind === 'text' ? '#16191d' : '#0b5cad'; ctx.fillText(d.text, 0, 0.5, tw - 6);
    ctx.restore();
  }
  ctx.textBaseline = 'alphabetic';
  for (const it of measure.items) {
    if (!it.screen || it.screen.behind) continue;
    const t1 = it.txt.main, t2 = it.txt.sub;
    ctx.font = '600 13px -apple-system, sans-serif'; const w1 = ctx.measureText(t1).width;
    ctx.font = '10.5px -apple-system, sans-serif'; const w2 = ctx.measureText(t2).width;
    const bw = Math.max(w1, w2) + 18, bh = 38;
    const x = it.screen.x - bw / 2, y = it.screen.y - bh / 2;
    ctx.fillStyle = '#111418'; roundRect(ctx, x, y, bw, bh, 8); ctx.fill();
    ctx.fillStyle = '#fff'; ctx.textAlign = 'center';
    ctx.font = '600 13px -apple-system, sans-serif'; ctx.fillText(t1, it.screen.x, y + 16);
    ctx.globalAlpha = 0.75; ctx.font = '10.5px -apple-system, sans-serif'; ctx.fillText(t2, it.screen.x, y + 31); ctx.globalAlpha = 1;
  }
  ctx.restore();
  ctx.drawImage(ink.c, 0, 0, w, h);
  // footer
  ctx.fillStyle = '#ffffff'; ctx.fillRect(0, h, w, footer);
  ctx.fillStyle = '#16191d'; ctx.font = `600 ${15 * dpr}px -apple-system, sans-serif`; ctx.textBaseline = 'middle';
  const sceneName = $('#sceneName').textContent;
  const title = (meta && meta.title) || currentModel.name;
  ctx.fillText(title + (sceneName ? '  •  ' + sceneName : ''), 14 * dpr, h + footer / 2);
  ctx.textAlign = 'right'; ctx.fillStyle = '#6b7280'; ctx.font = `${13 * dpr}px -apple-system, sans-serif`;
  ctx.fillText(new Date().toLocaleString('th-TH'), w - 14 * dpr, h + footer / 2);
  const blob = await new Promise((r) => out.toBlob(r, 'image/png'));
  const thumbC = document.createElement('canvas'); const tw = 240; thumbC.width = tw; thumbC.height = Math.round(tw * out.height / out.width);
  thumbC.getContext('2d').drawImage(out, 0, 0, thumbC.width, thumbC.height);
  const id = 'mk_' + Date.now();
  const name = title + (sceneName ? ' – ' + sceneName : '');
  await db.put('markups', { id, name, date: Date.now(), thumb: thumbC.toDataURL('image/jpeg', 0.7), model: currentModel.id });
  await db.put('files', { id, data: blob });
  toast('บันทึกภาพ Markup แล้ว (ดูได้ที่ ไฟล์ › ภาพ Markup)');
  return id;
}
function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}

// ---------------------------------------------------------------- tools
let tool = 'orbit';
async function setTool(t) {
  if (tool === 'pen' && t !== 'pen' && ink.strokes.length) {
    await saveMarkup();
    ink.clear();
  }
  tool = t;
  $$('#toolbar [data-tool]').forEach((b) => b.classList.toggle('on', b.dataset.tool === t));
  $('#measureBar').classList.toggle('hidden', t !== 'measure');
  $('#penBar').classList.toggle('hidden', t !== 'pen');
  ink.c.classList.toggle('active', t === 'pen');
  document.body.classList.toggle('pen-mode', t === 'pen');
  controls.enabled = t !== 'pen';
  if (t === 'pen') { closePanel(); toast('ล็อกมุมมองแล้ว เขียนด้วย Apple Pencil หรือนิ้วได้เลย'); }
  if (t !== 'measure') { $('#snapDot').classList.add('hidden'); if (measure.pending) measure.undo(); }
}

// tap detection on the 3D canvas (measure + double-tap to set pivot)
let down = null, lastTap = null;
canvas.addEventListener('pointerdown', (e) => {
  if (!e.isPrimary) { down = null; return; }
  down = { x: e.offsetX, y: e.offsetY, t: performance.now() };
});
canvas.addEventListener('pointermove', (e) => {
  if (tool !== 'measure' || e.pointerType === 'touch') return;
  if (e.buttons && down) return;
  showSnap(pick(e.offsetX, e.offsetY, measure.snap));
});
canvas.addEventListener('pointerup', (e) => {
  if (!down || !e.isPrimary) return;
  const moved = Math.hypot(e.offsetX - down.x, e.offsetY - down.y);
  const dt = performance.now() - down.t;
  down = null;
  if (moved > 8 || dt > 600) return;
  const x = e.offsetX, y = e.offsetY;
  if (tool === 'measure') {
    const hit = pick(x, y, measure.snap);
    showSnap(hit);
    if (hit) measure.addPoint(hit.point);
    return;
  }
  // double tap: orbit around the tapped point
  const now = performance.now();
  if (lastTap && now - lastTap.t < 350 && Math.hypot(x - lastTap.x, y - lastTap.y) < 30) {
    const hit = pick(x, y, false);
    if (hit) {
      const offset = camera.position.clone().sub(controls.target);
      const newPos = hit.point.clone().add(offset.multiplyScalar(camera.isPerspectiveCamera ? 0.6 : 1));
      flyTo(newPos, hit.point, true, camera.isOrthographicCamera ? camera.zoom * 1.6 : null);
    }
    lastTap = null;
  } else lastTap = { t: now, x, y };
});
function showSnap(hit) {
  const d = $('#snapDot');
  if (!hit) { d.classList.add('hidden'); return; }
  const s = toScreen(hit.point);
  d.style.left = s.x + 'px'; d.style.top = s.y + 'px';
  d.className = hit.type === 'vertex' ? 'vertex' : hit.type === 'edge' ? 'edge' : '';
}
controls.addEventListener('change', () => { if (tool === 'measure') $('#snapDot').classList.add('hidden'); });

// ---------------------------------------------------------------- library
let libTab = 'models';
async function renderLibrary() {
  const list = $('#libList'); list.innerHTML = '';
  if (libTab === 'models') {
    const items = await db.list('models');
    if (!items.length) {
      list.append(el('div', 'empty', 'ยังไม่มีโมเดล<br>1. ใน SketchUp บนคอม: Extensions › Site Viewer › Export for iPad<br>2. ส่งไฟล์ .glb เข้า iPad (OneDrive, iCloud, AirDrop)<br>3. กด "เปิดไฟล์" ด้านบน ไฟล์จะถูกเก็บไว้ในแอพ ใช้งานได้แม้ไม่มีเน็ต'));
    }
    for (const m of items) {
      const row = el('div', 'libitem');
      const open = el('button', 'open');
      open.innerHTML = `<div class="thumb" style="${m.thumb ? `background-image:url(${m.thumb})` : ''}">${m.thumb ? '' : '3D'}</div>
        <div class="meta"><b>${esc(m.name)}</b><span>.${esc(m.ext || 'glb')} · ${fmtSize(m.size)} · ${fmtDate(m.date)}</span></div>`;
      open.onclick = () => openStored(m);
      const del = el('button', 'icon', '🗑');
      del.onclick = async () => { if (await confirmDelete(m.name)) { await db.del('models', m.id); await db.del('files', m.id); renderLibrary(); } };
      row.append(open, del); list.append(row);
    }
  } else {
    const items = await db.list('markups');
    if (!items.length) list.append(el('div', 'empty', 'ยังไม่มีภาพ Markup<br>ใช้เครื่องมือ "เขียน" แล้วกด "บันทึกภาพ"'));
    for (const m of items) {
      const row = el('div', 'libitem');
      const open = el('button', 'open');
      open.innerHTML = `<div class="thumb" style="background-image:url(${m.thumb})"></div><div class="meta"><b>${esc(m.name)}</b><span>${fmtDate(m.date)}</span></div>`;
      open.onclick = () => openImage(m);
      row.append(open); list.append(row);
    }
  }
}
function confirmDelete(name) {
  return new Promise((resolve) => {
    $('#confirmText').textContent = `ลบ "${name}" ออกจาก iPad?`;
    const box = $('#confirm'); box.classList.remove('hidden');
    const done = (v) => { box.classList.add('hidden'); resolve(v); };
    $('#confirmYes').onclick = () => done(true);
    $('#confirmNo').onclick = () => done(false);
  });
}

async function openStored(m) {
  const f = await db.get('files', m.id);
  if (!f) { toast('ไม่พบข้อมูลไฟล์'); return; }
  m.date = Date.now(); await db.put('models', m);
  loadModel(f.data, { id: m.id, name: m.name, ext: m.ext || 'glb' });
}
async function saveThumb(id) {
  try {
    render();
    const c = document.createElement('canvas'); c.width = 160; c.height = 120;
    const cx = c.getContext('2d');
    const sw = canvas.width, sh = canvas.height; const s = Math.min(sw / 4, sh / 3);
    cx.drawImage(canvas, (sw - 4 * s) / 2, (sh - 3 * s) / 2, 4 * s, 3 * s, 0, 0, 160, 120);
    const m = await db.get('models', id);
    if (m) { m.thumb = c.toDataURL('image/jpeg', 0.7); await db.put('models', m); }
  } catch (e) { /* ignore */ }
}

let currentImg = null;
async function openImage(m) {
  const f = await db.get('files', m.id);
  if (!f) return;
  currentImg = { meta: m, blob: f.data };
  const url = URL.createObjectURL(f.data);
  $('#imgEl').src = url; $('#imgTitle').textContent = m.name;
  $('#imgView').classList.remove('hidden');
}
$('#imgClose').onclick = () => { $('#imgView').classList.add('hidden'); URL.revokeObjectURL($('#imgEl').src); };
$('#imgShare').onclick = async () => {
  if (!currentImg) return;
  const fname = currentImg.meta.name.replace(/[\\/:*?"<>|]/g, '_') + '.png';
  const file = new File([currentImg.blob], fname, { type: 'image/png' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: currentImg.meta.name }); } catch (e) { /* cancelled */ }
  } else {
    const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = fname; a.click();
  }
};
$('#imgDelete').onclick = async () => {
  if (!currentImg || !(await confirmDelete(currentImg.meta.name))) return;
  await db.del('markups', currentImg.meta.id); await db.del('files', currentImg.meta.id);
  $('#imgView').classList.add('hidden'); renderLibrary();
};

$('#fileInput').addEventListener('change', async (e) => {
  const file = e.target.files[0]; e.target.value = '';
  if (!file) return;
  const ext = extOf(file.name);
  if (NOT_SUPPORTED[ext]) { toast(NOT_SUPPORTED[ext], 7000); return; }
  if (!isSupported(ext)) { toast(`ยังไม่รองรับไฟล์${ext ? ' .' + ext : 'นี้'} · เปิดได้: ` + SUPPORTED.map((x) => x.label).join(' '), 6000); return; }
  const buf = await file.arrayBuffer();
  if (ext === 'glb' && new TextDecoder().decode(new Uint8Array(buf, 0, 4)) !== 'glTF') { toast('ไฟล์ .glb นี้เสียหรือไม่ใช่ glb', 3500); return; }
  const id = 'md_' + Date.now();
  const name = file.name.replace(/\.[^.]+$/, '');
  try {
    await db.put('files', { id, data: buf });
    await db.put('models', { id, name, ext, size: file.size, date: Date.now() });
    db.persist();
  } catch (err) { toast('บันทึกลงเครื่องไม่ได้ (พื้นที่เต็ม?) แต่ยังเปิดดูได้', 3500); }
  loadModel(buf, { id, name, ext });
});

// ---------------------------------------------------------------- wire UI
$$('#toolbar [data-tool]').forEach((b) => (b.onclick = () => setTool(b.dataset.tool === tool && tool !== 'orbit' ? 'orbit' : b.dataset.tool)));
$$('.panelbtn').forEach((b) => (b.onclick = () => openPanel(b.dataset.panel)));
$('#panelClose').onclick = closePanel;
$('#btnHome').onclick = () => { setSceneLabel(''); fitAll(true); };
$('#btnXray').onclick = () => { xray = !xray; applyXray(); };
$('#btnDims').onclick = () => { dims.on = !dims.on; dims.applyVisibility(); toast(dims.on ? 'แสดงระยะ Dim' : 'ซ่อนระยะ Dim', 1200); };
$('#btnTexts').onclick = () => { dims.textsOn = !dims.textsOn; dims.applyVisibility(); toast(dims.textsOn ? 'แสดงป้ายข้อความ' : 'ซ่อนป้ายข้อความ', 1200); };
$('#btnGrid').onclick = () => {
  grid.on = !grid.on; grid.applyVisibility();
  if (grid.on) toast(`กริดพื้น ช่องละ ${fmtLen(grid.step)} (เส้นเข้มทุก 5 ช่อง)` + (grid.guides.length ? ` · เส้น Guide ${grid.guides.length} เส้น` : ''), 2500);
};
$('#btnEdges').onclick = () => { edgesOn = !edgesOn; $('#btnEdges').classList.toggle('on', edgesOn); applyVisibility(); };
$$('#unitToggle button').forEach((b) => (b.onclick = () => setUnits(b.dataset.u)));
$('#btnLibrary').onclick = () => { $('#library').classList.remove('hidden'); renderLibrary(); };
$('#libraryClose').onclick = () => $('#library').classList.add('hidden');
$$('.tabs button').forEach((b) => (b.onclick = () => { libTab = b.dataset.tab; $$('.tabs button').forEach((x) => x.classList.toggle('on', x === b)); renderLibrary(); }));
$('#measureUndo').onclick = () => measure.undo();
$('#measureClear').onclick = () => measure.clearAll();
$$('#snapToggle button').forEach((b) => (b.onclick = () => { measure.snap = b.dataset.snap === '1'; $$('#snapToggle button').forEach((x) => x.classList.toggle('on', x === b)); }));
$$('#penKind button').forEach((b) => (b.onclick = () => {
  ink.kind = b.dataset.kind; $$('#penKind button').forEach((x) => x.classList.toggle('on', x === b));
  if (ink.kind === 'hl' && ink.color !== '#f2c200') pickColor('#f2c200');
}));
function pickColor(c) { ink.color = c; $$('#colors .sw').forEach((x) => x.classList.toggle('on', x.dataset.c === c)); }
$$('#colors .sw').forEach((b) => (b.onclick = () => pickColor(b.dataset.c)));
$$('#penSize button').forEach((b) => (b.onclick = () => { ink.size = +b.dataset.s; $$('#penSize button').forEach((x) => x.classList.toggle('on', x === b)); }));
$('#penUndo').onclick = () => ink.undo();
$('#penClear').onclick = () => ink.clear();
$('#penSave').onclick = async () => { if (!ink.strokes.length && !measure.items.length) { toast('ยังไม่มีอะไรให้บันทึก'); return; } await saveMarkup(); ink.clear(); };

// block iOS page gestures (pinch-zoom of the page itself)
document.addEventListener('gesturestart', (e) => e.preventDefault());
document.addEventListener('dblclick', (e) => e.preventDefault());

window.addEventListener('resize', resize);
resize();
requestAnimationFrame(loop);
renderLibrary();

$('#formats').innerHTML = '<b>เปิดได้:</b> ' + SUPPORTED.map((x) => `<span class="fmt" title="${esc(x.note)}">${x.label}</span>`).join('') +
  '<div class="fmtnote">.glb จากปลั๊กอิน Site Viewer ได้ข้อมูลครบที่สุด (Tag, Scene, Section, Dim, ป้าย) · ไฟล์อื่นเปิดได้เฉพาะรูปทรง<br>.skp เปิดตรงบน iPad ไม่ได้ ต้อง export จาก SketchUp บนคอมก่อน<br>.nwd (Navisworks) เปิดตรงไม่ได้ ให้ export เป็น .fbx จาก Navisworks (Output › Export Scene › FBX)</div>';
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
// expose for debugging
window.__sv = { loadModel, get camera() { return camera; }, controls, sections, measure, goScene: (i) => goScene(i), pick };
