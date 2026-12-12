/* SIPI — models/via-model.js
 * A signal via from L1 to L5 of a twelve-layer board, with up to two ground vias
 * beside it, read on a TDR and as an insertion loss.
 *
 * THE BOARD. Copper layers L0..L11, every even layer a solid ground plane (L0 is
 * the top surface), every odd layer a signal layer; L11 is the bottom surface.
 * Eleven equal dielectrics fill the thickness left by twelve copper layers. The
 * trace arrives on L1, a stripline between L0 and L2, and leaves on L5, between
 * L4 and L6. Both are 50 ohm. Pads sit on L1 and L5 (and L11 when the barrel
 * reaches it); non-functional pads are removed; every plane at the via site has
 * an antipad cut round it, including those over a buried via's pads.
 *
 * THE PHYSICS. The structure of the physics-based via model, in its lowest order:
 *
 *   1. Between two ground planes, a vertical current is a two-dimensional problem:
 *      the planes image it into an infinite column, so the field does not depend
 *      on height. A via drives the plane pair as a port, and the voltage it sees
 *      between the planes is that of an outgoing radial wave,
 *
 *          Z = (omega mu h / 4) H0(2)(k a),   k = omega sqrt(Dk) / c
 *
 *      for a barrel of radius a in a pair spaced h. Its imaginary part is the
 *      via's loop inductance; its real part is power the via launches into the
 *      plane pair and never gets back.
 *   2. A ground via through every plane is a short across each pair at its own
 *      position. With ports at the signal via and the ground vias, mutual terms
 *      Z_ij = (omega mu h / 4) H0(2)(k d_ij), and each ground via shorted, the pair
 *      seen by the signal via is
 *
 *          Z_pair = Z_ss - z_s^T Z_gg^-1 z_s
 *
 *      At low frequency this is exactly the two-wire loop inductance; at high
 *      frequency it is the radial wave with part of it reflected back by the posts.
 *   3. The barrel and its pads are one conductor. Their capacitance to each plane
 *      comes from an axisymmetric electrostatic solve of each plane pair the barrel
 *      sits in: barrel and pad at 1 V, planes at 0 V with their antipads cut.
 *   4. A node for the barrel and one for each plane at the via; the plane nodes
 *      chained by the pairs' impedances, the barrel tied to each by its
 *      capacitance. Each trace's return splits evenly between its two planes. That
 *      network's two-port is the via, and it sits in a K.cascadeS chain between
 *      the two traces like any other section.
 *
 * WHAT IS LEFT OUT, and the panel says so: the planes are infinite, so there is no
 * board edge to resonate (Layer transitions shows a finite one); there is no
 * dielectric or conductor loss; the ground vias change the inductance and the
 * radiation but not the capacitance, which holds while they sit outside the
 * antipad; a pair the barrel only partly crosses is treated as if it carried the
 * barrel's current over its whole height; and only the plane pairs' fundamental
 * (TEM) wave is kept, which holds while a pair is much thinner than half a
 * wavelength — to about 150 GHz here, beyond what the edges ask for.
 *
 * No DOM. Requires js/viz-kit.js.
 */
(function () {
  'use strict';
  const root = typeof window !== 'undefined' ? window : globalThis;
  const NS = (root.SIPI = root.SIPI || { viz: {} });
  const K = NS.kit;
  const V = ((NS.models = NS.models || {}).via = {});

  const MIL = 25.4e-6;               // m
  const C0 = 299792458;              // m/s
  const MU0 = 4e-7 * Math.PI;        // H/m
  const EPS0 = 8.8541878128e-12;     // F/m
  const Z0 = 50;
  const DK = 4.0;
  const T_CU = 1.2;                  // mil, every copper layer
  const BARREL = 10;                 // mil, plated barrel diameter
  const PAD = 20;                    // mil, pad diameter on L1, L5 and L11
  const GROUND = 10;                 // mil, ground via barrel diameter
  const LAYERS = 12;
  const LAUNCH_PS = 100, TRACE_PS = 100;   // the instrument's line, then each 50 ohm trace
  const NFFT = 8192, DT = 1e-12;

  V.Z0 = Z0; V.DK = DK; V.T_CU = T_CU; V.BARREL = BARREL; V.PAD = PAD; V.GROUND = GROUND;
  V.LAUNCH_PS = LAUNCH_PS; V.TRACE_PS = TRACE_PS; V.MIL = MIL;

  V.defaults = {
    type: 'through',        // 'through' | 'backdrill' | 'buried'
    board: 93,              // mil, overall thickness
    residual: 8,            // mil of barrel left below L5 by a backdrill
    antipad: 30,            // mil, antipad diameter on every plane
    n: 0,                   // ground vias: 0, 1 or 2
    d1: 1.0, a1: 0,         // mm and degrees, first ground via from the signal via's centre
    d2: 1.0, a2: 180,       // the second
    tr: 25                  // ps, 10-90% at the via
  };

  /* ---------- the stackup ---------- */
  V.stack = function (board) {
    const h = (board - LAYERS * T_CU) / (LAYERS - 1);       // mil, each dielectric
    const top = (k) => k * (T_CU + h);                        // mil from the top surface
    return { h, board, top, bot: (k) => top(k) + T_CU, mid: (k) => top(k) + T_CU / 2,
             pair: 2 * h + T_CU };                            // plane-to-plane spacing of a pair
  };

  /* Where the barrel is plated, and which pads it carries, for each kind of via. */
  V.barrel = function (p) {
    const S = V.stack(p.board);
    if (p.type === 'buried') return { z0: S.top(1), z1: S.bot(5), pads: [1, 5] };
    if (p.type === 'backdrill') return { z0: 0, z1: Math.min(S.board, S.bot(5) + Math.max(0, p.residual)), pads: [1, 5] };
    return { z0: 0, z1: S.board, pads: [1, 5, 11] };
  };
  /* The unused barrel below L5, the one a TDR and a notch can see. */
  V.stubMil = function (p) {
    const S = V.stack(p.board), b = V.barrel(p);
    return Math.max(0, b.z1 - S.bot(5));
  };

  /* ---------- Bessel functions of the first and second kind, orders 0 and 1 ----------
     Abramowitz and Stegun 9.4.1-9.4.6, |error| below 1e-7. The gate checks them
     against the Wronskian J1 Y0 - J0 Y1 = 2 / (pi x), which none of them uses. */
  function poly(c, u) { let s = 0; for (let i = c.length - 1; i >= 0; i--) s = s * u + c[i]; return s; }
  const J0S = [1, -2.2499997, 1.2656208, -0.3163866, 0.0444479, -0.0039444, 0.0002100];
  const Y0S = [0.36746691, 0.60559366, -0.74350384, 0.25300117, -0.04261214, 0.00427916, -0.00024846];
  const J1S = [0.5, -0.56249985, 0.21093573, -0.03954289, 0.00443319, -0.00031761, 0.00001109];
  const Y1S = [-0.6366198, 0.2212091, 2.1682709, -1.3164827, 0.3123951, -0.0400976, 0.0027873];
  const F0 = [0.79788456, -0.00000077, -0.00552740, -0.00009512, 0.00137237, -0.00072805, 0.00014476];
  const T0 = [-0.78539816, -0.04166397, -0.00003954, 0.00262573, -0.00054125, -0.00029333, 0.00013558];
  const F1 = [0.79788456, 0.00000156, 0.01659667, 0.00017105, -0.00249511, 0.00113653, -0.00020033];
  const T1 = [-2.35619449, 0.12499612, 0.00005650, -0.00637879, 0.00074348, 0.00079824, -0.00029166];
  V.bessel = function (x) {
    if (x <= 3) {
      const u = (x / 3) * (x / 3);
      const j0 = poly(J0S, u), j1 = x * poly(J1S, u);
      const lg = (2 / Math.PI) * Math.log(x / 2);
      return { j0, y0: lg * j0 + poly(Y0S, u), j1, y1: (lg * x * j1 + poly(Y1S, u)) / x };
    }
    const w = 3 / x, s = 1 / Math.sqrt(x);
    const f0 = poly(F0, w), t0 = x + poly(T0, w), f1 = poly(F1, w), t1 = x + poly(T1, w);
    return { j0: s * f0 * Math.cos(t0), y0: s * f0 * Math.sin(t0), j1: s * f1 * Math.cos(t1), y1: s * f1 * Math.sin(t1) };
  };
  /* H0(2)(x) = J0 - j Y0: an outgoing wave under the e^(j omega t) convention the kit uses. */
  function h0(x) { const b = V.bessel(x); return [b.j0, -b.y0]; }
  function cmul(a, b) { return [a[0] * b[0] - a[1] * b[1], a[0] * b[1] + a[1] * b[0]]; }
  function cdiv(a, b) { const m = b[0] * b[0] + b[1] * b[1]; return [(a[0] * b[0] + a[1] * b[1]) / m, (a[1] * b[0] - a[0] * b[1]) / m]; }
  function csub(a, b) { return [a[0] - b[0], a[1] - b[1]]; }

  /* The ground vias as points, in metres, from the panel's polar positions. */
  /* The ground vias as points, in metres, from the panel's polar positions. The
     reader's requested distances are kept as they are; only the placement used is
     clamped: clear of the antipad, no further than D_MAX, and two ground vias at
     least a drill apart (two holes cannot share a place, and the thin-wire terms
     below lose their meaning before that). A second via that would overlap the
     first is moved out along its own direction, or in if it is already at the edge. */
  const D_MAX = 2.5;                                                  // mm
  const MIN_SEP = GROUND * MIL * 1e3 + 0.05;                          // mm, centre to centre
  V.D_MAX = D_MAX; V.MIN_SEP = MIN_SEP;
  V.minPostMm = (p) => (p.antipad / 2 + GROUND / 2) * MIL * 1e3 + 0.02;
  V.posts = function (p) {
    const out = [];
    const minD = V.minPostMm(p);
    for (let i = 1; i <= Math.min(2, p.n || 0); i++) {
      const a = p['a' + i] * Math.PI / 180;
      let d = Math.min(D_MAX, Math.max(minD, p['d' + i]));
      if (i === 2 && out.length) {
        const f = out[0], sep = (dd) => Math.hypot(dd * Math.cos(a) - f.dMm * Math.cos(f.deg * Math.PI / 180),
                                                   dd * Math.sin(a) - f.dMm * Math.sin(f.deg * Math.PI / 180));
        if (sep(d) < MIN_SEP) {
          let up = d, dn = d;
          while (up < D_MAX && sep(up) < MIN_SEP) up = Math.min(D_MAX, up + 0.01);
          while (dn > minD && sep(dn) < MIN_SEP) dn = Math.max(minD, dn - 0.01);
          d = sep(up) >= MIN_SEP && (up - d <= d - dn || sep(dn) < MIN_SEP) ? up : dn;
        }
      }
      out.push({ x: d * 1e-3 * Math.cos(a), y: d * 1e-3 * Math.sin(a), dMm: d, deg: p['a' + i] });
    }
    return out;
  };

  /* The plane pair as the signal via sees it, per unit height of the pair: Z_pair / h.
     Multiply by a pair's spacing for its impedance. */
  V.pairPerHeight = function (f, posts) {
    const w = 2 * Math.PI * f, k = w * Math.sqrt(DK) / C0;
    const a = BARREL / 2 * MIL, ag = GROUND / 2 * MIL;
    const pre = w * MU0 / 4;
    let z = h0(k * a);
    if (posts.length === 1) {
      const zs = h0(k * Math.hypot(posts[0].x, posts[0].y)), zg = h0(k * ag);
      z = csub(z, cdiv(cmul(zs, zs), zg));
    } else if (posts.length === 2) {
      const s1 = h0(k * Math.hypot(posts[0].x, posts[0].y)), s2 = h0(k * Math.hypot(posts[1].x, posts[1].y));
      const gg = h0(k * ag);
      const sep = Math.hypot(posts[0].x - posts[1].x, posts[0].y - posts[1].y);
      const gm = h0(k * Math.max(sep, MIN_SEP * 1e-3));      // never closer than V.posts allows
      // z_s^T [gg gm; gm gg]^-1 z_s, the 2 x 2 inverse written out
      const det = csub(cmul(gg, gg), cmul(gm, gm));
      const sq = [cmul(s1, s1)[0] + cmul(s2, s2)[0], cmul(s1, s1)[1] + cmul(s2, s2)[1]];
      const num = csub(cmul(gg, sq), cmul([2 * gm[0], 2 * gm[1]], cmul(s1, s2)));
      z = csub(z, cdiv(num, det));
    }
    return [pre * z[0], pre * z[1]];
  };

  /* ---------- the capacitance of the barrel and pads to the planes ----------
     One plane pair at a time, from the middle of the plane above to the middle of
     the plane below: an axisymmetric Laplace solve on a grid uniform in height
     and geometric in radius, by finite volumes (the radial conductance between
     two rings is exactly 2 pi dz / ln(r2/r1)). Inside the antipads the top and
     bottom are mirror planes, as in a stack of identical pairs. Returns the
     charge on the upper and lower plane with the barrel at 1 V: their
     capacitances, in farads. */
  V.cellSpec = function (p, c) {
    /* c = 0..4: the pair from plane 2c to plane 2c+2, around signal layer 2c+1.
       c = 5: from plane L10 to the bottom surface, around L11. */
    const S = V.stack(p.board), b = V.barrel(p);
    const z0 = S.mid(2 * c);
    const height = c < 5 ? 2 * (T_CU + S.h) : S.bot(11) - z0;
    const sig = 2 * c + 1;
    const lo = Math.max(0, b.z0 - z0), hi = Math.min(height, b.z1 - z0);
    /* Every plane at the via site has the antipad cut, including L0 above a buried
       via's L1 pad and L6 below its L5 pad, which the barrel never reaches: clearing
       the planes next to a high-speed pad is the usual design choice, and it keeps
       one antipad control meaning one thing. (The solver takes rapTop / rapBot, 0 for
       a solid plane, if a case ever needs the other choice.) */
    return {
      h: S.h, height, antipad: p.antipad,
      barrel: hi > lo + 1e-9 ? [lo, hi] : null,
      pad: b.pads.includes(sig) ? [S.top(sig) - z0, S.bot(sig) - z0] : null,
      bottomPlane: c < 5
    };
  };
  /* which plane layers a pair's upper and lower capacitance belong to */
  V.cellPlanes = (c) => (c < 5 ? [2 * c, 2 * c + 2] : [10]);

  const CELL_CACHE = new Map();
  V.cellCap = function (spec, fine) {
    const key = JSON.stringify(spec) + (fine ? 'f' : '');
    if (CELL_CACHE.has(key)) return CELL_CACHE.get(key);
    const res = solveCell(spec, fine || 1);
    if (CELL_CACHE.size > 400) CELL_CACHE.clear();
    CELL_CACHE.set(key, res);
    return res;
  };

  function solveCell(spec, fine) {
    if (!spec.barrel && !spec.pad) return { up: 0, down: 0, total: 0, iters: 0 };
    /* spec.rap, spec.rpad and spec.tcu override the board's antipad radius, pad
       radius and plane copper thickness: the gate builds its textbook cases that way. */
    const a = BARREL / 2, rap = spec.rap || spec.antipad / 2, rpad = spec.rpad || PAD / 2;
    const rTop = spec.rapTop !== undefined ? spec.rapTop : rap, rBot = spec.rapBot !== undefined ? spec.rapBot : rap;
    const tcu = spec.tcu || T_CU;
    const H = spec.height;
    const dz = T_CU / (4 * fine);
    const nz = Math.max(8, Math.round(H / dz));
    const dzz = H / nz;
    const rmin = 0.25 * a, rmax = Math.max(rap, rTop, rBot, rpad) + 2 * (2 * spec.h + T_CU);
    const q = 1 + 0.05 / fine;
    const nr = Math.ceil(Math.log(rmax / rmin) / Math.log(q)) + 1;
    const r = new Float64Array(nr);
    for (let i = 0; i < nr; i++) r[i] = rmin * Math.pow(q, i);
    r[nr - 1] = rmax;
    // face radii: geometric midpoints; inner face at rmin carries nothing
    const rf = new Float64Array(nr + 1);
    rf[0] = rmin; rf[nr] = rmax;
    for (let i = 1; i < nr; i++) rf[i] = Math.sqrt(r[i - 1] * r[i]);
    const N = nr * (nz + 1), id = (i, k) => k * nr + i;
    /* 0 free, 1 at 1 V (barrel, pad), 2 at 0 V upper plane, 3 at 0 V lower plane, 4 at 0 V far wall */
    const kind = new Uint8Array(N), phi = new Float64Array(N);
    const inZ = (zz, span) => span && zz >= span[0] - 1e-9 && zz <= span[1] + 1e-9;
    for (let k = 0; k <= nz; k++) {
      const zz = k * dzz;
      for (let i = 0; i < nr; i++) {
        const n = id(i, k);
        if (i === nr - 1) { kind[n] = 4; continue; }
        if (zz <= tcu / 2 + 1e-9 && r[i] >= rTop) { kind[n] = 2; continue; }
        if (spec.bottomPlane && zz >= H - tcu / 2 - 1e-9 && r[i] >= rBot) { kind[n] = 3; continue; }
        if (r[i] <= a && inZ(zz, spec.barrel)) { kind[n] = 1; phi[n] = 1; continue; }
        if (spec.pad && r[i] <= rpad && inZ(zz, spec.pad)) { kind[n] = 1; phi[n] = 1; continue; }
      }
    }
    /* finite-volume conductances (per unit permittivity, in mil) */
    const gR = new Float64Array(N), gZ = new Float64Array(N);   // to (i+1,k) and to (i,k+1)
    for (let k = 0; k <= nz; k++) {
      const hz = (k === 0 || k === nz) ? dzz / 2 : dzz;
      for (let i = 0; i < nr; i++) {
        if (i < nr - 1) gR[id(i, k)] = 2 * Math.PI * hz / Math.log(r[i + 1] / r[i]);
        if (k < nz) gZ[id(i, k)] = Math.PI * (rf[i + 1] * rf[i + 1] - rf[i] * rf[i]) / dzz;
      }
    }
    /* first guess: falls off linearly from the barrel to the antipad */
    for (let n = 0; n < N; n++) if (!kind[n]) { const i = n % nr; phi[n] = Math.max(0, Math.min(1, (rap - r[i]) / (rap - a))); }
    const omega = 1.95;           // with 1e-6 below: 40% faster than 1.9 and 1e-7, capacitance within 0.003%
    let it = 0;
    for (; it < 6000; it++) {
      let worst = 0;
      for (let k = 0; k <= nz; k++) {
        for (let i = 0; i < nr; i++) {
          const n = id(i, k);
          if (kind[n]) continue;
          let s = 0, g = 0;
          if (i > 0) { const c = gR[n - 1]; s += c * phi[n - 1]; g += c; }
          if (i < nr - 1) { const c = gR[n]; s += c * phi[n + 1]; g += c; }
          if (k > 0) { const c = gZ[n - nr]; s += c * phi[n - nr]; g += c; }
          if (k < nz) { const c = gZ[n]; s += c * phi[n + nr]; g += c; }
          const nu = phi[n] + omega * (s / g - phi[n]);
          const d = Math.abs(nu - phi[n]);
          if (d > worst) worst = d;
          phi[n] = nu;
        }
      }
      if (worst < 1e-6) break;
    }
    /* charge on each conductor: the flux leaving it into free nodes */
    const Q = [0, 0, 0, 0, 0];
    const flux = (n, m, c) => { if (kind[n] && !kind[m]) Q[kind[n]] += c * (phi[n] - phi[m]); };
    for (let k = 0; k <= nz; k++) {
      for (let i = 0; i < nr; i++) {
        const n = id(i, k);
        if (i < nr - 1) { flux(n, n + 1, gR[n]); flux(n + 1, n, gR[n]); }
        if (k < nz) { flux(n, n + nr, gZ[n]); flux(n + nr, n, gZ[n]); }
      }
    }
    const e = EPS0 * DK * MIL;            // conductances are in mil
    // the far wall's sliver of charge goes to the planes in proportion
    const up = -Q[2], dn = -Q[3], wall = -Q[4];
    const share = up + dn > 0 ? wall / (up + dn) : 0;
    return { up: e * up * (1 + share), down: e * dn * (1 + share), total: e * Q[1], iters: it,
             grid: { nr, nz } };
  }

  /* Every capacitance from the barrel to a plane, in farads, keyed by plane layer. */
  V.caps = function (p) {
    const out = { 0: 0, 2: 0, 4: 0, 6: 0, 8: 0, 10: 0 };
    const cells = [];
    for (let c = 0; c <= 5; c++) {
      const spec = V.cellSpec(p, c), res = V.cellCap(spec);
      cells.push({ c, spec, res });
      const pl = V.cellPlanes(c);
      out[pl[0]] += res.up;
      if (pl[1] !== undefined) out[pl[1]] += res.down;
    }
    return { byPlane: out, cells, total: Object.values(out).reduce((s, v) => s + v, 0) };
  };

  /* ---------- the via as a two-port ----------
     Nodes: the barrel B and the planes P0..P10 at the via. P2 is the reference.
     Branches: the barrel's capacitance to each plane, and each plane pair's
     impedance between its two planes. The trace on L1 drives B against the mean
     of P0 and P2; the trace on L5 against the mean of P4 and P6. */
  const PLANES = [0, 2, 4, 6, 8, 10];
  V.network = function (p) {
    const S = V.stack(p.board);
    const posts = V.posts(p);
    const caps = V.caps(p);
    const hPair = S.pair * MIL;
    // node order: B, P0, P4, P6, P8, P10  (P2 grounded)
    const nodeOf = { B: 0, 0: 1, 4: 2, 6: 3, 8: 4, 10: 5 };
    const w1 = [1, -0.5, 0, 0, 0, 0];             // + (-0.5 on P2, which is ground)
    const w2 = [1, 0, -0.5, -0.5, 0, 0];
    return {
      posts, caps, stack: S,
      z(f) {
        const w = 2 * Math.PI * f;
        /* The 6 x 6 nodal admittance, real and imaginary parts, row-major, with the
           two port weightings as two extra columns: one elimination serves both. */
        const n = 6, m = n + 2;
        const Ar = new Float64Array(n * m), Ai = new Float64Array(n * m);
        const stamp = (a, b, yr, yi) => {
          if (a >= 0) { Ar[a * m + a] += yr; Ai[a * m + a] += yi; }
          if (b >= 0) { Ar[b * m + b] += yr; Ai[b * m + b] += yi; }
          if (a >= 0 && b >= 0) { Ar[a * m + b] -= yr; Ai[a * m + b] -= yi; Ar[b * m + a] -= yr; Ai[b * m + a] -= yi; }
        };
        const node = (L) => (L === 2 ? -1 : nodeOf[L]);
        for (const L of PLANES) {
          const c = caps.byPlane[L];
          if (c > 0) stamp(0, node(L), 0, w * c);
        }
        const zp = V.pairPerHeight(f, posts);
        const zr = zp[0] * hPair, zi = zp[1] * hPair;
        const mm = zr * zr + zi * zi;
        for (let j = 0; j < 5; j++) stamp(node(PLANES[j]), node(PLANES[j + 1]), zr / mm, -zi / mm);
        for (let i = 0; i < n; i++) { Ar[i * m + n] = w1[i]; Ar[i * m + n + 1] = w2[i]; }
        const x = eliminate(Ar, Ai, n, m);
        // Z_pq = w_p . Y^-1 w_q
        const dot = (wv, col) => { let r = 0, i = 0; for (let k = 0; k < n; k++) { r += wv[k] * x[0][k * 2 + col]; i += wv[k] * x[1][k * 2 + col]; } return [r, i]; };
        return { z11: dot(w1, 0), z12: dot(w1, 1), z21: dot(w2, 0), z22: dot(w2, 1) };
      }
    };
  };

  /* Complex Gaussian elimination with partial pivoting on an n x (n + 2) augmented
     matrix; returns the two solution columns interleaved, [re, im]. */
  function eliminate(ar, ai, n, m) {
    for (let c = 0; c < n; c++) {
      let piv = c, best = -1;
      for (let r = c; r < n; r++) { const q = ar[r * m + c] ** 2 + ai[r * m + c] ** 2; if (q > best) { best = q; piv = r; } }
      if (piv !== c) for (let k = 0; k < m; k++) {
        let t = ar[c * m + k]; ar[c * m + k] = ar[piv * m + k]; ar[piv * m + k] = t;
        t = ai[c * m + k]; ai[c * m + k] = ai[piv * m + k]; ai[piv * m + k] = t;
      }
      const pr = ar[c * m + c], pi = ai[c * m + c], pm = pr * pr + pi * pi;
      for (let r = c + 1; r < n; r++) {
        const fr = (ar[r * m + c] * pr + ai[r * m + c] * pi) / pm, fi = (ai[r * m + c] * pr - ar[r * m + c] * pi) / pm;
        if (fr === 0 && fi === 0) continue;
        for (let k = c; k < m; k++) {
          const xr = ar[c * m + k], xi = ai[c * m + k];
          ar[r * m + k] -= fr * xr - fi * xi;
          ai[r * m + k] -= fr * xi + fi * xr;
        }
      }
    }
    const xr = new Float64Array(n * 2), xi = new Float64Array(n * 2);
    for (let col = 0; col < 2; col++) {
      for (let r = n - 1; r >= 0; r--) {
        let sr = ar[r * m + n + col], si = ai[r * m + n + col];
        for (let k = r + 1; k < n; k++) {
          const yr = xr[k * 2 + col], yi = xi[k * 2 + col];
          sr -= ar[r * m + k] * yr - ai[r * m + k] * yi; si -= ar[r * m + k] * yi + ai[r * m + k] * yr;
        }
        const pr = ar[r * m + r], pi = ai[r * m + r], pm = pr * pr + pi * pi;
        xr[r * 2 + col] = (sr * pr + si * pi) / pm; xi[r * 2 + col] = (si * pr - sr * pi) / pm;
      }
    }
    return [xr, xi];
  }

  /* The via's ABCD from its Z-parameters: A = Z11/Z21, B = det/Z21, C = 1/Z21, D = Z22/Z21. */
  V.abcdOf = function (Z) {
    const det = csub(cmul(Z.z11, Z.z22), cmul(Z.z12, Z.z21));
    const A = cdiv(Z.z11, Z.z21), B = cdiv(det, Z.z21), C = cdiv([1, 0], Z.z21), D = cdiv(Z.z22, Z.z21);
    return { ar: A[0], ai: A[1], br: B[0], bi: B[1], cr: C[0], ci: C[1], dr: D[0], di: D[1] };
  };

  V.sections = function (p, net) {
    net = net || V.network(p);
    const line = (ps) => ({ type: 'line', z: Z0, td: ps * 1e-12, lossDb: 0, dielFrac: 1, lossRefHz: 10e9 });
    return [line(LAUNCH_PS), line(TRACE_PS), { type: 'abcd', at: (f) => V.abcdOf(net.z(f)) }, line(TRACE_PS)];
  };

  /* The whole reading. Time zero is the edge's 50% point; the via sits at round
     trip 2 (launch + trace). */
  V.run = function (pIn) {
    const p = Object.assign({}, V.defaults, pIn);
    const net = V.network(p);
    const secs = V.sections(p, net);
    const { t, rho, z } = K.tdrSweep(secs, { z0: Z0, zl: Z0, tr: p.tr, nfft: NFFT, dt: DT });
    const viaAt = 2 * (LAUNCH_PS + TRACE_PS);
    return { p, net, secs, t, rho, z, viaAt, stub: V.stubMil(p), caps: net.caps, posts: net.posts };
  };

  /* |S21| and |S11| in dB over a frequency list (Hz). */
  V.sweep = function (p, freqs, net) {
    net = net || V.network(p);
    const secs = V.sections(p, net).slice(2, 3);          // the via alone; the traces are matched and lossless
    return freqs.map((f) => {
      const S = K.cascadeS(secs, f, Z0);
      const s21 = Math.hypot(S.s21r, S.s21i), s11 = Math.hypot(S.s11r, S.s11i);
      return { f, s21, s11, s21db: 20 * Math.log10(Math.max(s21, 1e-9)), s11db: 20 * Math.log10(Math.max(s11, 1e-9)) };
    });
  };

  /* The share of the incident power that leaves through the plane pairs at one
     frequency. The model has no loss, so whatever neither passes nor reflects has
     radiated between the planes. A TDR never sees it: that is why a through via with
     no ground via can read calmer than one with two, while passing far less. */
  V.lost = function (p, f, net) {
    const s = V.sweep(p, [f], net)[0];
    return Math.max(0, 1 - s.s21 * s.s21 - s.s11 * s.s11);
  };

  /* The deepest dip in |S21| below fMax, refined; null when the response has no
     notch (it only falls). */
  V.notch = function (p, fMax, net) {
    net = net || V.network(p);
    fMax = fMax || 80e9;
    const N = 320, fs = [];
    for (let i = 1; i <= N; i++) fs.push(fMax * i / N);
    const s = V.sweep(p, fs, net);
    let best = -1;
    for (let i = 1; i < N - 1; i++) {
      if (s[i].s21db < s[i - 1].s21db && s[i].s21db <= s[i + 1].s21db && s[i].s21db < -3) {
        if (best < 0 || s[i].s21db < s[best].s21db) best = i;
      }
    }
    if (best < 0) return null;
    let lo = fs[best - 1], hi = fs[best + 1];
    for (let it = 0; it < 30; it++) {
      const m1 = lo + (hi - lo) / 3, m2 = hi - (hi - lo) / 3;
      const [a, b] = V.sweep(p, [m1, m2], net);
      if (a.s21db < b.s21db) hi = m2; else lo = m1;
    }
    const f = (lo + hi) / 2;
    return { f, db: V.sweep(p, [f], net)[0].s21db };
  };

  /* The textbook estimate for a stub of length L mil in a dielectric of Dk, in Hz:
     a quarter wave at c / sqrt(Dk). The via is slower than that, being loaded by
     the planes, so the model's notch sits below it. */
  V.quarterWave = (mil, dk) => C0 / (4 * mil * MIL * Math.sqrt(dk || DK));

  /* Reading helpers. The via window is the round trip from shortly before the via
     to shortly after anything the stub sends back. */
  V.window = (r) => [r.viaAt - 60, r.viaAt + 140];
  V.extremes = function (r) {
    const [a, b] = V.window(r);
    let lo = Infinity, hi = -Infinity, tl = 0, th = 0;
    for (let i = Math.max(0, a); i <= Math.min(r.z.length - 1, b); i++) {
      if (r.z[i] < lo) { lo = r.z[i]; tl = r.t[i]; }
      if (r.z[i] > hi) { hi = r.z[i]; th = r.t[i]; }
    }
    return { lo, hi, tl, th, swing: Math.max(hi - Z0, Z0 - lo) };
  };
  /* The pair's loop inductance at one frequency, from the imaginary part: what the
     ground vias change. In pH for one pair. */
  V.pairL = function (p, f) {
    const S = V.stack(p.board);
    const z = V.pairPerHeight(f, V.posts(p));
    return z[1] * S.pair * MIL / (2 * Math.PI * f) * 1e12;
  };
  V.pairR = function (p, f) {
    const S = V.stack(p.board);
    return V.pairPerHeight(f, V.posts(p))[0] * S.pair * MIL;
  };
})();
