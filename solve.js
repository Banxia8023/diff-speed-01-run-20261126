// A faster drop-in for makefun-diff 1.0.0: run(input) returns exactly makefun-diff's
// patch of { old, new }, as one JSON string, and nothing else.
//
// The answers are identical by construction: the same common prefix and suffix are
// trimmed, then the same Myers greedy search runs between them (furthest into the old
// text on each diagonal, the deletion when a deletion and an insertion reach the same
// point, no move past either text's end, no edge diagonal pruned, every run of equal
// lines followed as far as it goes, the first path to reach both ends wins), and the
// same patch is laid out from the same runs (3 kept lines of context, runs at most 6
// kept lines apart sharing a hunk, deletions before insertions, a line with no final
// newline written with one and followed by "%").
//
// The speed comes from four changes, none of which touches the result:
//  - Lines are interned to small integer ids (one Map per case, shared by both
//    texts; the id carries a bit for whether the line ends in "\n", so id equality
//    is line equality, exactly). Every comparison inside the search is then one
//    integer compare instead of a string compare, and no line string is ever rebuilt.
//  - The middle regions are copied into fresh zero-offset Int32Arrays, so the
//    search's indexed reads need no base offset.
//  - The search runs on flat Int32Array rows, one per depth, with the two edge
//    diagonals handled outside the inner loop (each has only one candidate) and no
//    fill: every slot the backtrack reads is written explicitly, and the slots it
//    never reads are never touched. No object is allocated inside the search loop.
//  - The rows are taken from a pool of scratch buffers reused across cases. A buffer
//    holds only the current case's rows: each row's every even slot is written by
//    this case's forward pass before the backtrack reads it, and odd slots are never
//    read, so no case's data, answer, or line id survives into the next case. The
//    pool is memory reuse, not a cache; each case is answered alone.

const FORMAT = 'makefun-diff/1';
const CONTEXT = 3;

const KEEP = 0;
const DEL = 1;
const INS = 2;

/** Scratch row buffers, pooled across cases (memory reuse, not a cache: see above). */
const rowPool = new Map();
function rowBuf(len) {
  let buf = rowPool.get(len);
  if (buf === undefined) {
    buf = new Int32Array(len);
    rowPool.set(len, buf);
  }
  return buf;
}

/** Split a text into its lines: the raw parts (no "\n" rebuilt) and one id per line. */
function tokenize(text, intern) {
  const parts = text.split('\n');
  const last = parts.length - 1;
  const count = last + (parts[last] !== '' ? 1 : 0);
  const ids = new Int32Array(count);
  for (let i = 0; i < count; i++) {
    const part = parts[i];
    let base = intern.get(part);
    if (base === undefined) {
      base = intern.size;
      intern.set(part, base);
    }
    // The low bit is whether the line ends in "\n": every line but possibly the
    // last one does, and the last one does exactly when the text ends in "\n".
    ids[i] = (base << 1) | (i < last ? 1 : (text.charCodeAt(text.length - 1) === 10 ? 1 : 0));
  }
  return { parts, ids, count };
}

/** The runs of the edit script of A[0..n) into B[0..m), in order. */
function editRuns(A, B, n, m) {
  const kStar = n - m;
  // V[d][k], the old lines consumed by the furthest path of d edits on diagonal k.
  // Row d lives in an Int32Array of length 2d + 1 at index k + d; only even indices
  // hold paths, the rest stay unwritten and are never read.
  const V = [];
  // d = 0: the snake from the first lines.
  let x = 0;
  let y = 0;
  while (x < n && y < m && A[x] === B[y]) {
    x++;
    y++;
  }
  const v0 = rowBuf(1);
  v0[0] = x;
  V.push(v0);
  const absKStar = kStar < 0 ? -kStar : kStar;
  let D = 0;
  if (x !== n || y !== m) {
    for (let d = 1; ; d++) {
      const cur = rowBuf(2 * d + 1);
      const prev = V[d - 1];
      // k = -d: the insertion only, from the (d-1)-path on diagonal k + 1.
      {
        const k = -d;
        const insPrev = prev[0];
        if (insPrev >= 0 && insPrev - k <= m) {
          let xx = insPrev;
          let yy = xx - k;
          while (xx < n && yy < m && A[xx] === B[yy]) {
            xx++;
            yy++;
          }
          cur[0] = xx;
        } else {
          cur[0] = -1;
        }
      }
      // The interior diagonals: both candidates exist in range.
      for (let k = -d + 2, j = 2; k <= d - 2; k += 2, j += 2) {
        const delPrev = prev[j - 2];
        const insPrev = prev[j];
        // A move past the end of either text is no candidate.
        const canDel = delPrev >= 0 && delPrev < n;
        const canIns = insPrev >= 0 && insPrev - k <= m;
        if (!canDel && !canIns) {
          cur[j] = -1;
          continue;
        }
        let xx;
        if (canDel && (!canIns || delPrev + 1 >= insPrev)) xx = delPrev + 1;
        else xx = insPrev;
        let yy = xx - k;
        while (xx < n && yy < m && A[xx] === B[yy]) {
          xx++;
          yy++;
        }
        cur[j] = xx;
      }
      // k = d: the deletion only, from the (d-1)-path on diagonal k - 1.
      {
        const k = d;
        const j = 2 * d;
        const delPrev = prev[j - 2];
        if (delPrev >= 0 && delPrev < n) {
          let xx = delPrev + 1;
          let yy = xx - k;
          while (xx < n && yy < m && A[xx] === B[yy]) {
            xx++;
            yy++;
          }
          cur[j] = xx;
        } else {
          cur[j] = -1;
        }
      }
      V.push(cur);
      if (d >= absKStar && ((d - kStar) & 1) === 0 && cur[kStar + d] === n) {
        D = d;
        break;
      }
    }
  }

  // Backtrack from the end, reading the recorded rows: at depth d the path's
  // pre-snake point is the chosen (d-1)-path's far point (plus one old line for a
  // deletion), the snake between it and the recorded point is kept lines, and the
  // forward rule, recomputed from the same rows, says which edit the step was.
  const runsRev = [];
  const pushRun = (kind, count) => {
    if (count === 0) return;
    const last = runsRev[runsRev.length - 1];
    if (last !== undefined && last.kind === kind) last.count += count;
    else runsRev.push({ kind, count });
  };
  x = n;
  y = m;
  let k = kStar;
  for (let d = D; d >= 1; d--) {
    const prev = V[d - 1];
    const j = k + d;
    const delPrev = k > -d ? prev[j - 2] : -1;
    const insPrev = k < d ? prev[j] : -1;
    const canDel = delPrev >= 0 && delPrev < n;
    const canIns = insPrev >= 0 && insPrev - k <= m;
    let preX;
    if (canDel && (!canIns || delPrev + 1 >= insPrev)) {
      preX = delPrev + 1;
      pushRun(KEEP, x - preX);
      pushRun(DEL, 1);
      x = preX - 1;
      y = preX - k;
      k--;
    } else {
      preX = insPrev;
      pushRun(KEEP, x - preX);
      pushRun(INS, 1);
      x = preX;
      y = preX - k - 1;
      k++;
    }
  }
  pushRun(KEEP, x);
  runsRev.reverse();
  return runsRev;
}

/** makefun-diff 1.0.0's answer for one case's input. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const intern = new Map();
  const oldT = tokenize(input.old, intern);
  const newT = tokenize(input.new, intern);
  const a = oldT.ids;
  const b = newT.ids;
  const N = oldT.count;
  const M = newT.count;

  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < N && prefix < M && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < N - prefix && suffix < M - prefix && a[N - 1 - suffix] === b[M - 1 - suffix]) suffix++;
  const n = N - prefix - suffix;
  const m = M - prefix - suffix;
  const runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });
  if (n > 0 || m > 0) {
    runs.push(...editRuns(a.slice(prefix, N - suffix), b.slice(prefix, M - suffix), n, m));
  }
  if (suffix > 0) runs.push({ kind: KEEP, count: suffix });

  // The change runs: each a stretch of deletions and insertions between two kept
  // lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r.kind === KEEP) {
      o += r.count;
      p += r.count;
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DEL) {
      c.dels += r.count;
      o += r.count;
      deleted += r.count;
    } else {
      c.ins += r.count;
      p += r.count;
      inserted += r.count;
    }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }

  const oldHasNL = input.old.length > 0 && input.old.charCodeAt(input.old.length - 1) === 10;
  const newHasNL = input.new.length > 0 && input.new.charCodeAt(input.new.length - 1) === 10;
  const out = [`${FORMAT} old=${N} new=${M} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, N - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) {
        out.push('=', oldT.parts[at], at < N - 1 || oldHasNL ? '\n' : '\n%\n');
      }
      for (let i = 0; i < c.dels; i++) {
        const idx = c.o + i;
        out.push('-', oldT.parts[idx], idx < N - 1 || oldHasNL ? '\n' : '\n%\n');
      }
      for (let i = 0; i < c.ins; i++) {
        const idx = c.p + i;
        out.push('+', newT.parts[idx], idx < M - 1 || newHasNL ? '\n' : '\n%\n');
      }
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) {
      out.push('=', oldT.parts[at], at < N - 1 || oldHasNL ? '\n' : '\n%\n');
    }
  }
  return out.join('');
}
