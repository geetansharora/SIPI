/* SIPI — viz/via-transition.js
 * A trace drops from L1 to L5 of a twelve-layer board through a through,
 * backdrilled or buried via, with up to two ground vias beside it. Three views of
 * one model: the via itself (side view along the trace, and from above, where the
 * ground vias can be dragged), its TDR, and its insertion loss.
 *
 * The physics is js/models/via-model.js: each plane pair the barrel crosses is a
 * radial transmission line driven by the barrel and shorted by the ground vias,
 * and the barrel's capacitance to each plane comes from an electrostatic solve of
 * its antipads and pads. Requires js/viz-kit.js and js/models/via-model.js.
 */
(function () {
  const NS = (window.SIPI = window.SIPI || { viz: {} });
  const K = NS.kit;

  const EDGES = [10, 15, 25, 35];                 // ps, 10-90%
  const BOARDS = [62, 93, 125];                   // mil
  const D_MAX = 2.5;                              // mm, the furthest a ground via goes (the model's V.D_MAX)
  const T_LO = -60, T_HI = 240;                   // ps of round trip, either side of the via
  const F_MAX = 60e9;                             // the loss plot's span

  /* Every field, so pressing a scenario sets the whole state. Ground vias sit
     above and below the signal via (90 and 270 degrees), clear of both traces. */
  const BASE = { type: 'through', board: 93, residual: 8, antipad: 40, n: 0, d1: 1.0, a1: 90, d2: 1.0, a2: 270, ti: 2 };
  const PRESETS = {
    through: { set: {},
      note: 'A through via on a 93 mil board. The trace leaves on L5, and the barrel carries on to the bottom: 50 mil of stub. Its capacitance pulls the TDR down to about 43 Ω, and it resonates near 22 GHz — below the textbook quarter-wave estimate, because the planes load it. Watch lost to planes: about 39% of the power at 10 GHz leaves between the planes, where a TDR cannot see it.' },
    backdrill: { set: { type: 'backdrill' },
      note: 'The same via backdrilled, leaving 8 mil below L5. The stub’s dip and its notch are gone. What is left is the via itself: a dip at the pads, then a small bump and a slow tail. Slide the leftover up to 20 mil: the dip comes back a little, but no notch appears below 80 GHz. A leftover this short resonates far above the band.' },
    buried: { set: { type: 'buried' },
      note: 'A buried via from L1 to L5: no stub by construction, so no notch. The reading still swings both ways. The dip is the pads and antipads, a capacitance; the bump and the tail after it are the return current having no nearby way between the planes.' },
    leak: { set: { type: 'buried', antipad: 50 },
      note: 'Widen the antipads to 50 mil and the dip shrinks, because the barrel has less plane to couple to. Now the bump shows clearly: with no ground via, the return current spreads out between the planes, the loop is large, and some of the energy never comes back. That is the slow tail.' },
    one: { set: { type: 'buried', antipad: 50, n: 1, d1: 0.8 },
      note: 'One ground via 0.8 mm away gives the return current a short path between the planes. The bump falls to about 50.6 Ω and the tail is gone. Drag it out towards 2 mm and watch the bump come back: a ground via helps only when it is close.' },
    balanced: { set: { type: 'buried', antipad: 50, n: 2, d1: 1.0, d2: 1.0 },
      note: 'Two ground vias 1 mm away, one either side. The return path is short and the antipads keep the capacitance low, so the reading stays within about 45.7 to 50.4 Ω. This is what flat looks like: the via’s inductance and capacitance balanced, not either one removed.' },
    tooClose: { set: { type: 'buried', antipad: 40, n: 2, d1: 0.7, d2: 0.7 },
      note: 'Tighter antipads and ground vias pulled in to 0.7 mm. The bump is gone, but the dip deepens to about 41.7 Ω: with less inductance left to balance it, the via reads as the capacitor it mostly is. Closer is not always flatter.' },
    ringing: { set: { n: 2, d1: 0.7, d2: 0.7 },
      note: 'Back to the through via, now with two ground vias at 0.7 mm. They cannot remove a stub. They stop the planes soaking up its energy, so the stub rings harder: the TDR dips further and the notch is deeper. Yet the via passes more: only about 2% is lost to the planes at 10 GHz, against 39% without them. The calmer TDR was energy that never came back. Backdrill first, then place the ground vias.' }
  };

  /* Ticks on a 1, 2 or 5 step, four to seven of them: an ohm axis reads 44, 46, 48,
     not 43.2, 46.4, 49.6. */
  function niceTicks(lo, hi) {
    const span = hi - lo, mag = Math.pow(10, Math.floor(Math.log10(span / 4)));
    const step = [1, 2, 5, 10].map((m) => m * mag).find((st) => span / st <= 7) || 10 * mag;
    const out = [];
    for (let v = Math.ceil(lo / step - 1e-9) * step; v <= hi + 1e-9; v += step) out.push(+v.toFixed(6));
    return out;
  }

  NS.viz.viaTransition = function (root) {
    const M = (NS.models || {}).via;
    if (!M) throw new Error('js/models/via-model.js must load before this panel');
    const $ = (s) => root.querySelector(s);
    const axes = K.axisMemo(root);
    const p = Object.assign({}, BASE);
    const cvG = $('[data-cv="via"]'), cvT = $('[data-cv="tdr"]'), cvL = $('[data-cv="loss"]');

    const params = () => ({ type: p.type, board: p.board, residual: p.residual, antipad: p.antipad,
      n: p.n, d1: p.d1, a1: p.a1, d2: p.d2, a2: p.a2, tr: EDGES[p.ti] });

    /* One model run per state; a theme change or a resize redraws from it. */
    let memo = { key: '', r: null };
    function result() {
      const q = params(), key = JSON.stringify(q);
      if (memo.key === key) return memo.r;
      const run = M.run(q);
      const fs = []; for (let i = 1; i <= 240; i++) fs.push(F_MAX * i / 240);
      const loss = M.sweep(q, fs, run.net);
      const notch = M.notch(q, 80e9, run.net);
      memo = { key, r: { run, loss, notch, ext: M.extremes(run), stub: M.stubMil(q), posts: M.posts(q),
        loopL: M.pairL(q, 10e9), lost: M.lost(q, 10e9, run.net) } };
      return memo.r;
    }

    /* ---------- the via, side view and from above ---------- */
    let plan = null;       // where the top view sits, for dragging
    function drawVia(T, r) {
      const narrow = (cvG.clientWidth || 600) < 560;
      const s = K.canvas(cvG, narrow ? 400 : 236);
      const ctx = s.ctx, W = s.w, Hc = s.h;
      const S = M.stack(p.board), b = M.barrel(params());
      /* side view: fixed vertical scale, so a thinner board is drawn thinner */
      const sideW = narrow ? W : Math.round(W * 0.6);
      const sideH = narrow ? 210 : Hc;
      const top = 16, ky = (sideH - top - 22) / 125;            // px per mil
      const left = 30, right = sideW - 10, xc = Math.round((left + right) / 2);
      const kx = Math.min(1.9, (right - xc - 8) / 100);           // px per mil, ±100 mil shown
      const Y = (mil) => top + mil * ky;
      const X = (mil) => xc + mil * kx;
      const mmToMil = (mm) => mm / 0.0254;
      // dielectric
      ctx.fillStyle = T.surface2; ctx.fillRect(left, Y(0), right - left, S.board * ky);
      ctx.strokeStyle = T.borderSoft || T.border; ctx.lineWidth = 1; ctx.strokeRect(left + 0.5, Y(0) + 0.5, right - left - 1, S.board * ky - 1);
      const cuH = Math.max(2.5, M.T_CU * ky);
      const rap = p.antipad / 2, rb = M.BARREL / 2, rpad = M.PAD / 2;
      const posts = r.posts.map((q, i) => {
        const side = Math.abs(Math.cos(q.deg * Math.PI / 180)) > 1e-6 ? Math.sign(Math.cos(q.deg * Math.PI / 180)) : (Math.sin(q.deg * Math.PI / 180) >= 0 ? 1 : -1);
        return { x: side * mmToMil(q.dMm), i };
      }).filter((q) => Math.abs(q.x) <= 100);
      for (let L = 0; L < 12; L++) {
        const y = Y(S.top(L));
        if (L % 2 === 0) {
          // a plane, with its antipad cut round the signal barrel
          ctx.fillStyle = T.muted;
          ctx.fillRect(left, y, X(-rap) - left, cuH);
          ctx.fillRect(X(rap), y, right - X(rap), cuH);
        }
        K.text(ctx, 'L' + L, left - 4, y + cuH / 2, L === 1 || L === 5 ? T.ink : T.muted, 9, 'right');
      }
      // ground vias: full height, tied to every plane
      posts.forEach((q) => {
        ctx.fillStyle = K.rgba(T.ink2, 0.55);
        ctx.fillRect(X(q.x - M.GROUND / 2), Y(0), M.GROUND * kx, S.board * ky);
        K.text(ctx, 'G' + (q.i + 1), X(q.x), Y(0) - 7, T.ink2, 9, 'center');
      });
      // traces: in on L1 from the left, out on L5 to the right
      const tr1 = Y(S.top(1)), tr5 = Y(S.top(5));
      ctx.fillStyle = T.signal;
      ctx.fillRect(left, tr1, X(-rpad) - left, cuH);
      ctx.fillRect(X(rpad), tr5, right - X(rpad), cuH);
      // backdrill hole: the larger drill from the bottom up to the leftover
      if (p.type === 'backdrill') {
        const yb = Y(b.z1), rd = rb + 4;
        ctx.save(); ctx.setLineDash([3, 3]); ctx.strokeStyle = T.muted; ctx.lineWidth = 1;
        ctx.strokeRect(X(-rd) + 0.5, yb, (2 * rd) * kx - 1, Y(S.board) - yb);
        ctx.restore();
        ctx.fillStyle = T.surface; ctx.fillRect(X(-rd) + 1, yb + 1, (2 * rd) * kx - 2, Y(S.board) - yb - 2);
      }
      // the barrel: what carries the signal, and the stub below L5 in alarm
      const yExit = Y(S.bot(5));
      ctx.fillStyle = T.signal;
      ctx.fillRect(X(-rb), Y(b.z0), 2 * rb * kx, Math.max(1, Math.min(yExit, Y(b.z1)) - Y(b.z0)));
      if (b.z1 > S.bot(5) + 0.01) {
        ctx.fillStyle = T.alarm;
        ctx.fillRect(X(-rb), yExit, 2 * rb * kx, Y(b.z1) - yExit);
      }
      // pads
      b.pads.forEach((L) => {
        ctx.fillStyle = L === 11 ? T.alarm : T.signal;
        ctx.fillRect(X(-rpad), Y(S.top(L)) - 0.5, 2 * rpad * kx, cuH + 1);
      });
      // what to read off it
      if (r.stub > 0.5) {
        /* beside the stub, past the antipad gap, on a patch of its own so the planes do
           not cross it; on whichever side no ground via is drawn, or just past one */
        const ym = Math.max(yExit + 6, (yExit + Y(b.z1)) / 2), label = 'stub ' + r.stub.toFixed(0) + ' mil';
        ctx.save(); ctx.font = '10px ' + K.MONO;
        const tw = ctx.measureText(label).width + 10;
        ctx.restore();
        const bars = posts.map((q) => [X(q.x - M.GROUND / 2) - 2, X(q.x + M.GROUND / 2) + 2]);
        const hits = (x0) => bars.some(([a, z]) => a < x0 + tw && z > x0);
        let x0 = X(rap);
        if (hits(x0)) x0 = hits(X(-rap) - tw) ? Math.max(...bars.map(([, z]) => z)) : X(-rap) - tw;
        ctx.fillStyle = T.surface2; ctx.fillRect(x0, ym - 7, tw, 14);
        K.text(ctx, label, x0 + 5, ym, T.alarm, 10, 'left');
      }
      K.text(ctx, S.board + ' mil board', right, Y(S.board) + 11, T.muted, 9, 'right');
      K.text(ctx, 'side view, along the trace', left, Y(S.board) + 11, T.muted, 9, 'left');

      /* top view: the signal via at the centre, distance rings, draggable ground vias */
      const px0 = narrow ? 0 : sideW + 6, py0 = narrow ? sideH + 4 : 0;
      const pw = narrow ? W : W - sideW - 6, ph = narrow ? Hc - sideH - 4 : Hc;
      const cx = px0 + pw / 2, cy = py0 + (ph - 14) / 2 + 2;
      const R = Math.max(8, Math.min(pw / 2 - 8, (ph - 18) / 2));
      const kmm = R / D_MAX;                                     // px per mm
      plan = { cx, cy, kmm, R };
      ctx.save();
      ctx.beginPath(); ctx.arc(cx, cy, R, 0, 2 * Math.PI); ctx.fillStyle = T.surface2; ctx.fill();
      ctx.restore();
      [0.5, 1, 1.5, 2, 2.5].forEach((mm) => {
        ctx.save(); ctx.strokeStyle = T.grid; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.arc(cx, cy, mm * kmm, 0, 2 * Math.PI); ctx.stroke(); ctx.restore();
      });
      // labels on their own patches, where each ring crosses the upper-right diagonal
      (kmm * 0.5 * Math.SQRT1_2 >= 13 ? [0.5, 1, 1.5, 2, 2.5] : [1, 2]).forEach((mm) => {
        const lx = cx + mm * kmm * Math.SQRT1_2, ly = cy - mm * kmm * Math.SQRT1_2, label = mm + ' mm';
        ctx.save(); ctx.font = '9px ' + K.MONO;
        const tw = ctx.measureText(label).width;
        ctx.fillStyle = T.surface2; ctx.fillRect(lx - tw / 2 - 2, ly - 6, tw + 4, 12); ctx.restore();
        K.text(ctx, label, lx, ly, T.muted, 9, 'center');
      });
      // traces from above: L1 arrives from the left, L5 leaves to the right
      K.line(ctx, cx - R, cy, cx, cy, K.rgba(T.signal, 0.55), 3);
      K.line(ctx, cx, cy, cx + R, cy, K.rgba(T.signal, 0.55), 3, [5, 3]);
      K.text(ctx, 'L1', cx - R + 4, cy - 8, T.signal, 9, 'left');
      K.text(ctx, 'L5', cx + R - 4, cy - 8, T.signal, 9, 'right');
      // antipad and the nearest a ground via may come
      const mil = 0.0254;
      ctx.save(); ctx.setLineDash([3, 3]); ctx.strokeStyle = T.muted; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.arc(cx, cy, Math.max(2, rap * mil * kmm), 0, 2 * Math.PI); ctx.stroke(); ctx.restore();
      ctx.save(); ctx.fillStyle = T.signal;
      ctx.beginPath(); ctx.arc(cx, cy, Math.max(2.5, rpad * mil * kmm), 0, 2 * Math.PI); ctx.fill(); ctx.restore();
      r.posts.forEach((q, i) => {
        const gx = cx + q.dMm * kmm * Math.cos(q.deg * Math.PI / 180), gy = cy - q.dMm * kmm * Math.sin(q.deg * Math.PI / 180);
        K.dot(ctx, gx, gy, T.ink2, T.surface, 7);
        K.text(ctx, String(i + 1), gx, gy + 0.5, T.surface, 9, 'center');
      });
      const hint = p.n < 2 ? 'click to add a ground via · drag to move' : 'drag a ground via to move it';
      K.text(ctx, hint, cx, py0 + ph - 5, T.muted, 9, 'center', 'bottom');
    }

    /* ---------- the TDR ---------- */
    function drawTdr(T, r) {
      const s = K.canvas(cvT, 230);
      const run = r.run;
      let lo = Infinity, hi = -Infinity;
      for (let t = T_LO; t <= T_HI; t++) { const v = run.z[run.viaAt + t]; lo = Math.min(lo, v); hi = Math.max(hi, v); }
      const yr = K.stickyAxis(axes, 'z', Math.min(lo, 48) - 1, Math.max(hi, 52) + 1, { zero: false, head: 0.06 });
      const P = K.plot(s, T, {
        pad: { l: 46, r: 16, t: 16, b: 32 },
        x: { min: T_LO, max: T_HI, ticks: [-50, 0, 50, 100, 150, 200], fmt: (v) => String(+v.toFixed(1)), title: 'round-trip time from the via, ps' },
        y: { min: yr.min, max: yr.max, ticks: niceTicks(yr.min, yr.max), title: 'Ω', fmt: (v) => (+v.toFixed(1)).toString() }
      }).grid();
      P.hline(M.Z0, T.muted, [3, 3]);
      P.vline(0, T.ink2, [2, 4], 'via');             // its own colour: the legend's 50 Ω toggle must not hide it
      const pts = [];
      for (let t = T_LO; t <= T_HI; t++) pts.push([t, run.z[run.viaAt + t]]);
      P.trace(pts, T.signal, { width: 2.2, id: 'vt-tdr', label: 'TDR', unit: 'Ω' });
      P.frame();
    }

    /* ---------- insertion loss ---------- */
    function drawLoss(T, r) {
      const s = K.canvas(cvL, 160);
      let lo = 0;
      r.loss.forEach((q) => { lo = Math.min(lo, q.s21db); });
      const yr = K.stickyAxis(axes, 'il', Math.min(lo - 1, -3), 0.5, { zero: false, head: 0.04 });
      const P = K.plot(s, T, {
        pad: { l: 46, r: 16, t: 16, b: 32 },
        x: { min: 0, max: F_MAX / 1e9, ticks: [0, 10, 20, 30, 40, 50, 60], fmt: (v) => String(+v.toFixed(1)), title: 'GHz' },
        y: { min: yr.min, max: yr.max, ticks: niceTicks(yr.min, yr.max), title: 'dB', fmt: (v) => (+v.toFixed(1)).toString() }
      }).grid();
      P.hline(0, T.ink2, [1, 3]);                     // not the λ/4 line's colour, which the legend toggles
      if (r.stub > 0.5) {
        const fq = M.quarterWave(r.stub) / 1e9;
        if (fq < F_MAX / 1e9) P.vline(fq, T.muted, [2, 4], 'λ/4 in Dk ' + M.DK);
      }
      const pts = [[0, 0]].concat(r.loss.map((q) => [q.f / 1e9, Math.max(yr.min, q.s21db)]));
      P.trace(pts, T.signal, { width: 2, id: 'vt-s21', label: '|S21|', unit: 'dB' });
      if (r.notch && r.notch.f < F_MAX) K.dot(P.ctx, P.X(r.notch.f / 1e9), P.Y(Math.max(yr.min, r.notch.db)), T.alarm, T.surface, 4);
      P.frame();
    }

    /* ---------- readouts and controls ---------- */
    function readouts(r) {
      const set = (k, v) => { const e = $('[data-out="' + k + '"]'); if (e) e.textContent = v; };
      set('reads', r.ext.lo.toFixed(1) + '–' + r.ext.hi.toFixed(1) + ' Ω');
      set('swing', '±' + r.ext.swing.toFixed(1) + ' Ω');
      set('stub', r.stub > 0.5 ? r.stub.toFixed(0) + ' mil' : 'none');
      set('notch', r.notch ? (r.notch.f / 1e9).toFixed(1) + ' GHz' : 'none < 80 GHz');
      set('loop', Math.round(r.loopL) + ' pH');
      const pc = 100 * r.lost;
      set('lost', (pc >= 10 ? Math.round(pc) : pc.toFixed(1)) + '% at 10 GHz');
    }
    function syncControls(r) {
      $('#vt-type').value = p.type;
      $('#vt-board').value = String(p.board);
      $('#vt-res').value = p.residual; $('#vt-res-out').value = p.residual + ' mil';
      $('#vt-ap').value = p.antipad; $('#vt-ap-out').value = p.antipad + ' mil';
      $('#vt-n').value = String(p.n);
      $('#vt-tr').value = p.ti; $('#vt-tr-out').value = EDGES[p.ti] + ' ps';
      [1, 2].forEach((i) => {
        const on = p.n >= i, q = r.posts[i - 1];
        const d = $('#vt-d' + i), a = $('#vt-a' + i);
        d.value = Math.round(p['d' + i] * 100); a.value = p['a' + i];
        // the placement used, which the model may have moved clear of the antipad or the other via
        $('#vt-d' + i + '-out').value = (on ? q.dMm : p['d' + i]).toFixed(2) + ' mm' + (on ? '' : ' · off');
        $('#vt-a' + i + '-out').value = p['a' + i] + '°';
      });
    }

    function draw(T) {
      const r = result();
      drawVia(T, r); drawTdr(T, r); drawLoss(T, r);
      readouts(r); syncControls(r);
    }

    const mnt = K.mount({ root, params: p, draw });
    const render = () => mnt.render();
    const clear = () => {
      root.querySelectorAll('.preset[data-preset]').forEach((b) => b.setAttribute('aria-pressed', 'false'));
      $('[data-out="note"]').textContent = 'Custom';
    };
    /* The reader's requested distances stay in p; the model clamps only the placement
       it uses (clear of the antipad, apart from the other via), and the output shows
       that. Sweeping the antipad out and back therefore returns a ground via to where
       it was put. A control for something switched off switches it on: moving a ground
       via's slider adds that via, moving the leftover backdrills. That keeps the phone's
       three controls live in every scene. */
    const need = (i) => { if (p.n < i) p.n = i; };
    $('#vt-type').addEventListener('change', (e) => { p.type = e.target.value; clear(); render(); });
    $('#vt-board').addEventListener('change', (e) => { p.board = +e.target.value; clear(); render(); });
    $('#vt-n').addEventListener('change', (e) => { p.n = +e.target.value; clear(); render(); });
    $('#vt-res').addEventListener('input', (e) => { p.residual = +e.target.value; p.type = 'backdrill'; clear(); render(); });
    $('#vt-ap').addEventListener('input', (e) => { p.antipad = +e.target.value; clear(); render(); });
    $('#vt-tr').addEventListener('input', (e) => { p.ti = +e.target.value; clear(); render(); });
    [1, 2].forEach((i) => {
      $('#vt-d' + i).addEventListener('input', (e) => { p['d' + i] = +e.target.value / 100; need(i); clear(); render(); });
      $('#vt-a' + i).addEventListener('input', (e) => { p['a' + i] = +e.target.value; need(i); clear(); render(); });
    });
    root.querySelectorAll('.preset[data-preset]').forEach((b) => b.addEventListener('click', () => {
      const c = PRESETS[b.dataset.preset];
      if (!c) return;
      Object.assign(p, BASE, c.set);
      root.querySelectorAll('.preset[data-preset]').forEach((o) => o.setAttribute('aria-pressed', String(o === b)));
      $('[data-out="note"]').textContent = c.note;
      render();
    }));

    /* The top view. A press on a ground via picks it up and drags it; a TAP anywhere
       else in the disc adds one there, while there is room. Adding on release, and
       only if the pointer barely moved, means a scroll or swipe that happens to start
       on the disc never adds a via. On touch, a press on a via stops the page panning
       so the via can be dragged any way; anywhere else the page scrolls as usual. */
    let drag = 0, tap = null;
    const local = (e) => { const b = cvG.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top]; };
    const polar = ([x, y]) => {
      const dx = (x - plan.cx) / plan.kmm, dy = (plan.cy - y) / plan.kmm;
      let deg = Math.round(Math.atan2(dy, dx) * 180 / Math.PI / 5) * 5;
      if (deg < 0) deg += 360;
      return { d: Math.min(D_MAX, Math.hypot(dx, dy)), deg: deg % 360 };
    };
    const place = (i, pt) => {
      const q = polar(pt);
      p['d' + i] = +q.d.toFixed(2); p['a' + i] = q.deg;
      clear(); render();
    };
    const inDisc = (pt) => plan && Math.hypot(pt[0] - plan.cx, pt[1] - plan.cy) <= plan.R + 6;
    const hit = (pt) => {
      let best = 0, bd = 16;
      result().posts.forEach((q, i) => {
        const gx = plan.cx + q.dMm * plan.kmm * Math.cos(q.deg * Math.PI / 180), gy = plan.cy - q.dMm * plan.kmm * Math.sin(q.deg * Math.PI / 180);
        const dd = Math.hypot(pt[0] - gx, pt[1] - gy);
        if (dd < bd) { bd = dd; best = i + 1; }
      });
      return best;
    };
    const onDown = (e) => {
      const pt = local(e);
      if (!inDisc(pt)) return;
      const best = hit(pt);
      if (best) {
        drag = best;
        try { cvG.setPointerCapture(e.pointerId); } catch (_) { /* not capturable: drag within the canvas */ }
        e.preventDefault();
        return;
      }
      if (p.n < 2) tap = { id: e.pointerId, x: pt[0], y: pt[1] };
    };
    const onMove = (e) => {
      if (drag) { place(drag, local(e)); return; }
      if (tap && e.pointerId === tap.id) { const pt = local(e); if (Math.hypot(pt[0] - tap.x, pt[1] - tap.y) > 4) tap = null; }
    };
    const onUp = (e) => {
      if (tap && e.pointerId === tap.id && p.n < 2) { p.n += 1; place(p.n, [tap.x, tap.y]); }
      drag = 0; tap = null;
    };
    const onCancel = () => { drag = 0; tap = null; };
    const onTouch = (e) => {
      const t = e.touches && e.touches[0];
      if (!t || !plan) return;
      const b = cvG.getBoundingClientRect(), pt = [t.clientX - b.left, t.clientY - b.top];
      if (inDisc(pt) && hit(pt)) e.preventDefault();
    };
    cvG.addEventListener('pointerdown', onDown);
    cvG.addEventListener('pointermove', onMove);
    cvG.addEventListener('pointerup', onUp);
    cvG.addEventListener('pointercancel', onCancel);
    cvG.addEventListener('touchstart', onTouch, { passive: false });

    $('.preset[data-preset="through"]').setAttribute('aria-pressed', 'true');
    $('[data-out="note"]').textContent = PRESETS.through.note;
    /* No reserved height for the note: in a lab rail the workspace clamps it to the
       lines that fit and offers "more", and a reservation would leave a gap above that. */
    const offRepaint = K.onRepaint(root, () => mnt.render());
    mnt.render();
    return { start() {}, stop() {}, destroy() {
      offRepaint();
      cvG.removeEventListener('pointerdown', onDown); cvG.removeEventListener('pointermove', onMove);
      cvG.removeEventListener('pointerup', onUp); cvG.removeEventListener('pointercancel', onCancel);
      cvG.removeEventListener('touchstart', onTouch);
      mnt.teardown();
    } };
  };
  NS.viz.viaTransition.PRESETS = PRESETS;
  NS.viz.viaTransition.BASE = BASE;
  NS.viz.viaTransition.EDGES = EDGES;
})();
