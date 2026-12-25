/* SI & PI — models/hbm-model.js
 * Two small models for the HBM4 page.
 *
 * 1. eye(): a lookup of the worst-case eye on one interposer wire, precomputed by the
 *    author's simplified coupled-line model (described in the page's "Go deeper"):
 *    2 um wires, 2 um gaps, 2 um above one solid ground plane, SiO2 (Dk 4.1), thirteen
 *    signal wires solved in 2D, 4.3 ohm/mm, 40 ohm driver, 0.3 pF at each end, no
 *    termination, edges of 0.35 of a bit, every bit pattern on every wire. The table is
 *    not recomputed here and not interpolated: the panel offers only the rates and
 *    lengths that were simulated. Supplied 23 Dec 2026.
 *      height  worst-case eye height in mV, out of a 750 mV swing; <= 0 means closed
 *      width   usable width in ps where the eye is at least 120 mV tall
 *
 * 2. stairs(): IR drop up a stack of N dies. Current enters at the bottom; the vias of
 *    floor j carry the current of every die from j to N, so
 *      drop at floor k = I * R * sum_{j=1..k} (N - j + 1),   R = 0.2 mohm / via factor
 *    and the top die sees I * R * N(N+1)/2.
 *
 * Requires nothing. Pure functions, exposed for check-models.js.
 */
(function () {
  const NS = (window.SIPI = window.SIPI || { viz: {} });
  NS.models = NS.models || {};

  const DATA = {
    rates: [6.4, 8, 9.6, 11.2, 12.8, 14.4, 16],     // Gb/s, columns
    lengths: [2, 3, 4, 5, 6, 7, 8],                 // mm, rows
    none: {
      height: [[638, 560, 508, 385, 236, 109, 69], [560, 482, 290, 136, 69, 67, 34], [501, 294, 99, 46, 38, -37, -59], [363, 130, 9, 3, -49, -101, -164], [238, -19, -23, -67, -138, -193, -262], [93, -55, -83, -159, -221, -289, -375], [-32, -92, -161, -237, -296, -384, -411]],
      width: [[132, 97, 79, 44, 24, 0, 0], [114, 68, 38, 8, 0, 0, 0], [83, 43, 0, 0, 0, 0, 0], [62, 9, 0, 0, 0, 0, 0], [37, 0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0, 0]]
    },
    gap: {
      height: [[699, 679, 642, 580, 490, 428, 417], [687, 643, 551, 477, 441, 437, 428], [658, 568, 480, 438, 431, 426, 403], [604, 502, 435, 418, 399, 359, 317], [549, 445, 409, 376, 329, 287, 251], [488, 410, 366, 312, 265, 227, 180], [436, 372, 308, 252, 209, 161, 114]],
      width: [[147, 115, 94, 80, 68, 58, 48], [145, 114, 93, 77, 63, 52, 43], [144, 112, 90, 72, 58, 47, 40], [141, 109, 85, 67, 54, 43, 35], [137, 103, 79, 62, 48, 36, 27], [131, 96, 72, 55, 40, 28, 17], [123, 88, 64, 46, 30, 16, 0]]
    },
    ground: {
      height: [[701, 666, 634, 581, 515, 460, 423], [673, 625, 558, 495, 443, 421, 415], [635, 564, 491, 438, 420, 400, 371], [587, 503, 439, 408, 373, 331, 293], [535, 448, 400, 353, 304, 264, 228], [480, 405, 347, 290, 242, 202, 167], [430, 356, 287, 231, 185, 145, 111]],
      width: [[146, 116, 95, 80, 68, 58, 50], [145, 113, 92, 76, 64, 54, 46], [142, 110, 88, 72, 59, 50, 42], [139, 106, 83, 66, 54, 45, 37], [134, 100, 77, 61, 48, 38, 29], [127, 93, 69, 53, 39, 28, 19], [119, 83, 60, 42, 27, 15, 0]]
    }
  };
  const SWING = 750;       // mV
  const THRESHOLD = 120;   // mV, the height the usable width is measured at
  const ARRANGEMENTS = ['none', 'gap', 'ground'];

  /* ri, li: indices into DATA.rates and DATA.lengths. */
  function eye(arrangement, ri, li) {
    const a = DATA[arrangement];
    if (!a) throw new Error('unknown arrangement ' + arrangement);
    const height = a.height[li][ri], width = a.width[li][ri];
    const bitPs = 1000 / DATA.rates[ri];
    return { height, width, open: height > 0, bitPs, share: width / bitPs,
             rate: DATA.rates[ri], length: DATA.lengths[li] };
  }

  const R_FLOOR = 0.0002;  // ohm, supply plus return, one floor, at 1x vias
  const VDD = 1.05;        // V, the core supply the drop is compared with

  /* N dies, I amps per die, viaFactor 1, 2 or 4. Returns the drop at each floor, in V. */
  function stairs(N, I, viaFactor) {
    const R = R_FLOOR / viaFactor, drops = [];
    let acc = 0;
    for (let j = 1; j <= N; j++) {
      acc += (N - j + 1);           // floor j's vias carry dies j..N
      drops.push(I * R * acc);
    }
    return { drops, top: drops[N - 1], share: drops[N - 1] / VDD, R };
  }

  NS.models.hbm = { DATA, SWING, THRESHOLD, ARRANGEMENTS, R_FLOOR, VDD, eye, stairs };
})();
