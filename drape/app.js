import * as THREE from './vendor/three.module.min.js';
import { OrbitControls } from './vendor/OrbitControls.js';
import { DrapeSolver, decodeSDF, deepestPoint, sheetFromPattern, recommendedState } from './solver.js';
import { t, applyI18n, setLang, LANG } from './i18n.js';

// data source: static site (api/*.json next to this page) or the Python server (/api/...)
let API = { list: '/api/molds', mold: id => `/api/mold/${id}`, pattern: id => `/pattern/${id}.js` };
let pattern = null;   // flat pattern of simulator 2 for the current mold (viewer data), if available
function loadScript(src) { return new Promise((ok, err) => { const el = document.createElement('script'); el.src = src; el.onload = ok; el.onerror = () => err(new Error(src)); document.head.appendChild(el); }); }

const $ = id => document.getElementById(id);
const view = $('view');
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(window.devicePixelRatio);
view.appendChild(renderer.domElement);
const scene = new THREE.Scene(); scene.background = new THREE.Color(0xe9ecef);
const camera = new THREE.PerspectiveCamera(40, 1, 1, 10000);
camera.up.set(0, 0, 1);
const controls = new OrbitControls(camera, renderer.domElement);
scene.add(new THREE.HemisphereLight(0xffffff, 0x666666, 1.6));
const dl = new THREE.DirectionalLight(0xffffff, 1.6); dl.position.set(300, -500, 900); scene.add(dl);

let mold = null, sdf = null, solver = null, running = false;
let moldMesh = null, sheetMesh = null, fiberLines = null;

function resize() {
  const w = view.clientWidth, h = view.clientHeight;
  renderer.setSize(w, h); camera.aspect = w / h; camera.updateProjectionMatrix();
}
window.addEventListener('resize', resize); resize();

const REGION_COLORS = [0x8dd3c7, 0xffffb3, 0xbebada, 0xfb8072, 0x80b1d3, 0xfdb462, 0xb3de69, 0xfccde5, 0xd9d9d9, 0xbc80bd, 0xccebc5, 0xffed6f];

function buildMoldMesh() {
  if (moldMesh) scene.remove(moldMesh);
  const V = mold.vertices, F = mold.faces, nf = F.length / 3;
  const pos = new Float32Array(nf * 9), col = new Float32Array(nf * 9);
  const useReg = $('regions').checked, c = new THREE.Color();
  for (let f = 0; f < nf; f++) {
    c.set(useReg ? REGION_COLORS[mold.face_region[f] % REGION_COLORS.length] : 0xb0b4b8);
    for (let k = 0; k < 3; k++) {
      const vi = F[3 * f + k];
      pos.set([V[3 * vi], V[3 * vi + 1], V[3 * vi + 2]], 9 * f + 3 * k);
      col.set([c.r, c.g, c.b], 9 * f + 3 * k);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.computeVertexNormals();
  moldMesh = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.8, polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 2 }));
  scene.add(moldMesh);
}

function params() {
  return {
    topZ: mold.top_z,
    sheet: currentSheet(),
    material: { arealMass_gsm: +$('gsm').value, plyThickness: +$('thick').value, plies: 1, lockDeg: +$('lock').value,
      D1: bendD(), D2: bendD(), Gt: +$('gt').value, friction: +$('mu').value, E1t: 15000, E2t: 15000 },
    process: { mode: 'hand', pressure_kPa: +$('press').value, frontSpeed: +$('front').value, ...pressStart() },
    numerics: { substeps: 10, iterations: 1 },
  };
}
const bendD = () => Math.pow(10, +$('bendR').value);
const sheetParams = () => ({ sizeU: +$('sizeU').value, sizeV: +$('sizeV').value, spacing: +$('spacing').value,
  angleDeg: +$('angle').value, cx: +$('cx').value, cy: +$('cy').value });
// sheet = rectangle from the inputs, or the flat pattern of simulator 2 (shape, darts, slits)
let embed = null;   // pattern mesh embedded in the grid (pattern mode): drawn instead of the grid cells
function currentSheet() {
  const usePat = $('shape').value === 'pattern' && pattern;
  embed = null;
  for (const id of ['sizeU', 'sizeV', 'cx', 'cy', 'angle']) $(id).disabled = !!usePat;
  $('patK').disabled = !usePat;
  if (!usePat) { $('patinfo').textContent = pattern ? '' : t('patNone'); return sheetParams(); }
  const sh = sheetFromPattern(pattern, +$('patK').value, +$('spacing').value);
  const st = pattern.states[+$('patK').value];
  $('patinfo').textContent = t('patInfo', { w: sh.info.width.toFixed(0), h: sh.info.height.toFixed(0), n: sh.info.nCuts,
    d: sh.info.darts, s: sh.info.slits, p95: (100 * st.stats.p95_abs_strain).toFixed(1) });
  embed = sh.embed;
  return { ...sh, spacing: +$('spacing').value };
}
let startPt = null;
function pressStart() {   // hand layup start: deepest point under the sheet (default) or sheet centre
  startPt = $('startMode').value === 'deepest' ? deepestPoint(sdf, currentSheet()) : null;
  $('startinfo').textContent = startPt ? t('startDeep', { x: startPt.x.toFixed(0), y: startPt.y.toFixed(0), z: startPt.z.toFixed(1) })
    : t('startCtr');
  return startPt ? { startU: startPt.u, startV: startPt.v } : { startU: 0, startV: 0 };
}
$('bendR').addEventListener('input', () => { $('bendV').textContent = bendD().toFixed(bendD() < 0.1 ? 3 : 2); });

function buildSheet() {
  for (const o of [sheetMesh, fiberLines]) if (o) scene.remove(o);
  solver = new DrapeSolver(sdf, params());
  const { nu, nv, N } = solver;
  const idx = [];
  if (embed) { solver.embedW = solver.embedWeights(embed); for (let q = 0; q < 3 * embed.faces.length; q++) idx.push(q); }
  else for (let j = 0; j < nv - 1; j++) for (let i = 0; i < nu - 1; i++) {
    const c = j * (nu - 1) + i;
    if ((solver.cellMask && !solver.cellMask[c]) || solver.cutCell[c]) continue;   // outside the pattern / on a cut
    const a = j * nu + i; idx.push(a, a + 1, a + nu + 1, a, a + nu + 1, a + nu);
  }
  const g = new THREE.BufferGeometry();
  const nV = embed ? 3 * embed.faces.length : N;
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(3 * nV), 3));
  g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(3 * nV), 3));
  g.setIndex(idx);
  sheetMesh = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide, roughness: 0.5, metalness: 0.1 }));
  scene.add(sheetMesh);
  // fibre lines: every k-th warp/weft line
  const k = Math.max(1, Math.round(50 / solver.h)), seg = [];
  const has = new Set();   // only fibre segments that exist in the (cut) sheet
  for (const E of [solver.eu, solver.ev]) for (let e = 0; e < E.length; e += 2) has.add(E[e] * N + E[e + 1]);
  for (let j = 0; j < nv; j += k) for (let i = 0; i < nu - 1; i++) if (has.has((j * nu + i) * N + j * nu + i + 1)) seg.push(j * nu + i, j * nu + i + 1);
  const nWarp = seg.length;
  for (let i = 0; i < nu; i += k) for (let j = 0; j < nv - 1; j++) if (has.has((j * nu + i) * N + (j + 1) * nu + i)) seg.push(j * nu + i, (j + 1) * nu + i);
  const lg = new THREE.BufferGeometry();
  lg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(3 * N), 3));
  lg.setIndex(seg);
  lg.addGroup(0, nWarp, 0); lg.addGroup(nWarp, seg.length - nWarp, 1);
  fiberLines = new THREE.LineSegments(lg, [new THREE.LineBasicMaterial({ color: 0xd62728 }), new THREE.LineBasicMaterial({ color: 0x1f5fbf })]);
  fiberLines.visible = $('fibers').checked;
  scene.add(fiberLines);
  updateSheet(true);
}

function colormap(t) { // blue -> white -> red style, t in [0,1]
  const c = new THREE.Color(); c.setHSL(0.66 * (1 - Math.min(1, Math.max(0, t))), 0.85, 0.5); return c;
}
const COLOR = {
  shear: { title: () => t('legShear'), min: 0, max: () => +$('lock').value, f: m => i => Math.abs(m.shear[i]) },
  gap: { title: () => t('legGap'), min: 0, max: () => 10, f: m => i => Math.max(0, m.gap[i]) },
  strain: { title: () => t('legStrain'), min: 0, max: () => 2, f: m => i => 100 * Math.abs(m.strain[i]) },
};
let frameCount = 0;
// embedded vertex q: bilinear weights of the 4 nodes of its grid cell
// (one vertex per face corner, so the two sides of a cut can separate)
function embedEach(fn) {
  const { nodes, w } = solver.embedW, nd = [0, 0, 0, 0], ww = [0, 0, 0, 0];
  for (let q = 0; q < nodes.length / 4; q++) {
    for (let r = 0; r < 4; r++) { nd[r] = nodes[4 * q + r]; ww[r] = w[4 * q + r]; }
    fn(q, nd, ww);
  }
}
function updateSheet(force) {
  const { x, N } = solver;
  const p = sheetMesh.geometry.attributes.position, lp = fiberLines.geometry.attributes.position;
  solver._normals();
  for (let n = 0; n < N; n++) for (let d = 0; d < 3; d++) {
    if (!embed) p.array[3 * n + d] = x[3 * n + d] + 0.6 * solver.normal[3 * n + d];
    lp.array[3 * n + d] = x[3 * n + d] + 1.5 * solver.normal[3 * n + d];
  }
  if (embed) embedEach((q, nd, w) => { for (let d = 0; d < 3; d++) { let v = 0; for (let r = 0; r < 4; r++) v += w[r] * (x[3 * nd[r] + d] + 0.6 * solver.normal[3 * nd[r] + d]); p.array[3 * q + d] = v; } });
  p.needsUpdate = true; lp.needsUpdate = true;
  sheetMesh.geometry.computeVertexNormals();
  if (!force && frameCount % 6) return;
  const m = solver.metrics(), mode = $('color').value, c = sheetMesh.geometry.attributes.color;
  if (mode === 'none') { c.array.fill(0); for (let n = 0; n < c.count; n++) c.array.set([0.12, 0.12, 0.13], 3 * n); $('legend').style.display = 'none'; }
  else {
    const cm = COLOR[mode], val = cm.f(m), mx = cm.max();
    if (embed) embedEach((q, nd, w) => { let v = 0; for (let r = 0; r < 4; r++) v += w[r] * val(nd[r]); const col = colormap(v / mx); c.array.set([col.r, col.g, col.b], 3 * q); });
    else for (let n = 0; n < N; n++) { const col = colormap(val(n) / mx); c.array.set([col.r, col.g, col.b], 3 * n); }
    $('legend').style.display = ''; $('legtitle').textContent = cm.title(); $('lmin').textContent = cm.min; $('lmax').textContent = mx + (mode === 'shear' ? t('lockTag') : '+');
  }
  c.needsUpdate = true;
  // stats over the part of the sheet that lies over the mold top
  const lo = mold.bbox_min, hi = mold.bbox_max;
  let over = 0, gapN = 0;
  for (let n = 0; n < N; n++) {
    const X = x[3 * n], Y = x[3 * n + 1];
    if (!solver.active[n]) continue;   // outside the cut pattern
    if (X > lo[0] && X < hi[0] && Y > lo[1] && Y < hi[1]) { over++; if (m.gap[n] > 1.5) gapN++; }
  }
  const edgeMid = (n) => Math.hypot(x[3 * n] - solver.x0[3 * n], x[3 * n + 1] - solver.x0[3 * n + 1]);
  const { nu, nv } = solver;
  let drawIn = Math.max(edgeMid(Math.floor(nv / 2) * nu), edgeMid(Math.floor(nv / 2) * nu + nu - 1), edgeMid(Math.floor(nu / 2)), edgeMid((nv - 1) * nu + Math.floor(nu / 2)));
  if (solver.cellMask) {   // cut pattern: largest in-plane movement of any node on the pattern outline
    drawIn = 0; const act = (i, j) => i >= 0 && j >= 0 && i < nu && j < nv && solver.active[j * nu + i];
    for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) if (act(i, j) && !(act(i - 1, j) && act(i + 1, j) && act(i, j - 1) && act(i, j + 1))) drawIn = Math.max(drawIn, edgeMid(j * nu + i));
  }
  $('stats').innerHTML = t('stats', { t: solver.t.toFixed(1), n: N, shear: m.maxShear.toFixed(1), lock: $('lock').value,
    locked: (100 * m.lockedFraction).toFixed(1), gap: (100 * gapN / Math.max(over, 1)).toFixed(1), drawIn: drawIn.toFixed(0), strain: (100 * m.maxStrain).toFixed(2) });
  lastMetrics = m;
}
let lastMetrics = null;

let loadToken = 0;
async function loadMold(id) {
  const token = ++loadToken;   // only the last selection is applied (B1-b)
  running = false; $('status').textContent = t('loading', { id }); $('status').style.display = '';
  $('mold').disabled = true;
  try {
    const r = await fetch(API.mold(id));
    if (token !== loadToken) return;
    if (!r.ok) { $('status').textContent = t('error') + await r.text(); return; }
    const data = await r.json();
    if (token !== loadToken) return;
    mold = data; sdf = decodeSDF(mold.sdf);
  } catch (e) { if (token === loadToken) $('status').textContent = t('error') + e.message; return; }
  finally { if (token === loadToken) $('mold').disabled = false; }
  showMoldInfo();
  const ex = mold.bbox_max[0] - mold.bbox_min[0], ey = mold.bbox_max[1] - mold.bbox_min[1], ez = mold.bbox_max[2] - mold.bbox_min[2];
  // defaults per mold: sheet = mold footprint, centred; grid spacing from molds.json when given
  $('sizeU').value = Math.round(ex / 5) * 5; $('sizeV').value = Math.round(ey / 5) * 5; $('cx').value = 0; $('cy').value = 0;
  $('spacing').value = String(mold.sheet_spacing || 10);
  // flat pattern of simulator 2 for this mold (default sheet shape when available)
  pattern = null;
  try { if (!(window.__MOLDS && window.__MOLDS[id])) await loadScript(API.pattern(id)); pattern = window.__MOLDS[id] || null; } catch (e) { pattern = null; }
  if (token !== loadToken) return;
  $('patK').innerHTML = pattern ? pattern.states.map((st, k) => `<option value="${k}">${k}</option>`).join('') : '';
  if (pattern) $('patK').value = String(recommendedState(pattern));
  $('shape').value = pattern ? 'pattern' : 'rect';
  buildMoldMesh(); buildSheet();
  const L = Math.max(ex, ey);
  camera.position.set(0, -1.8 * L, mold.top_z + 1.4 * L); controls.target.set(0, 0, mold.top_z - 0.1 * L); controls.update();
  $('status').style.display = 'none';
}

$('start').onclick = () => { running = true; };
$('pause').onclick = () => { running = false; };
$('reset').onclick = () => { running = false; buildSheet(); };
$('mold').onchange = () => { $('fromfp').style.display = 'none'; loadMold($('mold').value); };
// open the current mold and number of cuts in simulator 2
$('toFP').onclick = () => {
  const base = location.port === '8701' ? `${location.protocol}//${location.hostname}:8702/` : '../flatpattern/';
  const k = pattern && $('shape').value === 'pattern' ? `&k=${$('patK').value}` : '';
  window.open(`${base}?lang=${LANG}${k}#${encodeURIComponent($('mold').value)}`, 'prepreg-flatpattern');
};
$('regions').onchange = buildMoldMesh;
$('fibers').onchange = () => { fiberLines.visible = $('fibers').checked; };
$('color').onchange = () => updateSheet(true);
for (const id of ['shape', 'patK', 'sizeU', 'sizeV', 'cx', 'cy', 'startMode', 'angle', 'spacing', 'gsm', 'thick', 'lock', 'bendR', 'gt', 'mu', 'press', 'front'])
  $(id).addEventListener('change', () => { running = false; buildSheet(); });
$('save').onclick = () => {
  const m = solver.metrics();
  const out = { mold_id: mold.mold_id, source_sha256: mold.source_sha256, units: 'mm', time_s: solver.t,
    validation_status: 'hypothesis', parameters: params(), grid: { nu: solver.nu, nv: solver.nv, spacing: solver.h },
    positions: Array.from(solver.x, v => +v.toFixed(3)), shear_deg: Array.from(m.shear, v => +v.toFixed(2)),
    gap_mm: Array.from(m.gap, v => +v.toFixed(2)), summary: { max_shear_deg: m.maxShear, locked_fraction: m.lockedFraction, max_fiber_strain: m.maxStrain } };
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(out)], { type: 'application/json' }));
  a.download = `drape_${mold.mold_id}.json`; a.click();
};

function showMoldInfo() {
  if (!mold) return;
  const ex = mold.bbox_max[0] - mold.bbox_min[0], ey = mold.bbox_max[1] - mold.bbox_min[1], ez = mold.bbox_max[2] - mold.bbox_min[2];
  $('moldinfo').textContent = t('moldInfo', { label: mold.label ? mold.label + ' · ' : '', x: ex.toFixed(0), y: ey.toFixed(0), z: ez.toFixed(0),
    d: mold.pocket_depth.toFixed(0), s: mold.scale_file_to_mm });
}
let moldList = [];
function fillMoldSelect() {
  const groups = {};   // example molds first, then the real experiment series
  for (const m of moldList) (groups[m.series] = groups[m.series] || []).push(m);
  const names = { example: t('grpExample'), PLA: t('grpPLA'), complex: t('grpComplex') };
  const cur = $('mold').value;
  $('mold').innerHTML = Object.keys(groups).sort((a, b) => (a === 'example' ? -1 : b === 'example' ? 1 : a.localeCompare(b)))
    .map(g => `<optgroup label="${names[g] || g}">` + groups[g].map(m => `<option value="${m.id}" title="${m.label || ''}">${m.id}</option>`).join('') + '</optgroup>').join('');
  if (cur) $('mold').value = cur;
}
function refreshLanguage() {
  fillMoldSelect(); showMoldInfo();
  if (solver) { pressStart(); updateSheet(true); }
}
$('lang').value = LANG; applyI18n();
$('lang').onchange = () => setLang($('lang').value, refreshLanguage);

(async () => {
  let list;
  try {
    const st = location.protocol === 'file:' ? null : await fetch('api/molds.json').catch(() => null);
    if (st && st.ok) { list = await st.json(); API = { list: 'api/molds.json', mold: id => `api/mold/${id}.json`, pattern: id => `../flatpattern/data/${id}.js` }; }
    else {
      if (location.protocol === 'file:') throw new Error('file');
      list = await (await fetch(API.list)).json();
    }
    if (!list.length) throw new Error('empty');
  } catch (e) {
    $('status').innerHTML = e.message === 'empty' ? t('noMolds') : t('noServer');
    return;
  }
  moldList = list; fillMoldSelect();
  const q = new URLSearchParams(location.search);
  if (q.get('mold')) $('mold').value = q.get('mold');
  await loadMold($('mold').value);
  // opened from simulator 2 ("test this pattern"): use its flat pattern and number of cuts
  if (pattern && q.get('shape') === 'pattern' && q.get('k') !== null && +q.get('k') >= 0 && +q.get('k') < pattern.states.length) {
    $('shape').value = 'pattern'; $('patK').value = String(+q.get('k')); buildSheet();
    $('fromfp').style.display = ''; $('fromfp').innerHTML = t('fromFP', { id: mold.mold_id, k: pattern.states[+q.get('k')].n_cuts });
  }
  if (q.get('prerun')) { for (let i = 0; i < 60 * +q.get('prerun'); i++) solver.step(1 / 60); updateSheet(true); }
  if (q.get('autostart')) running = true;
})();

function loop() {
  requestAnimationFrame(loop);
  if (running && solver) { solver.step(1 / 60); frameCount++; updateSheet(false); }
  controls.update(); renderer.render(scene, camera);
}
loop();
