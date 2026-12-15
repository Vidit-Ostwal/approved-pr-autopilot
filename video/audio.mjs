// Synthesised score + sound design for the PR Shepherd launch film. Pure Node, no samples.
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const T = require('./timeline.js');

const SR = 48000;
const N = Math.ceil((T.dur + 3) * SR);
const mk = () => new Float32Array(N);
const bus = { duck: [mk(), mk()], music: [mk(), mk()], sfx: [mk(), mk()], rev: [mk(), mk()] };

// ---------- utils
let seed = 1337;
const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
const noise = (n) => { const a = new Float32Array(n); for (let i = 0; i < n; i++) a[i] = rand() * 2 - 1; return a; };
const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);
const len = (d) => Math.floor(d * SR);
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

function biquad(x, type, fc, q = 0.707) {
  const w0 = 2 * Math.PI * clamp(fc, 20, SR * 0.45) / SR, c = Math.cos(w0), a = Math.sin(w0) / (2 * q);
  let b0, b1, b2, a0 = 1 + a, a1 = -2 * c, a2 = 1 - a;
  if (type === 'lp') { b0 = (1 - c) / 2; b1 = 1 - c; b2 = (1 - c) / 2; }
  else if (type === 'hp') { b0 = (1 + c) / 2; b1 = -(1 + c); b2 = (1 + c) / 2; }
  else { b0 = a; b1 = 0; b2 = -a; } // bp
  b0 /= a0; b1 /= a0; b2 /= a0; a1 /= a0; a2 /= a0;
  const y = new Float32Array(x.length); let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) { const v = b0 * x[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2; x2 = x1; x1 = x[i]; y2 = y1; y1 = v; y[i] = v; }
  return y;
}
// swept state-variable band/low/high pass
function svf(x, f0, f1, q, mode = 'bp') {
  const y = new Float32Array(x.length); let low = 0, band = 0;
  for (let i = 0; i < x.length; i++) {
    const k = i / x.length, fc = f0 * Math.pow(f1 / f0, k), f = 2 * Math.sin(Math.PI * Math.min(fc, 9000) / SR);
    low += f * band; const high = x[i] - low - q * band; band += f * high;
    y[i] = mode === 'bp' ? band : mode === 'lp' ? low : high;
  }
  return y;
}
const env = (i, n, a, d) => { const t = i / SR; return Math.min(1, t / Math.max(a, 1e-4)) * Math.exp(-t / d); };

/** Place a mono buffer on a bus at absolute time. */
function place(arr, t, gain = 1, pan = 0, target = 'sfx', send = 0) {
  const s0 = Math.floor(t * SR); const gl = gain * Math.cos((pan + 1) * Math.PI / 4), gr = gain * Math.sin((pan + 1) * Math.PI / 4);
  const [L, R] = bus[target]; const [RL, RR] = bus.rev;
  for (let i = 0; i < arr.length; i++) {
    const j = s0 + i; if (j < 0 || j >= N) continue;
    const v = arr[i]; L[j] += v * gl; R[j] += v * gr;
    if (send) { RL[j] += v * gl * send; RR[j] += v * gr * send; }
  }
}

// ---------- instruments (return mono Float32Array)
function kick(vel = 1) {
  const n = len(0.55), o = new Float32Array(n); let ph = 0;
  for (let i = 0; i < n; i++) { const t = i / SR; const f = 48 + 150 * Math.exp(-t * 28); ph += 2 * Math.PI * f / SR; o[i] = (Math.sin(ph) * Math.exp(-t * 7.5) + (i < 90 ? (rand() - .5) * .8 : 0)) * vel; }
  return o;
}
function sub(freq, dur, vel = 1) { const n = len(dur), o = new Float32Array(n); for (let i = 0; i < n; i++) { const t = i / SR; o[i] = Math.sin(2 * Math.PI * freq * t) * vel * Math.min(1, t / 0.02) * Math.min(1, (dur - t) / 0.08); } return o; }
function hat(open = false, vel = 1) { const n = len(open ? 0.25 : 0.06), x = biquad(noise(n), 'hp', 7500); for (let i = 0; i < n; i++) x[i] *= Math.exp(-(i / SR) / (open ? 0.07 : 0.015)) * vel; return x; }
function clap(vel = 1) {
  const n = len(0.3), x = biquad(noise(n), 'bp', 1600, 1.2), o = new Float32Array(n);
  for (let i = 0; i < n; i++) { const t = i / SR; const b = [0, 0.011, 0.023].reduce((s, d) => s + (t >= d ? Math.exp(-(t - d) / 0.006) : 0), 0); o[i] = x[i] * (b + 0.7 * Math.exp(-t / 0.09)) * vel; }
  return o;
}
function snare(vel = 1) { const n = len(0.22), x = biquad(noise(n), 'bp', 2200, 0.9), o = new Float32Array(n); for (let i = 0; i < n; i++) { const t = i / SR; o[i] = (x[i] * Math.exp(-t / 0.07) + Math.sin(2 * Math.PI * 190 * t) * Math.exp(-t / 0.05) * .5) * vel; } return o; }
function sawAdd(freq, t, nh = 10) { let s = 0; const h = Math.min(nh, Math.floor(SR * 0.45 / freq)); for (let k = 1; k <= h; k++) s += Math.sin(2 * Math.PI * freq * k * t) / k; return s * 0.6; }
function bassPluck(freq, dur, vel = 1) {
  const n = len(dur), o = new Float32Array(n);
  for (let i = 0; i < n; i++) { const t = i / SR; const cut = 1; o[i] = (sawAdd(freq, t, 7) * 0.7 + Math.sin(2 * Math.PI * freq * t) * 0.8) * Math.exp(-t / (dur * 0.7)) * Math.min(1, t / 0.004) * Math.min(1, (dur - t) / 0.03) * vel * cut; }
  return biquad(o, 'lp', 700, 0.9);
}
function pad(freqs, dur, vel = 1, bright = 1500) {
  const n = len(dur), o = new Float32Array(n);
  for (const f of freqs) for (const det of [-0.0035, 0.0035]) { const ff = f * (1 + det); for (let i = 0; i < n; i++) { const t = i / SR; o[i] += sawAdd(ff, t, 6) * 0.11; } }
  for (let i = 0; i < n; i++) { const t = i / SR; o[i] *= vel * Math.min(1, t / 0.9) * Math.min(1, (dur - t) / 0.9); }
  return biquad(o, 'lp', bright, 0.6);
}
function fmPluck(freq, dur = 0.35, vel = 1, ratio = 2, idx = 2.2) {
  const n = len(dur), o = new Float32Array(n);
  for (let i = 0; i < n; i++) { const t = i / SR; const m = Math.sin(2 * Math.PI * freq * ratio * t) * idx * Math.exp(-t / 0.08); o[i] = Math.sin(2 * Math.PI * freq * t + m) * Math.exp(-t / (dur * 0.35)) * Math.min(1, t / 0.002) * vel; }
  return o;
}
function chime(freq, dur = 1.6, vel = 1) {
  const n = len(dur), o = new Float32Array(n);
  for (let i = 0; i < n; i++) { const t = i / SR; const m = Math.sin(2 * Math.PI * freq * 3.5 * t) * 1.2 * Math.exp(-t / 0.25); o[i] = (Math.sin(2 * Math.PI * freq * t + m) + 0.35 * Math.sin(2 * Math.PI * freq * 2.01 * t)) * Math.exp(-t / (dur * 0.3)) * Math.min(1, t / 0.002) * vel; }
  return o;
}
function click(vel = 1, f = 1900) { const n = len(0.05), o = new Float32Array(n), x = biquad(noise(n), 'hp', 3500); for (let i = 0; i < n; i++) { const t = i / SR; o[i] = (x[i] * Math.exp(-t / 0.004) * 0.9 + Math.sin(2 * Math.PI * f * t) * Math.exp(-t / 0.012) * 0.6) * vel; } return o; }
function tick(vel = 1, f = 1200) { const n = len(0.09), o = new Float32Array(n); for (let i = 0; i < n; i++) { const t = i / SR; o[i] = (Math.sin(2 * Math.PI * f * t) * Math.exp(-t / 0.018)) * vel * Math.min(1, t / 0.001); } return o; }
function thunk(freq = 90, vel = 1) { const n = len(0.35), o = new Float32Array(n); let ph = 0; for (let i = 0; i < n; i++) { const t = i / SR; ph += 2 * Math.PI * (freq + 80 * Math.exp(-t * 30)) / SR; o[i] = Math.sin(ph) * Math.exp(-t / 0.09) * vel; } return o; }
function whoosh(dur = 0.7, up = true, vel = 1) { const n = len(dur), x = svf(noise(n), up ? 300 : 5000, up ? 5000 : 300, 0.35, 'bp'); for (let i = 0; i < n; i++) { const k = i / n; x[i] *= Math.sin(Math.PI * Math.pow(k, up ? 1.6 : 0.6)) * vel * 2.2; } return x; }
function riser(dur, vel = 1) {
  const n = len(dur), x = svf(noise(n), 200, 7500, 0.25, 'bp'), o = new Float32Array(n); let ph = 0;
  for (let i = 0; i < n; i++) { const k = i / n, t = i / SR; ph += 2 * Math.PI * (110 * Math.pow(8, k)) / SR; o[i] = (x[i] * 2.4 + Math.sin(ph) * 0.35 * k + (rand() - .5) * 0.2 * k) * Math.pow(k, 1.7) * vel; }
  return o;
}
function impact(vel = 1, big = true) {
  const d = big ? 2.2 : 1.2, n = len(d), o = new Float32Array(n), cr = svf(noise(n), 9000, 600, 0.2, 'lp'); let ph = 0;
  for (let i = 0; i < n; i++) { const t = i / SR; ph += 2 * Math.PI * (38 + 90 * Math.exp(-t * 14)) / SR; o[i] = (Math.sin(ph) * Math.exp(-t / (big ? 0.7 : 0.35)) * 1.3 + cr[i] * Math.exp(-t / (big ? 0.55 : 0.25)) * 0.7) * vel; }
  return o;
}
function revCrash(dur, vel = 1) { const n = len(dur), x = svf(noise(n), 500, 8500, 0.3, 'hp'); for (let i = 0; i < n; i++) x[i] *= Math.pow(i / n, 2.4) * vel * 1.4; return x; }
function buzz(vel = 1) { const n = len(0.28), o = new Float32Array(n); for (let i = 0; i < n; i++) { const t = i / SR; o[i] = (Math.sign(Math.sin(2 * Math.PI * 140 * t)) * 0.5 + Math.sin(2 * Math.PI * 70 * t)) * Math.exp(-t / 0.12) * vel; } return biquad(o, 'lp', 900); }
function sparkle(vel = 1) { const n = len(0.4), o = new Float32Array(n); const f = 2200 + rand() * 3200; for (let i = 0; i < n; i++) { const t = i / SR; o[i] = Math.sin(2 * Math.PI * f * t) * Math.exp(-t / 0.08) * vel; } return o; }

// ---------- helpers
const beat = 60 / T.bpm; // 0.5
const G0 = 9.5; // groove grid origin (reveal)
const CH = [[57, 60, 64], [53, 57, 60], [60, 64, 67], [55, 59, 62]]; // Am F C G
const ROOT = [33, 29, 36, 31];
const chordAt = (t) => Math.floor(Math.max(0, t - G0) / 2) % 4;
const penta = [69, 72, 74, 76, 79, 81, 84, 86];

// ================= MUSIC =================
// -- intro tension (0 - 9.5): drone + clock + building heartbeat
place(pad([45, 52, 57].map(mtof), 9.6, 0.9, 700), 0, 0.5, 0, 'music', 0.5);
place(sub(mtof(33), 9.5, 0.55), 0, 0.5, 0, 'music');
for (let t = 2.5; t < 9.45; t += beat) place(tick(0.35, 2600 + (t > 7 ? 400 : 0)), t, 1, (rand() - .5) * 0.3, 'music', 0.15);
for (let t = 5.0, k = 0; t < 9.0; t += 1.0, k++) place(kick(0.35 + k * 0.1), t, 1, 0, 'music');
for (let t = 7.0; t < 9.5; t += 0.25 * (1 - (t - 7) / 6)) place(snare(0.12 + (t - 7) * 0.18), t, 0.7, 0, 'music', 0.1);
place(riser(2.5, 0.9), 7.0, 0.9, 0, 'music', 0.25);
place(revCrash(2.0, 0.8), 7.5, 0.7, 0, 'music', 0.3);

// -- main groove
const kicks = [];
const kickOn = (t) => !((t >= 35.0 && t < 38.5) || (t >= 44.5 && t < 48.0) || t >= 50.0);
for (let t = G0; t < 50.0; t += beat) {
  if (!kickOn(t)) continue;
  const vel = t < 11.5 ? 0.95 : 1.1;
  place(kick(vel), t, 1, 0, 'music'); kicks.push(t);
}
// hats / clap
for (let t = G0; t < 50.0; t += beat) {
  if (t >= 35.0 && t < 38.5) continue; if (t >= 44.5 && t < 48.0) continue;
  place(hat(true, 0.34), t + beat / 2, 0.8, 0.25, 'music');
  if (t >= 11.5) { place(hat(false, 0.2), t + beat / 4, 0.7, -0.2, 'music'); place(hat(false, 0.2), t + beat * 0.75, 0.7, -0.2, 'music'); }
  const bi = Math.round((t - G0) / beat) % 4; if (t >= 11.5 && (bi === 1 || bi === 3)) place(clap(0.8), t, 0.8, 0, 'music', 0.22);
}
// pads + bass + arp
const padSpans = [[G0, 35.0], [38.5, 44.5], [44.5, 50.0]];
for (let t = G0; t < 51.0; t += 2) {
  const c = chordAt(t); const inBreak = (t >= 35 && t < 38.5);
  const vel = t < 11.5 ? 0.9 : 0.8;
  const notes = CH[c].map((m) => mtof(m + (t >= 44.5 && t < 48 ? 0 : 12)));
  place(pad(notes, 2.4, vel * (inBreak ? 0.7 : 1), inBreak ? 900 : 1800), t, 0.55, 0, 'duck', 0.45);
}
// bass
for (let t = G0; t < 50.0; t += beat) {
  if ((t >= 35.0 && t < 38.5) || (t >= 44.5 && t < 48.0)) { if (Math.abs(((t - G0) / 2) % 1) < 1e-6) place(sub(mtof(ROOT[chordAt(t)]), 1.9, 0.5), t, 0.6, 0, 'music'); continue; }
  const c = chordAt(t); const r = mtof(ROOT[c]); const bi = Math.round((t - G0) / beat) % 4;
  place(bassPluck(r, 0.22, 0.9), t + beat / 2, 0.8, 0, 'duck');
  if (bi === 3) place(bassPluck(r * 2, 0.2, 0.7), t, 0.6, 0, 'duck');
  place(sub(r, 0.38, 0.55), t, 0.7, 0, 'duck');
}
// arps (16ths) from dashboard on; thinner in reveal
const arpPat = [0, 1, 2, 1, 2, 1, 0, 2];
for (let t = 12.5; t < 50.0; t += beat / 2) {
  if ((t >= 35.0 && t < 38.5) || (t >= 44.5 && t < 48.0)) continue;
  const idx = Math.round((t - G0) / (beat / 2)); const c = chordAt(t); const m = CH[c][arpPat[idx % 8]] + 24;
  const g = (t < 14.5 ? 0.35 : t < 29 ? 0.55 : 0.7) * (idx % 4 === 0 ? 1.15 : 0.9);
  place(fmPluck(mtof(m), 0.28, g, 2, 1.8), t, 0.5, ((idx % 6) - 2.5) * 0.18, 'duck', 0.3);
  place(fmPluck(mtof(m), 0.28, g * 0.35, 2, 1.8), t + 0.375, 0.5, -((idx % 6) - 2.5) * 0.2, 'duck', 0.3);
}
// breakdown for the safety scene: tension + hits
place(riser(2.2, 0.7), 35.9, 0.55, 0, 'music', 0.3);
place(pad([57, 60, 63].map((m) => mtof(m + 12)), 3.6, 0.8, 800), 35.0, 0.55, 0, 'duck', 0.6); // diminished colour
// terminal: sparse + final
place(riser(1.0, 0.6), 47.0, 0.5, 0, 'music', 0.2);
// finale chord: A major, resolved
const fin = [57, 61, 64, 69].map((m) => mtof(m));
place(pad(fin, 3.6, 1.0, 2400), 48.0, 0.75, 0, 'music', 0.7);
place(pad(fin.map((f) => f * 2), 3.6, 0.6, 3000), 48.0, 0.5, 0.2, 'music', 0.7);
place(sub(mtof(33), 3.0, 0.9), 48.0, 0.7, 0, 'music');
place(chime(mtof(81), 3.2, 0.5), 50.0, 0.5, 0, 'music', 0.8);
place(chime(mtof(88), 3.0, 0.35), 50.05, 0.5, 0.3, 'music', 0.8);
place(kick(1.2), 50.0, 1, 0, 'music'); place(impact(0.7, false), 50.0, 0.6, 0, 'music', 0.4);

// ================= SFX / SOUND DESIGN =================
const S = (arr, t, g = 0.6, p = 0, send = 0.1) => place(arr, t, g, p, 'sfx', send);
const sc = T.scenes;
// Scene 1
S(click(1), T.s1.cursorClick, 0.7, 0.2); S(chime(mtof(88), 1.2, 0.7), T.s1.cursorClick + 0.02, 0.35, 0, 0.5); S(chime(mtof(81), 1.2, 0.5), T.s1.cursorClick + 0.08, 0.25, 0, 0.5);
S(whoosh(0.6, true, 1), 2.05, 0.35, 0, 0.2);
S(impact(0.8, false), T.s1.text2, 0.55, 0, 0.3);
T.s1.chores.forEach((t, i) => { S(thunk(110 - i * 8, 1), t, 0.65, -0.2 + i * 0.12, 0.15); S(tick(0.7, 700), t + 0.02, 0.4, 0, 0.1); });
S(whoosh(0.5, true, 1), 4.7, 0.35, 0, 0.2);
// Scene 2 words
S(whoosh(0.5, true, 1), 5.0, 0.35, 0, 0.2);
for (let i = 0; i < 5; i++) S(tick(0.7, 900 + i * 90), 5.3 + i * 0.1, 0.3, (i - 2) * 0.2, 0.2);
S(whoosh(0.5, false, 1), 6.95, 0.4, 0, 0.2);
for (let i = 0; i < 4; i++) S(tick(0.8, 1100 + i * 140), 7.2 + i * 0.12, 0.3, (i - 1.5) * 0.2, 0.2);
// Scene 3 reveal
S(impact(1.2, true), 9.5, 0.95, 0, 0.45); S(revCrash(0.0001, 0), 9.5, 0, 0, 0);
for (let i = 0; i < 14; i++) S(sparkle(0.6), 9.85 + i * 0.06, 0.18, (rand() - .5) * 1.2, 0.5);
S(chime(mtof(88), 1.6, 0.9), 10.45, 0.4, 0.2, 0.6); S(chime(mtof(93), 1.6, 0.5), 10.48, 0.25, -0.2, 0.6);
for (let i = 0; i < 11; i++) S(tick(0.6, 1500 + i * 120), 10.2 + i * 0.045, 0.22, (i - 5) * 0.1, 0.25);
S(whoosh(0.7, true, 1), 11.4, 0.4, 0, 0.3);
[0, 1, 2].forEach((i) => { S(fmPluck(mtof(penta[3 + i] + 12), 0.4, 1, 3, 1.4), 12.5 + i * 0.12, 0.4, (i - 1) * 0.3, 0.4); });
S(whoosh(0.5, true, 1), 14.1, 0.5, 0, 0.3);
// Scene 4 dashboard
const D = T.d, s4 = sc.s4[0];
const A = (l) => s4 + l;
S(whoosh(0.8, false, 1), 14.5, 0.5, 0, 0.3);
[D.pollClick, D.openRowClick, D.stoppedTabClick, D.actionsTabClick].forEach((l) => { S(click(1), A(l), 0.65, 0.1, 0.15); });
// rows discovered
D.prs.forEach((p, i) => S(fmPluck(mtof(penta[i + 2]), 0.3, 1, 2, 1.2), A(p.appear), 0.4, -0.3 + i * 0.2, 0.3));
// every stage change = pop (skip the first stage of each = appear)
D.prs.forEach((p) => p.stages.forEach((st, i) => {
  if (i === 0) return; const t = A(st.at);
  if (st.done) { S(chime(mtof(88), 1.8, 1), t, 0.55, 0, 0.5); S(chime(mtof(84), 1.8, 0.7), t + 0.06, 0.4, 0.2, 0.5); S(chime(mtof(91), 1.8, 0.6), t + 0.12, 0.35, -0.2, 0.5); S(sparkle(1), t + 0.15, 0.3, 0.5, 0.5); }
  else if (st.stopped) { S(thunk(70, 1), t, 0.85, 0, 0.2); S(buzz(1), t, 0.45, 0, 0.2); }
  else if (st.headMoved) { S(buzz(0.8), t, 0.35, 0, 0.15); S(tick(1, 400), t, 0.4, 0, 0.1); }
  else if (st.autoMerge) { S(fmPluck(mtof(81), 0.5, 1, 2, 1.2), t, 0.45, 0.1, 0.4); S(fmPluck(mtof(86), 0.5, 1, 2, 1.2), t + 0.07, 0.4, 0.1, 0.4); }
  else S(tick(1, 1400 + (i % 3) * 200), t, 0.4, (i % 2 ? 0.25 : -0.25), 0.2);
}));
// captions swoosh ticks
[0.3, 2.9, 4.4, 6.0, 8.0, 9.4, 11.6].forEach((l) => S(whoosh(0.3, true, 0.6), A(l), 0.15, 0, 0.1));
D.actions.forEach((a, i) => S(tick(1, 1700 + i * 140), A(a.at), 0.35, 0.2 * (i - 2), 0.2));
D.events.forEach((e, i) => S(tick(0.9, 900 + i * 80), A(e.at), 0.28, 0.5, 0.2));
S(whoosh(0.6, true, 1), 28.6, 0.4, 0, 0.3);
// Scene 5a rules
T.s5a.rules.forEach((t, i) => { S(fmPluck(mtof(penta[i]), 0.35, 1, 2, 1.1), t, 0.45, -0.3 + i * 0.1, 0.35); S(tick(0.9, 1800), t, 0.25, 0, 0.1); });
S(chime(mtof(88), 1.6, 0.9), 32.9 + 0.02, 0.4, 0, 0.5);
S(whoosh(0.6, true, 1), 29.0, 0.4, 0, 0.3);
[0, 1, 2].forEach((i) => S(thunk(130 - i * 10, 1), 29.5 + i * 0.18, 0.45, 0.4, 0.15));
S(impact(0.7, false), 33.4, 0.55, 0, 0.35);
// Scene 5b safety
S(whoosh(0.6, true, 1), 35.0, 0.35, 0, 0.3);
S(chime(mtof(88), 1.6, 1), T.s5b.approve, 0.55, 0, 0.5); S(chime(mtof(81), 1.6, 0.6), T.s5b.approve + 0.05, 0.35, 0.2, 0.5);
for (let i = 0; i < 6; i++) S(sparkle(0.7), T.s5b.approve + 0.05 * i, 0.15, (rand() - .5), 0.5);
S(whoosh(0.5, true, 1), T.s5b.push - 0.1, 0.4, 0.3, 0.3); S(buzz(1), T.s5b.push + 0.35, 0.5, 0.3, 0.2); S(tick(1, 300), T.s5b.push + 0.4, 0.5, 0.3, 0.1);
S(buzz(1), T.s5b.flip, 0.7, 0, 0.2); S(click(1, 600), T.s5b.flip, 0.6, 0, 0.1);
S(thunk(60, 1), T.s5b.stop, 1, 0, 0.25); S(impact(0.9, false), T.s5b.stop, 0.6, 0, 0.35);
S(impact(1.1, true), 38.7, 0.8, 0, 0.45); S(revCrash(0.5, 1), 38.2, 0.5, 0, 0.3);
// Scene 6 feature cards
T.s6.cards.forEach((t, i) => { S(fmPluck(mtof(penta[i + 1] + 12), 0.45, 1, 3, 1.3), t, 0.5, -0.5 + i * 0.2, 0.4); S(click(0.7), t - 0.15, 0.35, 0, 0.1); });
S(whoosh(0.5, true, 1), 40.45, 0.4, 0, 0.3);
S(whoosh(0.5, false, 1), 44.2, 0.4, 0, 0.3);
// Scene 7 terminal typing
for (let t = T.s7.type0; t < T.s7.type1; t += 0.037) S(click(0.5 + rand() * 0.4, 1500 + rand() * 900), t, 0.32, (rand() - .5) * 0.3, 0.05);
S(click(1, 800), 47.08, 0.6, 0, 0.1);
S(chime(mtof(84), 1.4, 0.8), 47.15, 0.4, -0.1, 0.5);
S(fmPluck(mtof(88), 0.6, 1, 2, 1.2), 47.5, 0.5, 0.2, 0.5);
S(whoosh(0.6, true, 1), 47.9, 0.45, 0, 0.3);
S(impact(1.3, true), 48.0, 1.0, 0, 0.5);
for (let i = 0; i < 12; i++) S(sparkle(0.6), 48.1 + i * 0.05, 0.14, (rand() - .5) * 1.2, 0.5);
for (let i = 0; i < 11; i++) S(tick(0.6, 1500 + i * 100), 48.25 + i * 0.04, 0.2, (i - 5) * 0.1, 0.25);
S(fmPluck(mtof(93), 0.6, 1, 2, 1.0), 48.9, 0.35, 0, 0.5);
S(fmPluck(mtof(88), 0.5, 1, 2, 1.1), T.s7.url, 0.45, 0.2, 0.4); S(fmPluck(mtof(91), 0.5, 1, 2, 1.1), T.s7.url + 0.45, 0.4, -0.2, 0.4);

// ================= MIX =================
// sidechain duck for pads/bass/arps
const duckEnv = new Float32Array(N).fill(1);
for (const kt of kicks) { const s0 = Math.floor(kt * SR); for (let i = 0; i < SR * 0.35; i++) { const j = s0 + i; if (j >= N) break; const d = 1 - 0.62 * Math.exp(-i / (SR * 0.09)); if (d < duckEnv[j]) duckEnv[j] = d; } }
// reverb on send bus
function reverb(inp, off) {
  const out = new Float32Array(N); const sc = SR / 44100;
  const combs = [1557, 1617, 1491, 1422, 1277, 1356].map((d) => Math.floor((d + off) * sc));
  const aps = [225, 556, 441].map((d) => Math.floor((d + off) * sc));
  const fb = 0.86, damp = 0.28;
  for (const d of combs) { const buf = new Float32Array(d); let p = 0, lp = 0; for (let i = 0; i < N; i++) { const y = buf[p]; lp = y * (1 - damp) + lp * damp; buf[p] = inp[i] + lp * fb; p = (p + 1) % d; out[i] += y / combs.length * 1.6; } }
  for (const d of aps) { const buf = new Float32Array(d); let p = 0; for (let i = 0; i < N; i++) { const y = buf[p]; const x = out[i]; buf[p] = x + y * 0.5; out[i] = y - x * 0.5; p = (p + 1) % d; } }
  return biquad(out, 'hp', 180);
}
const revL = reverb(bus.rev[0], 0), revR = reverb(bus.rev[1], 23);
const out = [new Float32Array(N), new Float32Array(N)];
for (let c = 0; c < 2; c++) {
  const rv = c ? revR : revL;
  for (let i = 0; i < N; i++) out[c][i] = bus.music[c][i] * 0.8 + bus.duck[c][i] * duckEnv[i] * 0.75 + bus.sfx[c][i] * 1.0 + rv[i] * 0.55;
}
// master: HPF, glue (soft clip), fades, normalise
let peak = 0;
for (let c = 0; c < 2; c++) {
  out[c] = biquad(out[c], 'hp', 28);
  for (let i = 0; i < N; i++) {
    const t = i / SR; let v = Math.tanh(out[c][i] * 0.8) / Math.tanh(0.8);
    v *= Math.min(1, t / 0.03) * Math.min(1, Math.max(0, (T.dur - t)) / 0.9);
    out[c][i] = v; peak = Math.max(peak, Math.abs(v));
  }
}
const g = 0.8 / peak;
const total = Math.floor(T.dur * SR);
const pcm = Buffer.alloc(total * 4);
for (let i = 0; i < total; i++) { pcm.writeInt16LE(Math.round(clamp(out[0][i] * g, -1, 1) * 32767), i * 4); pcm.writeInt16LE(Math.round(clamp(out[1][i] * g, -1, 1) * 32767), i * 4 + 2); }
const hdr = Buffer.alloc(44);
hdr.write('RIFF', 0); hdr.writeUInt32LE(36 + pcm.length, 4); hdr.write('WAVE', 8); hdr.write('fmt ', 12); hdr.writeUInt32LE(16, 16); hdr.writeUInt16LE(1, 20); hdr.writeUInt16LE(2, 22);
hdr.writeUInt32LE(SR, 24); hdr.writeUInt32LE(SR * 4, 28); hdr.writeUInt16LE(4, 32); hdr.writeUInt16LE(16, 34); hdr.write('data', 36); hdr.writeUInt32LE(pcm.length, 40);
fs.writeFileSync('score.wav', Buffer.concat([hdr, pcm]));
console.log('score.wav written, pre-norm peak', peak.toFixed(2), 'gain', g.toFixed(2));
