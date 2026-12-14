// Opens 3D files into a three.js scene graph.
// .glb from the Site Viewer SketchUp plugin keeps tags, scenes, sections, dimensions and labels.
// Other formats open as plain geometry (no scenes/dimensions).
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { PLYLoader } from 'three/addons/loaders/PLYLoader.js';
import { FBXLoader } from './vendor/FBXLoader.js'; // patched: keeps survey coordinates precise
import { ColladaLoader } from 'three/addons/loaders/ColladaLoader.js';
import { TDSLoader } from 'three/addons/loaders/TDSLoader.js';

export const SUPPORTED = [
  { ext: 'glb', label: '.glb', note: 'แนะนำ: export ด้วยปลั๊กอิน Site Viewer ได้ Tag, Scene, Section, Dim, ป้าย ครบ' },
  { ext: 'gltf', label: '.gltf', note: 'แบบไฟล์เดียว (ฝังข้อมูลในไฟล์)' },
  { ext: 'dae', label: '.dae', note: 'Collada (สีของกลุ่มบางส่วนอาจไม่ติดมา)' },
  { ext: 'fbx', label: '.fbx', note: 'Navisworks: Output › Export Scene › FBX แล้วเปิดไฟล์ .fbx ในแอพนี้' },
  { ext: 'obj', label: '.obj', note: 'สีจาก .mtl จะไม่ติดมา' },
  { ext: 'stl', label: '.stl', note: '' },
  { ext: '3ds', label: '.3ds', note: '' },
  { ext: 'ply', label: '.ply', note: '' },
];
export const NOT_SUPPORTED = {
  skp: 'ไฟล์ .skp เปิดตรงบน iPad ไม่ได้ เพราะ SketchUp ไม่ได้เปิดตัวอ่านไฟล์ให้ใช้บน iPad/เว็บ ให้เปิดใน SketchUp บนคอม แล้วกด Extensions › Site Viewer › Export for iPad (หรือ File › Export › 3D Model เป็น .dae)',
  ifc: 'ยังไม่รองรับ .ifc ให้ export จาก SketchUp เป็น .glb ด้วยปลั๊กอิน หรือ .dae แทน',
  nwd: 'ไฟล์ Navisworks เปิดตรงบน iPad ไม่ได้ (Autodesk ไม่เปิดรูปแบบไฟล์ให้ใช้) ให้เปิดใน Navisworks Manage/Simulate บนคอม แล้วกด Output › Export Scene › FBX (ติ๊ก Textures, Convert Units To = Meters) แล้วเปิดไฟล์ .fbx ในแอพนี้',
  nwc: 'ไฟล์ Navisworks เปิดตรงบน iPad ไม่ได้ (Autodesk ไม่เปิดรูปแบบไฟล์ให้ใช้) ให้เปิดใน Navisworks Manage/Simulate บนคอม แล้วกด Output › Export Scene › FBX (ติ๊ก Textures, Convert Units To = Meters) แล้วเปิดไฟล์ .fbx ในแอพนี้',
  nwf: 'ไฟล์ .nwf เก็บแค่ลิงก์ไปยังไฟล์อื่น ไม่มีโมเดลในตัว ให้เปิดใน Navisworks แล้ว Output › Export Scene › FBX แล้วเปิดไฟล์ .fbx ในแอพนี้',
  dwg: 'ไฟล์ .dwg เป็นแบบ 2D/CAD แอพนี้เปิดได้เฉพาะโมเดล 3D',
  pdf: 'แอพนี้เปิดได้เฉพาะโมเดล 3D',
  usdz: 'ยังไม่รองรับ .usdz (iPad เปิด .usdz ได้เองในแอพ Files) ให้ใช้ .glb แทน',
};

export function extOf(name) {
  const m = /\.([a-z0-9]+)$/i.exec(name || '');
  return m ? m[1].toLowerCase() : '';
}
export function isSupported(ext) { return SUPPORTED.some((s) => s.ext === ext); }

const text = (buf) => new TextDecoder().decode(buf);
const grey = () => new THREE.MeshStandardMaterial({ color: 0xc9ccd1, roughness: 0.9, metalness: 0 });

// Returns { root, meta, note }
export async function parseModel(buffer, ext, name) {
  let root, meta = null, note = '';
  if (ext === 'glb' || ext === 'gltf') {
    const gltf = await new GLTFLoader().parseAsync(ext === 'gltf' ? text(buffer) : buffer, '');
    root = gltf.scene;
    if (root.userData && root.userData.siteViewer) meta = root.userData;
  } else if (ext === 'dae') {
    const c = new ColladaLoader().parse(text(buffer), '');
    root = c.scene; // unit and up-axis already applied by the loader
    // SketchUp DAE also exports every soft/smooth edge as a line, which turns pipes black: drop them, edges are rebuilt below
    const lines = [];
    root.traverse((o) => { if (o.isLine || o.isLineSegments) lines.push(o); });
    lines.forEach((l) => l.parent.remove(l));
  } else if (ext === 'fbx') {
    root = new FBXLoader().parse(buffer, '');
    restoreFbxOffsets(root);
    note = fbxUnits(root);
  } else if (ext === 'obj') {
    root = new OBJLoader().parse(text(buffer));
    root.traverse((o) => { if (o.isMesh) o.material = grey(); });
    note = fixUnits(root);
  } else if (ext === '3ds') {
    root = new TDSLoader().parse(buffer, '');
    root.rotation.x = -Math.PI / 2; // 3ds is Z-up
    note = fixUnits(root);
  } else if (ext === 'stl' || ext === 'ply') {
    const geo = ext === 'stl' ? new STLLoader().parse(buffer) : new PLYLoader().parse(buffer);
    if (!geo.attributes.normal) geo.computeVertexNormals();
    const mat = grey();
    if (geo.attributes.color) mat.vertexColors = true;
    root = new THREE.Group();
    const mesh = new THREE.Mesh(geo, mat);
    mesh.rotation.x = -Math.PI / 2; // STL/PLY are usually Z-up
    root.add(mesh);
    note = fixUnits(root);
  } else {
    throw new Error('ไม่รองรับไฟล์ .' + ext);
  }

  if (!meta) {
    meta = { title: name, units: 'mm', tags: [], scenes: [], sections: [], dims: [], texts: [], guides: [], generic: true };
    // Use the top-level objects as toggleable "tags" when that is meaningful
    let top = root;
    while (top.children.length === 1 && !top.children[0].isMesh) top = top.children[0];
    const kids = top.children.filter((c) => !c.isLight && !c.isCamera);
    if (kids.length >= 2 && kids.length <= 80) {
      const used = new Map();
      kids.forEach((c, i) => {
        let n = (c.name || '').trim() || `Object ${i + 1}`;
        const k = used.get(n) || 0; used.set(n, k + 1);
        if (k) n = `${n} (${k + 1})`;
        meta.tags.push({ name: n, visible: true, color: [180, 185, 192] });
        c.traverse((o) => { o.userData.tags = [n]; });
      });
    }
    // engineer-style edges for meshes that come without them
    const meshes = [];
    root.traverse((o) => { if (o.isMesh) meshes.push(o); });
    // SketchUp DAE stores two-sided faces as front+back copies, which makes every triangle edge show: skip edges there
    for (const m of (ext === 'dae' ? [] : meshes)) {
      const e = new THREE.LineSegments(new THREE.EdgesGeometry(m.geometry, 25));
      e.userData.tags = m.userData.tags || [];
      e.userData.kind = 'edges';
      m.add(e);
    }
    root.traverse((o) => { if (o.isLight || o.isCamera) o.visible = false; });
  }
  if (ext === 'dae' || ext === 'fbx' || ext === '3ds') normalizeMaterials(root);
  root.updateMatrixWorld(true);
  // Navisworks/Civil models often sit at survey coordinates kilometres away from 0,0,0, which makes the view shake: move them home
  if (meta.generic) {
    const c = new THREE.Box3().setFromObject(root).getCenter(new THREE.Vector3());
    if (Math.max(Math.abs(c.x), Math.abs(c.z)) > 5000 || Math.abs(c.y) > 5000) {
      const outer = new THREE.Group();
      outer.userData = root.userData;
      outer.add(root);
      root.position.set(-c.x, Math.abs(c.y) > 5000 ? -c.y : 0, -c.z);
      root = outer;
      root.updateMatrixWorld(true);
    }
  }
  return { root, meta, note };
}

// The patched FBXLoader moved far-away geometry to its own centre: put that centre back on the mesh transform
// (kept in float64 on the CPU, so nothing is lost)
function restoreFbxOffsets(root) {
  const meshes = [];
  root.traverse((o) => { if (o.isMesh && o.geometry.userData.fbxOffset) meshes.push(o); });
  const T = new THREE.Matrix4(), inv = new THREE.Matrix4();
  for (const m of meshes) {
    const [x, y, z] = m.geometry.userData.fbxOffset;
    m.updateMatrix();
    T.makeTranslation(x, y, z);
    m.matrix.multiply(T);
    m.matrix.decompose(m.position, m.quaternion, m.scale);
    inv.makeTranslation(-x, -y, -z);
    for (const c of m.children) { c.updateMatrix(); c.matrix.premultiply(inv); c.matrix.decompose(c.position, c.quaternion, c.scale); }
  }
}

// FBX stores its unit as centimetres per unit (Navisworks/Revit/3ds Max all write it); three.js leaves it to us.
function fbxUnits(root) {
  const f = Number(root.userData && root.userData.unitScaleFactor);
  if (!(f > 0)) return fixUnits(root);
  const s = f / 100; // -> metres
  if (Math.abs(s - 1) > 1e-6) {
    const g = new THREE.Group();
    g.scale.setScalar(s);
    while (root.children.length) g.add(root.children[0]);
    root.add(g);
  }
  return '';
}

// Files with no unit info: guess from size (site models are rarely > 1 km or < 5 cm).
function fixUnits(root) {
  root.updateMatrixWorld(true);
  const size = new THREE.Box3().setFromObject(root).getSize(new THREE.Vector3());
  const d = Math.max(size.x, size.y, size.z);
  let s = 1, note = '';
  if (d > 1000) { s = 0.001; note = 'ไฟล์ไม่มีข้อมูลหน่วย ตีความเป็น mm'; }
  else if (d > 200) { s = 0.01; note = 'ไฟล์ไม่มีข้อมูลหน่วย ตีความเป็น cm'; }
  else note = 'ไฟล์ไม่มีข้อมูลหน่วย ตีความเป็น m';
  if (s !== 1) {
    const g = new THREE.Group();
    g.scale.setScalar(s);
    while (root.children.length) g.add(root.children[0]);
    root.add(g);
  }
  return note;
}

// Phong/Lambert materials from DAE/FBX/3DS often look dark or shiny: convert to the matte look used for glb.
function normalizeMaterials(root) {
  const cache = new Map();
  const conv = (m) => {
    if (!m || m.isMeshStandardMaterial) return m;
    if (cache.has(m)) return cache.get(m);
    const n = new THREE.MeshStandardMaterial({
      color: m.color ? m.color.clone() : 0xc9ccd1, map: m.map || null, roughness: 0.9, metalness: 0,
      transparent: m.transparent, opacity: m.opacity, vertexColors: m.vertexColors, name: m.name,
    });
    // faces whose color only lived on the SketchUp group come through black: show them light grey instead
    if (!n.map && n.color.r + n.color.g + n.color.b < 0.06) n.color.set(0xc9ccd1);
    cache.set(m, n); return n;
  };
  root.traverse((o) => {
    if (o.isMesh) o.material = Array.isArray(o.material) ? o.material.map(conv) : conv(o.material);
    // SketchUp DAE already carries its edges as lines; keep them thin and dark like the glb edges
  });
}
