// The lettering microphone: words set in a block alphabet that fills the
// capsule of a microphone, row by row. Letters are solid blocks told apart by
// thin slits, like the slots of a microphone grille.
//
// Pure geometry without any DOM access: build.mjs draws the resting state into
// the HTML, demo.js redraws it in the browser while a sound plays.

// Every letter lives in a unit box (x right, y down).
//   w      width relative to a normal letter
//   slits  polylines, drawn as thin lines in the background colour
//   gaps   polygons, filled with the background colour
//   round  corners to round: 1 top left, 2 top right, 4 bottom right, 8 bottom left
export const GLYPHS = {
  A: { round: 3, slits: [[[0.5, 1], [0.5, 0.7]], [[0.5, 0.28], [0.5, 0.46]]] },
  B: { round: 6, slits: [[[0.4, 0.29], [0.62, 0.29]], [[0.4, 0.71], [0.62, 0.71]], [[1, 0.5], [0.82, 0.5]]] },
  C: { round: 15, slits: [[[1, 0.5], [0.46, 0.5]]] },
  D: { round: 6, slits: [[[0.46, 0.3], [0.46, 0.7]]] },
  E: { slits: [[[1, 0.34], [0.44, 0.34]], [[1, 0.66], [0.44, 0.66]]] },
  F: { slits: [[[1, 0.34], [0.46, 0.34]]], gaps: [[[0.48, 0.64], [1, 0.64], [1, 1], [0.48, 1]]] },
  G: { round: 15, slits: [[[1, 0.36], [0.44, 0.36], [0.44, 0.64], [0.7, 0.64]]] },
  H: { slits: [[[0.5, 0], [0.5, 0.36]], [[0.5, 1], [0.5, 0.64]]] },
  I: { w: 0.5 },
  J: { round: 12, slits: [[[0.5, 0.42], [0.5, 0.68]]], gaps: [[[0, 0], [0.48, 0], [0.48, 0.42], [0, 0.42]]] },
  K: { slits: [[[0.66, 0], [0.48, 0.34]], [[0.66, 1], [0.48, 0.66]]], gaps: [[[1, 0.3], [0.76, 0.5], [1, 0.7]]] },
  L: { gaps: [[[0.48, 0], [1, 0], [1, 0.64], [0.48, 0.64]]] },
  M: { w: 1.25, slits: [[[0.33, 1], [0.33, 0.38]], [[0.67, 1], [0.67, 0.38]]], gaps: [[[0.38, 0], [0.62, 0], [0.5, 0.24]]] },
  N: { slits: [[[0.36, 1], [0.36, 0.4]], [[0.64, 0], [0.64, 0.6]]] },
  O: { round: 15, slits: [[[0.5, 0.31], [0.5, 0.69]]] },
  Ö: { round: 12, slits: [[[0, 0.2], [1, 0.2]], [[0.5, 0.48], [0.5, 0.74]]], gaps: [[[0.4, 0], [0.6, 0], [0.6, 0.2], [0.4, 0.2]]] },
  P: { round: 2, slits: [[[0.42, 0.32], [0.64, 0.32]]], gaps: [[[0.5, 0.64], [1, 0.64], [1, 1], [0.5, 1]]] },
  Q: { round: 11, slits: [[[0.5, 0.31], [0.5, 0.64]], [[0.68, 0.7], [0.86, 1]]] },
  R: { round: 2, slits: [[[0.42, 0.28], [0.64, 0.28]], [[0.5, 1], [0.5, 0.7]], [[1, 0.52], [0.8, 0.52]]] },
  S: { round: 15, slits: [[[1, 0.34], [0.44, 0.34]], [[0, 0.66], [0.56, 0.66]]] },
  T: { gaps: [[[0, 0.36], [0.28, 0.36], [0.28, 1], [0, 1]], [[1, 0.36], [0.72, 0.36], [0.72, 1], [1, 1]]] },
  U: { round: 12, slits: [[[0.5, 0], [0.5, 0.66]]] },
  V: { slits: [[[0.5, 0], [0.5, 0.56]]], gaps: [[[0, 0.42], [0.34, 1], [0, 1]], [[1, 0.42], [0.66, 1], [1, 1]]] },
  W: { w: 1.25, slits: [[[0.33, 0], [0.33, 0.62]], [[0.67, 0], [0.67, 0.62]]], gaps: [[[0.38, 1], [0.62, 1], [0.5, 0.76]]] },
  X: { gaps: [[[0.3, 0], [0.7, 0], [0.5, 0.32]], [[0.3, 1], [0.7, 1], [0.5, 0.68]], [[0, 0.3], [0.24, 0.5], [0, 0.7]], [[1, 0.3], [0.76, 0.5], [1, 0.7]]] },
  Y: { slits: [[[0.5, 0], [0.5, 0.36]]], gaps: [[[0, 0.46], [0.28, 0.64], [0.28, 1], [0, 1]], [[1, 0.46], [0.72, 0.64], [0.72, 1], [1, 1]]] },
  Z: { slits: [[[0, 0.36], [0.56, 0.3]], [[1, 0.64], [0.44, 0.7]]] },
  0: { round: 15, slits: [[[0.5, 0.31], [0.5, 0.69]]] },
  4: { slits: [[[0.5, 0], [0.5, 0.34]]], gaps: [[[0, 0.66], [0.5, 0.66], [0.5, 1], [0, 1]]] },
};

const STEP = 9;  // px between two points of a bent line
const fmt = (n) => (Math.round(n * 10) / 10).toString();

/**
 * Capsule outline: how far the top edge has dropped at xi (-1 left ... 1 right).
 * A superellipse cut off just before it gets vertical, so the outer letters
 * keep usable corners.
 */
const CAP_END = 0.95;
function capDrop(xi, cap, power) {
  const curve = (a) => 1 - (1 - a ** power) ** (1 / power);
  return (cap * curve(Math.min(1, Math.abs(xi)) * CAP_END)) / curve(CAP_END);
}

/**
 * Shape options. `cap` is the height of the rounded ends (0 = plain block),
 * `bulge` wraps the rows around the capsule (letters get narrower at the sides).
 */
export function capsule({ width, height, cap = 0, power = 2.2, bulge = 0 }) {
  const half = width / 2;
  const k = Math.max(1e-4, bulge);
  const bend = (xi) => Math.sin(xi * k) / Math.sin(k);
  return {
    width,
    height,
    /** Local size of one unit in u and t, to convert px into box units. */
    scaleAt(u) {
      const xi = 2 * u - 1;
      const x = bend(xi);
      return [(width * k * Math.cos(xi * k)) / Math.sin(k), height - 2 * capDrop(x, cap, power)];
    },
    /** Maps u, t (0..1 across and down the capsule) to px; `shift(xi, t)` moves points up and down. */
    map(u, t, shift) {
      const xi = bend(2 * u - 1);
      const drop = capDrop(xi, cap, power);
      const y = drop + t * (height - 2 * drop) + (shift ? shift(xi, t) : 0);
      return [half + half * xi, y];
    },
  };
}

/** Splits a word into letter boxes: [{ glyph, u0, u1 }]. */
function setWord(word) {
  const glyphs = [...word].map((c) => {
    if (!GLYPHS[c]) throw new Error(`The block alphabet has no "${c}" (in "${word}")`);
    return GLYPHS[c];
  });
  const total = glyphs.reduce((sum, g) => sum + (g.w || 1), 0);
  let u = 0;
  return glyphs.map((glyph) => {
    const u0 = u;
    u += (glyph.w || 1) / total;
    return { glyph, u0, u1: u };
  });
}

/**
 * Draws rows of words into a shape.
 *   rows     [{ word, weight }]: the weight is the relative height of a row
 *   radius   corner radius of round letters in px
 *   shift    optional displacement (xi, t) => px
 * Returns [{ body, gaps, slits, t0, t1 }] with SVG path data for every row.
 */
export function drawRows(shape, rows, { radius = 20, shift } = {}) {
  const total = rows.reduce((sum, row) => sum + row.weight, 0);
  let t = 0;
  return rows.map(({ word, weight }, index) => {
    const t0 = t;
    const t1 = index === rows.length - 1 ? 1 : t + weight / total;
    t = t1;

    const point = (u, v) => {
      const [x, y] = shape.map(u, t0 + v * (t1 - t0), shift);
      return `${fmt(x)} ${fmt(y)}`;
    };
    // A straight line in the box is bent by the shape, so it needs points in between.
    const line = ([ax, ay], [bx, by], skipFirst) => {
      const [x0, y0] = shape.map(ax, t0 + ay * (t1 - t0));
      const [x1, y1] = shape.map(bx, t0 + by * (t1 - t0));
      const steps = ax === bx ? 1 : Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / STEP));
      let d = "";
      for (let i = skipFirst ? 1 : 0; i <= steps; i++) {
        const f = i / steps;
        d += `${d || skipFirst ? "L" : "M"}${point(ax + (bx - ax) * f, ay + (by - ay) * f)}`;
      }
      return d;
    };
    const poly = (points, close) => {
      let d = "";
      for (let i = 1; i < points.length; i++) d += line(points[i - 1], points[i], i > 1);
      if (close) d += `${line(points[points.length - 1], points[0], true)}Z`;
      return d;
    };

    const body = poly([[0, 0], [1, 0], [1, 1], [0, 1]], true);
    let gaps = "";
    let slits = index ? poly([[0, 0], [1, 0]]) : "";
    const letters = setWord(word);
    letters.forEach(({ glyph, u0, u1 }, i) => {
      const width = u1 - u0;
      const place = ([x, y]) => [u0 + x * width, y];
      if (i) slits += poly([[u0, 0], [u0, 1]]);
      for (const slit of glyph.slits || []) slits += poly(slit.map(place));
      for (const gap of glyph.gaps || []) gaps += poly(gap.map(place), true);

      // Rounded corners keep their size however far a letter is stretched.
      [[0, 0, 1], [1, 0, 2], [1, 1, 4], [0, 1, 8]].forEach(([cx, cy, bit]) => {
        if (!((glyph.round || 0) & bit)) return;
        const [unitX, unitY] = shape.scaleAt(u0 + cx * width);
        const boxW = unitX * width;
        const boxH = unitY * (t1 - t0);
        const r = Math.min(radius, boxW * 0.48, boxH * 0.48);
        const rx = (r / boxW) * (cx ? -1 : 1);
        const ry = (r / boxH) * (cy ? -1 : 1);
        let d = `M${point(u0 + cx * width, cy)}`;
        for (let a = 0; a <= 6; a++) {
          const phi = (a / 6) * (Math.PI / 2);
          d += `L${point(u0 + (cx + rx * (1 - Math.sin(phi))) * width, cy + ry * (1 - Math.cos(phi)))}`;
        }
        gaps += `${d}Z`;
      });
    });
    return { body, gaps, slits, t0, t1 };
  });
}

// ------------------------------------------------------------ the microphone

/** Size of the microphone drawing in its own units (the SVG viewBox). */
export const MIC = {
  width: 360, height: 620, cable: 24,
  viewBox: "-60 -6 480 800",
  // The arms end in a cable that leaves the drawing at the bottom.
  arms: "M-36 322V474A216 188 0 0 0 396 474V322M180 662V800",
  slit: 6,
};

const micShape = capsule({ width: MIC.width, height: MIC.height, cap: 148, power: 2.15, bulge: 0.55 });
const REST = [1.3, 1, 0.92, 0.92, 1, 1.35];  // the rounded ends need taller rows

/**
 * The rows of the microphone. `grow[i]` makes row i taller (0 = at rest),
 * `shift` bends all rows, see drawRows().
 */
export function drawMic(words, { grow = [], shift } = {}) {
  const rows = words.map((word, i) => ({ word, weight: (REST[i] || 1) * (1 + (grow[i] || 0)) }));
  return drawRows(micShape, rows, { radius: 24, shift });
}

let masks = 0;

/** A single word as a standalone inline SVG (logo, large words on the pages). */
export function wordSvg(word, { width, height, slit, radius, className = "block-word" }) {
  const [row] = drawRows(capsule({ width, height }), [{ word, weight: 1 }], { radius });
  // Slits and gaps are cut out with a mask: the word works on any background.
  const id = `wordmask-${++masks}`;
  return `<svg class="${className}" viewBox="0 0 ${width} ${height}" aria-hidden="true" focusable="false">` +
    `<mask id="${id}"><path d="${row.body}" fill="#fff"/><path d="${row.gaps}" fill="#000" stroke="#000"/>` +
    `<path d="${row.slits}" fill="none" stroke="#000" stroke-width="${slit}"/></mask>` +
    `<path d="${row.body}" fill="currentColor" mask="url(#${id})"/></svg>`;
}
