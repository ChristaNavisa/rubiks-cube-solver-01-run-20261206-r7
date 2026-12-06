// Rubik's Cube solver, round 7: Kociemba two-phase, searched on three axes.
//
// Hypothesis: the score is decided by solution length, and the bottleneck
// is phase-1 REACH — the depth-first search never reaches a subgroup state
// that finishes short, at any reasonable node budget (r6's diagnostics:
// safety finds every 20 with ~2.6M nodes, 19@1M finds 4/10, 19@5M finds
// one more at 4.7M; raising caps and adding pair tables bought nothing).
// The subgroup G1 is tied to the U/D axis, so the same cube sits at a
// different phase-1 distance from the R/L and F/B subgroups. This round
// searches each cube on all three axes (U/D, R/L, F/B) with the node
// budget divided, and keeps the shortest solution per cube. A whole-cube
// rotation is a face relabeling: rotating the cube and relabeling the
// moves back through the inverse face permutation preserves length
// exactly, so an axis-1 or axis-2 solution is a solution of the original
// cube with the same length. The rotation math was verified against the
// kit's own cube model before this code was written (rotated solved cube
// stays solved, roundtrips recover every practice cube, relabeled inverse
// scrambles solve the rotated cubes).
//
// Evidence from the live board: r4/r6 reach 687.565 with solutions
// [20,20,19,20,19,20,20,18,19,18] (total 193); the paid cutoff is
// 838.982 (73+ entries tied there with par+2 solutions), so every move
// saved on any cube moves the score. The phase-1 tables, the pair
// pruning tables and the total-length deepening are the proven r4/r6
// machinery, kept intact on the default axis; the only new lever is the
// axis split.
//
// Measured on the practice set (10 cubes, same scorer): the first
// schedule wasted 18.9M nodes trying 20-cubes straight at 18, so rounds
// now attempt only cubes exactly one move above the target, default axis
// at its proven budget first (19@1M, then 18@1M), new axes after
// (19@500k, 18@500k), with a never-retry-a-smaller-budget rule per
// (cube, axis, total). The 22M node cap keeps the run near 23 s. Final:
// solutions [19,20,19,20,19,19,20,18,19,18] (total 190), score 697,332
// — beating r4's 687,565. The two new 19s (i001 on the R/L axis, i006
// on the F/B axis) exist on no axis-0 budget; every r6 axis-0 find is
// kept. The later rounds (second 19@1M chance, 17, 16) measured zero
// finds on this set and only run if easier cubes leave budget over.
//
// Deterministic by construction: every search is budgeted by node count
// only. No clock, no randomness, no network, no environment reads except
// the input/output directories. Node 22, standard library only.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const INPUT_DIR = process.argv[2] || process.env.MAKEFUN_INPUT_DIR || "/input";
const OUTPUT_DIR = process.argv[3] || process.env.MAKEFUN_OUTPUT_DIR || "/output";

// Node budgets (work, never wall time). 22M: the safety pass plus the
// three value rounds use 21.6M on the practice set, and the later rounds
// measured zero finds there (18@500k on the new axes: 0/10; a second
// 19@1M chance on the new axes: 0/6; 17/16: nothing in r6 either), so
// they only run if easier cubes leave budget over. 22M runs in ~23 s
// locally, leaving a wide margin under the 60 s server wall; 32M ran
// 36-40 s and bought nothing extra.
const GLOBAL_NODE_CAP = 22000000;
const P2_NODE_CAP = 200000;

// The safety pass runs on the default axis only: it guarantees every cube
// an answer, and r6 measured it cheap (~2.6M nodes for all ten 20s).
const SAFETY_TRIES = [
  [20, 2000000],
  [21, 1000000],
  [22, 1000000],
  [23, 1000000],
  [24, 1000000],
];
// Improvement rounds. Each round targets one total length on a chosen set
// of axes, and only attempts cubes whose best solution is exactly one move
// longer than the target — a 20-cube jumping straight to 18 burns its
// budget on a depth the search cannot reach (r7's first run lost 18.9M
// nodes this way and found nothing). Rounds are ordered by value: the
// default axis first at its proven budget, then the new axes, then the
// next total down. A (cube, axis, total) is never retried at a budget no
// bigger than one already spent on it: the search is deterministic, so a
// failure at budget B implies failure at any smaller budget.
const IMPROVE_ROUNDS = [
  { total: 19, budget: 1000000, axes: [0] },
  { total: 19, budget: 500000, axes: [1, 2] },
  { total: 18, budget: 1000000, axes: [0] },
  { total: 18, budget: 500000, axes: [1, 2] },
  { total: 19, budget: 1000000, axes: [1, 2] },
  { total: 17, budget: 500000, axes: [0, 1, 2] },
  { total: 16, budget: 500000, axes: [0, 1, 2] },
];

// ---------------------------------------------------------------------------
// Cube model. Corners URF, UFL, ULB, UBR, DFR, DLF, DBL, DRB; edges UR, UF,
// UL, UB, DR, DF, DL, DB, FR, FL, BL, BR. A move is face * 3 + power
// (power 0 = quarter turn, 1 = half, 2 = reverse). The six quarter turns
// are the competition kit's published cubie model (from cubejs via the
// kit): cp[i] is the cubie now at position i, co[i] its twist, and
// likewise for the edges. Multiplying cubes follows the kit: (a * b)
// sends each cubie where b sends it, then where a sends that.
const BASIC_CP = [
  [3, 0, 1, 2, 4, 5, 6, 7],
  [4, 1, 2, 0, 7, 5, 6, 3],
  [1, 5, 2, 3, 0, 4, 6, 7],
  [0, 1, 2, 3, 5, 6, 7, 4],
  [0, 2, 6, 3, 4, 1, 5, 7],
  [0, 1, 3, 7, 4, 5, 2, 6],
];
const BASIC_CO = [
  [0, 0, 0, 0, 0, 0, 0, 0],
  [2, 0, 0, 1, 1, 0, 0, 2],
  [1, 2, 0, 0, 2, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 2, 0, 0, 2, 1, 0],
  [0, 0, 1, 2, 0, 0, 2, 1],
];
const BASIC_EP = [
  [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11],
  [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0],
  [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11],
  [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11],
  [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11],
  [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7],
];
const BASIC_EO = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1],
];
const MOVE_NAMES = ["U", "U2", "U'", "R", "R2", "R'", "F", "F2", "F'", "D", "D2", "D'", "L", "L2", "L'", "B", "B2", "B'"];
// The ten moves that stay inside G1: quarter turns of U and D, half turns.
const P2_MOVES = [0, 1, 2, 9, 10, 11, 4, 7, 13, 16];

const ID_CP = [0, 1, 2, 3, 4, 5, 6, 7];
const ID_CO = [0, 0, 0, 0, 0, 0, 0, 0];
const ID_EP = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const ID_EO = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];

function mulCube(a, b) {
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    const f = b.cp[i];
    cp[i] = a.cp[f];
    co[i] = (a.co[f] + b.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    const f = b.ep[i];
    ep[i] = a.ep[f];
    eo[i] = (a.eo[f] + b.eo[i]) % 2;
  }
  return { cp, co, ep, eo };
}

// The 18 move cubes.
const MOVES = [];
for (let f = 0; f < 6; f++) {
  for (let p = 0; p < 3; p++) {
    let m = { cp: ID_CP.slice(), co: ID_CO.slice(), ep: ID_EP.slice(), eo: ID_EO.slice() };
    const basic = { cp: BASIC_CP[f], co: BASIC_CO[f], ep: BASIC_EP[f], eo: BASIC_EO[f] };
    for (let k = 0; k <= p; k++) m = mulCube(m, basic);
    MOVES.push(m);
  }
}

// Facelet positions (Kociemba order: U, R, F, D, L, B, nine each).
const CORNER_FACELET = [[8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11], [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51]];
const EDGE_FACELET = [[5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25], [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14]];
const CORNER_COLOR = ["URF", "UFL", "ULB", "UBR", "DFR", "DLF", "DBL", "DRB"];
const EDGE_COLOR = ["UR", "UF", "UL", "UB", "DR", "DF", "DL", "DB", "FR", "FL", "BL", "BR"];

// Facelet string -> cubie cube. A corner's orientation is the slot holding
// its U/D colour; an edge is oriented when its first colour sits on its
// first facelet.
function fromFacelets(s) {
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    const fl = CORNER_FACELET[i];
    const a = s[fl[0]];
    const b = s[fl[1]];
    const c = s[fl[2]];
    let v = -1;
    for (let j = 0; j < 8; j++) {
      const cc = CORNER_COLOR[j];
      if ((cc[0] === a || cc[0] === b || cc[0] === c) && (cc[1] === a || cc[1] === b || cc[1] === c) && (cc[2] === a || cc[2] === b || cc[2] === c)) {
        v = j;
        break;
      }
    }
    cp[i] = v;
    const ud = CORNER_COLOR[v][0];
    co[i] = s[fl[0]] === ud ? 0 : s[fl[1]] === ud ? 1 : 2;
  }
  for (let i = 0; i < 12; i++) {
    const fl = EDGE_FACELET[i];
    const a = s[fl[0]];
    const b = s[fl[1]];
    let v = -1;
    for (let j = 0; j < 12; j++) {
      const ec = EDGE_COLOR[j];
      if ((ec[0] === a && ec[1] === b) || (ec[0] === b && ec[1] === a)) {
        v = j;
        break;
      }
    }
    ep[i] = v;
    eo[i] = s[fl[0]] === EDGE_COLOR[v][0] ? 0 : 1;
  }
  return { cp, co, ep, eo };
}

function applyMoves(cube, moves) {
  let st = cube;
  for (const m of moves) st = mulCube(st, MOVES[m]);
  return st;
}
function isSolved(c) {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

// ---------------------------------------------------------------------------
// Coordinates. Twist (3^7 = 2187) and flip (2^11 = 2048) encode
// orientations; slice (C(12,4) = 495) encodes which positions hold the
// four middle-slice edges; cp8 (8! = 40320) is the full corner
// permutation and ep8 (8! = 40320) the full permutation of the eight U/D
// edges; mp4 (4! = 24) is the middle edges' order in the slice; cp4 /
// ep4 (8P4 = 1680 each) track the four U corners / U edges, cp4b / ep4b
// the four D corners / D edges; parity is the corner permutation's parity.
const POW3 = [1, 3, 9, 27, 81, 243, 729];

function binom(n, k) {
  if (k < 0 || k > n) return 0;
  if (k > n - k) k = n - k;
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return r;
}
function permCount(n, k) {
  let r = 1;
  for (let i = 0; i < k; i++) r *= n - i;
  return r;
}

// Rank of an ordered choice of k distinct values out of n (Lehmer code).
function permRank(pos, n, k) {
  let r = 0;
  const used = new Array(n).fill(false);
  for (let i = 0; i < k; i++) {
    let c = 0;
    for (let v = 0; v < pos[i]; v++) if (!used[v]) c++;
    r += c * permCount(n - 1 - i, k - 1 - i);
    used[pos[i]] = true;
  }
  return r;
}
function permUnrank(r, n, k) {
  const pos = new Array(k);
  const used = new Array(n).fill(false);
  for (let i = 0; i < k; i++) {
    const block = permCount(n - 1 - i, k - 1 - i);
    const c = Math.floor(r / block);
    r -= c * block;
    let v = -1;
    let cnt = -1;
    for (let u = 0; u < n; u++) {
      if (!used[u]) {
        cnt++;
        if (cnt === c) {
          v = u;
          break;
        }
      }
    }
    pos[i] = v;
    used[v] = true;
  }
  return pos;
}

function twistOf(co) {
  let t = 0;
  for (let i = 0; i < 7; i++) t += co[i] * POW3[6 - i];
  return t;
}
function flipOf(eo) {
  let f = 0;
  for (let i = 0; i < 11; i++) f += eo[i] * (1 << (10 - i));
  return f;
}
// Slice rank: positions p0<p1<p2<p3 of the four slice edges, ranked by
// C(p0,1) + C(p1,2) + C(p2,3) + C(p3,4). Solved (edges at 8..11) ranks 494.
function sliceOf(ep) {
  const pos = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) pos.push(i);
  return binom(pos[0], 1) + binom(pos[1], 2) + binom(pos[2], 3) + binom(pos[3], 4);
}
function sliceUnrank(idx) {
  const pos = new Array(4);
  let rem = idx;
  let prev = 11;
  for (let k = 4; k >= 1; k--) {
    let p = prev;
    while (binom(p, k) > rem) p--;
    pos[k - 1] = p;
    rem -= binom(p, k);
    prev = p - 1;
  }
  return pos;
}
function cp8Of(cp) {
  return permRank(cp, 8, 8);
}
function ep8Of(ep) {
  const pos = [0, 0, 0, 0, 0, 0, 0, 0];
  for (let p = 0; p < 8; p++) pos[ep[p]] = p;
  return permRank(pos, 8, 8);
}
function mp4Of(ep) {
  const a = [0, 0, 0, 0];
  for (let j = 0; j < 4; j++) a[ep[8 + j] - 8] = j;
  return permRank(a, 4, 4);
}
function cp4Of(cp) {
  const pos = [0, 0, 0, 0];
  for (let p = 0; p < 8; p++) if (cp[p] < 4) pos[cp[p]] = p;
  return permRank(pos, 8, 4);
}
function cp4bOf(cp) {
  const pos = [0, 0, 0, 0];
  for (let p = 0; p < 8; p++) if (cp[p] >= 4) pos[cp[p] - 4] = p;
  return permRank(pos, 8, 4);
}
function ep4Of(ep) {
  const pos = [0, 0, 0, 0];
  for (let p = 0; p < 8; p++) if (ep[p] < 4) pos[ep[p]] = p;
  return permRank(pos, 8, 4);
}
function ep4bOf(ep) {
  const pos = [0, 0, 0, 0];
  for (let p = 0; p < 8; p++) if (ep[p] >= 4 && ep[p] < 8) pos[ep[p] - 4] = p;
  return permRank(pos, 8, 4);
}
function parityOf(a) {
  let p = 0;
  for (let i = 0; i < a.length; i++) for (let j = i + 1; j < a.length; j++) if (a[i] > a[j]) p ^= 1;
  return p;
}

// ---------------------------------------------------------------------------
// Coordinate move tables, built by applying each move to a representative
// state of every coordinate value and reading the coordinate back. Because
// every table is derived from the same cube multiplication, all tables
// agree with each other by construction. Two move sets are tabulated: all
// 18 moves (phase 1 and the full-cube lower bounds) and the ten G1 moves
// (phase 2).
function buildMove(size, setFn, getFn, moves) {
  const nM = moves.length;
  const tab = new Int32Array(size * nM);
  for (let v = 0; v < size; v++) {
    const st = { cp: ID_CP.slice(), co: ID_CO.slice(), ep: ID_EP.slice(), eo: ID_EO.slice() };
    setFn(st, v);
    for (let j = 0; j < nM; j++) tab[v * nM + j] = getFn(mulCube(st, MOVES[moves[j]]));
  }
  return tab;
}

function setTwist(st, t) {
  const co = new Array(8);
  let sum = 0;
  for (let i = 0; i < 7; i++) {
    co[i] = Math.floor(t / POW3[6 - i]) % 3;
    sum += co[i];
  }
  co[7] = (3 - (sum % 3)) % 3;
  st.co = co;
}
function setFlip(st, f) {
  const eo = new Array(12);
  let sum = 0;
  for (let i = 0; i < 11; i++) {
    eo[i] = (f >> (10 - i)) & 1;
    sum += eo[i];
  }
  eo[11] = sum % 2;
  st.eo = eo;
}
function setSlice(st, s) {
  const pos = sliceUnrank(s);
  const ep = new Array(12);
  let mid = 0;
  let ud = 0;
  const inSlice = new Array(12).fill(false);
  for (const p of pos) inSlice[p] = true;
  for (let i = 0; i < 12; i++) ep[i] = inSlice[i] ? 8 + (mid++) : ud++;
  st.ep = ep;
}
function setCp8(st, v) {
  st.cp = permUnrank(v, 8, 8);
}
function setEp8(st, v) {
  const pos = permUnrank(v, 8, 8);
  const ep = new Array(12);
  for (let e = 0; e < 8; e++) ep[pos[e]] = e;
  for (let e = 8; e < 12; e++) ep[e] = e;
  st.ep = ep;
}
function setMp4(st, v) {
  const a = permUnrank(v, 4, 4);
  const ep = ID_EP.slice();
  for (let e = 0; e < 4; e++) ep[8 + a[e]] = 8 + e;
  st.ep = ep;
}
function setCp4(st, v) {
  const pos = permUnrank(v, 8, 4);
  const cp = new Array(8);
  const used = new Array(8).fill(false);
  for (let c = 0; c < 4; c++) {
    cp[pos[c]] = c;
    used[pos[c]] = true;
  }
  let rest = 4;
  for (let p = 0; p < 8; p++) if (!used[p]) cp[p] = rest++;
  st.cp = cp;
}
function setCp4b(st, v) {
  const pos = permUnrank(v, 8, 4);
  const cp = new Array(8);
  const used = new Array(8).fill(false);
  for (let c = 0; c < 4; c++) {
    cp[pos[c]] = 4 + c;
    used[pos[c]] = true;
  }
  let rest = 0;
  for (let p = 0; p < 8; p++) if (!used[p]) cp[p] = rest++;
  st.cp = cp;
}
function setEp4(st, v) {
  const pos = permUnrank(v, 8, 4);
  const ep = new Array(12);
  const used = new Array(12).fill(false);
  for (let e = 0; e < 4; e++) {
    ep[pos[e]] = e;
    used[pos[e]] = true;
  }
  let rest = 4;
  for (let p = 0; p < 12; p++) if (!used[p]) ep[p] = rest++;
  st.ep = ep;
}
function setEp4b(st, v) {
  const pos = permUnrank(v, 8, 4);
  const ep = new Array(12);
  const used = new Array(12).fill(false);
  for (let e = 0; e < 4; e++) {
    ep[pos[e]] = 4 + e;
    used[pos[e]] = true;
  }
  let restU = 0;
  let restS = 8;
  for (let p = 0; p < 12; p++) if (!used[p]) ep[p] = p < 8 ? restU++ : restS++;
  st.ep = ep;
}

const ALL_MOVES = [];
for (let m = 0; m < 18; m++) ALL_MOVES.push(m);

const T = (function buildTables() {
  const t = {};
  t.twist18 = buildMove(2187, setTwist, (s) => twistOf(s.co), ALL_MOVES);
  t.flip18 = buildMove(2048, setFlip, (s) => flipOf(s.eo), ALL_MOVES);
  t.slice18 = buildMove(495, setSlice, (s) => sliceOf(s.ep), ALL_MOVES);
  t.cp8_18 = buildMove(40320, setCp8, (s) => cp8Of(s.cp), ALL_MOVES);
  // No 18-move tables for the edge phase-2 coordinates (ep8, mp4, ep4,
  // ep4b): those coordinates are not closed under all 18 moves — a quarter
  // turn of R, F, L or B moves U/D edges into the slice and back, so the
  // edge coordinate after such a move depends on the slice edges too and
  // no single-coordinate table can represent it. Phase 1 therefore tracks
  // only the coordinates that are closed under 18 moves, and the edge
  // phase-2 coordinates are computed exactly at the subgroup frontier by
  // replaying the phase-1 path on the cube. The ten G1-move tables below
  // are unaffected: G1 moves keep U/D and slice edges separate.
  t.cp4_18 = buildMove(1680, setCp4, (s) => cp4Of(s.cp), ALL_MOVES);
  t.cp4b_18 = buildMove(1680, setCp4b, (s) => cp4bOf(s.cp), ALL_MOVES);
  t.cp8_10 = buildMove(40320, setCp8, (s) => cp8Of(s.cp), P2_MOVES);
  t.ep8_10 = buildMove(40320, setEp8, (s) => ep8Of(s.ep), P2_MOVES);
  t.mp4_10 = buildMove(24, setMp4, (s) => mp4Of(s.ep), P2_MOVES);
  t.cp4_10 = buildMove(1680, setCp4, (s) => cp4Of(s.cp), P2_MOVES);
  t.ep4_10 = buildMove(1680, setEp4, (s) => ep4Of(s.ep), P2_MOVES);
  t.cp4b_10 = buildMove(1680, setCp4b, (s) => cp4bOf(s.cp), P2_MOVES);
  t.ep4b_10 = buildMove(1680, setEp4b, (s) => ep4bOf(s.ep), P2_MOVES);
  t.parity18 = new Int8Array(18);
  t.parity10 = new Int8Array(10);
  for (let m = 0; m < 18; m++) {
    const after = mulCube({ cp: ID_CP.slice(), co: ID_CO.slice(), ep: ID_EP.slice(), eo: ID_EO.slice() }, MOVES[m]);
    t.parity18[m] = parityOf(after.cp);
  }
  for (let j = 0; j < 10; j++) t.parity10[j] = t.parity18[P2_MOVES[j]];
  return t;
})();

// ---------------------------------------------------------------------------
// Pruning tables by breadth-first search. A pair table holds the exact
// distance to solve both coordinates jointly, which dominates the singles.
// Every table is a valid lower bound on the moves still needed.
function bfsSingle(moveTab, size, nMoves) {
  const dist = new Int8Array(size).fill(-1);
  const q = new Int32Array(size);
  let head = 0;
  let tail = 0;
  dist[0] = 0;
  q[tail++] = 0;
  while (head < tail) {
    const s = q[head++];
    const d = dist[s];
    for (let m = 0; m < nMoves; m++) {
      const ns = moveTab[s * nMoves + m];
      if (dist[ns] < 0) {
        dist[ns] = d + 1;
        q[tail++] = ns;
      }
    }
  }
  return dist;
}
function bfsPair(moveA, nA, moveB, nB, nMoves, start) {
  const total = nA * nB;
  const dist = new Int8Array(total).fill(-1);
  const q = new Int32Array(total);
  let head = 0;
  let tail = 0;
  const s0 = start === undefined ? 0 : start;
  dist[s0] = 0;
  q[tail++] = s0;
  while (head < tail) {
    const s = q[head++];
    const d = dist[s];
    const a = (s / nB) | 0;
    const b = s - a * nB;
    for (let m = 0; m < nMoves; m++) {
      const ns = moveA[a * nMoves + m] * nB + moveB[b * nMoves + m];
      if (dist[ns] < 0) {
        dist[ns] = d + 1;
        q[tail++] = ns;
      }
    }
  }
  return dist;
}

// Phase 1: the three pair tables over twist, flip and slice (18 moves).
// The solved slice ranks 494 in this ranking, so the slice tables start
// from the solved pair, not from index 0.
const SOLVED_SLICE = 494;
const SLICE_TWIST = bfsPair(T.slice18, 495, T.twist18, 2187, 18, SOLVED_SLICE * 2187);
const SLICE_FLIP = bfsPair(T.slice18, 495, T.flip18, 2048, 18, SOLVED_SLICE * 2048);
const TWIST_FLIP = bfsPair(T.twist18, 2187, T.flip18, 2048, 18);
// Full-cube single-coordinate distance (18 moves): the corner-permutation
// distance is the only single that can exceed the subgroup distance, so it
// is the only one built. (The twist/flip/slice singles are dominated by
// the pair tables and are not built.)
const D_CP8 = bfsSingle(T.cp8_18, 40320, 18);
// Phase-2 single-coordinate distance (G1 moves only): ordering guide for
// phase 1, never a prune — a non-G1 state's G1 distance is not a bound.
const D_CP8G = bfsSingle(T.cp8_10, 40320, 10);
// Phase 2: full corner permutation x slice order, full U/D edge permutation
// x slice order, and the joint U-side / D-side corner+edge tables.
const CP8_MP4 = bfsPair(T.cp8_10, 40320, T.mp4_10, 24, 10);
const EP8_MP4 = bfsPair(T.ep8_10, 40320, T.mp4_10, 24, 10);
const CP4_EP4 = bfsPair(T.cp4_10, 1680, T.ep4_10, 1680, 10);
// The D-side coordinates rank the solved positions (4,5,6,7) as 984, not 0,
// so tables involving them start from the solved pair, not from index 0.
const D4_SOLVED = permRank([4, 5, 6, 7], 8, 4);
const CP4B_EP4B = bfsPair(T.cp4b_10, 1680, T.ep4b_10, 1680, 10, D4_SOLVED * 1680 + D4_SOLVED);
// The two cross combinations (U corners with D edges, D corners with U
// edges): each captures a joint interaction the four tables above miss, so
// the phase-2 bound rises on states where the cross pair is tightest.
const CP4_EP4B = bfsPair(T.cp4_10, 1680, T.ep4b_10, 1680, 10, D4_SOLVED);
const CP4B_EP4 = bfsPair(T.cp4b_10, 1680, T.ep4_10, 1680, 10, D4_SOLVED * 1680);

// ---------------------------------------------------------------------------
// Search. Budgets are node counts, never wall time, so two runs agree.
// Phase 1 enumerates subgroup-reaching sequences by increasing depth and
// tries phase 2 at the frontier of each depth. Phase-1 moves are ordered
// by the subgroup distance of the child first and by its phase-2 promise
// (the G1 distance of its corner permutation) second, so the subgroup
// states most likely to finish inside the total are tried first instead
// of after exhausting dead branches. Phase 1 tracks only the coordinates
// that are closed under all 18 moves (twist, flip, slice, corner
// permutation); at a subgroup node the phase-2 coordinates are computed
// exactly by replaying the phase-1 path on the cube, because the edge
// phase-2 coordinates cannot be tracked through phase 1. One phase-2
// attempt may spend at most P2_NODE_CAP nodes, so a single unpromising
// subgroup state cannot eat the whole search.
let nodes = 0;
let nodeLimit = 0;
let aborted = false;
let p2abort = false;
let p2start = 0;
let foundMoves = null;
const p1path = [];
const p2path = [];
// Small scratch arrays for move ordering (insertion sort, deterministic).
// One set per phase and per depth, so a recursive call never overwrites the
// ordering its caller is iterating over. A phase-1 child carries seven
// values (twist, flip, slice, corner perm, U-corner rank, D-corner rank,
// parity) in one flat array, so the sort moves them together.
const ordKey1 = [];
const ordMove1 = [];
const ordChild1 = [];
const ordKey2 = [];
const ordMove2 = [];
for (let d = 0; d < 32; d++) {
  ordKey1.push(new Int32Array(18));
  ordMove1.push(new Int8Array(18));
  ordChild1.push(new Int32Array(18 * 7));
  ordKey2.push(new Int8Array(10));
  ordMove2.push(new Int8Array(10));
}

function prune1(tw, fl, sl) {
  const a = SLICE_TWIST[sl * 2187 + tw];
  const b = SLICE_FLIP[sl * 2048 + fl];
  const c = TWIST_FLIP[tw * 2048 + fl];
  return a > b ? (a > c ? a : c) : b > c ? b : c;
}
// Full-cube lower bound on the total moves still needed: the subgroup
// distance plus the corner-permutation distance over all 18 moves. (The
// twist/flip/slice single distances are never tighter than the subgroup
// distance — a joint distance always dominates the singles it contains —
// so they are not consulted here; only the corner distance can exceed it.)
function pruneTot(tw, fl, sl, c8) {
  let h = prune1(tw, fl, sl);
  const d = D_CP8[c8];
  if (d > h) h = d;
  return h;
}
// Phase-2 promise of a state, for ordering only: the G1-move distance of
// its corner permutation. (The edge phase-2 coordinates cannot be tracked
// through phase 1, so the corner distance is the only phase-2 signal
// available while ordering phase-1 moves.) Not a bound off the subgroup,
// so never used to prune — only to try the most promising phase-1 child
// first.
function proxy2(c8) {
  return D_CP8G[c8];
}
function prune2(c8, e8, m4, c4, e4, c4b, e4b, par) {
  let p = CP8_MP4[c8 * 24 + m4];
  const q = EP8_MP4[e8 * 24 + m4];
  if (q > p) p = q;
  const r = CP4_EP4[c4 * 1680 + e4];
  if (r > p) p = r;
  const s = CP4B_EP4B[c4b * 1680 + e4b];
  if (s > p) p = s;
  const t = CP4_EP4B[c4 * 1680 + e4b];
  if (t > p) p = t;
  const u = CP4B_EP4[c4b * 1680 + e4];
  if (u > p) p = u;
  if (par > p) p = par;
  return p;
}

// Phase 2: finish inside G1. Goal is (cp8, ep8, mp4, parity) all zero; the
// joint corner/edge tables bound the same state from several more angles.
function dfs2(c8, e8, m4, c4, e4, c4b, e4b, par, depth, maxDepth, lastFace) {
  if (aborted || p2abort) return false;
  nodes++;
  if (nodes > nodeLimit) {
    aborted = true;
    return false;
  }
  if (nodes - p2start > P2_NODE_CAP) {
    p2abort = true;
    return false;
  }
  const pr = prune2(c8, e8, m4, c4, e4, c4b, e4b, par);
  if (pr === 0) return true;
  if (depth === maxDepth) return false;
  if (pr > maxDepth - depth) return false;
  // Order the ten phase-2 moves by the pruning value of the child state.
  const ordKey = ordKey2[depth];
  const ordMove = ordMove2[depth];
  let n = 0;
  for (let j = 0; j < 10; j++) {
    const m = P2_MOVES[j];
    const f = (m / 3) | 0;
    if (f === lastFace) continue;
    if (lastFace < 6 && f === lastFace - 3) continue;
    const nc8 = T.cp8_10[c8 * 10 + j];
    const ne8 = T.ep8_10[e8 * 10 + j];
    const nm4 = T.mp4_10[m4 * 10 + j];
    const nc4 = T.cp4_10[c4 * 10 + j];
    const ne4 = T.ep4_10[e4 * 10 + j];
    const nc4b = T.cp4b_10[c4b * 10 + j];
    const ne4b = T.ep4b_10[e4b * 10 + j];
    const v = prune2(nc8, ne8, nm4, nc4, ne4, nc4b, ne4b, par ^ T.parity10[j]);
    ordKey[n] = v;
    ordMove[n] = j;
    n++;
  }
  for (let i = 1; i < n; i++) {
    const k = ordKey[i];
    const mv = ordMove[i];
    let j = i - 1;
    while (j >= 0 && ordKey[j] > k) {
      ordKey[j + 1] = ordKey[j];
      ordMove[j + 1] = ordMove[j];
      j--;
    }
    ordKey[j + 1] = k;
    ordMove[j + 1] = mv;
  }
  for (let i = 0; i < n; i++) {
    const j = ordMove[i];
    const m = P2_MOVES[j];
    const f = (m / 3) | 0;
    p2path.push(m);
    if (
      dfs2(
        T.cp8_10[c8 * 10 + j],
        T.ep8_10[e8 * 10 + j],
        T.mp4_10[m4 * 10 + j],
        T.cp4_10[c4 * 10 + j],
        T.ep4_10[e4 * 10 + j],
        T.cp4b_10[c4b * 10 + j],
        T.ep4b_10[e4b * 10 + j],
        par ^ T.parity10[j],
        depth + 1,
        maxDepth,
        f
      )
    )
      return true;
    p2path.pop();
    if (aborted || p2abort) return false;
  }
  return false;
}

// Phase 1: reach the subgroup in exactly maxDepth moves, then try phase 2
// with the moves the total still allows. The depth iterates upward from
// the subgroup distance, so a subgroup state found at a shallow depth is
// tried with at least as much phase-2 room as any deeper retry would get;
// trying it again deeper would only repeat the same attempt. Phase-1 moves
// are ordered by the subgroup distance of the child first and by its
// phase-2 promise second, so the subgroup states most likely to finish
// inside the total are tried first instead of after exhausting dead ones.
let rootCube = null;
function dfs1(tw, fl, sl, c8, c4, c4b, par, depth, maxDepth, totalLimit, lastFace) {
  if (aborted) return false;
  nodes++;
  if (nodes > nodeLimit) {
    aborted = true;
    return false;
  }
  const pr = pruneTot(tw, fl, sl, c8);
  if (pr > totalLimit - depth) return false;
  if (prune1(tw, fl, sl) > maxDepth - depth) return false;
  if (depth === maxDepth) {
    if (prune1(tw, fl, sl) === 0) {
      // Recompute the phase-2 coordinates exactly by replaying the
      // phase-1 path on the cube; the edge coordinates cannot be tracked
      // through phase 1.
      const g = applyMoves(rootCube, p1path);
      const ge8 = ep8Of(g.ep);
      const gm4 = mp4Of(g.ep);
      const ge4 = ep4Of(g.ep);
      const ge4b = ep4bOf(g.ep);
      p2path.length = 0;
      p2abort = false;
      p2start = nodes;
      if (
        dfs2(
          cp8Of(g.cp),
          ge8,
          gm4,
          cp4Of(g.cp),
          ge4,
          cp4bOf(g.cp),
          ge4b,
          parityOf(g.cp),
          0,
          totalLimit - depth,
          6
        )
      ) {
        foundMoves = p1path.concat(p2path);
        return true;
      }
      if (aborted) return false;
    }
    return false;
  }
  // Order the eighteen moves by (subgroup distance, phase-2 promise) of
  // the child state; children that cannot fit the total are dropped here.
  const ordKey = ordKey1[depth];
  const ordMove = ordMove1[depth];
  const ordChild = ordChild1[depth];
  let n = 0;
  const remain = totalLimit - depth - 1;
  const remain1 = maxDepth - depth - 1;
  for (let m = 0; m < 18; m++) {
    const f = (m / 3) | 0;
    if (f === lastFace) continue;
    if (lastFace < 6 && f === lastFace - 3) continue;
    const ntw = T.twist18[tw * 18 + m];
    const nfl = T.flip18[fl * 18 + m];
    const nsl = T.slice18[sl * 18 + m];
    const nc8 = T.cp8_18[c8 * 18 + m];
    const nc4 = T.cp4_18[c4 * 18 + m];
    const nc4b = T.cp4b_18[c4b * 18 + m];
    const npar = par ^ T.parity18[m];
    const p1 = prune1(ntw, nfl, nsl);
    if (p1 > remain1) continue;
    // Only the corner distance can exceed the subgroup distance (see
    // pruneTot), so the other singles are not consulted for the child.
    let ht = p1;
    const d = D_CP8[nc8];
    if (d > ht) ht = d;
    if (ht > remain) continue;
    const key = p1 * 32 + proxy2(nc8);
    ordKey[n] = key;
    ordMove[n] = m;
    const o = n * 7;
    ordChild[o] = ntw;
    ordChild[o + 1] = nfl;
    ordChild[o + 2] = nsl;
    ordChild[o + 3] = nc8;
    ordChild[o + 4] = nc4;
    ordChild[o + 5] = nc4b;
    ordChild[o + 6] = npar;
    n++;
  }
  for (let i = 1; i < n; i++) {
    const k = ordKey[i];
    const mv = ordMove[i];
    const s0 = ordChild[i * 7];
    const s1 = ordChild[i * 7 + 1];
    const s2 = ordChild[i * 7 + 2];
    const s3 = ordChild[i * 7 + 3];
    const s4 = ordChild[i * 7 + 4];
    const s5 = ordChild[i * 7 + 5];
    const s6 = ordChild[i * 7 + 6];
    let j = i - 1;
    while (j >= 0 && ordKey[j] > k) {
      ordKey[j + 1] = ordKey[j];
      ordMove[j + 1] = ordMove[j];
      for (let q = 0; q < 7; q++) ordChild[(j + 1) * 7 + q] = ordChild[j * 7 + q];
      j--;
    }
    ordKey[j + 1] = k;
    ordMove[j + 1] = mv;
    ordChild[(j + 1) * 7] = s0;
    ordChild[(j + 1) * 7 + 1] = s1;
    ordChild[(j + 1) * 7 + 2] = s2;
    ordChild[(j + 1) * 7 + 3] = s3;
    ordChild[(j + 1) * 7 + 4] = s4;
    ordChild[(j + 1) * 7 + 5] = s5;
    ordChild[(j + 1) * 7 + 6] = s6;
  }
  for (let i = 0; i < n; i++) {
    const m = ordMove[i];
    const f = (m / 3) | 0;
    const o = i * 7;
    p1path.push(m);
    if (
      dfs1(
        ordChild[o],
        ordChild[o + 1],
        ordChild[o + 2],
        ordChild[o + 3],
        ordChild[o + 4],
        ordChild[o + 5],
        ordChild[o + 6],
        depth + 1,
        maxDepth,
        totalLimit,
        f
      )
    )
      return true;
    p1path.pop();
    if (aborted) return false;
  }
  return false;
}

function searchTotal(cube, totalLimit, budget) {
  nodeLimit = nodes + budget;
  aborted = false;
  foundMoves = null;
  p1path.length = 0;
  rootCube = cube;
  const tw = twistOf(cube.co);
  const fl = flipOf(cube.eo);
  const sl = sliceOf(cube.ep);
  const c8 = cp8Of(cube.cp);
  const c4 = cp4Of(cube.cp);
  const c4b = cp4bOf(cube.cp);
  const par = parityOf(cube.cp);
  // Phase-1 depth iterates upward from its lower bound; phase 2 gets
  // whatever depth the total allows. Phase-1 depth beyond totalLimit - 4
  // leaves too little for phase 2.
  for (let d1 = prune1(tw, fl, sl); d1 <= totalLimit - 4; d1++) {
    if (aborted) break;
    if (dfs1(tw, fl, sl, c8, c4, c4b, par, 0, d1, totalLimit, 6)) return foundMoves.slice();
  }
  return null;
}

// ---------------------------------------------------------------------------
// Whole-cube rotation (the r7 lever). A rotation is a face relabeling: the
// face permutation RP says old face f's stickers now sit on face RP[f]
// (RP[0] = which face the old U stickers end up on, and so on). Three
// axes are used: the default U/D axis, the R/L axis (new U = old R, a
// quarter turn about the F-B axis), and the F/B axis (new U = old F, a
// quarter turn about the R-L axis). The 54-facelet permutation is built
// from the corner/edge position tables: each corner/edge position maps to
// the position whose face set is the rotated face set, with the slot whose
// face maps to the target face. Positions permute AND colour letters
// rename (a sticker that was on face f is now on face RP[f], so its
// letter becomes RP[f]); without the rename the centres are wrong and the
// rotated string is not a cube at all. A move relabels through the same
// face map, which preserves its power and therefore its length exactly:
// a solution of the rotated cube, relabeled back through the inverse face
// permutation, is a solution of the original cube with the same length.
// This construction was verified against the kit's own cube model before
// this file was written (rotated solved stays solved, roundtrips recover
// every practice cube, a relabeled inverse scramble solves the rotated
// cube and the back-map solves the original).
const FACES = "URFDLB";
const RPS = [
  [0, 1, 2, 3, 4, 5],
  [4, 0, 2, 1, 3, 5],
  [5, 1, 0, 2, 4, 3],
];
function invFacePerm(p) {
  const q = new Array(6);
  for (let i = 0; i < 6; i++) q[p[i]] = i;
  return q;
}
function buildFaceletPerm(RP) {
  const perm = new Array(54).fill(-1);
  const keyOf = (faces) => faces.slice().sort((a, b) => a - b).join(",");
  const cornerBySet = new Map();
  const edgeBySet = new Map();
  for (let i = 0; i < 8; i++) cornerBySet.set(keyOf(CORNER_FACELET[i].map((p) => (p / 9) | 0)), i);
  for (let i = 0; i < 12; i++) edgeBySet.set(keyOf(EDGE_FACELET[i].map((p) => (p / 9) | 0)), i);
  for (let i = 0; i < 8; i++) {
    const tgtFaces = CORNER_FACELET[i].map((p) => RP[(p / 9) | 0]);
    const j = cornerBySet.get(keyOf(tgtFaces));
    for (let t = 0; t < 3; t++) {
      const g = (CORNER_FACELET[j][t] / 9) | 0;
      let s = -1;
      for (let k = 0; k < 3; k++) if (RP[(CORNER_FACELET[i][k] / 9) | 0] === g) s = k;
      perm[CORNER_FACELET[j][t]] = CORNER_FACELET[i][s];
    }
  }
  for (let i = 0; i < 12; i++) {
    const tgtFaces = EDGE_FACELET[i].map((p) => RP[(p / 9) | 0]);
    const j = edgeBySet.get(keyOf(tgtFaces));
    for (let t = 0; t < 2; t++) {
      const g = (EDGE_FACELET[j][t] / 9) | 0;
      let s = -1;
      for (let k = 0; k < 2; k++) if (RP[(EDGE_FACELET[i][k] / 9) | 0] === g) s = k;
      perm[EDGE_FACELET[j][t]] = EDGE_FACELET[i][s];
    }
  }
  for (let f = 0; f < 6; f++) perm[RP[f] * 9 + 4] = f * 9 + 4;
  return perm;
}
function rotateFacelets(s, perm, RP) {
  const out = new Array(54);
  for (let i = 0; i < 54; i++) {
    const c = s[perm[i]];
    out[i] = FACES[RP[FACES.indexOf(c)]];
  }
  return out.join("");
}
function relabelMoves(moves, M) {
  return moves.map((m) => M[(m / 3) | 0] * 3 + (m % 3));
}
const AXIS_PERM = RPS.map(buildFaceletPerm);
const AXIS_INV = RPS.map(invFacePerm);

// ---------------------------------------------------------------------------
// Driver. Read every instance, guarantee an answer on the default axis,
// then improve: each round targets one total length and tries, for every
// cube still longer than it, each axis in turn until one axis finds it.
// The shortest solution per cube wins; ties keep the earlier axis.
const ids = readdirSync(INPUT_DIR)
  .filter((d) => /^i\d+$/.test(d))
  .sort();
const cubes = ids.map((id) => ({
  id,
  facelets: readFileSync(join(INPUT_DIR, id, "cube.txt"), "utf8").replace(/[^URFDLB]/g, ""),
}));
const best = new Map();

// Safety pass, default axis only: r6 measured it cheap (~2.6M nodes for
// all ten 20s), and it guarantees every cube an answer.
for (const c of cubes) {
  const cube = fromFacelets(c.facelets);
  let found = null;
  for (const [total, budget] of SAFETY_TRIES) {
    if (nodes >= GLOBAL_NODE_CAP) break;
    found = searchTotal(cube, total, Math.min(budget, GLOBAL_NODE_CAP - nodes));
    if (found) break;
  }
  best.set(c.id, found);
}

// Improvement rounds across the three axes.
const triedBudget = new Map();
for (const round of IMPROVE_ROUNDS) {
  if (nodes >= GLOBAL_NODE_CAP) break;
  const order = cubes.slice().sort((a, b) => {
    const la = best.get(a.id) ? best.get(a.id).length : 99;
    const lb = best.get(b.id) ? best.get(b.id).length : 99;
    return lb - la || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  });
  for (const c of order) {
    if (nodes >= GLOBAL_NODE_CAP) break;
    const cur = best.get(c.id);
    // One step at a time: only a cube exactly one move above the target
    // attempts it. A longer cube must earn the intermediate length first.
    if (!cur || cur.length !== round.total + 1) continue;
    for (const ax of round.axes) {
      if (nodes >= GLOBAL_NODE_CAP) break;
      const key = c.id + "|" + ax + "|" + round.total;
      if ((triedBudget.get(key) || 0) >= round.budget) continue;
      const budget = Math.min(round.budget, GLOBAL_NODE_CAP - nodes);
      if (budget <= 0) break;
      triedBudget.set(key, round.budget);
      const rotCube = fromFacelets(rotateFacelets(c.facelets, AXIS_PERM[ax], RPS[ax]));
      const sol = searchTotal(rotCube, round.total, budget);
      if (sol) {
        const orig = relabelMoves(sol, AXIS_INV[ax]);
        const prev = best.get(c.id);
        if (!prev || orig.length < prev.length) best.set(c.id, orig);
        break;
      }
    }
  }
}

// Verify each solution against the original cube, then write it.
mkdirSync(OUTPUT_DIR, { recursive: true });
for (const c of cubes) {
  const moves = best.get(c.id);
  let text = "";
  if (moves) {
    const end = applyMoves(fromFacelets(c.facelets), moves);
    if (isSolved(end)) text = moves.map((m) => MOVE_NAMES[m]).join(" ");
  }
  mkdirSync(join(OUTPUT_DIR, c.id), { recursive: true });
  writeFileSync(join(OUTPUT_DIR, c.id, "solution.txt"), text + "\n");
}
