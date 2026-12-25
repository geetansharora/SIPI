/* SI & PI — viz/hbm-eye.js
 * How open is an HBM wire? Left: a cross-section of the interposer wires over their
 * ground plane for the chosen arrangement. Right: one bit wide, an opening drawn from
 * two numbers only, the worst-case eye height and the width where the eye is at least
 * 120 mV tall, read from the precomputed table in js/models/hbm-model.js. Nothing is
 * interpolated: the controls step through the rates and lengths that were simulated.
 *
 * Both axes are fixed physical ranges (the 750 mV swing, one bit), so nothing refits
 * when an input changes.
 *
 * Requires js/viz-kit.js and js/models/hbm-model.js.
 */
(function () {
  const NS = (window.SIPI = window.SIPI || { viz: {} });
  const K = NS.kit;

  const PRESETS = {
    std: { ri: 1, li: 4, note: 'HBM4’s top standard rate on a 6 mm wire. With nothing between the signals the worst-case eye is closed; an empty track or a ground wire opens it to about 445 mV.' },
    hbm4e: { ri: 6, li: 4, note: 'Twice the standard rate on the same 6 mm wire, the top of the HBM4E samples. Unshielded it is closed; shielded it keeps under half the bit at 120 mV, before supply noise or jitter.' },
    short: { ri: 1, li: 0, note: 'A 2 mm wire at 8 Gb/s: short enough that even with nothing between the signals the eye is open.' }
  };
  const ARR_LABEL = { none: 'Nothing', gap: 'Empty track', ground: 'Ground wire' };

  NS.viz.hbmEye = function (root) {
    const $ = (s) => root.querySelector(s);
    const H = NS.models.hbm, D = H.DATA;
    const p = { ri: 1, li: 4, arr: 'none' };

    function drawSection(T) {
      const s = K.canvas($('[data-cv="hbm-xs"]'), 220), c = s.ctx, w = s.w;
      // geometry in um: 2 um wires, 2 um gaps, 2 um above the plane
      // nine positions, so the middle one is a signal in every arrangement
      const fill = p.arr === 'none' ? 'S' : p.arr === 'gap' ? 'E' : 'G';
      const pattern = Array.from({ length: 9 }, (_, i) => (i % 2 === 0 || p.arr === 'none' ? 'S' : fill));
      const n = pattern.length, spanUm = n * 2 + (n - 1) * 2 + 4;   // wires, gaps, margin
      const scale = Math.min((w - 24) / spanUm, 18);
      const x0 = (w - spanUm * scale) / 2 + 2 * scale;
      const plane = 160, wireBot = plane - 2 * scale, wireTop = wireBot - 2 * scale;
      c.save();
      c.fillStyle = K.rgba(T.signal, 0.06); c.fillRect(8, 30, w - 16, plane - 30);   // SiO2
      c.fillStyle = T.muted; c.fillRect(8, plane, w - 16, 8);                         // ground plane
      const victim = Math.floor(n / 2);
      pattern.forEach((kind, i) => {
        const x = x0 + i * 4 * scale;
        if (kind === 'S') {
          c.fillStyle = i === victim ? T.signal : K.rgba(T.signal, 0.45);
          c.fillRect(x, wireTop, 2 * scale, 2 * scale);
        } else if (kind === 'G') {
          c.fillStyle = T.muted; c.fillRect(x, wireTop, 2 * scale, 2 * scale);
        } else {
          c.strokeStyle = T.muted; c.setLineDash([3, 3]); c.lineWidth = 1;
          c.strokeRect(x + 0.5, wireTop + 0.5, 2 * scale - 1, 2 * scale - 1); c.setLineDash([]);
        }
      });
      c.restore();
      const xv = x0 + victim * 4 * scale + scale;
      K.text(c, 'the wire we read', xv, wireTop - 14, T.signal, 10, 'center');
      K.text(c, 'ground plane', 14, plane + 22, T.muted, 10, 'left');
      K.text(c, 'silicon dioxide', 14, 42, T.muted, 10, 'left');
      K.text(c, p.arr === 'none' ? 'neighbours 2 µm away, all switching'
        : p.arr === 'gap' ? 'an empty 2 µm track between signals'
          : 'a ground wire between signals', w / 2, 196, T.ink2, 10, 'center');
      K.text(c, 'to scale: wires, gaps and height all 2 µm', w / 2, 211, T.muted, 10, 'center');
    }

    function drawEye(T, e) {
      const s = K.canvas($('[data-cv="hbm-eye"]'), 220);
      const P = K.plot(s, T, {
        pad: { l: 52, r: 16, t: 14, b: 32 },
        x: { min: 0, max: 1, ticks: [0, 0.5, 1], fmt: (v) => String(+(v * e.bitPs).toFixed(1)), title: 'ps, one bit' },
        y: { min: -H.SWING / 2, max: H.SWING / 2, ticks: [-375, -60, 0, 60, 375], fmt: (v) => String(v), title: 'mV' }
      }).grid();
      const c = P.ctx;
      P.hline(H.THRESHOLD / 2, T.reflect, [4, 3]); P.hline(-H.THRESHOLD / 2, T.reflect, [4, 3]);
      const Hh = e.height / 2, half = e.width / e.bitPs / 2;
      if (!e.open) {
        K.text(c, 'Closed', P.X(0.5), P.Y(0), T.alarm, 16, 'center');
      } else if (e.width > 0) {
        // straight sides through (±width/2, ±60 mV) to the peak, closed off at 0 mV
        // the sides, carried on to 0 mV, but never past the edges of the bit
        const t = H.THRESHOLD / 2, tip = half * Hh / (Hh - t);
        const side = (sg) => (tip <= 0.5 ? [[0.5 + sg * tip, 0]]
          : [[0.5 + sg * 0.5, t * (tip - 0.5) / (tip - half)], [0.5 + sg * 0.5, -t * (tip - 0.5) / (tip - half)]]);
        const pts = [...side(-1).slice().reverse(), [0.5 - half, t], [0.5, Hh], [0.5 + half, t],
          ...side(1), [0.5 + half, -t], [0.5, -Hh], [0.5 - half, -t]];
        c.save(); c.beginPath();
        pts.forEach(([x, y], i) => (i ? c.lineTo(P.X(x), P.Y(y)) : c.moveTo(P.X(x), P.Y(y))));
        c.closePath(); c.fillStyle = K.rgba(T.signal, 0.18); c.fill();
        c.strokeStyle = T.signal; c.lineWidth = 2; c.stroke(); c.restore();
        K.line(c, P.X(0.5 - half), P.Y(H.THRESHOLD / 2), P.X(0.5 + half), P.Y(H.THRESHOLD / 2), T.signal, 3);
      } else {
        // open, but never 120 mV tall: only the height can be drawn
        K.line(c, P.X(0.5), P.Y(Hh), P.X(0.5), P.Y(-Hh), T.signal, 3);
        K.text(c, 'shorter than the 120 mV line', P.X(0.5), P.Y(-Hh) + 14, T.ink2, 10, 'center');
      }
      K.text(c, '120 mV', P.box.R - 4, P.Y(H.THRESHOLD / 2) - 9, T.reflect, 10, 'right');
      K.text(c, 'drawn from the two numbers, not a waveform', P.X(0.5), P.box.TP + 8, T.muted, 10, 'center');
      P.frame();
    }

    function draw(T) {
      const e = H.eye(p.arr, p.ri, p.li);
      drawSection(T);
      drawEye(T, e);
      const set = (k, v) => { const el = $('[data-out="' + k + '"]'); if (el) el.textContent = v; };
      set('height', e.open ? e.height + ' mV' : 'Closed');
      set('width', e.width > 0 ? e.width + ' ps' : 'none');
      set('share', e.width > 0 ? Math.round(100 * e.share) + '% of ' + +e.bitPs.toFixed(1) + ' ps' : '0% of ' + +e.bitPs.toFixed(1) + ' ps');
      $('#he-rate').value = p.ri; $('#he-rate-out').value = D.rates[p.ri] + ' Gb/s';
      $('#he-len').value = p.li; $('#he-len-out').value = D.lengths[p.li] + ' mm';
      $('#he-arr').value = p.arr;
    }

    const m = K.mount({ root, params: p, draw });
    // a tab switch or resize asks for a repaint; redraw rather than letting the kit nudge a control
    const offRepaint = K.onRepaint(root, () => m.render());
    const clear = () => {
      root.querySelectorAll('.preset[data-preset]').forEach((b) => b.setAttribute('aria-pressed', 'false'));
      $('[data-out="note"]').textContent = 'Custom: ' + D.rates[p.ri] + ' Gb/s, ' + D.lengths[p.li] + ' mm, ' + ARR_LABEL[p.arr].toLowerCase() + ' between the signals.';
    };
    $('#he-rate').addEventListener('input', (e) => { p.ri = +e.target.value; clear(); m.render(); });
    $('#he-len').addEventListener('input', (e) => { p.li = +e.target.value; clear(); m.render(); });
    $('#he-arr').addEventListener('change', (e) => { p.arr = e.target.value; clear(); m.render(); });
    root.querySelectorAll('.preset[data-preset]').forEach((b) => b.addEventListener('click', () => {
      const q = PRESETS[b.dataset.preset];
      if (!q) return;
      Object.assign(p, { ri: q.ri, li: q.li });
      root.querySelectorAll('.preset[data-preset]').forEach((o) => o.setAttribute('aria-pressed', String(o === b)));
      $('[data-out="note"]').textContent = q.note;
      m.render();
    }));
    root.querySelector('.preset[data-preset="std"]').setAttribute('aria-pressed', 'true');
    $('[data-out="note"]').textContent = PRESETS.std.note;
    m.render();
    return { start() {}, stop() {}, destroy() { offRepaint(); m.teardown(); } };
  };
  NS.viz.hbmEye.PRESETS = PRESETS;
})();
