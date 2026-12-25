/* SI & PI — viz/hbm-stairs.js
 * The stairs: IR drop up an HBM stack. Each floor is drawn as a slab, bottom to top,
 * with a bar for the drop at that floor. Current enters at the bottom, so the vias of
 * floor j carry every die from j up, and the drops add (js/models/hbm-model.js).
 *
 * The bar axis is fixed at the largest drop the controls can reach (16 dies, 5 A,
 * 1x vias: 136 mV), so a change of input moves the bars, never the axis.
 *
 * Requires js/viz-kit.js and js/models/hbm-model.js.
 */
(function () {
  const NS = (window.SIPI = window.SIPI || { viz: {} });
  const K = NS.kit;
  const DIES = [8, 12, 16], VIAS = [1, 2, 4];

  NS.viz.hbmStairs = function (root) {
    const $ = (s) => root.querySelector(s);
    const H = NS.models.hbm;
    const p = { ni: 1, amps: 3, vi: 0 };
    const AXIS_MV = Math.ceil(H.stairs(16, 5, 1).top * 1000 / 20) * 20;   // 140 mV

    function draw(T) {
      const N = DIES[p.ni], S = H.stairs(N, p.amps, VIAS[p.vi]);
      const s = K.canvas($('[data-cv="hbm-stairs"]'), 316), c = s.ctx, w = s.w;
      const top = 22, bottom = 268, floorH = (bottom - top) / 16;
      const slabL = 12, slabW = Math.min(150, w * 0.3), barL = slabL + slabW + 14;
      const barR = w - 64, mvX = (mv) => barL + (barR - barL) * mv / AXIS_MV;
      // fixed bar axis: gridlines every 20 mV
      const tick = barR - barL < 280 ? 40 : 20;   // fewer labels when the plot is narrow
      for (let v = 0; v <= AXIS_MV; v += 20) {
        if (v % tick) { K.line(c, mvX(v), top - 4, mvX(v), bottom, T.grid, 1); continue; }
        K.line(c, mvX(v), top - 4, mvX(v), bottom, T.grid, 1);
        K.text(c, String(v), mvX(v), bottom + 12, T.muted, 10, 'center');
      }
      K.text(c, 'drop at each die, mV', (barL + barR) / 2, bottom + 26, T.muted, 10, 'center');
      // base die, then the DRAM floors
      c.fillStyle = T.muted; c.fillRect(slabL, bottom - 2, slabW, 6);
      K.text(c, 'base die: current enters here', slabL, bottom + 42, T.muted, 10, 'left');
      S.drops.forEach((v, k) => {
        const y = bottom - (k + 1) * floorH, mv = v * 1000, isTop = k === N - 1;
        c.fillStyle = K.rgba(T.signal, 0.12 + 0.5 * mv / AXIS_MV);
        c.fillRect(slabL, y + 1, slabW, floorH - 2);
        c.fillStyle = isTop ? T.reflect : K.rgba(T.reflect, 0.55);
        c.fillRect(mvX(0), y + 2, Math.max(1, mvX(mv) - mvX(0)), floorH - 4);
        if (isTop || k === 0 || floorH > 15) K.text(c, mv.toFixed(1), mvX(mv) + 4, y + floorH / 2, isTop ? T.ink : T.ink2, 10, 'left');
      });
      const yTop = bottom - N * floorH;
      K.text(c, 'die ' + N + ' (top)', slabL + slabW / 2, yTop + floorH / 2, T.ink, 10, 'center');
      K.text(c, 'die 1', slabL + slabW / 2, bottom - floorH / 2, T.ink2, 10, 'center');

      const set = (k, v) => { const el = $('[data-out="' + k + '"]'); if (el) el.textContent = v; };
      set('top', (S.top * 1000).toFixed(1) + ' mV');
      set('share', (100 * S.share).toFixed(1) + '% of 1.05 V');
      set('first', (S.drops[0] * 1000).toFixed(1) + ' mV');
      $('#hs-dies').value = p.ni; $('#hs-dies-out').value = N + ' dies';
      $('#hs-amps').value = p.amps; $('#hs-amps-out').value = p.amps.toFixed(1) + ' A';
      $('#hs-vias').value = p.vi;
      $('[data-out="note"]').textContent = N + ' dies at ' + p.amps.toFixed(1) + ' A each, ' + VIAS[p.vi]
        + 'x power vias. The first floor’s vias carry all ' + N + ' dies, and the top die’s drop is '
        + ((N + 1) / 2) + ' times the first floor’s.';
    }

    const m = K.mount({ root, params: p, draw });
    // a tab switch or resize asks for a repaint; redraw rather than letting the kit nudge a control
    const offRepaint = K.onRepaint(root, () => m.render());
    $('#hs-dies').addEventListener('input', (e) => { p.ni = +e.target.value; m.render(); });
    $('#hs-amps').addEventListener('input', (e) => { p.amps = +e.target.value; m.render(); });
    $('#hs-vias').addEventListener('change', (e) => { p.vi = +e.target.value; m.render(); });
    m.render();
    return { start() {}, stop() {}, destroy() { offRepaint(); m.teardown(); } };
  };
})();
