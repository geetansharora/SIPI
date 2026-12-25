#!/usr/bin/env node
/* Mutation harness — proves the model gate can FAIL.
 *
 *   node mutate.js            run every active mutation
 *   node mutate.js --fast     run only the ones marked fast
 *   node mutate.js ctle       run mutations whose id contains "ctle"
 *   node mutate.js --list     print the manifest without running anything
 *
 * WHY THIS EXISTS.
 *
 * check-models.js grew to 276 assertions and all of them passed. Astra then
 * multiplied the CTLE's applied complex gain by two — a 6.02 dB gain error — and
 * all fourteen CTLE assertions still passed. One of them was
 * `Math.abs(pk / pk - 1) < 1e-12`, which is true for every finite input.
 *
 * An assertion count is therefore not a quality measure. The measure is whether
 * the gate notices a consequential fault, and the only way to know that is to
 * introduce one on purpose. Each entry below plants a specific defect in a copy
 * of the tree and requires a NAMED assertion to fail.
 *
 * WHAT COUNTS AS DETECTION (A1, and G-6).
 *
 * Not "the run went red". A syntax error, a module that fails to load, a timeout
 * or an unrelated assertion failing all prove nothing about the claim in
 * question — they only prove the harness broke something. So every mutation is
 * checked four ways:
 *
 *   1. baseline   the target suite must PASS before the mutation
 *   2. applied    the replacement must occur exactly the expected number of times
 *   3. runnable   the mutated tree must still load and run
 *   4. named      the specific assertion named by `expect` must be among the
 *                 failures
 *
 * Anything else is reported as a harness error, never as a pass.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');

const ROOT = __dirname;
const TIMEOUT_MS = 120000;

/* ---------- the manifest ----------
 * id        short name, also the filter
 * file      which source file to mutate
 * find      exact text to replace (must be unique unless `count` says otherwise)
 * with      what to replace it with
 * suite     the check-models.js suite filter to run
 * expect    substring of the assertion that MUST fail
 * why       what real defect this stands in for
 * active    false means the test that would catch it does not exist yet
 * owner     which plan item owes that test
 * fast      include in the small set that runs on every ./check
 */
const MUTATIONS = [
  {
    id: 'hbm-stairs-off-by-one-floor',
    file: 'js/models/hbm-model.js',
    find: 'acc += (N - j + 1);',
    with: 'acc += (N - j);',
    suite: 'HBM4 page',
    expect: 'the floor-by-floor sum equals I R N(N+1)/2 at the top',
    why: 'A floor whose vias were counted as carrying one die fewer than they do: the top die would read '
       + 'N(N-1)/2 floors of drop, 22% low on a 12-high stack.',
    active: true,
  },
  {
    id: 'hbm-eye-row-column-swapped',
    file: 'js/models/hbm-model.js',
    find: 'const height = a.height[li][ri], width = a.width[li][ri];',
    with: 'const height = a.height[ri][li], width = a.width[ri][li];',
    suite: 'HBM4 page',
    expect: 'the prose figures read from the table',
    why: 'Rows are lengths and columns are rates; reading them the other way round draws every eye at the wrong rate and length.',
    active: true,
  },
  {
    id: 'crosstalk-fext-sign',
    file: 'js/viz/crosstalk.js',
    find: 'return 0.5 * (edge(t - Te, tr) - edge(t - To, tr));',
    with: 'return 0.5 * (edge(t - To, tr) - edge(t - Te, tr));',
    suite: 'Crosstalk',
    expect: 'microstrip far-end pulse goes down for a rising edge',
    why: 'Until 22 Dec 2026 the crosstalk panel drew microstrip FEXT upwards for a rising edge, '
       + 'against its own negative K_fe readout and the physics.',
    active: true,
  },
  {
    id: 'crosstalk-fext-drawn-flipped',
    file: 'js/viz/crosstalk.js',
    find: 'const fext = (t) => fextAt(',
    with: 'const fext = (t) => -fextAt(',
    suite: 'Crosstalk',
    expect: 'the panel reads the microstrip far-end pulse as negative',
    why: 'The 22 Dec 2026 sign bug was in draw(), not in the model function, so a check of the '
       + 'function alone passed with it in place.',
    active: true,
  },
  {
    id: 'crosstalk-fext-unbounded',
    file: 'js/viz/crosstalk.js',
    find: 'return 0.5 * (edge(t - Te, tr) - edge(t - To, tr));',
    with: 'return 0.5 * (cm - lm) * Td * dEdge(t - Td, tr);',
    suite: 'Crosstalk',
    expect: 'far-end pulse never exceeds half the aggressor swing',
    why: 'Until 22 Dec 2026 the panel used the linear far-end formula at every length, and drew '
       + '-1.4 V from a 1 V aggressor at 150 mm and 20 ps.',
    active: true,
  },
  {
    id: 'repaint-becomes-rebuild',
    file: 'js/viz-kit.js',
    find: '    if (ev.detail.handled) return true;',
    with: '    if (false) return true;',
    suite: 'One result, one truth —',
    expect: 'without the loader nudging a control',
    why: 'R10: every view operation falls back to nudging a physical control, '
       + 'which a module cannot tell apart from the reader moving a slider. On '
       + 'Lab B that cleared the selected preset, re-solved the whole pipeline '
       + 'and abandoned a running sweep because somebody hid a trace.',
    active: true, fast: true
  },
  {
    id: 'suppression-back-to-colour',
    file: 'js/viz-kit.js',
    find: "    return id ? 'id:' + id : K.colourKey(colour);",
    with: '    return K.colourKey(colour);',
    suite: 'One result, one truth —',
    expect: 'two series sharing a colour get different keys once they have ids',
    why: 'R10: colour-keyed suppression, which cannot tell two same-coloured '
       + 'series apart. One page paid the whole price -- the critical-length '
       + 'boundary and the transmission-line region share --reflect, and that '
       + 'panel had no working legend toggles at all.',
    active: true, fast: true
  },
  {
    id: 'traces-lose-their-numbers',
    file: 'js/viz/cdr.js',
    find: "        K.trace('transfer', 'input to recovered clock', '-',\n"
        + "                'jitter frequency', 'Hz', sweep.map((q) => q.f), sweep.map((q) => q.h)),",
    with: "        { id: 'transfer', label: 'input to recovered clock', unit: '-' },",
    suite: 'One result, one truth —',
    expect: 'cdr traces carry x values and y values',
    why: 'R10: three panels declared traces as an id, a label and a unit with no '
       + 'numbers attached, the data sitting in `generated` where no export could '
       + 'reach it. That is why the CSV was a table of rounded readouts rather '
       + 'than the curves.',
    active: true, fast: true
  },
  {
    id: 'fn-called-the-bandwidth',
    file: 'js/viz/cdr.js',
    find: '    const f3dB = p.fn * 1e6 * bwFactor(p.zeta);',
    with: '    const f3dB = p.fn * 1e6;',
    suite: 'CDR loop —',
    expect: 'NOT the natural frequency, by a wide margin',
    why: 'R8: the panel labelled the natural frequency "loop bw". At zeta 0.7 '
       + 'the closed-loop -3 dB bandwidth is 2.049x higher, and the ratio '
       + 'itself runs from 1.58 to 3.37 across the damping control — so the '
       + 'label taught a relationship that does not exist.',
    active: true, fast: true
  },
  {
    id: 'residual-peak-unreported',
    file: 'js/viz/cdr.js',
    find: '      if (s.e > peakE) { peakE = s.e; peakEF = s.f; }',
    with: '      if (s.e > peakE && s.e <= 1) { peakE = s.e; peakEF = s.f; }',
    suite: 'CDR loop —',
    expect: 'residual EXCEEDS unity, which is worse than no loop',
    why: 'Caps the residual peak at unity, which is what the retired guide '
       + 'answer assumed when it said the residual "dips below what a '
       + 'first-order model would predict". Measured, it reaches x3.37 at the '
       + 'lowest damping the control allows, and tolerance dips with it.',
    active: true, fast: true
  },
  {
    id: 'tail-from-fixed-window',
    file: 'js/viz/lab-channel.js',
    find: '      const d = Math.min((i - peakAt + NFFT) % NFFT, (peakAt - i + NFFT) % NFFT);\n'
        + '      if (d >= NFFT / 4) wrapAmp = Math.max(wrapAmp, Math.abs(re[i]));',
    with: '      if (i >= Math.floor(NFFT * 0.875)) wrapAmp = Math.max(wrapAmp, Math.abs(re[i]));',
    suite: 'Lab B assembled —',
    expect: 'channel with no reflector reports a negligible tail',
    why: 'R5 restored: measuring a fixed last eighth of the circular record '
       + 'rather than a distance from the response peak. On a matched lossless '
       + 'line with no reflector anywhere it reads 3.8462% at every record '
       + 'length, because the de-embedded peak sits at sample 0 and the '
       + 'sidelobes of a band-limited fractional delay wrap in behind it. The '
       + 'retired comment quoted 1.26e-2 unchanged at every record length for the '
       + '"resonator" case and read it as physics; restoring this mutation '
       + 'reproduces exactly that number, which is how we know it was the artefact.',
    active: true, fast: true
  },
  {
    id: 'lab-a-fixed-spatial-grid',
    file: 'js/viz/lab-waves.js',
    find: '    const NX_PER_EDGE = 64;      // intervals across the wavefront ramp',
    with: '    const NX_PER_EDGE = 1;       // intervals across the wavefront ramp',
    suite: 'Lab A quadrature —',
    expect: 'closes to better than 0.1%',
    why: 'R6 restored. With the spatial grid no longer following the edge, a '
       + '12 inch line with a 10 ps wavefront puts about one sample on the '
       + 'transition and the energy account fails to close by 74.58% — while '
       + 'the conservation equation it is evaluating remains exactly right.',
    active: true, fast: true
  },
  {
    id: 'edge-collapses-to-two-samples',
    file: 'js/viz/lab-pdn.js',
    find: '  const MIN_EDGE_SAMPLES = 8;',
    with: '  const MIN_EDGE_SAMPLES = 1;',
    suite: 'Lab C transient —',
    expect: '200 ps and 400 ps no longer produce identical droop',
    why: 'R7 restored. With the grid no longer chosen from the request, '
       + 'max(2, round(tr/dt)) at dt = 200 ps collapses both a 200 ps and a '
       + '400 ps request to the same two-sample edge, and the panel returns '
       + 'bit-identical droop and overshoot for two different experiments.',
    active: true, fast: true
  },
  {
    id: 'ring-down-ignored',
    file: 'js/viz/lab-pdn.js',
    find: '        return t?assess(a,start,to,t,dt):assess(a,start,to);',
    with: '        return assess(a,start,to);',
    suite: 'Lab C ring-down —',
    expect: 'overshoot after the window agrees with the independent reference',
    why: 'The defect a domain sweep found on 10 Oct 2026: droop and overshoot '
       + 'measured only inside the plotted window. With a 10 kHz regulator the '
       + 'overshoot after the load releases peaks at 13.8 us, after the window '
       + 'closes, and the lab reported 0.00 mV at the die for a 367.5 mV overshoot.',
    active: true, fast: true
  },
  {
    id: 'ring-down-from-rest',
    file: 'js/viz-kit.js',
    find: '    const states=finals.map(x=>Float64Array.from(x)),next=new Float64Array(dim);',
    with: '    const states=finals.map(x=>new Float64Array(x.length)),next=new Float64Array(dim);',
    suite: 'Lab C ring-down —',
    expect: 'overshoot after the window agrees with the independent reference',
    why: 'A ring-down that does not continue from the state the record ended in '
       + 'is not a continuation: it starts the free evolution from rest, finds '
       + 'nothing, and reports the in-window overshoot as if the rail had settled.',
    active: true, fast: true
  },
  {
    id: 'large-signal-die-only',
    file: 'js/viz/lab-pdn.js',
    find: '    const excursion = multi ? Math.max(...multi.nodes.map((q) => Math.max(q.stats[2].droop, q.stats[2].overshoot))) : Math.max(droop, overshoot);',
    with: '    const excursion = Math.max(droop, overshoot);',
    suite: 'Lab C large-signal flag —',
    expect: 'the board stress case is flagged, at the board',
    why: 'A flag computed from the headline die numbers alone. A 20 A board load '
       + 'with a 200 ps edge puts 167 mV on the die and over 7 V on the board, '
       + 'and a die-only check calls that rail fine.',
    active: true, fast: true
  },
  {
    id: 'ucie-packages-swapped',
    file: 'js/models/ucie-model.js',
    find: '      at32: 1317, high: { 48: 1975, 64: 2634 },',
    with: '      at32: 224, high: { 48: 1975, 64: 2634 },',
    suite: 'UCIe shoreline —',
    expect: 'the advanced package needs less die edge than the standard one at every rate',
    why: 'The advanced package given the standard package\'s shoreline: the panel would '
       + 'tell an architect that a silicon bridge buys no edge at all, the opposite '
       + 'of the reason it exists.',
    active: true, fast: true
  },
  {
    id: 'ucie-echo-always-terminated',
    file: 'js/models/ucie-model.js',
    find: "    const M = K.line1D({ Z0, Rs: p.rs, td, tr, open: p.term === 'open', RL: Z0, vs: 1, nWave: 80 });",
    with: "    const M = K.line1D({ Z0, Rs: p.rs, td, tr, open: false, RL: Z0, vs: 1, nWave: 80 });",
    suite: 'UCIe echo —',
    expect: 'the first wave to reach an open receiver is 2*Z0/(Rs+Z0)',
    why: 'An open receiver quietly modelled as a terminated one: every echo vanishes and '
       + 'the panel would say no wire ever needs a termination.',
    active: true, fast: true
  },
  {
    id: 'ucie-echo-sampled-at-bit-end',
    file: 'js/models/ucie-model.js',
    find: '      const t = td + (k + 0.5) * ui, v = at(t) / swing;',
    with: '      const t = td + (k + 1) * ui, v = at(t) / swing;',
    suite: 'UCIe echo —',
    expect: 'when the echo returns after the sample, the sample is the first arrival',
    why: 'The receiver sampled at the end of the bit instead of its middle: the half-UI '
       + 'rule the page teaches becomes a whole-UI rule, and echoes that land between the '
       + 'centre and the end of a bit are counted as errors they are not.',
    active: true, fast: true
  },
  {
    id: 'ucie-advanced-energy-flat',
    file: 'js/models/ucie-model.js',
    find: '      pj: (r) => (r <= 12 ? [0.25, 0.25] : r <= 32 ? [0.3, 0.3] : [0.5, 0.5])',
    with: '      pj: (r) => (r <= 12 ? [0.25, 0.25] : [0.3, 0.3])',
    suite: 'UCIe shoreline —',
    expect: 'every energy target is the table’s',
    why: 'The 48 and 64 GT/s energy target dropped: the panel would say UCIe 3.0 halves the '
       + 'edge for free, when the consortium prices it at 0.5 pJ/b against 0.3.',
    active: true, fast: true
  },
  {
    id: 'ucie-echo-lossy-capacitance-sign',
    file: 'js/models/ucie-model.js',
    find: '      const Z = [Rw, w * Lp], Y = [0, w * Cp];',
    with: '      const Z = [Rw, w * Lp], Y = [0, -w * Cp];',
    suite: 'UCIe echo —',
    expect: 'the frequency-domain solver at vanishing resistance reproduces the lattice',
    why: 'The line capacitance given the wrong sign: the resistive solver would describe '
       + 'a different, unphysical line while still producing a plausible-looking wave.',
    active: true, fast: true
  },
  {
    id: 'ucie-echo-lossy-double-resistance',
    file: 'js/models/ucie-model.js',
    find: '      const Z = [Rw, w * Lp], Y = [0, w * Cp];',
    with: '      const Z = [2 * Rw, w * Lp], Y = [0, w * Cp];',
    suite: 'UCIe echo —',
    expect: 'is attenuated by exp(-R l / 2 Z0)',
    why: 'Twice the wire resistance in the line equations: every echo would look twice as '
       + 'damped and the panel would flatter an unterminated resistive wire.',
    active: true, fast: true
  },
  {
    id: 'ucie3d-units',
    file: 'js/models/ucie-model.js',
    find: '    const pd = (q, a) => dens(q) * 8 * epb(q) * 1e-3 * a;              // W/mm2',
    with: '    const pd = (q, a) => dens(q) * epb(q) * 1e-3 * a;              // W/mm2',
    suite: 'UCIe-3D heat —',
    expect: 'the 9 um target, 4,000 GB/s/mm2 at 0.05 pJ/b, is 1.6 W/mm2',
    why: 'Bytes taken for bits: every power density eight times too low, and the panel '
       + 'would show a 1 um interface inside a flagship die\'s budget.',
    active: true, fast: true
  },
  {
    id: 'ucie3d-energy-rises-with-density',
    file: 'js/models/ucie-model.js',
    find: '    const epb = (q) => P3.eHi * Math.pow(q / P3.hi, kE);               // pJ/b',
    with: '    const epb = (q) => P3.eHi * Math.pow(P3.hi / q, kE);               // pJ/b',
    suite: 'UCIe-3D heat —',
    expect: 'the interpolation passes through both published points',
    why: 'Energy per bit growing as the pitch shrinks instead of falling: the consortium '
       + 'targets run the other way, and the heat at 1 um would be overstated 25-fold.',
    active: true, fast: true
  },
  {
    id: 'eth-nyquist-is-baud',
    file: 'js/models/ethernet-model.js',
    find: '  const NYQ = { g112: BAUD.g112 / 2, g224: BAUD.g224 / 2 };',
    with: '  const NYQ = { g112: BAUD.g112, g224: BAUD.g224 };',
    suite: 'Ethernet lane —',
    expect: 'the two Nyquist frequencies are half of 53.125 and 106.25 GBd',
    why: 'Loss read at the symbol rate instead of half of it: every dB/in on the page would be '
       + 'quoted at twice the frequency the standards specify.',
    active: true, fast: true
  },
  {
    id: 'eth-reach-ratio-inverted',
    file: 'js/models/ethernet-model.js',
    find: '        reach112: p.budget / a.per, reach224: p.budget / b.per, reachRatio: a.per / b.per,',
    with: '        reach112: p.budget / a.per, reach224: p.budget / b.per, reachRatio: b.per / a.per,',
    suite: 'Ethernet lane —',
    expect: 'at a fixed budget, reach falls by exactly the loss ratio',
    why: 'A reach ratio above 1 would say 224G reaches further than 112G on the same budget.',
    active: true, fast: true
  },
  {
    id: 'eth-pulse-same-loss',
    file: 'js/models/ethernet-model.js',
    find: '        pulse224: want ? pulse(loss224, BAUD.g224) : null',
    with: '        pulse224: want ? pulse(loss112, BAUD.g224) : null',
    suite: 'Ethernet lane —',
    expect: 'on every trace the 224G pulse is lower than the 112G pulse',
    why: 'The 224G pulse given the 112G loss: doubling the rate would look free, which is the '
       + 'opposite of the lesson.',
    active: true, fast: true
  },
  {
    id: 'eth-one-frequency',
    file: 'js/models/ethernet-model.js',
    find: '    const a = perInch(p.lam, NYQ.g112, p.rq), b = perInch(p.lam, NYQ.g224, p.rq);',
    with: '    const a = perInch(p.lam, NYQ.g112, p.rq), b = perInch(p.lam, NYQ.g112, p.rq);',
    suite: 'Ethernet lane —',
    expect: 'preset "low loss, 10 in"',
    why: 'Both rates read at the 112G Nyquist: the loss ratio collapses to 1 and the page would '
       + 'disagree with its own preset notes.',
    active: true, fast: true
  },
  {
    id: 'd2d-bow-without-aux-fec',
    file: 'js/models/d2d-model.js',
    find: "    bowI:  { name: 'BoW example, interposer', std: 'BoW', pkg: 'interposer', wires: 256, edge: 1.60, depth: 0.42,",
    with: "    bowI:  { name: 'BoW example, interposer', std: 'BoW', pkg: 'interposer', wires: 256, edge: 1.28, depth: 0.42,",
    suite: 'Chiplet layouts —',
    expect: 'the BoW interposer edge counts the full slice with AUX and FEC',
    why: 'BoW measured without its optional wires while UCIe is measured with all of its lanes: '
       + 'the comparison would flatter BoW by a quarter and stop being like for like.',
    active: true, fast: true
  },
  {
    id: 'd2d-pitch-linear',
    file: 'js/models/d2d-model.js',
    find: '    const v = READINGS[key].map((r) => r.d * Math.pow(r.pitch / pitch, 2));',
    with: '    const v = READINGS[key].map((r) => r.d * (r.pitch / pitch));',
    suite: 'Chiplet layouts —',
    expect: 'halving the common pitch quadruples',
    why: 'Bump count scaled linearly with pitch instead of as its inverse square: the '
       + 'normalisation that compares the layouts would be dimensionally wrong.',
    active: true, fast: true
  },
  {
    id: 'd2d-ucie-a-one-reading',
    file: 'js/models/d2d-model.js',
    find: "    ucieA: [{ src: 'x64 rectangle read at 45 um (C-68)', d: rect('ucieA'), pitch: 45 },",
    with: "    ucieA: [{ src: 'x64 rectangle read at 45 um (C-68)', d: rect('ucieA'), pitch: 55 },",
    suite: 'Chiplet layouts —',
    expect: 'the UCIe-A range spans the rectangle at 45 and at 55 um',
    why: 'One of the conflicting UCIe-A readings silently replaced by another: the band '
       + 'would shrink and the page would claim more agreement than the sources support.',
    active: true, fast: true
  },
  {
    id: 'd2d-ucie-s-table-dropped',
    file: 'js/models/d2d-model.js',
    find: "             rates: [4, 8, 12, 16, 24, 32, 48, 64], table: { 48: 278, 64: 370 } },",
    with: "             rates: [4, 8, 12, 16, 24, 32, 48, 64], table: {} },",
    suite: 'Chiplet layouts —',
    expect: 'UCIe-S at 48 and 64 GT/s follows the table',
    why: 'UCIe-S scaled past 32 GT/s instead of taking the consortium table: the panel would '
       + 'credit the standard package with bandwidth the consortium does not claim.',
    active: true, fast: true
  },
  {
    id: 'il-from-the-budget',
    file: 'js/viz/lab-channel.js',
    find: '    const ilNyq = 20 * Math.log10(Math.hypot(Snyq.s21r, Snyq.s21i));',
    with: '    const ilNyq = -p.loss;',
    suite: 'The featured comparison —',
    expect: 'about 10.09 dB lossier at Nyquist',
    why: "The homepage's original assumption, made explicit: that the loss "
       + 'CONTROL is the channel\'s insertion loss. It is a budget applied to the '
       + 'trace sections, and a stub adds a quarter-wave notch it never sees — '
       + '10.09 dB of it, on the site\'s own featured comparison.',
    active: true, fast: true
  },
  {
    id: 'passivity-shortcut-restored',
    file: 'js/viz-kit.js',
    find: '    const disc = Math.max(0, T * T - 4 * D);\n    return Math.sqrt((T + Math.sqrt(disc)) / 2);',
    with: '    return Math.max(Math.hypot(s11.re + s21.re, s11.im + s21.im),\n'
        + '                    Math.hypot(s11.re - s21.re, s11.im - s21.im));',
    suite: 'Passivity —',
    expect: 'unitary asymmetric two-port has sigma_max exactly 1',
    why: 'The |S11 +/- S21| shortcut R3 found. Correct for a reciprocal, '
       + 'port-symmetric matrix and wrong in BOTH directions otherwise: it called '
       + 'a unitary network active at 1.414 and an active one passive at 0.5.',
    active: true, fast: true
  },
  {
    id: 'passivity-disc-unclamped',
    file: 'js/viz-kit.js',
    find: '    const disc = Math.max(0, T * T - 4 * D);',
    with: '    const disc = T * T - 4 * D;',
    suite: 'Passivity —',
    expect: 'equal singular values does not produce a NaN',
    why: 'Removes the clamp that keeps a nearly-degenerate pair of singular '
       + 'values from taking sqrt of a small negative. The resulting NaN is '
       + 'silent: it fails a `> 1.001` test, so an active file reads as passive.',
    active: true, fast: true
  },
  {
    id: 'domain-check-removed',
    file: 'js/viz-kit.js',
    find: '    M.admissible = M.epsInf >= 1;',
    with: '    M.admissible = M.epsInf > 0;',
    suite: 'Model domain —',
    expect: 'faster than light in vacuum',
    why: 'Astra reported the NaN at eps_inf < 0 and this is the boundary one step '
       + 'further in: between 0 and 1 there is NO NaN, the eye looks plausible, and '
       + 'the wavefront arrives before light crosses the same distance in vacuum. '
       + 'Only the causality assertion sees it.',
    active: true, fast: true
  },
  {
    id: 'nonfinite-accepted',
    file: 'js/viz-kit.js',
    find: '        if (Number.isNaN(v) || mayBeInfinite.indexOf(k) < 0) nonFinite.push(k);',
    with: '        if (mayBeInfinite.indexOf(k) < 0 && false) nonFinite.push(k);',
    suite: 'Model domain —',
    expect: 'NaN measurement forces a non-ok status',
    why: 'G-12 turned off. This is the shape of the original R2 defect: a solver '
       + 'that believes it converged publishes status ok, a settled flag and a '
       + 'valid symbol count around a NaN eye height.',
    active: true, fast: true
  },
  {
    id: 'infinity-blanket-accepted',
    file: 'js/viz-kit.js',
    find: '        if (Number.isNaN(v) || mayBeInfinite.indexOf(k) < 0) nonFinite.push(k);',
    with: '        if (Number.isNaN(v)) nonFinite.push(k);',
    suite: 'Model domain —',
    expect: 'UNdeclared infinity is refused',
    why: 'The weaker rule that lets any infinity through. It keeps the ideal '
       + 'matched channel working, so a test that only checked the reference case '
       + 'would pass -- but an unmeant division by zero would then travel just as '
       + 'freely as a declared limit.',
    active: true, fast: true
  },
  {
    id: 'realcap-band-endpoints',
    file: 'js/viz-kit.js',
    find: "        const xMin = (cRes >= loC && cRes <= hiC) ? 0 : Math.min(Math.abs(xLo), Math.abs(xHi));",
    with: "        const xMin = Math.min(Math.abs(xLo), Math.abs(xHi));",
    suite: 'Real capacitors —',
    expect: 'band contains the operating point',
    why: 'The bug this panel actually shipped with for one run of the gate. '
       + 'Building the uncertainty band from the two endpoint curves instead of '
       + 'the envelope of the family looks right on a log plot and is wrong '
       + 'between the endpoint resonances, where interior capacitances dip to '
       + 'ESR and the drawn band excludes curves that lie inside it.',
    active: true, fast: true
  },
  {
    id: 'realcap-esr-exponent',
    file: 'js/viz-kit.js',
    find: '    const rm = 2 * pw * rd;',
    with: '    const rm = pw * rd;',
    suite: 'Real capacitors —',
    expect: 'esrMin*cosh',
    why: 'Breaks the condition that puts the ESR minimum on its stated anchor. '
       + 'The curve still has a minimum and still looks like a capacitor ESR, '
       + 'so nothing about the picture gives it away — only the closed form does.',
    active: true, fast: true
  },
  {
    id: 'ctle-gain-x2',
    file: 'js/viz-kit.js',
    find: 'const gr = H.re / peak, gi = H.im / peak;',
    with: 'const gr = 2 * H.re / peak, gi = 2 * H.im / peak;',
    suite: 'CTLE —',
    expect: 'applied DC gain',
    why: "Astra's own mutation: a 6.02 dB error in the gain the CTLE actually "
       + 'applies. Passed all 14 assertions before M0-5, because every one of '
       + 'them tested the analytic helper instead of the applied path.',
    active: true, fast: true
  },
  {
    id: 'ctle-phase-stripped',
    file: 'js/viz-kit.js',
    find: 'const gr = H.re / peak, gi = H.im / peak;',
    with: 'const gr = Math.hypot(H.re, H.im) / peak, gi = 0;',
    suite: 'CTLE —',
    expect: 'causal',
    why: 'The original M2 defect — a magnitude-only equaliser, which is '
       + 'zero-phase and therefore not causal. It produced plausible eyes for '
       + 'months.',
    active: true, fast: true
  },
  {
    id: 'impulse-truncated',
    file: 'js/viz/lab-channel.js',
    find: '    const keep = NFFT;',
    with: '    const keep = Math.min(NFFT, SPS * 40);',
    suite: 'Lab B assembled',
    expect: "kept record covers the channel's memory",
    why: 'B1 itself, put back: truncate the response to 40 UI. With the '
       + 'transport delay de-embedded it no longer loses the arrival, but it '
       + 'does cut the memory of every preset that needs more than 40 UI — '
       + 'which is the claim a fixed constant can never satisfy.',
    active: true, fast: true
  },
  {
    id: 'bathtub-sentinel',
    file: 'js/viz/jitter.js',
    find: 'const lo = clippedLo ? 0 : bisect(0, MID);\n    const hi = clippedHi ? 1 : bisect(1, MID);',
    with: 'const lo = 0;\n    const hi = 1;',
    suite: 'Bathtub',
    expect: 'crossing',
    why: 'The original M1 defect and the first of three sentinel bugs in this '
       + 'project: lo=0, hi=1 means "no crossing found" while also being the '
       + 'maximally OPEN interval, so a closed eye rendered as 100% of a UI.',
    active: true, fast: true
  },
  {
    id: 'dfe-window-inclusive',
    file: 'js/viz-kit.js',
    find: 'for (let s2 = -sps / 2; s2 < sps / 2; s2++) {       // half-open: exactly sps wide',
    with: 'for (let s2 = -sps / 2; s2 <= sps / 2; s2++) {      // mutated: sps+1 wide',
    suite: 'DFE',
    expect: 'window',
    why: 'The original M3 defect. An inclusive-at-both-ends correction window is '
       + 'sps+1 samples wide, so adjacent symbols overlap and each boundary '
       + 'sample is corrected twice.',
    active: true, fast: true
  },
  {
    id: 'loss-ref-falsy-zero',
    file: 'js/viz-kit.js',
    find: "    const fRef = sec.lossRefHz !== undefined ? sec.lossRefHz\n               : (fallbackRef !== undefined ? fallbackRef : 8e9);",
    with: '    const fRef = sec.lossRefHz || fallbackRef || 8e9;',
    suite: 'Units',
    expect: 'reference frequency',
    why: 'The sentinel class for the fourth time in this project: `||` made a '
       + 'lossRefHz of 0 silently become 8 GHz, so a caller error read as a '
       + 'working default. Found by this harness reporting the rate mutation as '
       + '"survived" — the mutation set lossRefHz to 0 and nothing changed.',
    active: true, fast: true
  },
  {
    id: 'antiresonance-stale-peak',
    file: 'js/viz/pdn-extras.js',
    find: '    return { pts: pts, peak: pk ? { f: pk[0], z: pk[1] } : null };',
    with: '    return { pts: pts, peak: { f: pts[pts.length - 1][0], z: pts[pts.length - 1][1] } };',
    suite: 'Anti-resonance',
    expect: 'returns null rather than the last one it found',
    why: 'The original M7 defect and the third sentinel bug: with no else branch '
       + 'the panel kept the previous peak on screen, so a resolved problem '
       + 'still read 246.8 mOhm at 11 MHz. The mutation returns the last sweep '
       + 'point instead of null, which is what "keep the old one" amounts to. '
       + 'Activated with M2-4.',
    active: true, fast: true
  },
  {
    id: 'eye-phase-drift',
    file: 'js/viz/lab-channel.js',
    find: 'return pr.cursor;',
    with: 'return pr.cursor + 3;',
    suite: 'Lab B assembled',
    expect: 'measured AT the pulse cursor',
    why: 'B2a. The four views now share one phase, so moving it breaks the '
       + 'agreement between them. Activated with M1-5.',
    active: true, fast: true
  },
  {
    id: 'symbol-labels-from-sign',
    file: 'js/viz/lab-channel.js',
    find: "      if (bits[b] > 0) { hiLo = Math.min(hiLo, v); nHi++; }\n      else { loHi = Math.max(loHi, v); nLo++; }",
    with: "      if (v > 0) { hiLo = Math.min(hiLo, v); nHi++; }\n      else { loHi = Math.max(loHi, v); nLo++; }",
    suite: 'Lab B assembled',
    expect: 'negative opening and a non-zero error count',
    why: 'B2b, put back exactly as it shipped: group the populations by the SIGN '
       + 'of the sample instead of the symbol that was sent. A wrong sample is '
       + 'then filed as a good member of the other cloud. Activated with M1-6.',
    active: true, fast: true
  },
  {
    id: 'loss-ref-follows-rate',
    file: 'js/viz/lab-channel.js',
    find: '    const ref = LOSS_REF_HZ;',
    with: '    const ref = p.rate * 1e9 / 2;   // mutated: Nyquist, as F1 had it',
    suite: 'Lab B assembled',
    expect: 'unchanged by the symbol rate',
    why: 'F1. Anchoring the loss law to anything but a fixed physical frequency '
       + 'makes the modelled board change when the symbol rate changes, so no '
       + 'rate-only experiment is possible.',
    active: true, fast: true
  },
  {
    id: 'line-phase-linear',
    file: 'js/viz-kit.js',
    find: '    const yp = cmul(0, w * M.cvac, e[0], e[1]);     // jw*Cvac*eps_r',
    with: '    const yp = cmul(0, w * M.cvac, M.Dk, 0);        // mutated: lossless eps',
    suite: 'Causal line',
    expect: 'budget gives',
    why: 'B3. Strip the dielectric loss out of the shunt admittance, leaving the '
       + 'attenuation to come from the conductor alone. The loss budget is then '
       + 'not met, which is what the clause 6.5 assertions are for.',
    active: true, fast: true
  },
  {
    id: 'branch-current-sign',
    file: 'js/viz-kit.js',
    find: '                          im: (vNode.im * sh.re - vNode.re * sh.im) / d };',
    with: '                          im: (vNode.re * sh.im - vNode.im * sh.re) / d };',
    suite: 'Lab C assembled',
    expect: 'complex sum of the shunt currents',
    why: 'A reversed sign on the imaginary part of a branch current. It was '
       + 'undetectable while the gate summed MAGNITUDES and asserted the total '
       + 'was finite and under 50 — a sign error cannot disturb either. '
       + 'Activated with M2-6.',
    active: true, fast: true
  },
  {
    id: 'pam4-slicer-gain',
    file: 'js/viz-kit.js',
    find: "      const u = v / gain;                       // received volts -> transmit units",
    with: '      const u = v;                              // mutated: ignore the gain',
    suite: 'DFE slicer',
    expect: 'noiseless attenuated PAM4 decides correctly',
    why: 'M2-7: slicing a received sample against the transmit alphabet without '
       + 'dividing by the main-cursor gain. With a cursor of 0.2 every outer '
       + 'PAM4 symbol is decided as an inner one.',
    active: true, fast: true
  },
  {
    id: 'formatter-trims-integers',
    file: 'js/viz-kit.js',
    find: "      return t.indexOf('.') >= 0 ? t.replace(/0+$/, '').replace(/\\.$/, '') : t;",
    with: "      return t.replace(/\\.?0+$/, '');",
    suite: 'Number formatter',
    expect: '100 formats as',
    why: 'M2-8, the original: one regex against the whole string, so 100 became '
       + '"1" and 200 became "2".',
    active: true, fast: true
  },
  {
    id: 'search-score-sentinel',
    file: 'js/search.js',
    find: '      if (at < 0) return Infinity;              // sentinel must sit outside the score range',
    with: '      if (at < 0) return -1;                    // mutated: collides with valid best scores',
    suite: 'Search',
    expect: 'absent token returns no results',
    why: 'The second sentinel bug: -1 meant "no match" while negative scores '
       + 'also meant "best match".',
    active: true, fast: true
  },
  {
    id: 'tdr-no-time-shift',
    file: 'js/viz-kit.js',
    find: '    const shift = Math.round(ramp / 2 / dtPs);',
    with: '    const shift = 0;',
    suite: 'TDR page',
    expect: 'a section appears at its round-trip time',
    why: 'Time zero must be the edge\u2019s 50% point, or every feature is drawn half an '
       + 'edge further away than it is.',
    active: true, fast: true
  },
  {
    id: 'tdr-open-as-resistor',
    file: 'js/models/tdr-model.js',
    find: "    const zl = p.load === 'open' ? Infinity : p.load === 'short' ? 0 : p.load === 'r' ? p.rl : Z0;",
    with: "    const zl = p.load === 'open' ? 1e3 : p.load === 'short' ? 0 : p.load === 'r' ? p.rl : Z0;",
    suite: 'TDR page',
    expect: 'an open end reads rho = +1',
    why: 'An open is the limit, not a large resistor: 1 kohm on 50 ohm reflects 0.905.',
    active: true, fast: true
  },
  {
    id: 'tdr-rise-as-full-ramp',
    file: 'js/viz-kit.js',
    find: "  const RAMP_PER_1090 = 1 / 0.5903;   // a raised cosine's 10-90% is 0.5903 of its full ramp",
    with: '  const RAMP_PER_1090 = 1;',
    suite: 'TDR page',
    expect: "rises in the edge's own",
    why: 'A rise time is quoted 10-90%; reading it as the whole ramp makes every edge '
       + '0.59 times as fast as the panel says.',
    active: true, fast: true
  },
  {
    id: 'eye-contour-best-one',
    file: 'js/viz-kit.js',
    find: '        if (bits[b]) { if (v < top) top = v; } else if (v > bottom) bottom = v;',
    with: '        if (bits[b]) { if (v > top || top === Infinity) top = v; } else if (v > bottom) bottom = v;',
    suite: 'Eye contour',
    expect: 'a quarter UI out it is half height',
    why: 'The opening is bounded by the WORST 1, not the best. Taking the highest 1 '
       + 'draws an eye wider open than any receiver sees, which is the rectangle '
       + 'overlay\u2019s error in a subtler form.',
    active: true, fast: true
  },
  {
    id: 'search-keyword-double-count',
    file: 'js/search.js',
    find: "        s: score(it, tokens) - (it.kw.includes(query) || named(it, query) ? 8 : 0)",
    with: "        s: score(it, tokens) - (it.kw.includes(query) ? 8 : 0)",
    suite: 'Search',
    expect: 'a term finds the page named for it',
    why: 'The original ranking: a keyword hit earned a bonus the page named for the '
       + 'term did not, so "crosstalk" opened the eye-closure page.',
    active: true, fast: true
  },
  {
    id: 'search-calculator-takes-concept',
    file: 'js/search.js',
    find: "          + (it.tool && !wantsTool ? 8 : 0)",
    with: "          + 0",
    suite: 'Search',
    expect: 'concept queries rank the lesson above its calculator',
    why: 'Without the demotion a calculator, whose keywords repeat the concept, took '
       + '"pdn" and "plane resonance" from the lessons that explain them.',
    active: true, fast: true
  },
  {
    id: 'search-title-substring',
    file: 'js/search.js',
    find: "    return new RegExp('(^|[^a-z0-9])' + escRe(tk)).test(item.title.toLowerCase());",
    with: "    return item.title.toLowerCase().includes(tk);",
    suite: 'Search',
    expect: 'is not matched inside',
    why: 'A substring title match made "Decoupling Capacitors" a page named for '
       + '"coupling".',
    active: true, fast: true
  },
  {
    id: 'eye-scale-clips-tall-signals',
    file: 'js/viz/lab-channel.js',
    find: "  const eyeStep = (need) => EYE_STEPS.find((v) => v >= need) || Math.ceil(need * 2) / 2;",
    with: "  const eyeStep = (need) => EYE_STEPS.find((v) => v >= need) || EYE_STEPS[EYE_STEPS.length - 1];",
    suite: 'Lab B eye scale —',
    expect: 'a signal past the top rung still fits',
    why: 'A held eye scale earns its keep by making a closing eye visibly close. '
       + 'The same mechanism fails dangerously in the other direction: a ladder '
       + 'that stops at its top rung draws a 3 V signal inside a 2 V frame, and '
       + 'the clipped trace reads as a clean eye rather than an overdriven one.',
    active: true, fast: true
  },

  /* ── Lab D · ADC interference ────────────────────────────────────────────
     Six faults planted in the converter model, each routed to the assertion that
     claims to catch it, plus one in what the page says — which the model gate
     cannot see, so it runs against the scenario regressions instead. */
  {
    id: 'adc-fold-sign',
    file: 'js/models/adc-model.js',
    find: 'return Math.abs(f - Math.round(f / fs) * fs);',
    with: 'return Math.abs(f + Math.round(f / fs) * fs);',
    suite: 'ADC aliasing',
    expect: 'every fold lands where remainder-and-mirror puts it',
    why: 'Where a tone lands after sampling is the whole subject of the page. A '
       + 'sign error puts every spur somewhere else, and the spectrum still looks '
       + 'entirely plausible.',
    active: true, fast: true
  },
  {
    id: 'adc-window-power-correction',
    file: 'js/models/adc-model.js',
    find: 'pw[k] = (k === 0 ? 1 : 2) * m2 / (M * S2);',
    with: 'pw[k] = (k === 0 ? 1 : 2) * m2 / (M * M);',
    suite: 'ADC metrics',
    expect: 'an off-bin −20 dBFS tone still sums to −20 dBFS',
    why: 'A window needs two different corrections, and the power one is what makes '
       + 'a lobe sum to the tone that produced it. Without it every level is wrong '
       + 'by the same 5.9 dB, which looks like a calibration rather than a bug.',
    active: true, fast: true
  },
  {
    id: 'adc-window-amplitude-correction',
    file: 'js/models/adc-model.js',
    find: 'Math.sqrt(m2) / S1 / vref',
    with: 'Math.sqrt(m2) / M / vref',
    suite: 'ADC metrics',
    expect: 'a full-scale coherent sine reads 0 dBFS at its bin',
    why: 'The other of the two corrections. A full-scale sine stops reading 0 dBFS, '
       + 'so every displayed level is offset and nothing in the plot says so.',
    active: true, fast: true
  },
  {
    id: 'adc-dc-counted-as-noise',
    file: 'js/models/adc-model.js',
    find: 'mark(0, 1);',
    with: '/* DC not excluded */',
    suite: 'ADC aliasing',
    expect: 'only a shared crystal lands on DC, leaving SNR alone',
    why: 'An aggressor locked to the clock lands on DC, where it is an offset and '
       + 'not noise. Counting DC as noise makes a shared clock look like a '
       + 'catastrophe and hides the actual lesson, which is that it moves the zero.',
    active: true, fast: true
  },
  {
    id: 'adc-reference-read-once',
    file: 'js/models/adc-model.js',
    find: 'const vr = vref + agg.at(n + when[j]);',
    with: 'const vr = vref + agg.at(n);',
    suite: 'ADC reference coupling',
    expect: 'a reference pulse at 0.25 T costs SNR; the same pulse at 0.75 T costs nothing',
    why: 'A SAR reads its reference once per BIT TRIAL, not once per sample. Reading '
       + 'it once removes the entire mechanism the lesson is about — a disturbance '
       + 'that arrives between trials stops mattering.',
    active: true, fast: true
  },
  {
    id: 'adc-integrators-out-of-order',
    file: 'js/models/adc-model.js',
    find: '      x1 += u - fb;\n      x2 += x1 - fb;',
    with: '      x2 += x1 - fb;\n      x1 += u - fb;',
    suite: 'ADC delta-sigma',
    expect: 'the reference delta-sigma scenario runs at all',
    why: 'The second integrator using the OLD first integrator is a different loop. '
       + 'It is also an unstable one at this input level, so what catches it is the '
       + 'assertion that the reference scenario produced a bitstream at all — which '
       + 'is why that assertion exists: without it the suite threw a TypeError and '
       + 'took the gate down before naming anything, and a red run that names '
       + 'nothing proves nothing.',
    active: true, fast: true
  },
  {
    id: 'adc-feedback-gain-error',
    file: 'js/models/adc-model.js',
    find: '      x1 += u - fb;',
    with: '      x1 += u - fb * 1.0005;',
    suite: 'ADC delta-sigma',
    expect: 'V = z⁻¹U + (1−z⁻¹)²E leaves a bounded quantization error',
    why: 'A feedback DAC 0.05 % out is the transfer-function fault that does NOT '
       + 'destabilise the loop: the bitstream still decimates to something that '
       + 'looks like the input, and the SNR slope against oversampling is '
       + 'unchanged. What notices is the transfer function itself — the double '
       + 'integral of (V − z⁻¹U) stops being a bounded quantization error and '
       + 'reaches 2.2 kV against a 42.5 V bound.',
    active: true, fast: true
  },
  {
    id: 'adc-two-boxcars',
    file: 'js/models/adc-model.js',
    find: 'return conv(conv(box, box), box);',
    with: 'return conv(box, box);',
    suite: 'ADC decimation',
    expect: 'the kernel is 3·OSR−2 long, unity at DC and symmetric',
    why: 'A sinc-squared decimator still passes DC and still nulls the output rate. '
       + 'It just stops rejecting the shaped noise between the nulls, which is the '
       + 'reason the third boxcar is there.',
    active: true, fast: true
  },
  {
    id: 'adc-quantizer-rounds',
    file: 'js/models/adc-model.js',
    find: 'c = Math.min(2 * half - 1, Math.max(0, Math.floor((h / vref + 1) * half)));',
    with: 'c = Math.min(2 * half - 1, Math.max(0, Math.round((h / vref + 1) * half)));',
    suite: 'ADC SAR',
    expect: 'no sample is further than half an LSB from its input',
    why: 'Rounding where the ladder truncates shifts the whole transfer curve by half '
       + 'an LSB. The spectrum is unchanged; only the error against the input moves.',
    active: true, fast: true
  },
  {
    id: 'adc-masking-not-reported',
    file: 'js/models/adc-model.js',
    find: 'if (k >= 0 && k < (M >> 1) && an.cls[k] !== 0 && q.dbfs > an.floorDbfs) {',
    with: 'if (false) {',
    suite: 'ADC metrics',
    expect: 'interference hidden inside an excluded lobe is named, not silently dropped',
    why: 'Interference that folds inside an excluded lobe leaves SNR alone however '
       + 'large it is. Not reporting that turns a limitation of the convention into '
       + 'an apparently clean result.',
    active: true, fast: true
  },
  {
    id: 'adc-domain-unchecked',
    file: 'js/models/adc-model.js',
    find: 'const bad = A.validate(p);',
    with: 'const bad = null;',
    suite: 'ADC domain',
    expect: 'every value outside the domain is refused with a reason',
    why: 'Slider ranges are a user interface. A scenario link carrying a negative '
       + 'reference or an input above Nyquist would otherwise come back with '
       + 'numbers that look like measurements.',
    active: true, fast: true
  },
  {
    id: 'adc-scenario-note-stale',
    file: 'js/viz/adc-lab.js',
    find: 'SNR falls from 97.1 to 67.9 dB',
    with: 'SNR falls from 97.1 to 68.9 dB',
    runner: 'tests/check-adc-integration.js',
    expect: 'every simulated number in the lesson, the guide and the scenario notes',
    why: 'The defect this catches is prose, not arithmetic: a scenario note left '
       + 'quoting a result the model no longer produces. The model gate cannot see '
       + 'it, so it runs against the scenario regressions instead of being dressed '
       + 'up as a numerical assertion.',
    active: true, fast: true
  },
  /* ── Calculators · one planted defect each, in js/models/calc-models.js ── */
  {
    id: 'calc-rlc-drops-2pi',
    file: 'js/models/calc-models.js',
    find: 'const w0 = 1 / Math.sqrt(L * Cap), f0 = w0 / (2 * Math.PI);',
    with: 'const w0 = 1 / Math.sqrt(L * Cap), f0 = w0;',
    suite: 'Calculator: LC/RLC resonance',
    expect: 'resonate at 159.155 MHz',
    why: 'Radians per second reported as hertz: every resonance 6.28x too high, and '
       + 'a Q and bandwidth that still look self-consistent.',
    active: true, fast: true
  },
  {
    id: 'calc-refl-sign-flipped',
    file: 'js/models/calc-models.js',
    find: "if (given === 'zl') { g = (value - z0) / (value + z0); zl = value; }",
    with: "if (given === 'zl') { g = (z0 - value) / (value + z0); zl = value; }",
    suite: 'Calculator: return loss, reflection coefficient, VSWR',
    expect: '75 ohm on 50 ohm gives gamma = +0.2',
    why: 'Return loss and VSWR are blind to the sign, so an inverted convention '
       + 'survives every magnitude check and only the known-load case exposes it.',
    active: true, fast: true
  },
  {
    id: 'calc-ber-single-sided-tj',
    file: 'js/models/calc-models.js',
    find: 'const tj = dj + 2 * q * rj;',
    with: 'const tj = dj + q * rj;',
    suite: 'Calculator: BER, Q and total jitter',
    expect: 'is the published 14.069 ps',
    why: 'Counting the random tail on one side of the eye only halves the RJ '
       + 'penalty, and makes a closed eye look open.',
    active: true, fast: true
  },
  {
    id: 'calc-bitrate-knee-not-3db',
    file: 'js/models/calc-models.js',
    find: '    const bw = 0.35 / tr;',
    with: '    const bw = 0.5 / tr;',
    suite: 'Calculator: bit rate, UI and Nyquist',
    expect: 'edge bandwidth is the single pole ln(9)/(2*pi*tr)',
    why: 'The knee frequency 0.5/tr is a different, looser rule; presenting it as '
       + 'the -3 dB bandwidth overstates how far the spectrum reaches.',
    active: true, fast: true
  },
  {
    id: 'calc-elen-one-way-not-round-trip',
    file: 'js/models/calc-models.js',
    find: 'const tpd = C.tpd(dk), td = lenIn * tpd, lcrit = tr / (6 * tpd);',
    with: 'const tpd = C.tpd(dk), td = lenIn * tpd, lcrit = tr / (3 * tpd);',
    suite: 'Calculator: electrical length',
    expect: 'at the critical length the round trip is exactly tr/3',
    why: 'Forgetting that the reflection has to come back doubles the critical '
       + 'length, and calls a transmission line a lumped wire.',
    active: true, fast: true
  },
  {
    id: 'calc-stub-half-wave',
    file: 'js/models/calc-models.js',
    find: 'const fNotch = C0 / (4 * lenMil * MIL * Math.sqrt(dk));',
    with: 'const fNotch = C0 / (2 * lenMil * MIL * Math.sqrt(dk));',
    suite: 'Calculator: via stub resonance',
    expect: 'at the notch the stub is a quarter wavelength',
    why: 'A half-wave stub is transparent, not resonant. Using it puts the notch '
       + 'at twice its real frequency and approves stubs that should be backdrilled.',
    active: true, fast: true
  },
  {
    id: 'calc-ztarget-percent-as-fraction',
    file: 'js/models/calc-models.js',
    find: '    const dv = v * ripplePct / 100;',
    with: '    const dv = v * ripplePct;',
    suite: 'Calculator: target impedance',
    expect: '0.8 V, 3%, 20 A gives 1.2 milliohm',
    why: 'A percentage read as a fraction makes the target a hundred times too '
       + 'lenient, and every PDN drawn against it looks comfortably compliant.',
    active: true, fast: true
  },
  {
    id: 'calc-skin-drops-pi',
    file: 'js/models/calc-models.js',
    find: 'C.skinDepth = (f) => Math.sqrt(RHO_CU / (Math.PI * f * MU0));',
    with: 'C.skinDepth = (f) => Math.sqrt(RHO_CU / (f * MU0));',
    suite: 'Calculator: skin depth and roughness',
    expect: 'copper at 1 GHz: 2.06 um',
    why: 'A missing pi makes the skin 1.8x too thick, which halves the roughness '
       + 'penalty and understates conductor loss everywhere downstream.',
    active: true, fast: true
  },
  {
    id: 'calc-loss-dk-not-sqrt',
    file: 'js/models/calc-models.js',
    find: 'const ad = Math.PI * f * Math.sqrt(dk) * df / C0 * DB_PER_NP * IN;',
    with: 'const ad = Math.PI * f * dk * df / C0 * DB_PER_NP * IN;',
    suite: 'Calculator: loss budget',
    expect: 'dielectric loss matches 2.3*f[GHz]*Df*sqrt(Dk)',
    why: 'Dk where sqrt(Dk) belongs inflates dielectric loss by a factor of about '
       + 'two, and blames the laminate for loss it does not cause.',
    active: true, fast: true
  },
  {
    id: 'calc-cavity-full-wave',
    file: 'js/models/calc-models.js',
    find: '    const f = (m, n) => (v / 2) * Math.sqrt(Math.pow(m / a, 2) + Math.pow(n / b, 2));',
    with: '    const f = (m, n) => v * Math.sqrt(Math.pow(m / a, 2) + Math.pow(n / b, 2));',
    suite: 'Calculator: plane cavity resonance',
    expect: 'air, 150 mm: f(1,0) = c/2a',
    why: 'A full wavelength across the plane instead of a half puts every mode an '
       + 'octave high, beyond the band where the board actually rings.',
    active: true, fast: true
  },
  {
    id: 'calc-mount-diameter-as-radius',
    file: 'js/models/calc-models.js',
    find: 'const lVia = K.viaLoopInductance(hMil * MIL, dMil * MIL / 2, sMil * MIL);',
    with: 'const lVia = K.viaLoopInductance(hMil * MIL, dMil * MIL, sMil * MIL);',
    suite: 'Calculator: mounting inductance',
    expect: 'the exact loop matches the thin-wire ln(2s/d)',
    why: 'Passing the drill diameter where the radius belongs makes every via look '
       + 'twice as fat, and the loop inductance optimistically small.',
    active: true, fast: true
  },
  {
    id: 'calc-microstrip-eta-over-pi',
    file: 'js/models/calc-models.js',
    find: '    return ETA0 / (2 * Math.PI) * Math.log(fu / u + Math.sqrt(1 + 4 / (u * u)));',
    with: '    return ETA0 / Math.PI * Math.log(fu / u + Math.sqrt(1 + 4 / (u * u)));',
    suite: 'Calculator: microstrip and stripline impedance',
    expect: 'Hammerstad-Jensen agrees with Wheeler',
    why: 'A factor of two in the air-line impedance doubles every microstrip Z0; '
       + 'only an independent formula can see it, since the model stays '
       + 'monotonic and smooth.',
    active: true, fast: true
  },
  {
    id: 'laminate-extrapolates',
    file: 'js/models/laminates.js',
    find: '      if (f < p[0][0] || f > p[p.length - 1][0]) continue;',
    with: '      if (p.length < 2 && (f < p[0][0] || f > p[p.length - 1][0])) continue;',
    suite: 'Calculator: laminate presets',
    expect: 'beyond the table the lookup returns the end point and flags it',
    why: 'A straight line past the last tabulated point states a Dk and Df no '
       + 'data sheet gives; the page would attribute an invented number to a vendor.',
    active: true, fast: true
  },
  {
    id: 'laminate-joins-methods',
    file: 'js/models/laminates.js',
    find: '    for (const s of m.series) {',
    with: '    for (const s of [{ method: m.series[0].method, pts: [].concat(...m.series.map((x) => x.pts)) }]) {',
    suite: 'Calculator: laminate presets',
    expect: 'between two test methods the lookup takes a tabulated point',
    why: 'MEGTRON 4 reads Dk 3.83 at 10 GHz by one method and 3.68 at 13 GHz by '
       + 'another; a line between them is a number neither method measured.',
    active: true, fast: true
  },
  {
    id: 'coupling-cap-not-derivative',
    file: 'js/models/coupling-model.js',
    find: '    const cap = q.kc * w * q.tauC / Math.sqrt(1 + (w * q.tauC) * (w * q.tauC));',
    with: '    const cap = q.kc * q.tauC / Math.sqrt(1 + (w * q.tauC) * (w * q.tauC));',
    suite: 'Coupling',
    expect: 'capacitive coupling rises 20 dB/decade below its corner',
    why: 'Without the factor of frequency, capacitive coupling stops being a derivative '
       + 'and edge rate stops mattering; the page would teach the opposite of the physics.',
    active: true, fast: true
  },
  {
    id: 'coupling-corner-ignores-victim-c',
    file: 'js/models/coupling-model.js',
    find: '      tauC: q.Rv * (q.Cm + q.Cv), kc: q.Cm / (q.Cm + q.Cv),',
    with: '      tauC: q.Rv * q.Cm, kc: q.Cm / (q.Cm + q.Cv),',
    suite: 'Coupling',
    expect: 'slow edge: capacitive pickup is R_v·Cm·dV/dt',
    why: 'The corner is set by all the capacitance at the node; leaving out the victim\u2019s '
       + 'own C_v moves it by 11× here and scales every slow-edge pickup by Cm/(Cm + Cv).',
    active: true, fast: true
  },
  {
    id: 'coupling-inductive-from-voltage',
    file: 'js/models/coupling-model.js',
    find: '      dIdt: q.load === \'r\' ? q.I / E.ramp : null,             // current slew, resistive load',
    with: '      dIdt: q.load === \'r\' ? q.V / E.ramp * 1e-3 : null,      // current slew, resistive load',
    suite: 'Coupling',
    expect: 'doubling the load current doubles inductive pickup',
    why: 'Driving the inductive path from the voltage slew is the exact confusion the page '
       + 'exists to remove: inductive pickup follows how much current moves, not the swing.',
    active: true, fast: true
  },
  {
    id: 'return-path-trace-coupling-sign',
    file: 'js/models/return-path-model.js',
    find: '        for (let j = 0; j < ny; j++) for (let i = 0; i < nx - 1; i++) Mx[xb(i, j)] += s.dir * tapeM(',
    with: '        for (let j = 0; j < ny; j++) for (let i = 0; i < nx - 1; i++) Mx[xb(i, j)] -= s.dir * tapeM(',
    suite: 'Return path',
    expect: 'share of the return within +-h is 1/2',
    why: 'A sign slip between the trace current and the plane bars it couples to: the plane '
       + 'then pushes its return away from a trace running along x instead of drawing it under.',
    active: true, fast: true
  },
  {
    id: 'return-path-tape-inductance',
    file: 'js/models/return-path-model.js',
    find: '    if (z > 0 && u !== 0 && v !== 0) f -= u * v * z * Math.atan(u * v / (z * R));',
    with: '    if (z > 0 && u !== 0 && v !== 0) f += u * v * z * Math.atan(u * v / (z * R));',
    suite: 'Return path',
    expect: 'loop inductance matches the image-theory rectangle',
    why: 'A sign slip in the closed-form partial inductance of two tapes in different '
       + 'planes: the trace-to-plane coupling is then wrong at every height, and nothing '
       + 'looks broken on screen. (A shift common to every partial inductance would cancel '
       + 'in a loop, so it would not be a defect of any loop quantity.)',
    active: true, fast: true
  },
  {
    id: 'return-path-step-loses-resistance',
    file: 'js/models/return-path-model.js',
    find: '      for (let k = 0; k < N; k++) br[k] -= rp.r[k];',
    with: '      for (let k = 0; k < N; k++) br[k] -= 0 * rp.r[k];',
    suite: 'Return path',
    expect: 'after 10 ms it is the DC spread',
    why: 'Dropping the resistive drop of the imposed return from the time step: the step '
       + 'then never relaxes from the inductive picture to the DC one.',
    active: true, fast: true
  },
  {
    id: 'cross-section-air-keeps-laminate',
    file: 'js/models/cross-section-model.js',
    find: "    const epsOf = (yc) => (air ? 1 : p.type === 'sl' ? p.er : yc < g.yb ? p.er : 1);",
    with: "    const epsOf = (yc) => (false ? 1 : p.type === 'sl' ? p.er : yc < g.yb ? p.er : 1);",
    suite: 'Cross-section',
    expect: 'effective permittivity is the laminate Dk exactly',
    why: 'The air solve, the reference capacitance that gives L, done with the laminate still '
       + 'in place: eeff becomes 1 for every structure and Z0 is off by sqrt(er).',
    active: true, fast: true
  },
  {
    id: 'cross-section-odd-mirror-floats',
    file: 'js/models/cross-section-model.js',
    find: "      else if (i === 0 && p.pair && p.mode === 'odd') fixed[k] = 1;            // the odd-mode mirror: 0 V",
    with: "      else if (i === 0 && p.pair && p.mode === 'odd' && false) fixed[k] = 1;   // the odd-mode mirror: 0 V",
    suite: 'Cross-section',
    expect: 'odd-mode Z0 is below even-mode Z0',
    why: 'Forgetting that the plane of symmetry is a 0 V wall in odd mode: odd and even become '
       + 'the same solve, and a differential pair has no coupling at all.',
    active: true, fast: true
  },
  {
    id: 'cross-section-trace-embedded',
    file: 'js/models/cross-section-model.js',
    find: "    const epsOf = (yc) => (air ? 1 : p.type === 'sl' ? p.er : yc < g.yb ? p.er : 1);",
    with: "    const epsOf = (yc) => (air ? 1 : p.type === 'sl' ? p.er : yc < g.yt ? p.er : 1);",
    suite: 'Cross-section',
    expect: 'agrees with Hammerstad-Jensen',
    why: 'Laminate drawn up to the top of the trace instead of its bottom, so the copper sits in '
       + 'a dielectric slot its own thickness deep: a plausible-looking microstrip a few percent low.',
    active: true, fast: true
  },
  {
    id: 'cross-section-pair-charge-doubled',
    file: 'js/models/cross-section-model.js',
    find: '    const C = (p.pair ? 2 : 4) * W * EPS0;                 // F/m',
    with: '    const C = (p.pair ? 4 : 4) * W * EPS0;                 // F/m',
    suite: 'Cross-section',
    expect: 'the odd mode is the single line',
    why: 'Counting the mirror image of a pair trace as if it were the other half of the same '
       + 'trace: every pair impedance is low by sqrt(2), and nothing in the picture changes.',
    active: true, fast: true
  },
  {
    id: 'ir-plane-feed-half-cell',
    file: 'js/models/ir-plane-model.js',
    find: '    for (let j = 0; j < ny; j++) if (live[j * nx]) diagG[node[j * nx]] += 2 * gs * feed[j];',
    with: '    for (let j = 0; j < ny; j++) if (live[j * nx]) diagG[node[j * nx]] += gs * feed[j];',
    suite: 'IR plane',
    expect: 'strip: resistance is R_s L / W',
    why: 'The feed edge is half a cell from the first cell centre, so its conductance is 2 g per '
       + 'square. Taking it as a whole cell adds half a square of copper to every drop.',
    active: true, fast: true
  },
  {
    id: 'ir-plane-holes-only-block-y',
    file: 'js/models/ir-plane-model.js',
    find: '      fx[i + j * (nx - 1)] = 1 - blocked(y0, y1, chordsY(x, y0, y1)) / h;',
    with: '      fx[i + j * (nx - 1)] = 1;',
    suite: 'IR plane',
    expect: 'one hole: the added resistance is the dipole value',
    why: 'Antipads cut from the faces in one direction only: current flowing along x passes '
       + 'straight through the holes, and the plane looks far healthier than it is.',
    active: true, fast: false
  },
  {
    id: 'ir-plane-web-off-by-one',
    file: 'js/models/ir-plane-model.js',
    find: '            const ii = Math.round(x / h) - 1;',
    with: '            const ii = Math.round(x / h);',
    suite: 'IR plane',
    expect: 'grid: 0.2 mm cells give the worst neck density of 0.05 mm cells within 1%',
    why: 'Reading the neck current one cell beside the line through the hole centres: a '
       + 'plausible number, from a cut where the neck is not. The shift is a different '
       + 'distance on each grid, so the two grids stop agreeing.',
    active: true, fast: true
  },
  {
    id: 'termination-outgoing-wave-sign',
    file: 'js/models/termination-model.js',
    find: '        l.A[l.p] = vv[g(l.a)] - l.incA;',
    with: '        l.A[l.p] = vv[g(l.a)] + l.incA;',
    suite: 'Termination',
    expect: 'agrees with K.line1D at both ends, Rs 10 Ω, open',
    why: 'The wave leaving a line end is the end voltage less the wave arriving there. Adding '
       + 'them sends the echo back out a second time, so a mismatched line rings at the wrong '
       + 'amplitude; a matched one still looks right, which is why the check is against the '
       + 'superposition model and not only the matched load.',
    active: true, fast: true
  },
  {
    id: 'termination-capacitor-companion',
    file: 'js/models/termination-model.js',
    find: '    const Cs = net.C.map((c) => ({ ...c, g: 2 * c.C / dt }));',
    with: '    const Cs = net.C.map((c) => ({ ...c, g: c.C / dt }));',
    suite: 'Termination',
    expect: 'LC: 1 nH and 1 pF ring at 2π√(LC) = 198.7 ps',
    why: 'Backward Euler\'s conductance under a trapezoidal history update: the capacitor then '
       + 'stores half the charge it should, so every receiver load, AC terminator and tank is off '
       + 'by a factor the waveforms do not show at a glance.',
    active: true, fast: true
  },
  {
    id: 'termination-thevenin-pair-swapped',
    file: 'js/models/termination-model.js',
    find: "      net.R.push({ a: P, b: -1, R: cfg.Rt / b, v: VDD, tag: 'term' });",
    with: "      net.R.push({ a: P, b: -1, R: cfg.Rt / (1 - b), v: VDD, tag: 'term' });",
    suite: 'Termination',
    expect: 'Thevenin: high level by Millman',
    why: 'The pair still matches the line (R1 and R2 in parallel are unchanged at mid-rail), '
       + 'but the bias moves the wrong way: a perfectly terminated net at the wrong level, the '
       + 'trap the page warns about.',
    active: true, fast: true
  },
  {
    id: 'diffpair-common-mode-not-halved',
    file: 'js/models/diffpair-model.js',
    find: '    for (let i = 0; i < ts.length; i++) { D[i] = P[i] - N[i]; Cm[i] = (P[i] + N[i]) / 2; }',
    with: '    for (let i = 0; i < ts.length; i++) { D[i] = P[i] - N[i]; Cm[i] = P[i] + N[i]; }',
    suite: 'Differential pair',
    expect: 'imbalance: the common mode settles at a·(one leg\'s step)/4',
    why: 'The common mode is the average of the legs, not their sum. Doubling it doubles every '
       + 'common-mode readout and spike while the shape, and the balanced case, look perfect.',
    active: true, fast: true
  },
  {
    id: 'diffpair-conversion-is-the-sum',
    file: 'js/models/diffpair-model.js',
    find: '    const dd = [(p[0] + n[0]) / 2, (p[1] + n[1]) / 2], cd = [(p[0] - n[0]) / 2, (p[1] - n[1]) / 2];',
    with: '    const dd = [(p[0] + n[0]) / 2, (p[1] + n[1]) / 2], cd = [(p[0] + n[0]) / 2, (p[1] + n[1]) / 2];',
    suite: 'Differential pair',
    expect: 'balanced: SCD21 is zero at every frequency',
    why: 'SCD21 built from the sum of the legs instead of their difference is SDD21 again: a '
       + 'perfectly balanced pair would then report full conversion.',
    active: true, fast: true
  },
  {
    id: 'diffpair-skew-on-both-legs',
    file: 'js/models/diffpair-model.js',
    find: '      N: { g: 1 - a / 2, d: -skew / 2, tau: tau * (1 + m), sign: -1 }',
    with: '      N: { g: 1 - a / 2, d: skew / 2, tau: tau * (1 + m), sign: -1 }',
    suite: 'Differential pair',
    expect: 'skew: SDD21\'s first null is at 1/(2·skew)',
    why: 'Delaying both legs by the same amount is a longer pair, not a skewed one: the common '
       + 'mode vanishes and the panel would say no length mismatch matters.',
    active: true, fast: true
  },
  {
    id: 'pcie-precursor-tap-late',
    file: 'js/models/pcie-eq-model.js',
    find: '      q[i] = taps[0] * at(j + SPS) + taps[1] * at(j) + taps[2] * at(j - SPS);',
    with: '      q[i] = taps[0] * at(j - SPS) + taps[1] * at(j) + taps[2] * at(j - SPS);',
    suite: 'PCIe equalisation',
    expect: 'presets: the launched waveform has each preset\'s preshoot and de-emphasis to 0.1 dB',
    why: 'A pre-cursor tap applied to the bit already sent is a second post-cursor tap: every '
       + 'preshoot preset would act as extra de-emphasis and the sweep would never prefer one.',
    active: true, fast: true
  },
  {
    id: 'pcie-dfe-unlimited',
    file: 'js/models/pcie-eq-model.js',
    find: '      return Math.max(-lim, Math.min(lim, v));',
    with: '      return v;',
    suite: 'PCIe equalisation',
    expect: 'peak distortion: a DFE tap clipped at 20 mV removes 20 mV of it and no more',
    why: 'Without the tap limits the reference DFE cancels any post-cursor, so a 36 dB Gen 5 '
       + 'channel would look comfortable and the limits in C-138 would mean nothing.',
    active: true, fast: true
  },
  {
    id: 'pcie-dfe-reaches-precursor',
    file: 'js/models/pcie-eq-model.js',
    find: '        if (m >= 1 && m <= d.length) v -= d[m - 1];',
    with: '        if (Math.abs(m) >= 1 && Math.abs(m) <= d.length) v -= Math.sign(v) * Math.min(Math.abs(v), Math.abs(d[Math.abs(m) - 1]));',
    suite: 'PCIe equalisation',
    expect: 'DFE: the pre-cursor survives three unlimited taps, the post-cursor does not',
    why: 'A DFE feeds back bits already decided; one that cancelled pre-cursor would know the '
       + 'future, and the page\'s reason for transmitter preshoot would disappear.',
    active: true, fast: true
  },
  {
    id: 'flit-interleave-two-way',
    file: 'js/models/flit-fec-model.js',
    find: '  const group = (i) => i % WAYS;',
    with: '  const group = (i) => i % 2;',
    suite: 'Flit FEC',
    expect: 'interleave: every burst of 1, 2 or 3 bytes is corrected, at all 256 starts',
    why: 'A two-way interleave puts two bytes of any 3-byte burst in one code: the page\'s '
       + '"any burst up to 3 bytes is fixed in place" would be false and the panel would hide it.',
    active: true, fast: true
  },
  {
    id: 'flit-two-errors-allowed',
    file: 'js/models/flit-fec-model.js',
    find: '    for (const i of bad) if (++seen[group(i)] > 1) return false;',
    with: '    for (const i of bad) if (++seen[group(i)] > 2) return false;',
    suite: 'Flit FEC',
    expect: 'interleave: no burst of 4 to 8 bytes is corrected, at any start',
    why: 'A single-symbol code that "corrects" two bad bytes would make the light FEC look '
       + 'twice as strong as it is and the replay curve fall two decades too low.',
    active: true, fast: true
  },
  {
    id: 'ssc-type-one-loop',
    file: 'js/viz-kit.js',
    find: '    const nr = wn * wn, ni = 2 * zeta * wn * w;',
    with: '    const nr = wn * wn, ni = 0;',
    suite: 'SSC tracking',
    expect: 'ramp: mid-ramp lag is (dω/dt)/ωn² at fn = 1 MHz',
    why: 'Dropping the zero makes the loop type 1: it then lags a frequency offset in proportion '
       + 'to the offset, so SSC would leave hundreds of picoseconds behind and the panel would '
       + 'blame the spread for what is a wrong loop.',
    active: true, fast: true
  },
  {
    id: 'ufs-wake-is-free',
    file: 'js/models/ufs-burst-model.js',
    find: ' + (sleeps ? P.wake * cfg.wake : 0);',
    with: ' + 0;',
    suite: 'UFS burst',
    expect: 'break-even: the curves cross at θ + P_wake t_wake / (P_stall − P_h8), wake 500 µs, θ 0 µs',
    why: 'A wake that costs no energy makes HIBERN8 win at any idle: the break-even vanishes and '
       + 'the panel would teach that sleeping early is always right.',
    active: true, fast: true
  },
  {
    id: 'cphy-symbol-may-stay',
    file: 'js/models/cphy-model.js',
    find: "  const next = (s, d) => { const o = [0, 1, 2, 3, 4, 5].filter((t) => t !== s); return o[d]; };",
    with: "  const next = (s, d) => { const o = [0, 1, 2, 3, 4, 5]; return o[d]; };",
    suite: 'C-PHY trio',
    expect: 'mapper: no symbol leaves the trio where it was (65,536 words × 6 starts)',
    why: 'A symbol that can leave the trio in the state it found it produces no edge, and the '
       + 'embedded clock, the reason C-PHY needs no clock lane, is gone.',
    active: true, fast: true
  },
  {
    id: 'dl-uhbr20-8b10b',
    file: 'js/models/display-link-model.js',
    find: "        { id: 'UHBR20', gbps: 20, code: [128, 132], budget: 22.5 }",
    with: "        { id: 'UHBR20', gbps: 20, code: [8, 10], budget: 22.5 }",
    suite: 'Display link',
    expect: 'coding: the three UHBR rates (and only they) use 128b/132b',
    why: 'UHBR coded as 8b/10b loses a sixth of the payload the rate exists to deliver, and every '
       + 'video mode the page derives from it.',
    active: true, fast: true
  },
  {
    id: 'dl-retimer-no-split',
    file: 'js/models/display-link-model.js',
    find: "    if (cfg.retimer === 'source') return [src.concat([rt]), [rt].concat(mid, snk)];",
    with: "    if (cfg.retimer === 'source') return [src.concat([rt], mid, snk)];",
    suite: 'Display link',
    expect: 'monotonic: adding a retimer never trains a lower rate',
    why: 'A retimer that does not split the path is a package of extra loss: the one fix the page '
       + 'recommends would make links train lower.',
    active: true, fast: true
  },
  {
    id: 'dl-ladder-from-bottom',
    file: 'js/models/display-link-model.js',
    find: "    const hit = ladder.find((x) => x.ok) || null;",
    with: "    const hit = ladder.slice().reverse().find((x) => x.ok) || null;",
    suite: 'Display link',
    expect: 'ladder: the trained rate fits, and every higher rate up to the cap fails (162 paths)',
    why: 'Training starts at the top and keeps the first rate that works; settling on the lowest '
       + 'that works would leave every link at RBR.',
    active: true, fast: true
  },
  {
    id: 'dl-cable-loss-linear',
    file: 'js/models/display-link-model.js',
    find: "    const rs = NS.calc.skin(f, 1e4, 0).rs;                                // Ω per square, thick copper",
    with: "    const rs = NS.calc.skin(1e9, 1e4, 0).rs * f / 1e9;",
    suite: 'Display link',
    expect: 'cable: conductor loss goes as sqrt(f) (x4 in f -> x2 in loss)',
    why: 'Skin-effect loss rises as the square root of frequency; a linear law overstates the cable '
       + 'at UHBR20 and understates it at HBR, and moves every rate the ladder settles on.',
    active: true, fast: true
  },
  {
    id: 'dl-frl-keeps-clock-lane',
    file: 'js/models/display-link-model.js',
    find: "        { id: 'FRL 12G ×4', gbps: 12, lanes: 4, code: [16, 18], budget: 20 }",
    with: "        { id: 'FRL 12G ×4', gbps: 12, lanes: 3, clock: true, code: [16, 18], budget: 20 }",
    suite: 'Display link',
    expect: 'HDMI: every FRL mode is 16b/18b with no clock lane',
    why: 'FRL\'s fourth data lane is the pair TMDS used for its clock; keeping the clock loses a '
       + 'quarter of the 48 Gb/s the page is about.',
    active: true, fast: true
  },
  {
    id: 'ssc-fast-zero-depth-nan',
    file: 'js/models/ssc-model.js',
    find: "      const into = ramp > 0 ? Math.min(1, h / ramp) : 1;",
    with: "      const into = Math.min(1, h / ramp);",
    suite: 'SSC tracking',
    expect: 'no spread (fast): no phase, no slew, every number finite',
    why: 'With no spread the steep profile has a zero-length ramp; 0/0 fills the profile with NaN '
       + 'and the panel prints -Infinity UI.',
    active: true, fast: true
  },
  {
    id: 'ufs-breakeven-ignores-threshold',
    file: 'js/models/ufs-burst-model.js',
    find: "  const breakEven = (wake, theta) => (isFinite(theta) ? theta : 0) + (P.wake * wake) / (P.stall - P.h8);",
    with: "  const breakEven = (wake, theta) => (P.wake * wake) / (P.stall - P.h8);",
    suite: 'UFS burst',
    expect: 'break-even: the marker sits on the crossing',
    why: 'Both policies spend the threshold in STALL, so the curves cross a threshold later than the '
       + 'sleep-at-once break-even; the marker would sit decades left of the crossing.',
    active: true, fast: true
  },
  {
    id: 'cphy-eye-fixed-fold',
    file: 'js/models/cphy-model.js',
    find: "    for (let off = -SPS / 2; off < SPS / 2; off++) {",
    with: "    for (let off = 0; off < 1; off++) {",
    suite: 'C-PHY trio',
    expect: 'fold: no other fold point opens the eye wider',
    why: 'Folding at the symbol boundary cuts the open window in two and reports a narrower eye than '
       + 'the waves have.',
    active: true, fast: true
  },
  {
    id: 'cphy-skew-moves-wire-a',
    file: 'js/models/cphy-model.js',
    find: "      const delay = j === 2 ? cfg.skew : 0;",
    with: "      const delay = j === 0 ? cfg.skew : 0;",
    suite: 'C-PHY trio',
    expect: 'skew: wires A and B do not move when wire C is late',
    why: 'The page and the control say wire C is late; skewing another wire changes which receivers '
       + 'lose width.',
    active: true, fast: true
  },
  {
    id: 'diffpair-wrap-open',
    file: 'js/models/diffpair-model.js',
    find: "      for (let p = -back; p <= 1; p++) {",
    with: "      for (let p = -back; p <= 0; p++) {",
    suite: 'Differential pair',
    expect: 'periodic: leg N closes on itself across the wrap',
    why: 'The early leg misses the next period\'s first edges, so the folded eye gains a stray trace.',
    active: true, fast: true
  },
  {
    id: 'termination-tap-fixed-threshold',
    file: 'js/viz/termination.js',
    find: "    if (r.tap && r.tap.band > 2 * r.far.band + 2 * r.dt) return 'tap sits in the band';",
    with: "    if (r.tap && r.tap.band > 2 * r.build.trSupport + 2 * r.dt) return 'tap sits in the band';",
    suite: 'Termination',
    expect: 'prose guard: the tap preset reads',
    why: 'Against a fixed multiple of the edge, a 300 ps edge hides a tap stranded for a nanosecond.',
    active: true, fast: true
  },
  {
    id: 'via-incoming-wave',
    file: 'js/models/via-model.js',
    find: '  function h0(x) { const b = V.bessel(x); return [b.j0, -b.y0]; }',
    with: '  function h0(x) { const b = V.bessel(x); return [b.j0, b.y0]; }',
    suite: 'Via transition',
    expect: 'its inductance is the small-argument radial-wave value',
    why: 'H0(1) instead of H0(2) is an incoming wave under e^(j omega t): the plane pair turns capacitive '
       + 'and the via reads the wrong way round on a TDR.',
    active: true, fast: true
  },
  {
    id: 'via-ground-via-ignored',
    file: 'js/models/via-model.js',
    find: '      z = csub(z, cdiv(cmul(zs, zs), zg));',
    with: '      void zs; void zg;',
    suite: 'Via transition',
    expect: 'one ground via tends to the two-wire loop inductance',
    why: 'A ground via that never shorts the plane pair leaves the panel’s main control doing nothing.',
    active: true, fast: true
  },
  {
    id: 'via-ground-vias-uncoupled',
    file: 'js/models/via-model.js',
    find: '      const gm = h0(k * Math.max(sep, MIN_SEP * 1e-3));      // never closer than V.posts allows',
    with: '      const gm = [0, 0];',
    suite: 'Via transition',
    expect: 'two ground vias either side give the half-and-half return inductance',
    why: 'Two ground vias share one plane pair; dropping their mutual term counts each as if it were alone '
       + 'and makes a pair look far better than it is.',
    active: true, fast: true
  },
  {
    id: 'via-capacitance-in-vacuum',
    file: 'js/models/via-model.js',
    find: '    const e = EPS0 * DK * MIL;            // conductances are in mil',
    with: '    const e = EPS0 * MIL;            // conductances are in mil',
    suite: 'Via transition',
    expect: 'through thick copper the barrel is a coax',
    why: 'Forgetting the laminate’s permittivity cuts every pad and antipad capacitance by four.',
    active: true, fast: true
  },
  {
    id: 'via-through-loses-its-stub',
    file: 'js/models/via-model.js',
    find: '    return { z0: 0, z1: S.board, pads: [1, 5, 11] };',
    with: '    return { z0: 0, z1: S.bot(5), pads: [1, 5] };',
    suite: 'Via transition',
    expect: 'prose guard: the through via resonates near 22 GHz',
    why: 'A through via drawn without its stub teaches that through and buried vias are the same.',
    active: true, fast: true
  },
  {
    id: 'via-return-on-one-plane',
    file: 'js/models/via-model.js',
    find: '    const w2 = [1, 0, -0.5, -0.5, 0, 0];',
    with: '    const w2 = [1, 0, -1, 0, 0, 0];',
    suite: 'Via transition',
    expect: 'the series loop at 100 MHz is 1.5 pair impedances',
    why: 'A stripline returns on both its planes; putting the L5 trace’s return on L4 alone drops a quarter '
       + 'of the pair below it from the loop and moves the stub’s return.',
    active: true, fast: true
  },
  {
    id: 'via-capacitance-stamped-twice',
    file: 'js/models/via-model.js',
    find: '          if (c > 0) stamp(0, node(L), 0, w * c);',
    with: '          if (c > 0) stamp(0, node(L), 0, w * 2 * c);',
    suite: 'Via transition',
    expect: 'Z21 at 1 MHz is 1/(j omega sum C)',
    why: 'Counting each barrel-to-plane capacitance twice in the network, after the field solve got it right, '
       + 'makes every via read twice as capacitive.',
    active: true, fast: true
  },
  {
    id: 'via-time-offset',
    file: 'js/models/via-model.js',
    find: '    const viaAt = 2 * (LAUNCH_PS + TRACE_PS);',
    with: '    const viaAt = 2 * (LAUNCH_PS + TRACE_PS) - 20;',
    suite: 'Via transition',
    expect: "its reflection sits within the via's own round trip",
    why: 'A via marker 20 ps off its reflection teaches the reader to read a TDR in the wrong place.',
    active: true, fast: true
  },
  {
    id: 'via-ground-via-unclamped',
    file: 'js/models/via-model.js',
    find: "      let d = Math.min(D_MAX, Math.max(minD, p['d' + i]));",
    with: "      let d = p['d' + i];",
    suite: 'Via transition',
    expect: 'placed just clear of it',
    why: 'A ground via inside the antipad would short the planes through the clearance the antipad exists to keep.',
    active: true, fast: true
  },
  {
    id: 'via-lost-as-amplitude',
    file: 'js/models/via-model.js',
    find: '    return Math.max(0, 1 - s.s21 * s.s21 - s.s11 * s.s11);',
    with: '    return Math.max(0, 1 - s.s21 - s.s11);',
    suite: 'Via transition',
    expect: 'it loses R / Z0 into the planes',
    why: 'Subtracting amplitudes where powers belong halves the loss at low frequency and misstates it '
       + 'everywhere, so the readout meant to correct a misleading TDR would mislead in turn.',
    active: true, fast: true
  }
];

/* A deliberately UNDETECTABLE mutation, used only by --selftest.
   The harness has to be able to report "survived", or its verdict of "detected"
   carries no information — the same trap as an assertion that cannot fail. This
   renames an internal variable, which changes no behaviour, so a correct harness
   must report it as surviving. */
const SELFTEST = {
  id: 'selftest-noop',
  file: 'js/viz-kit.js',
  find: '  K.berFloor = function (n) {',
  with: '  K.berFloor = function (n) { /* behaviour-preserving edit */',
  suite: 'Evidence',
  expect: 'floor',
  why: 'harness self-test — must survive',
  active: true
};

/* ---------- harness ---------- */
const args = process.argv.slice(2);
const FAST = args.includes('--fast');
const LIST = args.includes('--list');
const SELF = args.includes('--selftest');
const FILTER = args.filter((a) => !a.startsWith('-'))[0];

function selected() {
  if (SELF) return [SELFTEST];
  return MUTATIONS.filter((m) => {
    if (FILTER && !m.id.includes(FILTER)) return false;
    if (FAST && !m.fast) return false;
    return true;
  });
}

/* Most mutations are checked by the model gate. A defect in what the PAGE says —
   a scenario note left quoting a result the model no longer produces — is not a
   numerical assertion and must not be dressed up as one, so a mutation may name a
   different runner. It reports failures in the same `x <assertion>` form, which is
   what `expect` is matched against. */
function gate(src, suiteFilter, runner) {
  const argv = [runner || 'check-models.js'];
  if (suiteFilter && !runner) argv.push(suiteFilter);
  try {
    const out = execFileSync('node', argv, {
      cwd: ROOT, timeout: TIMEOUT_MS, encoding: 'utf8',
      env: Object.assign({}, process.env, { SIPI_SRC: src }),
      stdio: ['ignore', 'pipe', 'pipe']
    });
    return { passed: true, out: out };
  } catch (e) {
    if (e.killed || e.signal) return { passed: false, out: '', timedOut: true };
    return { passed: false, out: (e.stdout || '') + (e.stderr || '') };
  }
}

function copyTree(dest) {
  /* Anything a suite READS through SIPI_SRC has to come along, or the suite
     fails before a mutation is planted and the harness correctly reports a
     baseline failure rather than detection. tests/fixtures carries the .s2p
     counterexamples; index.html carries the featured comparison that the
     page-against-model cross-check parses. */
  for (const rel of ['js', 'check-models.js', 'topics.json', 'tests', 'index.html',
                     /* the ADC scenario regressions read the page they guard */
                     'topics/labs/adc-interference.html',
                     /* every laminate preset must be backed by a verified ledger row */
                     'docs/claims.json']) {
    const from = path.join(ROOT, rel), to = path.join(dest, rel);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.cpSync(from, to, { recursive: true });
  }
}

function main() {
  const list = selected();
  if (LIST) {
    console.log('\n  mutation manifest\n');
    for (const m of list) {
      console.log(`  ${m.active ? '[active]' : '[pending]'} ${m.id}`);
      console.log(`      ${m.why.replace(/\s+/g, ' ')}`);
      if (!m.active) console.log(`      owed by ${m.owner} — ${m.note.replace(/\s+/g, ' ')}`);
      console.log('');
    }
    return 0;
  }

  const active = list.filter((m) => m.active);
  const skipped = list.filter((m) => !m.active);

  console.log(`\n  ${active.length} active mutation(s), ${skipped.length} pending\n`);

  const results = [];
  for (const m of active) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sipi-mut-'));
    try {
      copyTree(tmp);

      // 1. BASELINE — the target suite must pass before anything is changed.
      const base = gate(tmp, m.suite, m.runner);
      if (!base.passed) {
        results.push({ m, state: 'baseline-failure',
                       detail: 'the suite fails before the mutation' });
        continue;
      }

      // 2. APPLIED — exactly once, and verifiably.
      const target = path.join(tmp, m.file);
      const before = fs.readFileSync(target, 'utf8');
      const hits = before.split(m.find).length - 1;
      if (hits !== 1) {
        results.push({ m, state: 'invalid-mutation',
                       detail: `the anchor text occurs ${hits} time(s), expected 1` });
        continue;
      }
      const after = before.replace(m.find, m.with);
      if (after === before) {
        results.push({ m, state: 'invalid-mutation', detail: 'replacement was a no-op' });
        continue;
      }
      fs.writeFileSync(target, after);

      // 3 + 4. RUNNABLE, and the NAMED assertion must be the one that fails.
      const run = gate(tmp, m.suite, m.runner);
      if (run.timedOut) {
        results.push({ m, state: 'harness-error', detail: 'the mutated run timed out' });
        continue;
      }
      if (run.passed) {
        results.push({ m, state: 'survived',
                       detail: 'the gate did not notice' });
        continue;
      }
      const fails = run.out.split('\n').filter((l) => l.trim().startsWith('x '));
      if (!fails.length) {
        results.push({ m, state: 'harness-error',
                       detail: 'the run failed without reporting an assertion — '
                             + 'probably a parse or load error, which proves nothing' });
        continue;
      }
      const named = fails.filter((l) => l.includes(m.expect));
      if (!named.length) {
        results.push({ m, state: 'wrong-assertion',
                       detail: `expected "${m.expect}" to fail; instead: `
                             + fails[0].trim().slice(0, 110) });
        continue;
      }
      results.push({ m, state: 'detected',
                     detail: `${named.length} named assertion(s) of ${fails.length} failure(s)` });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }

  console.log('');
  let bad = 0;
  const want = SELF ? 'survived' : 'detected';
  for (const r of results) {
    const tag = r.state === want ? 'ok  ' : 'FAIL';
    if (r.state !== want) bad++;
    console.log(`  ${tag} ${r.m.id.padEnd(26)} ${r.state.padEnd(17)} ${r.detail}`);
  }
  if (SELF) {
    console.log('');
    console.log(bad ? '  the harness did NOT report a behaviour-preserving edit as surviving,'
                    + '\n  so its "detected" verdicts cannot be trusted either.'
                    : '  ok the harness reports a behaviour-preserving edit as surviving,'
                    + '\n     so it is measuring detection and not just returning yes');
    return bad ? 1 : 0;
  }
  for (const m of skipped) {
    console.log(`  ..   ${m.id.padEnd(26)} pending           owed by ${m.owner}`);
  }

  console.log('');
  if (bad) {
    console.log(`  ${bad} mutation(s) were not detected by their named assertion.\n`);
    console.log('  A surviving mutation means the gate cannot see that defect. A');
    console.log('  wrong-assertion or harness-error result means the run went red for');
    console.log('  the wrong reason, which is not evidence either.');
    return 1;
  }
  console.log(`  ok every active mutation was caught by the assertion that claims it`);
  if (skipped.length) {
    console.log(`     ${skipped.length} pending — each names the item that owes its test`);
  }
  return 0;
}

process.exit(main());
