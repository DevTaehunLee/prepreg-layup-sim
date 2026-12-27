// Prepreg draping solver: XPBD (Macklin et al. 2016, "XPBD: position-based simulation of
// compliant constrained dynamics") with small steps (Macklin et al. 2019).
// Pure module, no DOM / three.js, so it runs in the browser and in node tests.
//
// Units inside the solver: mm, kg, s  ->  force = mN, pressure kPa = mN/mm^2,
// stiffness per width N/mm = 1000 mN/mm, bending rigidity N*mm = 1000 mN*mm.
//
// Model (all material numbers come from the UI and are labelled hypothesis until measured):
//  * sheet = regular grid aligned with the fibres: i along warp (0 deg), j along weft (90 deg)
//  * fibre stretch: distance constraints on grid edges, stiffness E*t per direction
//  * in-plane (trellis) shear: diagonal constraints, stiffness G*t; beyond the locking angle
//    the shorter diagonal may not shorten further (hard limit, wrinkles form out of plane)
//  * bending: discrete curvature (x[i-1] - 2x[i] + x[i+1]) along each fibre line,
//    energy D/2 * kappa^2 per area, D per direction (UD: D0 != D90)
//  * contact: mold signed distance field, offset by half the laminate thickness,
//    Coulomb friction (static/kinetic, single coefficient)
//  * load: gravity (real mass) + pressure on the bag side of the sheet (normal direction).
//    'vacuum' = everywhere, ramped; 'hand' = inside a front growing from a start point.
//  * Mass scaling: inertia is scaled so the forming is quasi-static and visible in seconds.
//    Forces are NOT scaled, so the final equilibrium is unchanged (standard practice in
//    explicit forming simulation). Velocity damping removes kinetic energy.

const DEG = Math.PI / 180;

export function decodeSDF(sdfJson) {
  const bin = typeof atob === 'function'
    ? Uint8Array.from(atob(sdfJson.values_b64), c => c.charCodeAt(0))
    : Uint8Array.from(Buffer.from(sdfJson.values_b64, 'base64'));
  return {
    origin: sdfJson.origin, h: sdfJson.spacing,
    nx: sdfJson.shape[0], ny: sdfJson.shape[1], nz: sdfJson.shape[2],
    v: new Float32Array(bin.buffer, bin.byteOffset, bin.byteLength / 4),
  };
}

// trilinear SDF value and gradient (out[0..3] = d, gx, gy, gz)
export function sampleSDF(s, x, y, z, out) {
  let fx = (x - s.origin[0]) / s.h, fy = (y - s.origin[1]) / s.h, fz = (z - s.origin[2]) / s.h;
  const BIG = 1e6;
  if (fx < 0 || fy < 0 || fx > s.nx - 1.001 || fy > s.ny - 1.001 || fz > s.nz - 1.001) {
    out[0] = BIG; out[1] = 0; out[2] = 0; out[3] = 1; return out;
  }
  if (fz < 0) fz = 0; // below the grid: extrude the lowest slice (vertical outer walls)
  const i = Math.floor(fx), j = Math.floor(fy), k = Math.min(Math.floor(fz), s.nz - 2);
  const tx = fx - i, ty = fy - j, tz = fz - k;
  const nz = s.nz, nyz = s.ny * nz, v = s.v;
  const b = i * nyz + j * nz + k;
  const c000 = v[b], c001 = v[b + 1], c010 = v[b + nz], c011 = v[b + nz + 1];
  const c100 = v[b + nyz], c101 = v[b + nyz + 1], c110 = v[b + nyz + nz], c111 = v[b + nyz + nz + 1];
  const c00 = c000 + (c001 - c000) * tz, c01 = c010 + (c011 - c010) * tz;
  const c10 = c100 + (c101 - c100) * tz, c11 = c110 + (c111 - c110) * tz;
  const c0 = c00 + (c01 - c00) * ty, c1 = c10 + (c11 - c10) * ty;
  out[0] = c0 + (c1 - c0) * tx;
  // analytic gradient of the trilinear interpolant
  out[1] = (c1 - c0) / s.h;
  out[2] = ((1 - tx) * (c01 - c00) + tx * (c11 - c10)) / s.h;
  const d0 = (1 - ty) * (c001 - c000) + ty * (c011 - c010);
  const d1 = (1 - ty) * (c101 - c100) + ty * (c111 - c110);
  out[3] = ((1 - tx) * d0 + tx * d1) / s.h;
  return out;
}

export const DEFAULTS = {
  // cellMask / cutSegments: optional cut-pattern shape (null = full rectangle); listed here so merge() keeps them
  sheet: { sizeU: 500, sizeV: 500, spacing: 5, angleDeg: 0, cx: 0, cy: 0, lift: 2, cellMask: null, cutSegments: null },
  material: {
    arealMass_gsm: 645,       // prepreg areal mass (fibre + resin), g/m^2
    plyThickness: 0.045,      // mm, partner data 2026-12-18 (areal mass above is still the old 0.4 mm reference: hypothesis)
    plies: 1,
    E1t: 15000, E2t: 15000,   // N/mm, warp / weft tensile stiffness per width
    Gt: 0.00603,              // N/mm = partner G region 1 (0.134 MPa, 0-0.0747 rad) x 0.045 mm
    lockDeg: 23.1,            // deg, partner data (0.403 rad)
    D1: 18.93, D2: 18.93,     // N*mm per width = partner 473.34 N*mm^2 / 25 mm (specimen width assumed: hypothesis)
    friction: 0.202,          // partner data 0.202 +- 0.011
  },
  process: {
    mode: 'hand',             // 'hand' | 'vacuum' | 'gravity'
    pressure_kPa: 10,
    rampTime: 1.0,            // s, vacuum ramp
    frontSpeed: 150,          // mm/s, hand mode growth of the pressed area (material distance)
    startU: 0, startV: 0,     // hand mode start point, sheet material coords (mm, centre = 0)
  },
  numerics: { substeps: 20, iterations: 1, damping: 6, massScale: 'auto', targetAccel: 3000, maxSpeed: 1500 , cellContact: true, cellContactPasses: 1, cellContactLattice: 3, cellContactSkin: 0.5, cellContactSpacing: 1.5, cellContactEvery: 1 },
};

function merge(a, b) {
  const o = {};
  for (const k of Object.keys(a)) o[k] = (b && b[k] !== undefined) ? b[k] : a[k];
  return o;
}

export class DrapeSolver {
  constructor(sdf, opts = {}) {
    this.sdf = sdf;
    this.sheet = merge(DEFAULTS.sheet, opts.sheet);
    this.mat = merge(DEFAULTS.material, opts.material);
    this.proc = merge(DEFAULTS.process, opts.process);
    this.num = merge(DEFAULTS.numerics, opts.numerics);
    this.topZ = opts.topZ ?? 0;
    this._build();
  }

  _build() {
    const S = this.sheet, M = this.mat, h = S.spacing;
    const nu = Math.round(S.sizeU / h) + 1, nv = Math.round(S.sizeV / h) + 1;
    this.nu = nu; this.nv = nv; this.h = h;
    const N = nu * nv; this.N = N;
    this.x = new Float64Array(3 * N); this.xp = new Float64Array(3 * N); this.v = new Float64Array(3 * N);
    this.uv = new Float64Array(2 * N); this.x0 = new Float64Array(3 * N);
    this.area = new Float64Array(N);
    const ca = Math.cos(S.angleDeg * DEG), sa = Math.sin(S.angleDeg * DEG);
    this.thick = M.plyThickness * M.plies;
    const z0 = this.topZ + S.lift + this.thick / 2;
    for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
      const n = j * nu + i, u = i * h - S.sizeU / 2, w = j * h - S.sizeV / 2;
      this.uv[2 * n] = u; this.uv[2 * n + 1] = w;
      this.x[3 * n] = S.cx + ca * u - sa * w; this.x[3 * n + 1] = S.cy + sa * u + ca * w; this.x[3 * n + 2] = z0;
      const au = (i === 0 || i === nu - 1) ? 0.5 : 1, av = (j === 0 || j === nv - 1) ? 0.5 : 1;
      this.area[n] = au * av * h * h;
    }
    // Optional sheet shape (2026-12-08): cellMask[(nv-1)*(nu-1)] = 1 for cells inside a cut pattern
    // (e.g. the flat pattern of simulator 2); cutSegments = [u1,v1,u2,v2,...] (sheet material
    // coords, mm, centre = 0) along which the sheet is cut (dart/slit sides). Inactive nodes have
    // no mass, no constraints and no contact.
    this.cellMask = S.cellMask || null;
    this.active = new Uint8Array(N).fill(1);
    if (this.cellMask) {
      this.active.fill(0); this.area.fill(0);
      for (let j = 0; j < nv - 1; j++) for (let i = 0; i < nu - 1; i++) {
        if (!this.cellMask[j * (nu - 1) + i]) continue;
        for (const q of [j * nu + i, j * nu + i + 1, (j + 1) * nu + i, (j + 1) * nu + i + 1]) { this.active[q] = 1; this.area[q] += 0.25 * h * h; }
      }
    }
    const segs = S.cutSegments || [];
    const cross = (ax, ay, bx, by) => {        // does segment a-b (material coords) cross a cut?
      for (let k = 0; k < segs.length; k += 4) {
        const cx = segs[k], cy = segs[k + 1], dx = segs[k + 2], dy = segs[k + 3];
        const d1 = (dx - cx) * (ay - cy) - (dy - cy) * (ax - cx), d2 = (dx - cx) * (by - cy) - (dy - cy) * (bx - cx);
        const d3 = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax), d4 = (bx - ax) * (dy - ay) - (by - ay) * (dx - ax);
        if (((d1 > 0) !== (d2 > 0)) && ((d3 > 0) !== (d4 > 0))) return true;
      }
      return false;
    };
    this._cross = cross;
    const U = (n) => this.uv[2 * n], V = (n) => this.uv[2 * n + 1];
    const cellOn = (i, j) => i >= 0 && j >= 0 && i < nu - 1 && j < nv - 1 && (!this.cellMask || this.cellMask[j * (nu - 1) + i]);
    const edgeOK = (a, b, c1, c2) => (c1 || c2) && !(segs.length && cross(U(a), V(a), U(b), V(b)));
    this.x0.set(this.x);
    // masses
    const rhoA = M.arealMass_gsm * M.plies * 1e-9; // kg/mm^2
    this.mReal = new Float64Array(N);
    for (let n = 0; n < N; n++) this.mReal[n] = rhoA * this.area[n];
    const pmax = this.proc.mode === 'gravity' ? 0 : this.proc.pressure_kPa;
    let s = this.num.massScale;
    if (s === 'auto') s = Math.max(1, pmax / (rhoA * this.num.targetAccel));
    this.massScale = s;
    this.w = new Float64Array(N);
    for (let n = 0; n < N; n++) this.w[n] = this.active[n] ? 1 / (this.mReal[n] * s) : 0;

    // constraints
    const eu = [], ev = [], dg = [], bu = [], bv = [];
    this.cutCell = new Uint8Array((nu - 1) * (nv - 1));
    for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
      const n = j * nu + i;
      const okU = (ii) => ii >= 0 && ii < nu - 1 && edgeOK(j * nu + ii, j * nu + ii + 1, cellOn(ii, j), cellOn(ii, j - 1));
      const okV = (jj) => jj >= 0 && jj < nv - 1 && edgeOK(jj * nu + i, (jj + 1) * nu + i, cellOn(i, jj), cellOn(i - 1, jj));
      if (okU(i)) eu.push(n, n + 1);
      if (okV(j)) ev.push(n, n + nu);
      if (cellOn(i, j)) {
        if (!(segs.length && (cross(U(n), V(n), U(n + nu + 1), V(n + nu + 1)) || cross(U(n + 1), V(n + 1), U(n + nu), V(n + nu)))))
          dg.push(n, n + nu + 1, n + 1, n + nu);
        else this.cutCell[j * (nu - 1) + i] = 1;     // a cut runs through this cell (not drawn)
      }
      if (i > 0 && okU(i - 1) && okU(i)) bu.push(n - 1, n, n + 1);
      if (j > 0 && okV(j - 1) && okV(j)) bv.push(n - nu, n, n + nu);
    }
    // a cut that ends inside a cell (dart tip) may cross an edge but no diagonal: also a cut cell
    if (segs.length) for (let j = 0; j < nv - 1; j++) for (let i = 0; i < nu - 1; i++) {
      const n = j * nu + i;
      if (cellOn(i, j) && (cross(U(n), V(n), U(n + 1), V(n + 1)) || cross(U(n), V(n), U(n + nu), V(n + nu)) ||
          cross(U(n + 1), V(n + 1), U(n + nu + 1), V(n + nu + 1)) || cross(U(n + nu), V(n + nu), U(n + nu + 1), V(n + nu + 1)))) this.cutCell[j * (nu - 1) + i] = 1;
    }
    this.eu = Int32Array.from(eu); this.ev = Int32Array.from(ev); this.dg = Int32Array.from(dg);
    this.bu = Int32Array.from(bu); this.bv = Int32Array.from(bv);
    // compliances (mm/mN etc.)
    this.aEu = 1 / (M.E1t * 1000); this.aEv = 1 / (M.E2t * 1000);
    this.aG = 1 / (Math.max(M.Gt, 1e-9) * 1000);
    this.aBu = h * h / (Math.max(M.D1, 1e-12) * 1000); this.aBv = h * h / (Math.max(M.D2, 1e-12) * 1000);
    const th = (90 - M.lockDeg) * DEG;           // fibre angle at lock
    this.dLock = 2 * h * Math.sin(th / 2);       // shorter diagonal at lock
    this.dRest = Math.SQRT2 * h;
    this.t = 0; this.contact = new Uint8Array(N);
    // bilinear weights (a=(i,j), b=(i+1,j), c=(i,j+1), d=(i+1,j+1)) of the in-cell contact samples:
    // an LxL interior lattice plus L points on each of the two cell edges this cell owns
    const smp = [];
    const add = (u, v) => smp.push((1 - u) * (1 - v), u * (1 - v), (1 - u) * v, u * v);
    // samples per cell side: spacing <= cellContactSpacing mm (convex 90-degree mold edges sag
    // through a coarser lattice), at least cellContactLattice
    const L = Math.max(this.num.cellContactLattice, Math.ceil(h / this.num.cellContactSpacing) - 1);
    for (let a = 1; a <= L; a++) for (let b = 1; b <= L; b++) add(a / (L + 1), b / (L + 1));
    // all four edges (the far edges of the last row/column would otherwise never be checked)
    for (let a = 1; a <= L; a++) { const t = a / (L + 1); add(t, 0); add(0, t); add(t, 1); add(1, t); }
    this._cellSamples = new Float64Array(smp);
    this._dist = new Float64Array(N).fill(1e9);
    this.normal = new Float64Array(3 * N);
    this._tmp = new Float64Array(4);
  }

  // per node unit normal (bag side = +), central differences on the grid
  _normals() {
    if (this.cellMask) return this._normalsMasked();
    const { nu, nv, x, normal } = this;
    for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
      const n = j * nu + i;
      const a = 3 * (j * nu + Math.min(i + 1, nu - 1)), b = 3 * (j * nu + Math.max(i - 1, 0));
      const c = 3 * (Math.min(j + 1, nv - 1) * nu + i), d = 3 * (Math.max(j - 1, 0) * nu + i);
      const ux = x[a] - x[b], uy = x[a + 1] - x[b + 1], uz = x[a + 2] - x[b + 2];
      const vx = x[c] - x[d], vy = x[c + 1] - x[d + 1], vz = x[c + 2] - x[d + 2];
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const l = Math.hypot(nx, ny, nz) || 1;
      normal[3 * n] = nx / l; normal[3 * n + 1] = ny / l; normal[3 * n + 2] = nz / l;
    }
  }

  // with a cut pattern: per node, sum of the normals of its active cells (cell diagonals cross)
  _normalsMasked() {
    const { nu, nv, x, normal, cellMask } = this;
    normal.fill(0);
    for (let j = 0; j < nv - 1; j++) for (let i = 0; i < nu - 1; i++) {
      if (!cellMask[j * (nu - 1) + i]) continue;
      const a = 3 * (j * nu + i), b = a + 3, c = a + 3 * nu, d = c + 3;
      const px = x[d] - x[a], py = x[d + 1] - x[a + 1], pz = x[d + 2] - x[a + 2];
      const qx = x[c] - x[b], qy = x[c + 1] - x[b + 1], qz = x[c + 2] - x[b + 2];
      const nx = py * qz - pz * qy, ny = pz * qx - px * qz, nz = px * qy - py * qx;
      for (const k of [a, b, c, d]) { normal[k] += nx; normal[k + 1] += ny; normal[k + 2] += nz; }
    }
    for (let k = 0; k < normal.length; k += 3) {
      const l = Math.hypot(normal[k], normal[k + 1], normal[k + 2]) || 1;
      normal[k] /= l; normal[k + 1] /= l; normal[k + 2] /= l;
    }
  }

  pressureAt(n) {
    const P = this.proc;
    if (P.mode === 'gravity') return 0;
    if (P.mode === 'vacuum') return P.pressure_kPa * Math.min(1, this.t / Math.max(P.rampTime, 1e-6));
    const du = this.uv[2 * n] - P.startU, dv = this.uv[2 * n + 1] - P.startV;
    return Math.hypot(du, dv) <= P.frontSpeed * this.t ? P.pressure_kPa : 0;
  }

  step(dtFrame = 1 / 60) {
    const ns = this.num.substeps, dt = dtFrame / ns;
    // in-cell contact every cellContactEvery substeps and always on the last one, so every
    // frame the solver returns satisfies it
    const ev = this.num.cellContactEvery;
    for (let s = 0; s < ns; s++) { this._cellNow = (s === ns - 1) || ((s + 1) % ev === 0); this._substep(dt); }
  }

  _substep(dt) {
    const { N, x, xp, v, w, area, mReal, normal } = this;
    const g = 9810; // mm/s^2
    this._normals();
    for (let n = 0; n < N; n++) {
      const p = this.pressureAt(n);
      const k = 3 * n, wi = w[n];
      // forces in mN: gravity on real mass, pressure on the bag side pushes along -normal
      const fx = -p * area[n] * normal[k], fy = -p * area[n] * normal[k + 1];
      const fz = -mReal[n] * g - p * area[n] * normal[k + 2];
      v[k] += dt * fx * wi; v[k + 1] += dt * fy * wi; v[k + 2] += dt * fz * wi;
      xp[k] = x[k]; xp[k + 1] = x[k + 1]; xp[k + 2] = x[k + 2];
      x[k] += dt * v[k]; x[k + 1] += dt * v[k + 1]; x[k + 2] += dt * v[k + 2];
    }
    const dt2 = dt * dt;
    for (let it = 0; it < this.num.iterations; it++) {
      this._distance(this.eu, this.h, this.aEu / dt2);
      this._distance(this.ev, this.h, this.aEv / dt2);
      this._shear(this.aG / dt2);
      this._bend(this.bu, this.aBu / dt2);
      this._bend(this.bv, this.aBv / dt2);
    }
    this._collide();
    const damp = Math.exp(-this.num.damping * dt), vmax = this.num.maxSpeed;
    for (let k = 0; k < 3 * N; k += 3) {
      let vx = (x[k] - xp[k]) / dt * damp, vy = (x[k + 1] - xp[k + 1]) / dt * damp, vz = (x[k + 2] - xp[k + 2]) / dt * damp;
      const sp = Math.hypot(vx, vy, vz);
      if (sp > vmax) { const f = vmax / sp; vx *= f; vy *= f; vz *= f; }
      v[k] = vx; v[k + 1] = vy; v[k + 2] = vz;
    }
    this.t += dt;
  }

  _project(a, b, C, at) {
    // one XPBD distance-type update (lambda reset every substep: small-steps variant)
    const x = this.x, w = this.w;
    const ia = 3 * a, ib = 3 * b;
    const dx = x[ia] - x[ib], dy = x[ia + 1] - x[ib + 1], dz = x[ia + 2] - x[ib + 2];
    const l = Math.hypot(dx, dy, dz);
    if (l < 1e-12) return;
    const wsum = w[a] + w[b];
    const dl = -(l - C) / (wsum + at);
    const nx = dx / l * dl, ny = dy / l * dl, nz = dz / l * dl;
    x[ia] += w[a] * nx; x[ia + 1] += w[a] * ny; x[ia + 2] += w[a] * nz;
    x[ib] -= w[b] * nx; x[ib + 1] -= w[b] * ny; x[ib + 2] -= w[b] * nz;
  }

  _distance(E, rest, at) {
    for (let e = 0; e < E.length; e += 2) this._project(E[e], E[e + 1], rest, at);
  }

  _len(a, b) {
    const x = this.x, ia = 3 * a, ib = 3 * b;
    return Math.hypot(x[ia] - x[ib], x[ia + 1] - x[ib + 1], x[ia + 2] - x[ib + 2]);
  }

  _shear(at) {
    const D = this.dg, dLock = this.dLock, dRest = this.dRest;
    for (let c = 0; c < D.length; c += 4) {
      const l1 = this._len(D[c], D[c + 1]), l2 = this._len(D[c + 2], D[c + 3]);
      // locking: the shorter diagonal may not go below its length at the locking angle
      if (l1 < dLock) this._project(D[c], D[c + 1], dLock, 0);
      else this._project(D[c], D[c + 1], dRest, at);
      if (l2 < dLock) this._project(D[c + 2], D[c + 3], dLock, 0);
      else this._project(D[c + 2], D[c + 3], dRest, at);
    }
  }

  _bend(B, at) {
    // vector constraint C = x0 - 2 x1 + x2 = 0; grad weights (1, -2, 1)
    const x = this.x, w = this.w;
    for (let c = 0; c < B.length; c += 3) {
      const a = B[c], m = B[c + 1], b = B[c + 2];
      const ia = 3 * a, im = 3 * m, ib = 3 * b;
      const wsum = w[a] + 4 * w[m] + w[b] + at;
      for (let d = 0; d < 3; d++) {
        const C = x[ia + d] - 2 * x[im + d] + x[ib + d];
        const dl = -C / wsum;
        x[ia + d] += w[a] * dl; x[im + d] -= 2 * w[m] * dl; x[ib + d] += w[b] * dl;
      }
    }
  }

  _collide() {
    const { N, x, xp, sdf, contact } = this, off = this.thick / 2, mu = this.mat.friction, s = this._tmp;
    for (let n = 0; n < N; n++) {
      const k = 3 * n;
      if (!this.active[n]) { contact[n] = 0; continue; }
      sampleSDF(sdf, x[k], x[k + 1], x[k + 2], s);
      this._dist[n] = s[0];
      const pen = s[0] - off;
      if (pen >= 0) { contact[n] = 0; continue; }
      let gx = s[1], gy = s[2], gz = s[3];
      const gl = Math.hypot(gx, gy, gz) || 1; gx /= gl; gy /= gl; gz /= gl;
      x[k] -= pen * gx; x[k + 1] -= pen * gy; x[k + 2] -= pen * gz;
      contact[n] = 1;
      // Coulomb friction on the tangential displacement of this substep
      let tx = x[k] - xp[k], ty = x[k + 1] - xp[k + 1], tz = x[k + 2] - xp[k + 2];
      const dn = tx * gx + ty * gy + tz * gz;
      tx -= dn * gx; ty -= dn * gy; tz -= dn * gz;
      const tl = Math.hypot(tx, ty, tz), lim = mu * -pen;
      const f = tl <= lim ? 1 : lim / tl;
      x[k] -= f * tx; x[k + 1] -= f * ty; x[k + 2] -= f * tz;
    }
    if (this.num.cellContact && this._cellNow !== false) this._collideCells();
  }

  // Contact inside grid cells (2026-12-06, "the carbon must not enter the mold"): node-only
  // contact lets convex mold edges poke through between nodes. Each cell is also checked at
  // bilinear sample points; a penetrating sample pushes its 4 corner nodes out along the SDF
  // normal with bilinear weights (equal-mass position projection, lambda = -pen / sum w^2).
  // cellContactSkin (mm) keeps samples slightly off the mold so the bilinear surface between
  // samples does not dip in at convex edges. Pure contact geometry: no material parameter.
  _collideCells() {
    const { nu, nv, x, sdf } = this, off = this.thick / 2 + this.num.cellContactSkin, s = this._tmp, S = this._cellSamples;
    const reach = 0.75 * this.h + off + 1.0;
    for (let pass = 0; pass < this.num.cellContactPasses; pass++) {
      for (let j = 0; j < nv - 1; j++) for (let i = 0; i < nu - 1; i++) {
        const n0 = j * nu + i, ids = [n0, n0 + 1, n0 + nu, n0 + nu + 1];
        // a cell whose corners are all farther than its half-diagonal (+ margin) cannot touch the mold
        const dm = Math.min(this._dist[n0], this._dist[n0 + 1], this._dist[n0 + nu], this._dist[n0 + nu + 1]);
        if (dm > reach) continue;
        if ((this.cellMask && !this.cellMask[j * (nu - 1) + i]) || this.cutCell[j * (nu - 1) + i]) continue;   // cut cell: corners on both sides of a cut
        for (let t = 0; t < S.length; t += 4) {
          const W = [S[t], S[t + 1], S[t + 2], S[t + 3]];
          let px = 0, py = 0, pz = 0;
          for (let c = 0; c < 4; c++) { const k = 3 * ids[c]; px += W[c] * x[k]; py += W[c] * x[k + 1]; pz += W[c] * x[k + 2]; }
          sampleSDF(sdf, px, py, pz, s);
          const pen = s[0] - off;
          if (pen >= 0) continue;
          let gx = s[1], gy = s[2], gz = s[3];
          const gl = Math.hypot(gx, gy, gz) || 1; gx /= gl; gy /= gl; gz /= gl;
          const lam = -pen / (W[0] * W[0] + W[1] * W[1] + W[2] * W[2] + W[3] * W[3]);
          for (let c = 0; c < 4; c++) {
            const k = 3 * ids[c], d = lam * W[c];
            x[k] += d * gx; x[k + 1] += d * gy; x[k + 2] += d * gz;
            this.contact[ids[c]] = 1;
          }
        }
      }
    }
  }

  // Deepest point of the sheet SURFACE inside the mold (mm, >= 0): bilinear samples on a
  // (res+1)^2 lattice per grid cell, SDF minus half the laminate thickness. 0 = no penetration.
  maxPenetration(res = 8) {
    const { nu, nv, x, sdf } = this, off = this.thick / 2, s = this._tmp;
    let worst = 0;
    for (let j = 0; j < nv - 1; j++) for (let i = 0; i < nu - 1; i++) {
      if ((this.cellMask && !this.cellMask[j * (nu - 1) + i]) || this.cutCell[j * (nu - 1) + i]) continue;
      const a = 3 * (j * nu + i), b = a + 3, c = a + 3 * nu, d = c + 3;
      for (let p = 0; p <= res; p++) for (let q = 0; q <= res; q++) {
        const u = p / res, v = q / res, wa = (1 - u) * (1 - v), wb = u * (1 - v), wc = (1 - u) * v, wd = u * v;
        sampleSDF(sdf, wa * x[a] + wb * x[b] + wc * x[c] + wd * x[d], wa * x[a + 1] + wb * x[b + 1] + wc * x[c + 1] + wd * x[d + 1],
          wa * x[a + 2] + wb * x[b + 2] + wc * x[c + 2] + wd * x[d + 2], s);
        if (off - s[0] > worst) worst = off - s[0];
      }
    }
    return worst;
  }

  // Drawing a cut pattern mesh embedded in the grid (from sheetFromPattern().embed): per face corner,
  // 4 grid nodes + bilinear weights. In a cell crossed by a cut, nodes on the other side of the cut
  // (seen from the face centroid) get weight 0, so the two sides of a dart/slit move apart.
  embedWeights(embed) {
    const { nu, h, uv } = this, F = embed.faces, nodes = new Int32Array(12 * F.length), w = new Float32Array(12 * F.length);
    const P = (q) => { const c = embed.cell[q], i = c % (nu - 1), a = (c - i) / (nu - 1) * nu + i; return [uv[2 * a] + embed.st[2 * q] * h, uv[2 * a + 1] + embed.st[2 * q + 1] * h, a, c]; };
    for (let f = 0; f < F.length; f++) {
      const p = F[f].map(P), gx = (p[0][0] + p[1][0] + p[2][0]) / 3, gy = (p[0][1] + p[1][1] + p[2][1]) / 3;
      for (let k = 0; k < 3; k++) {
        const [, , a, c] = p[k], q = F[f][k], s = embed.st[2 * q], t = embed.st[2 * q + 1], o = 12 * f + 4 * k;
        const nd = [a, a + 1, a + nu, a + nu + 1], ww = [(1 - s) * (1 - t), s * (1 - t), (1 - s) * t, s * t];
        if (this.cutCell[c]) {
          let sum = 0;
          for (let r = 0; r < 4; r++) { if (this._cross(gx, gy, uv[2 * nd[r]], uv[2 * nd[r] + 1])) ww[r] = 0; sum += ww[r]; }
          if (sum > 1e-6) for (let r = 0; r < 4; r++) ww[r] /= sum;
          else { ww[0] = (1 - s) * (1 - t); ww[1] = s * (1 - t); ww[2] = (1 - s) * t; ww[3] = s * t; }
        }
        for (let r = 0; r < 4; r++) { nodes[o + r] = nd[r]; w[o + r] = ww[r]; }
      }
    }
    return { nodes, w };
  }

  // ---------------------------------------------------------------- results
  // Per node: shear angle (deg), gap to mold (mm), max fibre strain, contact flag.
  metrics() {
    const { nu, nv, N, x, h } = this;
    const shear = new Float32Array(N), cnt = new Float32Array(N), gap = new Float32Array(N), strain = new Float32Array(N);
    const s = this._tmp, off = this.thick / 2;
    let lockedArea = 0, totalArea = 0, maxShear = 0;
    const lockTol = 1.0;
    for (let j = 0; j < nv - 1; j++) for (let i = 0; i < nu - 1; i++) {
      if ((this.cellMask && !this.cellMask[j * (nu - 1) + i]) || this.cutCell[j * (nu - 1) + i]) continue;
      const a = j * nu + i, b = a + 1, c = a + nu, d = c + 1;
      const ux = x[3 * b] - x[3 * a] + x[3 * d] - x[3 * c], uy = x[3 * b + 1] - x[3 * a + 1] + x[3 * d + 1] - x[3 * c + 1], uz = x[3 * b + 2] - x[3 * a + 2] + x[3 * d + 2] - x[3 * c + 2];
      const vx = x[3 * c] - x[3 * a] + x[3 * d] - x[3 * b], vy = x[3 * c + 1] - x[3 * a + 1] + x[3 * d + 1] - x[3 * b + 1], vz = x[3 * c + 2] - x[3 * a + 2] + x[3 * d + 2] - x[3 * b + 2];
      const cosv = (ux * vx + uy * vy + uz * vz) / (Math.hypot(ux, uy, uz) * Math.hypot(vx, vy, vz) || 1);
      const gam = Math.asin(Math.max(-1, Math.min(1, cosv))) / DEG; // 0 = orthogonal fibres
      for (const q of [a, b, c, d]) { shear[q] += gam; cnt[q] += 1; }
      totalArea += h * h;
      if (Math.abs(gam) >= this.mat.lockDeg - lockTol) lockedArea += h * h;
      maxShear = Math.max(maxShear, Math.abs(gam));
    }
    for (let n = 0; n < N; n++) shear[n] /= cnt[n] || 1;
    const edge = (E) => {
      for (let e = 0; e < E.length; e += 2) {
        const st = this._len(E[e], E[e + 1]) / h - 1;
        if (Math.abs(st) > Math.abs(strain[E[e]])) strain[E[e]] = st;
        if (Math.abs(st) > Math.abs(strain[E[e + 1]])) strain[E[e + 1]] = st;
      }
    };
    edge(this.eu); edge(this.ev);
    let maxStrain = 0;
    for (let n = 0; n < N; n++) {
      const k = 3 * n;
      if (!this.active[n]) { gap[n] = 0; continue; }
      sampleSDF(this.sdf, x[k], x[k + 1], x[k + 2], s);
      gap[n] = s[0] - off;
      maxStrain = Math.max(maxStrain, Math.abs(strain[n]));
    }
    return { shear, gap, strain, maxShear, lockedFraction: lockedArea / totalArea, maxStrain };
  }

  kineticEnergyRate() {
    let s = 0; for (let k = 0; k < this.v.length; k++) s = Math.max(s, Math.abs(this.v[k]));
    return s; // max nodal speed, mm/s (scaled dynamics)
  }
}

// ---------------------------------------------------------------------------
// Press start point for hand layup "deepest first" (user-specified 2026-12-06).
// Height map of the mold top surface from the SDF (first inside crossing scanning down),
// narrow recesses (holes narrower than ~2*closeRadius, e.g. bolt holes) are filled by a
// morphological closing (square window), then the lowest point under the sheet footprint
// is taken; ties within tieTol mm go to the point nearest the sheet centre. A lowest level whose
// connected area is smaller than a closeRadius disc (edge notches) is skipped.
// closeRadius and tieTol are numerical parameters (hypothesis), not material data.
export function surfaceHeightMap(sdf) {
  const { nx, ny, nz, h, origin, v } = sdf;
  const z = new Float64Array(nx * ny).fill(NaN);
  for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) {
    const base = (i * ny + j) * nz;
    for (let k = nz - 1; k >= 0; k--) {
      if (v[base + k] < 0) {
        const zk = origin[2] + k * h;
        z[i * ny + j] = k === nz - 1 ? zk : zk + h * (-v[base + k]) / (v[base + k + 1] - v[base + k]);
        break;
      }
    }
  }
  return z;
}

function windowFilter(a, nx, ny, r, pick) {
  const tmp = new Float64Array(nx * ny), out = new Float64Array(nx * ny);
  for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) {     // along j
    let best = NaN;
    for (let d = -r; d <= r; d++) { const jj = j + d; if (jj < 0 || jj >= ny) continue; const x = a[i * ny + jj]; if (!Number.isNaN(x)) best = Number.isNaN(best) ? x : pick(best, x); }
    tmp[i * ny + j] = best;
  }
  for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) {     // along i
    let best = NaN;
    for (let d = -r; d <= r; d++) { const ii = i + d; if (ii < 0 || ii >= nx) continue; const x = tmp[ii * ny + j]; if (!Number.isNaN(x)) best = Number.isNaN(best) ? x : pick(best, x); }
    out[i * ny + j] = best;
  }
  return out;
}

export function deepestPoint(sdf, sheet, { closeRadius = 15, tieTol = 0.5 } = {}) {
  const { nx, ny, h, origin } = sdf;
  const raw = surfaceHeightMap(sdf);
  const r = Math.max(1, Math.round(closeRadius / h));
  const closed = windowFilter(windowFilter(raw, nx, ny, r, Math.max), nx, ny, r, Math.min);
  const cx = sheet.cx || 0, cy = sheet.cy || 0, a = (sheet.angleDeg || 0) * DEG, ca = Math.cos(a), sa = Math.sin(a);
  const cand = [];
  let zmin = Infinity;
  for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) {
    const n = i * ny + j; if (Number.isNaN(raw[n])) continue;
    const x = origin[0] + i * h, y = origin[1] + j * h, dx = x - cx, dy = y - cy;
    const u = ca * dx + sa * dy, w = -sa * dx + ca * dy;
    if (Math.abs(u) > sheet.sizeU / 2 || Math.abs(w) > sheet.sizeV / 2) continue;
    cand.push([closed[n], x, y, u, w, n]); if (closed[n] < zmin) zmin = closed[n];
  }
  if (!cand.length) return null;
  // the lowest level must form a connected area of at least minArea (else it is a notch or small
  // pocket at the mold edge, e.g. clamp notches): drop it and take the next level up
  const minCells = Math.PI * (closeRadius / h) ** 2;
  const zs = new Map(cand.map(c => [c[5], c]));
  const alive = new Set(zs.keys());
  while (alive.size) {
    let z0 = Infinity; for (const n of alive) z0 = Math.min(z0, zs.get(n)[0]);
    const level = new Set([...alive].filter(n => zs.get(n)[0] <= z0 + tieTol));
    const seen = new Set(); let best = null;
    for (const s0 of level) {
      if (seen.has(s0)) continue;
      const comp = [s0]; seen.add(s0);
      for (let q = 0; q < comp.length; q++) {
        const n = comp[q], i = Math.floor(n / ny), j = n % ny;
        for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const ii = i + di, jj = j + dj, m = ii * ny + jj;
          if (ii >= 0 && ii < nx && jj >= 0 && jj < ny && level.has(m) && !seen.has(m)) { seen.add(m); comp.push(m); }
        }
      }
      if (comp.length < minCells) continue;
      for (const n of comp) { const c = zs.get(n); if (!best || Math.hypot(c[3], c[4]) < Math.hypot(best[3], best[4])) best = c; }
    }
    if (best) return { z: best[0], x: best[1], y: best[2], u: best[3], v: best[4] };
    for (const n of level) alive.delete(n);
  }
  return null;
}

// ---------------------------------------------------------------------------
// Sheet from a flat pattern of simulator 2 (2026-12-08). `pattern` is the viewer data object
// (vertices = 3D layup surface, states[k] = {uv, faces, origin, cuts}); the pattern is placed by
// a 2D rigid fit (rotation + translation) of its uv coordinates onto the XY positions of the
// 3D points they came from, so fibres follow the pattern's 0/90 axes (as drawn in simulator 2).
// Returns sheet options for DrapeSolver: size, centre, angle, cellMask, cutSegments.
export function sheetFromPattern(pattern, k, spacing) {
  const st = pattern.states[k], V = pattern.vertices, uv = st.uv, org = st.origin;
  // rigid fit Q ~ R P + t (Kabsch in 2D)
  let pu = 0, pv = 0, qx = 0, qy = 0; const n = uv.length;
  for (let i = 0; i < n; i++) { pu += uv[i][0]; pv += uv[i][1]; qx += V[org[i]][0]; qy += V[org[i]][1]; }
  pu /= n; pv /= n; qx /= n; qy /= n;
  let sxx = 0, sxy = 0;
  for (let i = 0; i < n; i++) {
    const a = uv[i][0] - pu, b = uv[i][1] - pv, c = V[org[i]][0] - qx, d = V[org[i]][1] - qy;
    sxx += a * c + b * d; sxy += a * d - b * c;
  }
  const th = Math.atan2(sxy, sxx), ca = Math.cos(th), sa = Math.sin(th);
  const tx = qx - (ca * pu - sa * pv), ty = qy - (sa * pu + ca * pv);
  // sheet = pattern bounding box + one cell of margin, centred on the box
  let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
  for (const [a, b] of uv) { u0 = Math.min(u0, a); u1 = Math.max(u1, a); v0 = Math.min(v0, b); v1 = Math.max(v1, b); }
  const h = spacing, mu = (u0 + u1) / 2, mv = (v0 + v1) / 2;
  const sizeU = Math.ceil((u1 - u0) / h + 2) * h, sizeV = Math.ceil((v1 - v0) / h + 2) * h;
  const nu = Math.round(sizeU / h) + 1, nv = Math.round(sizeV / h) + 1;
  // cell mask: cell centre inside a pattern triangle
  const mask = new Uint8Array((nu - 1) * (nv - 1));
  const gu = (a) => (a - mu + sizeU / 2) / h - 0.5, gv = (b) => (b - mv + sizeV / 2) / h - 0.5;  // cell index of a point
  for (const f of st.faces) {
    const A = uv[f[0]], B = uv[f[1]], C = uv[f[2]];
    const i0 = Math.max(0, Math.floor(Math.min(gu(A[0]), gu(B[0]), gu(C[0])))), i1 = Math.min(nu - 2, Math.ceil(Math.max(gu(A[0]), gu(B[0]), gu(C[0]))));
    const j0 = Math.max(0, Math.floor(Math.min(gv(A[1]), gv(B[1]), gv(C[1])))), j1 = Math.min(nv - 2, Math.ceil(Math.max(gv(A[1]), gv(B[1]), gv(C[1]))));
    const den = (B[1] - C[1]) * (A[0] - C[0]) + (C[0] - B[0]) * (A[1] - C[1]);
    if (Math.abs(den) < 1e-12) continue;
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const pu_ = mu - sizeU / 2 + (i + 0.5) * h, pv_ = mv - sizeV / 2 + (j + 0.5) * h;
      const l1 = ((B[1] - C[1]) * (pu_ - C[0]) + (C[0] - B[0]) * (pv_ - C[1])) / den;
      const l2 = ((C[1] - A[1]) * (pu_ - C[0]) + (A[0] - C[0]) * (pv_ - C[1])) / den;
      if (l1 >= -1e-9 && l2 >= -1e-9 && 1 - l1 - l2 >= -1e-9) mask[j * (nu - 1) + i] = 1;
    }
  }
  // embedding of the pattern mesh in the grid (for drawing the exact outline, darts and holes):
  // each pattern vertex -> cell (i, j) + bilinear coords (s, t); its cell is made active
  const fu = (a) => (a - mu + sizeU / 2) / h, fv = (b) => (b - mv + sizeV / 2) / h;   // node coords
  const ecell = new Int32Array(uv.length), est = new Float32Array(2 * uv.length);
  for (let q = 0; q < uv.length; q++) {
    const a = fu(uv[q][0]), b = fv(uv[q][1]);
    const i = Math.min(nu - 2, Math.max(0, Math.floor(a))), j = Math.min(nv - 2, Math.max(0, Math.floor(b)));
    ecell[q] = j * (nu - 1) + i; est[2 * q] = a - i; est[2 * q + 1] = b - j; mask[ecell[q]] = 1;
  }
  // cut lines (both sides of every dart / slit), in sheet material coords
  const segs = [];
  for (const c of st.cuts || []) for (const side of [c.side_a, c.side_b]) for (let q = 0; q + 1 < side.length; q++)
    segs.push(side[q][0] - mu, side[q][1] - mv, side[q + 1][0] - mu, side[q + 1][1] - mv);
  const cx = ca * mu - sa * mv + tx, cy = sa * mu + ca * mv + ty;
  return { sizeU, sizeV, cx, cy, angleDeg: th / DEG, cellMask: mask, cutSegments: segs,
    embed: { faces: st.faces, cell: ecell, st: est },
    info: { width: u1 - u0, height: v1 - v0, nCuts: st.n_cuts, darts: (st.cuts || []).filter(c => c.kind === 'dart').length,
      slits: (st.cuts || []).filter(c => c.kind !== 'dart').length, cells: mask.reduce((a, b) => a + b, 0) } };
}

export function recommendedState(pattern, thr = 0.05) {
  const k = pattern.states.findIndex(s => s.stats.p95_abs_strain <= thr);
  return k < 0 ? pattern.states.length - 1 : k;
}
