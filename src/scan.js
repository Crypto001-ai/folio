
// Folio image engine: page detection, perspective correction and cleanup modes.
// Everything runs on canvas in the browser.

export function makeCanvas(w, h) {
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

function ctx2d(c, read = false) {
  return c.getContext("2d", { willReadFrequently: read });
}

export function dist(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

// Order 4 points as top-left, top-right, bottom-right, bottom-left.
export function orderCorners(pts) {
  const cx = pts.reduce((s, p) => s + p.x, 0) / pts.length;
  const cy = pts.reduce((s, p) => s + p.y, 0) / pts.length;
  const sorted = [...pts].sort((a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx));
  let start = 0;
  let best = Infinity;
  sorted.forEach((p, i) => {
    const s = p.x + p.y;
    if (s < best) { best = s; start = i; }
  });
  const out = [];
  for (let i = 0; i < sorted.length; i++) out.push(sorted[(start + i) % sorted.length]);
  // clockwise in screen coords: the second point is to the right of the last
  if (out[1].x < out[out.length - 1].x) {
    const rest = out.slice(1).reverse();
    out.splice(1, out.length - 1, ...rest);
  }
  return out;
}

export function polygonArea(pts) {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], q = pts[(i + 1) % pts.length];
    a += p.x * q.y - q.x * p.y;
  }
  return Math.abs(a) / 2;
}

export function isConvex(pts) {
  let sign = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length], c = pts[(i + 2) % pts.length];
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (Math.abs(cross) < 1e-6) continue;
    const s = Math.sign(cross);
    if (sign === 0) sign = s;
    else if (s !== sign) return false;
  }
  return true;
}

/* ------------------------------------------------------- page detection */

function toGray(data, n) {
  const g = new Float32Array(n);
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    g[i] = 0.299 * data[j] + 0.587 * data[j + 1] + 0.114 * data[j + 2];
  }
  return g;
}

function boxBlur(src, w, h, r) {
  r = Math.round(r);
  if (r < 1) return src;
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  const norm = 1 / (2 * r + 1);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let sum = 0;
    for (let x = -r; x <= r; x++) sum += src[row + Math.min(w - 1, Math.max(0, x))];
    for (let x = 0; x < w; x++) {
      tmp[row + x] = sum * norm;
      sum += src[row + Math.min(w - 1, x + r + 1)] - src[row + Math.max(0, x - r)];
    }
  }
  for (let x = 0; x < w; x++) {
    let sum = 0;
    for (let y = -r; y <= r; y++) sum += tmp[Math.min(h - 1, Math.max(0, y)) * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = sum * norm;
      sum += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x];
    }
  }
  return out;
}

function otsu(values) {
  const hist = new Float64Array(256);
  for (let i = 0; i < values.length; i++) hist[Math.max(0, Math.min(255, Math.round(values[i])))]++;
  const total = values.length;
  let sum = 0;
  for (let t = 0; t < 256; t++) sum += t * hist[t];
  let sumB = 0, wB = 0, best = 0, thr = 127;
  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (wB === 0) continue;
    const wF = total - wB;
    if (wF === 0) break;
    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > best) { best = between; thr = t; }
  }
  return thr;
}

function largestComponent(mask, w, h) {
  const labels = new Int32Array(w * h);
  const stack = new Int32Array(w * h);
  let best = null;
  let label = 0;
  for (let i = 0; i < w * h; i++) {
    if (!mask[i] || labels[i]) continue;
    label++;
    let sp = 0;
    stack[sp++] = i;
    labels[i] = label;
    let area = 0;
    const pixels = [];
    while (sp > 0) {
      const p = stack[--sp];
      area++;
      pixels.push(p);
      const x = p % w, y = (p / w) | 0;
      if (x > 0 && mask[p - 1] && !labels[p - 1]) { labels[p - 1] = label; stack[sp++] = p - 1; }
      if (x < w - 1 && mask[p + 1] && !labels[p + 1]) { labels[p + 1] = label; stack[sp++] = p + 1; }
      if (y > 0 && mask[p - w] && !labels[p - w]) { labels[p - w] = label; stack[sp++] = p - w; }
      if (y < h - 1 && mask[p + w] && !labels[p + w]) { labels[p + w] = label; stack[sp++] = p + w; }
    }
    if (!best || area > best.area) best = { label, area, pixels };
  }
  return { labels, best };
}

function morph(mask, w, h, r, dilate) {
  const pass = (src, horizontal) => {
    const out = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let v = dilate ? 0 : 1;
        for (let k = -r; k <= r; k++) {
          const xx = horizontal ? x + k : x;
          const yy = horizontal ? y : y + k;
          if (xx < 0 || yy < 0 || xx >= w || yy >= h) {
            if (!dilate) v = 0;
            continue;
          }
          const s = src[yy * w + xx];
          if (dilate) { if (s) { v = 1; break; } }
          else if (!s) { v = 0; break; }
        }
        out[y * w + x] = v;
      }
    }
    return out;
  };
  return pass(pass(mask, true), false);
}

const closeMask = (m, w, h, r) => morph(morph(m, w, h, r, true), w, h, r, false);
const openMask = (m, w, h, r) => morph(morph(m, w, h, r, false), w, h, r, true);

function convexHull(points) {
  const pts = points.slice().sort((a, b) => a.x - b.x || a.y - b.y);
  if (pts.length < 3) return pts;
  const cross = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

function perpDist(p, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  return Math.abs(dy * p.x - dx * p.y + b.x * a.y - b.y * a.x) / len;
}

function simplifyOpen(pts, eps) {
  if (pts.length < 3) return pts;
  let maxD = 0, idx = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const d = perpDist(pts[i], pts[0], pts[pts.length - 1]);
    if (d > maxD) { maxD = d; idx = i; }
  }
  if (maxD > eps) {
    const left = simplifyOpen(pts.slice(0, idx + 1), eps);
    const right = simplifyOpen(pts.slice(idx), eps);
    return left.slice(0, -1).concat(right);
  }
  return [pts[0], pts[pts.length - 1]];
}

// Largest-area quadrilateral whose vertices are hull points (hull is convex,
// so the max-area inscribed quad always uses hull vertices).
function hullToQuad(hull) {
  const n = hull.length;
  if (n < 4) return null;
  if (n === 4) return hull;
  let pts = hull;
  if (n > 70) {
    const step = n / 70;
    pts = [];
    for (let i = 0; i < 70; i++) pts.push(hull[Math.floor(i * step)]);
  }
  const m = pts.length;
  let best = null, bestA = -1;
  for (let a = 0; a < m - 3; a++)
    for (let b = a + 1; b < m - 2; b++)
      for (let c = b + 1; c < m - 1; c++)
        for (let d = c + 1; d < m; d++) {
          const q = [pts[a], pts[b], pts[c], pts[d]];
          const area = polygonArea(q);
          if (area > bestA) { bestA = area; best = q; }
        }
  return best;
}

function quadScore(quad, compArea, w, h) {
  if (!quad || quad.length !== 4 || !isConvex(quad)) return -1;
  const area = polygonArea(quad);
  const frac = area / (w * h);
  if (frac < 0.12 || frac > 0.985) return -1;
  const fill = compArea / area;
  if (fill < 0.82 || fill > 1.1) return -1;
  const sides = quad.map((p, i) => dist(p, quad[(i + 1) % 4]));
  if (Math.min(...sides) < 0.12 * Math.max(w, h)) return -1;
  return frac * Math.min(fill, 1 / fill);
}

function quadFromMask(mask, w, h) {
  let m = closeMask(mask, w, h, 2);
  m = openMask(m, w, h, 1);
  const { labels, best } = largestComponent(m, w, h);
  if (!best) return null;
  const pts = [];
  for (const p of best.pixels) {
    const x = p % w, y = (p / w) | 0;
    const edge = x === 0 || y === 0 || x === w - 1 || y === h - 1 ||
      labels[p - 1] !== best.label || labels[p + 1] !== best.label ||
      labels[p - w] !== best.label || labels[p + w] !== best.label;
    if (edge) pts.push({ x, y });
  }
  if (pts.length < 4) return null;
  const quad = hullToQuad(convexHull(pts));
  const score = quadScore(quad, best.area, w, h);
  if (score < 0) return null;
  return { quad: orderCorners(quad), score };
}

/**
 * Detect the page or board in a photo.
 * Returns { corners: [{x,y} x4] in source pixels (tl, tr, br, bl), found }.
 */
export function detectPage(source) {
  const sw = source.width, sh = source.height;
  const scale = Math.min(1, 420 / Math.max(sw, sh));
  const w = Math.max(8, Math.round(sw * scale));
  const h = Math.max(8, Math.round(sh * scale));
  const c = makeCanvas(w, h);
  const ctx = ctx2d(c, true);
  ctx.drawImage(source, 0, 0, w, h);
  const img = ctx.getImageData(0, 0, w, h).data;
  const n = w * h;
  const gray = boxBlur(toGray(img, n), w, h, 2);

  // "whiteness": bright and low saturation. Good for paper and whiteboards.
  const white = new Float32Array(n);
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    const r = img[j], g = img[j + 1], b = img[j + 2];
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    const sat = mx === 0 ? 0 : (mx - mn) / mx;
    white[i] = gray[i] * (1 - 0.8 * sat);
  }

  const masks = [];
  const tw = otsu(white);
  const mWhite = new Uint8Array(n);
  for (let i = 0; i < n; i++) mWhite[i] = white[i] > tw ? 1 : 0;
  masks.push(mWhite);

  const tg = otsu(gray);
  const mBright = new Uint8Array(n);
  const mDark = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    mBright[i] = gray[i] > tg ? 1 : 0;
    mDark[i] = gray[i] <= tg ? 1 : 0;
  }
  masks.push(mBright, mDark);

  const candidates = [];
  masks.forEach((mask, mi) => {
    const res = quadFromMask(mask, w, h);
    if (res) { res.mask = ["white", "bright", "dark"][mi]; candidates.push(res); }
  });

  if (candidates.length) {
    candidates.sort((a, b) => b.score - a.score);
    let quad = candidates[0].quad;
    const mag = sobelMag(boxBlur(gray, w, h, 1), w, h);
    const ms = Float32Array.from(mag).sort();
    const edgeThr = Math.max(60, ms[Math.floor(ms.length * 0.93)]) * 0.6;
    const refined = refineWithLines(quad, mag, w, h, edgeThr);
    if (refined) quad = refined;
    const corners = quad.map((p) => ({
      x: Math.min(sw, Math.max(0, (p.x + 0.5) / scale)),
      y: Math.min(sh, Math.max(0, (p.y + 0.5) / scale)),
    }));
    return { corners, found: true };
  }

  const ix = sw * 0.04, iy = sh * 0.04;
  return {
    corners: [
      { x: ix, y: iy },
      { x: sw - ix, y: iy },
      { x: sw - ix, y: sh - iy },
      { x: ix, y: sh - iy },
    ],
    found: false,
  };
}


/* ------------------------- edge / Hough refinement ------------------------- */

function sobelMag(gray, w, h) {
  const m = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const gx = -gray[i - w - 1] - 2 * gray[i - 1] - gray[i + w - 1] + gray[i - w + 1] + 2 * gray[i + 1] + gray[i + w + 1];
      const gy = -gray[i - w - 1] - 2 * gray[i - w] - gray[i - w + 1] + gray[i + w - 1] + 2 * gray[i + w] + gray[i + w + 1];
      m[i] = Math.hypot(gx, gy);
    }
  }
  return m;
}

// Find strong straight lines with a Hough transform. Lines are x*cos(t) + y*sin(t) = rho.
function houghLines(mag, w, h, maxLines = 40) {
  const sorted = Float32Array.from(mag).sort();
  const thr = Math.max(60, sorted[Math.floor(sorted.length * 0.93)]);
  const step = 1;
  const nT = 180;
  const diag = Math.ceil(Math.hypot(w, h));
  const nR = 2 * diag + 1;
  const acc = new Float32Array(nT * nR);
  const cos = new Float32Array(nT), sin = new Float32Array(nT);
  for (let t = 0; t < nT; t++) { cos[t] = Math.cos((t * Math.PI) / 180); sin[t] = Math.sin((t * Math.PI) / 180); }
  const pts = [];
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const v = mag[i];
      if (v < thr) continue;
      // non-maximum suppression is skipped; weight by magnitude
      pts.push(x, y, v);
    }
  }
  for (let p = 0; p < pts.length; p += 3) {
    const x = pts[p], y = pts[p + 1], v = pts[p + 2];
    for (let t = 0; t < nT; t += step) {
      const r = Math.round(x * cos[t] + y * sin[t]) + diag;
      acc[t * nR + r] += v;
    }
  }
  const peaks = [];
  for (let t = 0; t < nT; t++) {
    for (let r = 1; r < nR - 1; r++) {
      const v = acc[t * nR + r];
      if (v <= 0) continue;
      let isMax = true;
      for (let dt = -4; dt <= 4 && isMax; dt++) {
        const tt = (t + dt + nT) % nT;
        for (let dr = -8; dr <= 8; dr++) {
          if (dt === 0 && dr === 0) continue;
          const rr = r + dr;
          if (rr < 0 || rr >= nR) continue;
          if (acc[tt * nR + rr] > v) { isMax = false; break; }
        }
      }
      if (isMax) peaks.push({ theta: t, rho: r - diag, votes: v });
    }
  }
  peaks.sort((a, b) => b.votes - a.votes);
  return { lines: peaks.slice(0, maxLines), thr };
}

function lineIntersect(l1, l2) {
  const a1 = Math.cos((l1.theta * Math.PI) / 180), b1 = Math.sin((l1.theta * Math.PI) / 180);
  const a2 = Math.cos((l2.theta * Math.PI) / 180), b2 = Math.sin((l2.theta * Math.PI) / 180);
  const det = a1 * b2 - a2 * b1;
  if (Math.abs(det) < 1e-6) return null;
  return { x: (l1.rho * b2 - l2.rho * b1) / det, y: (a1 * l2.rho - a2 * l1.rho) / det };
}

function angleDiff(a, b) {
  let d = Math.abs(a - b) % 180;
  if (d > 90) d = 180 - d;
  return d;
}

// Share of sampled points along a segment that sit on a strong edge.
function sideSupport(mag, w, h, thr, p, q) {
  const len = dist(p, q);
  const n = Math.max(8, Math.round(len));
  let hit = 0, total = 0;
  // ignore the ends, corners are often rounded or covered
  for (let i = 0; i <= n; i++) {
    const t = 0.06 + 0.88 * (i / n);
    const x = p.x + (q.x - p.x) * t;
    const y = p.y + (q.y - p.y) * t;
    total++;
    let best = 0;
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        const xx = Math.round(x + dx), yy = Math.round(y + dy);
        if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
        const v = mag[yy * w + xx];
        if (v > best) best = v;
      }
    }
    if (best >= thr) hit++;
  }
  return hit / total;
}

function refineWithLines(quad, mag, w, h, thr) {
  const { lines } = houghLines(mag, w, h, 60);
  if (lines.length < 4) return null;
  const sides = [];
  for (let i = 0; i < 4; i++) {
    const p = quad[i], q = quad[(i + 1) % 4];
    const sideAngle = ((Math.atan2(q.y - p.y, q.x - p.x) * 180) / Math.PI + 90 + 360) % 180; // normal angle
    const mx = (p.x + q.x) / 2, my = (p.y + q.y) / 2;
    const cands = [];
    for (const l of lines) {
      if (angleDiff(l.theta, sideAngle) > 14) continue;
      const d = Math.abs(mx * Math.cos((l.theta * Math.PI) / 180) + my * Math.sin((l.theta * Math.PI) / 180) - l.rho);
      if (d > Math.max(w, h) * 0.12) continue;
      cands.push({ ...l, d });
    }
    cands.sort((a, b) => b.votes - a.votes);
    const top = cands.slice(0, 5);
    const theta = ((sideAngle % 180) + 180) % 180;
    const rho = mx * Math.cos((theta * Math.PI) / 180) + my * Math.sin((theta * Math.PI) / 180);
    top.push({ theta, rho, votes: 0, d: 0, fallback: true });
    sides.push(top);
  }
  if (sides.some((s) => s.length === 0)) return null;

  const baseSupport = [0, 1, 2, 3].map((i) => sideSupport(mag, w, h, thr, quad[i], quad[(i + 1) % 4]));
  const baseScore = baseSupport.reduce((a, b) => a + b, 0);
  let best = null, bestScore = baseScore + 0.15;
  const idx = [0, 0, 0, 0];
  const baseArea = polygonArea(quad);

  const tryCombo = () => {
    const chosen = sides.map((s, i) => s[idx[i]]);
    const corners = [];
    for (let i = 0; i < 4; i++) {
      // corner i is intersection of side i-1 and side i
      const pt = lineIntersect(chosen[(i + 3) % 4], chosen[i]);
      if (!pt) return;
      if (pt.x < -w * 0.05 || pt.y < -h * 0.05 || pt.x > w * 1.05 || pt.y > h * 1.05) return;
      corners.push(pt);
    }
    if (!isConvex(corners)) return;
    const area = polygonArea(corners);
    if (area < baseArea * 0.6 || area > baseArea * 1.25) return;
    // corners should stay near the original corners
    const ordered = orderCorners(corners);
    const oq = orderCorners(quad);
    for (let i = 0; i < 4; i++) if (dist(ordered[i], oq[i]) > Math.max(w, h) * 0.16) return;
    const sup = [0, 1, 2, 3].map((i) => sideSupport(mag, w, h, thr, ordered[i], ordered[(i + 1) % 4]));
    if (Math.min(...sup) < 0.45) return;
    const score = sup.reduce((a, b) => a + b, 0);
    if (score > bestScore) { bestScore = score; best = ordered; }
  };
  for (idx[0] = 0; idx[0] < sides[0].length; idx[0]++)
    for (idx[1] = 0; idx[1] < sides[1].length; idx[1]++)
      for (idx[2] = 0; idx[2] < sides[2].length; idx[2]++)
        for (idx[3] = 0; idx[3] < sides[3].length; idx[3]++) tryCombo();
  return best;
}

/* ------------------------------------------------ perspective correction */

function solveHomography(dst, src) {
  const A = [];
  const b = [];
  for (let i = 0; i < 4; i++) {
    const { x, y } = dst[i];
    const u = src[i].x, v = src[i].y;
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
  }
  const n = 8;
  for (let col = 0; col < n; col++) {
    let piv = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(A[r][col]) > Math.abs(A[piv][col])) piv = r;
    [A[col], A[piv]] = [A[piv], A[col]];
    [b[col], b[piv]] = [b[piv], b[col]];
    const d = A[col][col] || 1e-12;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = A[r][col] / d;
      if (f === 0) continue;
      for (let k = col; k < n; k++) A[r][k] -= f * A[col][k];
      b[r] -= f * b[col];
    }
  }
  const hs = b.map((v, i) => v / (A[i][i] || 1e-12));
  return [...hs, 1];
}

export function quadSize(corners) {
  const [tl, tr, br, bl] = corners;
  return {
    width: Math.max(dist(tl, tr), dist(bl, br)),
    height: Math.max(dist(tl, bl), dist(tr, br)),
  };
}

/** Warp the quad in source into a straight rectangle. */
export function warpPerspective(source, corners, maxSide = 2200) {
  const { width, height } = quadSize(corners);
  const s = Math.min(1, maxSide / Math.max(width, height));
  const ow = Math.max(2, Math.round(width * s));
  const oh = Math.max(2, Math.round(height * s));

  const srcC = makeCanvas(source.width, source.height);
  const sctx = ctx2d(srcC, true);
  sctx.drawImage(source, 0, 0);
  const src = sctx.getImageData(0, 0, source.width, source.height).data;
  const sw = source.width, sh = source.height;

  const H = solveHomography(
    [{ x: 0, y: 0 }, { x: ow, y: 0 }, { x: ow, y: oh }, { x: 0, y: oh }],
    corners
  );

  const out = makeCanvas(ow, oh);
  const octx = ctx2d(out);
  const img = octx.createImageData(ow, oh);
  const o = img.data;
  for (let y = 0; y < oh; y++) {
    const yy = y + 0.5;
    for (let x = 0; x < ow; x++) {
      const xx = x + 0.5;
      const den = H[6] * xx + H[7] * yy + H[8];
      let u = (H[0] * xx + H[1] * yy + H[2]) / den - 0.5;
      let v = (H[3] * xx + H[4] * yy + H[5]) / den - 0.5;
      u = Math.min(sw - 1.001, Math.max(0, u));
      v = Math.min(sh - 1.001, Math.max(0, v));
      const x0 = Math.floor(u), y0 = Math.floor(v);
      const fx = u - x0, fy = v - y0;
      const i00 = (y0 * sw + x0) * 4;
      const i10 = i00 + 4;
      const i01 = i00 + sw * 4;
      const i11 = i01 + 4;
      const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;
      const k = (y * ow + x) * 4;
      for (let ch = 0; ch < 3; ch++) {
        o[k + ch] = src[i00 + ch] * w00 + src[i10 + ch] * w10 + src[i01 + ch] * w01 + src[i11 + ch] * w11;
      }
      o[k + 3] = 255;
    }
  }
  octx.putImageData(img, 0, 0);
  return out;
}

/* ------------------------------------------------------------- cleanup */

function luminanceMap(data, n) {
  const L = new Float32Array(n);
  for (let i = 0, j = 0; i < n; i++, j += 4) L[i] = 0.299 * data[j] + 0.587 * data[j + 1] + 0.114 * data[j + 2];
  return L;
}

function percentile(arr, p) {
  const sample = [];
  const step = Math.max(1, Math.floor(arr.length / 20000));
  for (let i = 0; i < arr.length; i += step) sample.push(arr[i]);
  sample.sort((a, b) => a - b);
  return sample[Math.min(sample.length - 1, Math.floor(p * sample.length))];
}

// Background brightness estimate: downscale, take a local max (light boards) or
// min (dark boards) so writing is ignored, blur, and scale back up.
function backgroundEstimate(L, w, h, useMin) {
  const ds = Math.max(1, Math.round(Math.max(w, h) / 400));
  const dw = Math.ceil(w / ds), dh = Math.ceil(h / ds);
  const small = new Float32Array(dw * dh);
  for (let y = 0; y < dh; y++) {
    for (let x = 0; x < dw; x++) {
      let sum = 0, cnt = 0;
      for (let yy = y * ds; yy < Math.min(h, y * ds + ds); yy++)
        for (let xx = x * ds; xx < Math.min(w, x * ds + ds); xx++) { sum += L[yy * w + xx]; cnt++; }
      small[y * dw + x] = sum / cnt;
    }
  }
  const rr = Math.max(2, Math.round(Math.max(dw, dh) / 24));
  const ext = new Float32Array(dw * dh);
  for (let y = 0; y < dh; y++) {
    for (let x = 0; x < dw; x++) {
      let m = useMin ? 255 : 0;
      for (let yy = Math.max(0, y - rr); yy <= Math.min(dh - 1, y + rr); yy++) {
        for (let xx = Math.max(0, x - rr); xx <= Math.min(dw - 1, x + rr); xx++) {
          const v = small[yy * dw + xx];
          if (useMin ? v < m : v > m) m = v;
        }
      }
      ext[y * dw + x] = m;
    }
  }
  const blurred = boxBlur(boxBlur(ext, dw, dh, rr / 2), dw, dh, rr / 2);
  const bg = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const fy = Math.min(dh - 1, Math.max(0, (y + 0.5) / ds - 0.5));
    const y0 = Math.floor(fy), y1 = Math.min(dh - 1, y0 + 1), ty = fy - y0;
    for (let x = 0; x < w; x++) {
      const fx = Math.min(dw - 1, Math.max(0, (x + 0.5) / ds - 0.5));
      const x0 = Math.floor(fx), x1 = Math.min(dw - 1, x0 + 1), tx = fx - x0;
      const a = blurred[y0 * dw + x0] * (1 - tx) + blurred[y0 * dw + x1] * tx;
      const b = blurred[y1 * dw + x0] * (1 - tx) + blurred[y1 * dw + x1] * tx;
      bg[y * w + x] = a * (1 - ty) + b * ty;
    }
  }
  return bg;
}

/** Guess the cleanup mode from the straightened page. */
export function guessMode(canvas) {
  const w = canvas.width, h = canvas.height;
  const c = makeCanvas(Math.min(240, w), Math.round(Math.min(240, w) * h / w));
  const ctx = ctx2d(c, true);
  ctx.drawImage(canvas, 0, 0, c.width, c.height);
  const L = luminanceMap(ctx.getImageData(0, 0, c.width, c.height).data, c.width * c.height);
  if (percentile(L, 0.5) < 110) return "chalkboard";
  return w >= h * 1.05 ? "whiteboard" : "notes";
}

/**
 * Apply a cleanup mode to a straightened page.
 * mode: whiteboard | chalkboard | notes | color | original
 * strength: 0..100
 */
export function enhance(srcCanvas, mode, strength = 60, grayscale = false) {
  const w = srcCanvas.width, h = srcCanvas.height;
  const out = makeCanvas(w, h);
  const ctx = ctx2d(out, true);
  ctx.drawImage(srcCanvas, 0, 0);
  if (mode === "original" && !grayscale) return out;
  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  const n = w * h;
  const L = luminanceMap(d, n);
  const s = Math.max(0, Math.min(100, strength)) / 100;

  if (mode === "original") {
    for (let i = 0, j = 0; i < n; i++, j += 4) d[j] = d[j + 1] = d[j + 2] = L[i];
    ctx.putImageData(img, 0, 0);
    return out;
  }

  if (mode === "chalkboard") {
    const bg = backgroundEstimate(L, w, h, true);
    const diff = new Float32Array(n);
    for (let i = 0; i < n; i++) diff[i] = Math.max(0, L[i] - bg[i]);
    const hi = Math.max(24, percentile(diff, 0.985));
    const cut = 0.14 - 0.08 * s;
    const gamma = 0.75 - 0.3 * s;
    for (let i = 0, j = 0; i < n; i++, j += 4) {
      let t = diff[i] / hi;
      t = Math.max(0, Math.min(1, (t - cut) / (1 - cut)));
      t = Math.pow(t, gamma);
      const v = 255 * (1 - t);
      if (grayscale || t < 0.04) {
        d[j] = d[j + 1] = d[j + 2] = v;
      } else {
        // keep a hint of coloured chalk
        const lum = Math.max(1, L[i]);
        const mix = 0.6;
        for (let ch = 0; ch < 3; ch++) {
          const col = Math.min(255, (d[j + ch] / lum) * (255 - 150 * t));
          d[j + ch] = col * (1 - mix) + v * mix;
        }
      }
    }
    ctx.putImageData(img, 0, 0);
    return out;
  }

  const bg = backgroundEstimate(L, w, h, false);
  let whitePoint, blackPoint, satBoost;
  if (mode === "whiteboard") {
    whitePoint = 0.9 - 0.08 * s; blackPoint = 0.45 + 0.2 * s; satBoost = 1.45;
  } else if (mode === "notes") {
    whitePoint = 0.9 - 0.06 * s; blackPoint = 0.32 + 0.25 * s; satBoost = 1.15;
  } else {
    whitePoint = 0.98; blackPoint = 0.12 + 0.1 * s; satBoost = 1.05;
  }

  for (let i = 0, j = 0; i < n; i++, j += 4) {
    const ratio = L[i] / Math.max(1, bg[i]);
    let t = (ratio - blackPoint) / (whitePoint - blackPoint);
    t = Math.max(0, Math.min(1, t));
    t = t * t * (3 - 2 * t);
    const target = 255 * t;
    if (grayscale) {
      d[j] = d[j + 1] = d[j + 2] = target;
      continue;
    }
    const lum = Math.max(1, L[i]);
    const k = target / lum;
    const satScale = t > 0.94 ? 0 : satBoost;
    for (let ch = 0; ch < 3; ch++) {
      const col = d[j + ch] * k;
      d[j + ch] = Math.max(0, Math.min(255, target + (col - target) * satScale));
    }
  }
  ctx.putImageData(img, 0, 0);
  return out;
}

/** Rotate a canvas by 0, 90, 180 or 270 degrees clockwise. */
export function rotateCanvas(src, deg) {
  deg = ((deg % 360) + 360) % 360;
  if (deg === 0) return src;
  const swap = deg === 90 || deg === 270;
  const out = makeCanvas(swap ? src.height : src.width, swap ? src.width : src.height);
  const ctx = ctx2d(out);
  ctx.translate(out.width / 2, out.height / 2);
  ctx.rotate((deg * Math.PI) / 180);
  ctx.drawImage(src, -src.width / 2, -src.height / 2);
  return out;
}

/** Load a File/Blob into a canvas, respecting EXIF orientation. */
export async function loadImageFile(file) {
  let bmp;
  try {
    bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    bmp = await createImageBitmap(file);
  }
  const maxSide = 3200;
  const s = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
  const c = makeCanvas(bmp.width * s, bmp.height * s);
  ctx2d(c).drawImage(bmp, 0, 0, c.width, c.height);
  if (bmp.close) bmp.close();
  return c;
}

