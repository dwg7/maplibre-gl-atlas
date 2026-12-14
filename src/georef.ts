import { encode } from "uqr";
import type { Margin, Orientation, PageSize, RectMm, SheetGeoref } from "./types";

/**
 * Georeference cues: machine-detectable fiducials, a QR code and
 * human-readable text printed in a sheet's margin, all strictly *outside*
 * the map image, so that a scanned sheet can be georeferenced from the
 * paper alone. The geometry here follows dwg7/zukaku's sheet spec ZK1
 * (`spec/georef-sheet.md` in that repo) — see adr/0003 for why the control
 * implements the drawing while the caller supplies the QR text.
 *
 * Everything in this file is pure (no MapLibre, no WebGL), so it is unit
 * tested in Vitest/jsdom; only the SVG it produces touches the DOM.
 */

/**
 * OpenCV `cv2.aruco.DICT_4X4_50` markers 0–7: the 4×4 inner bit pattern of
 * each, row-major, top row first, `1` = white. Copied from OpenCV's
 * `predefined_dictionaries.hpp` (`DICT_4X4_1000_BYTES`, first rotation,
 * bytes read MSB first — `Dictionary::getBitsFromByteList()`); DICT_4X4_50
 * is the first 50 entries of that table. The 6×6 printed marker is this
 * pattern inside a one-cell black border.
 */
export const ARUCO_4X4_50: readonly string[] = [
  "1011010100110010",
  "0000111110011010",
  "0011001100101101",
  "1001100101000110",
  "0101010010011110",
  "0111100111001101",
  "1001111000101110",
  "1100010011110010",
];

/** Cells per side of a printed 4×4 ArUco marker, border included. */
export const MARKER_CELLS = 6;

/** Paper-edge clearance for any black module (ZK1 R-6). */
export const EDGE_CLEARANCE_MM = 5;

/** QR quiet zone, in modules (ZK1 5.3). */
export const QR_QUIET_MODULES = 4;

/** Extra white between the QR's quiet zone and the map image, so rounding can never let them touch. */
export const QR_MAP_GAP_MM = 0.5;

/**
 * Candidate (marker side, QR module) sizes, largest first. ZK1 R-2: when a
 * margin is too small, shrink the codes first (down to the spec minimums:
 * 5mm markers, 0.33mm modules), and only then shrink the map.
 */
export const CUE_SIZES: ReadonlyArray<{ marker: number; module: number }> = [
  { marker: 8, module: 0.4 },
  { marker: 6.5, module: 0.36 },
  { marker: 5, module: 0.33 },
];

/** Sheet-orientation page dimensions in mm. */
export function orientedPageMm(pageSize: PageSize, orientation: Orientation): { width: number; height: number } {
  const short = Math.min(pageSize.width, pageSize.height);
  const long = Math.max(pageSize.width, pageSize.height);
  return orientation === "landscape" ? { width: long, height: short } : { width: short, height: long };
}

/** The margin-inset map box (what `.print-map` occupies without georef). */
export function mapBoxMm(page: { width: number; height: number }, margin: Margin): RectMm {
  return {
    x: margin.left,
    y: margin.top,
    width: page.width - margin.left - margin.right,
    height: page.height - margin.top - margin.bottom,
  };
}

/**
 * Where an image of `aspect` (= width / height) lands inside `box` under
 * `object-fit: contain` — centered, scaled to touch one pair of sides.
 * This is exactly the rectangle the browser paints the snapshot into, so
 * it is the sheet's true map extent (ZK1 R-3).
 */
export function containRect(box: RectMm, aspect: number): RectMm {
  if (box.width / box.height > aspect) {
    const width = box.height * aspect;
    return { x: box.x + (box.width - width) / 2, y: box.y, width, height: box.height };
  }
  const height = box.width / aspect;
  return { x: box.x, y: box.y + (box.height - height) / 2, width: box.width, height };
}

/** Scales `rect` about its center by `k`. */
function shrinkRect(rect: RectMm, k: number): RectMm {
  const width = rect.width * k;
  const height = rect.height * k;
  return { x: rect.x + (rect.width - width) / 2, y: rect.y + (rect.height - height) / 2, width, height };
}

export type QrSide = "bottom" | "right";

export interface CueLayout {
  /** The map image rectangle (after any ZK1 R-2 shrink). */
  mapRect: RectMm;
  /** Marker side length in mm (6 cells). */
  markerMm: number;
  /** One marker cell, which is also the white gap between each marker and the map (ZK1 3.2). */
  cellMm: number;
  /** QR module size in mm. */
  moduleMm: number;
  /** Which margin band holds the QR code. */
  qrSide: QrSide;
  /** True when no cue size fit and the map had to be shrunk. */
  mapShrunk: boolean;
}

/**
 * Picks cue sizes (and, only as a last resort, a smaller map) so that every
 * cue fits outside the map image with `EDGE_CLEARANCE_MM` to the paper edge.
 * `qrModules` is the QR symbol's side in modules (0 = no QR).
 */
export function computeCueLayout(
  page: { width: number; height: number },
  mapRect: RectMm,
  qrModules: number,
): CueLayout {
  const space = (r: RectMm) => ({
    top: r.y,
    left: r.x,
    bottom: page.height - r.y - r.height,
    right: page.width - r.x - r.width,
  });

  const fits = (r: RectMm, marker: number, module: number): { ok: boolean; qrSide: QrSide } => {
    const s = space(r);
    const cell = marker / MARKER_CELLS;
    const markerNeed = cell + marker + EDGE_CLEARANCE_MM;
    const qrSide: QrSide = s.bottom >= s.right ? "bottom" : "right";
    if (Math.min(s.top, s.left, s.bottom, s.right) < markerNeed) return { ok: false, qrSide };
    if (qrModules === 0) return { ok: true, qrSide };
    const qrMm = qrModules * module;
    const quiet = QR_QUIET_MODULES * module;
    const depth = qrSide === "bottom" ? s.bottom : s.right;
    if (depth < QR_MAP_GAP_MM + quiet + qrMm + EDGE_CLEARANCE_MM) return { ok: false, qrSide };
    // Along the band, the QR sits between the side-midpoint marker and the
    // corner marker; it needs its own width plus a quiet zone either side.
    const halfLen = (qrSide === "bottom" ? r.width : r.height) / 2;
    if (halfLen - marker / 2 - cell < qrMm + 2 * quiet) return { ok: false, qrSide };
    return { ok: true, qrSide };
  };

  for (const size of CUE_SIZES) {
    const f = fits(mapRect, size.marker, size.module);
    if (f.ok) {
      return {
        mapRect,
        markerMm: size.marker,
        cellMm: size.marker / MARKER_CELLS,
        moduleMm: size.module,
        qrSide: f.qrSide,
        mapShrunk: false,
      };
    }
  }

  // ZK1 R-2's last resort: shrink the map (never overlay it).
  const smallest = CUE_SIZES[CUE_SIZES.length - 1];
  for (let k = 0.99; k > 0.5; k -= 0.01) {
    const r = shrinkRect(mapRect, k);
    const f = fits(r, smallest.marker, smallest.module);
    if (f.ok) {
      return {
        mapRect: r,
        markerMm: smallest.marker,
        cellMm: smallest.marker / MARKER_CELLS,
        moduleMm: smallest.module,
        qrSide: f.qrSide,
        mapShrunk: true,
      };
    }
  }
  throw new Error("[maplibre-gl-atlas] georef: page too small to fit georeference cues outside the map.");
}

/** One placed marker: its ArUco ID and its top-left corner / side on the page (mm). */
export interface PlacedMarker {
  id: number;
  x: number;
  y: number;
  size: number;
}

/**
 * ZK1 3.2: eight markers, IDs 0–3 at the NW/NE/SE/SW corners and 4–7 at
 * the N/E/S/W side midpoints, each one cell clear of the map image on every
 * side that faces it. A corner marker's map-facing vertex, pushed one cell
 * further out along its diagonal, is the map corner; a midpoint marker's
 * map-facing side midpoint, pushed one cell further out, is the map side
 * midpoint.
 */
export function placeMarkers(mapRect: RectMm, markerMm: number, includeMidpoints = true): PlacedMarker[] {
  const s = markerMm;
  const g = markerMm / MARKER_CELLS;
  const { x, y, width: w, height: h } = mapRect;
  const markers: PlacedMarker[] = [
    { id: 0, x: x - g - s, y: y - g - s, size: s },
    { id: 1, x: x + w + g, y: y - g - s, size: s },
    { id: 2, x: x + w + g, y: y + h + g, size: s },
    { id: 3, x: x - g - s, y: y + h + g, size: s },
  ];
  if (includeMidpoints) {
    markers.push(
      { id: 4, x: x + w / 2 - s / 2, y: y - g - s, size: s },
      { id: 5, x: x + w + g, y: y + h / 2 - s / 2, size: s },
      { id: 6, x: x + w / 2 - s / 2, y: y + h + g, size: s },
      { id: 7, x: x - g - s, y: y + h / 2 - s / 2, size: s },
    );
  }
  return markers;
}

/** The QR symbol for `text` (error-correction level Q, no border), as a square boolean matrix (`true` = dark). */
export function qrMatrix(text: string): boolean[][] {
  return encode(text, { ecc: "Q", border: 0 }).data;
}

const SVG_NS = "http://www.w3.org/2000/svg";

function el<K extends keyof SVGElementTagNameMap>(name: K, attrs: Record<string, string | number>): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG_NS, name);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  return node;
}

const fmt = (n: number) => (Math.round(n * 1000) / 1000).toString();

/** One SVG path for a marker: black square minus white cells (even-odd fill). */
function markerPath(m: PlacedMarker): string {
  const bits = ARUCO_4X4_50[m.id];
  const c = m.size / MARKER_CELLS;
  let d = `M${fmt(m.x)} ${fmt(m.y)}h${fmt(m.size)}v${fmt(m.size)}h${fmt(-m.size)}z`;
  for (let r = 0; r < 4; r++) {
    for (let col = 0; col < 4; col++) {
      if (bits[r * 4 + col] === "1") {
        d += `M${fmt(m.x + (col + 1) * c)} ${fmt(m.y + (r + 1) * c)}h${fmt(c)}v${fmt(c)}h${fmt(-c)}z`;
      }
    }
  }
  return d;
}

function qrPath(matrix: boolean[][], x: number, y: number, module: number): string {
  let d = "";
  matrix.forEach((row, r) => {
    let c = 0;
    while (c < row.length) {
      if (!row[c]) {
        c++;
        continue;
      }
      const start = c;
      while (c < row.length && row[c]) c++;
      d += `M${fmt(x + start * module)} ${fmt(y + r * module)}h${fmt((c - start) * module)}v${fmt(module)}h${fmt(-(c - start) * module)}z`;
    }
  });
  return d;
}

/**
 * Splits the QR text into short lines for printing beside the code. Breaks
 * at spaces only, so every line is a run of whole fields.
 */
export function wrapCodeText(text: string, maxChars: number): string[] {
  const words = text.split(" ");
  const lines: string[] = [];
  let line = "";
  for (const w of words) {
    if (line && line.length + 1 + w.length > maxChars) {
      lines.push(line);
      line = w;
    } else {
      line = line ? `${line} ${w}` : w;
    }
  }
  if (line) lines.push(line);
  return lines;
}

/** Monospace advance width as a fraction of font size (conservative for common monospace faces). */
const MONO_ADVANCE = 0.62;

export interface CueOverlayInput {
  page: { width: number; height: number };
  layout: CueLayout;
  georef: SheetGeoref;
  /** QR text, already produced by `georef.code()` (omit for no QR). */
  codeText?: string;
}

/**
 * Builds the absolutely-positioned SVG that carries every georef cue for one
 * sheet. Its viewBox is the page in mm, so coordinates below are mm.
 */
export function buildCueOverlay({ page, layout, georef, codeText }: CueOverlayInput): SVGSVGElement {
  const { mapRect: r, markerMm: s, cellMm: g, moduleMm } = layout;
  const svg = el("svg", {
    class: "print-georef",
    xmlns: SVG_NS,
    viewBox: `0 0 ${fmt(page.width)} ${fmt(page.height)}`,
    width: `${fmt(page.width)}mm`,
    height: `${fmt(page.height)}mm`,
  });

  const showMarkers = georef.fiducials !== false;
  const markers = placeMarkers(r, s, georef.midpoints !== false);
  if (showMarkers) {
    const d = markers.map(markerPath).join("");
    svg.appendChild(el("path", { d, fill: "#000", "fill-rule": "evenodd", "data-georef": "markers" }));
  }

  const labelFont = Math.min(2.8, Math.max(2, s * 0.35));
  const text = (x: number, y: number, str: string, size: number, anchor: "start" | "end" | "middle", extra: Record<string, string> = {}) => {
    const t = el("text", {
      x: fmt(x),
      y: fmt(y),
      "font-size": fmt(size),
      "text-anchor": anchor,
      fill: "#222",
      ...extra,
    });
    t.textContent = str;
    return t;
  };

  // Neighbouring-sheet labels next to the side-midpoint markers.
  const edge = georef.edgeLabels ?? {};
  if (edge.top) svg.appendChild(text(r.x + r.width / 2 + s / 2 + g, r.y - g - 0.4, `↑ ${edge.top}`, labelFont, "start", { "font-family": "sans-serif", "font-weight": "bold" }));
  if (edge.bottom) svg.appendChild(text(r.x + r.width / 2 + s / 2 + g, r.y + r.height + g + labelFont, `↓ ${edge.bottom}`, labelFont, "start", { "font-family": "sans-serif", "font-weight": "bold" }));
  if (edge.right) svg.appendChild(text(r.x + r.width + g, r.y + r.height / 2 + s / 2 + g + labelFont, `→ ${edge.right}`, labelFont, "start", { "font-family": "sans-serif", "font-weight": "bold" }));
  if (edge.left) svg.appendChild(text(r.x - g, r.y + r.height / 2 + s / 2 + g + labelFont, `← ${edge.left}`, labelFont, "end", { "font-family": "sans-serif", "font-weight": "bold" }));

  if (codeText) {
    const matrix = qrMatrix(codeText);
    const qrMm = matrix.length * moduleMm;
    const quiet = QR_QUIET_MODULES * moduleMm;
    let qx: number;
    let qy: number;
    if (layout.qrSide === "bottom") {
      qx = r.x + r.width - qrMm - quiet; // ends one quiet zone short of the map's right edge
      qy = r.y + r.height + QR_MAP_GAP_MM + quiet;
    } else {
      qx = r.x + r.width + QR_MAP_GAP_MM + quiet;
      qy = r.y + r.height - qrMm - quiet;
    }
    svg.appendChild(el("path", { d: qrPath(matrix, qx, qy, moduleMm), fill: "#000", "data-georef": "qr" }));

    // The same text, human-readable (ZK1 4.4).
    if (layout.qrSide === "bottom") {
      const midMarkerRight = r.x + r.width / 2 + s / 2 + g;
      const reserved = edge.bottom ? labelFont * MONO_ADVANCE * (edge.bottom.length + 2) + g : 0;
      const avail = qx - quiet - (midMarkerRight + reserved + g);
      const lines = fitLines(codeText, avail, qrMm);
      const lh = lines.size * 1.2;
      const top = qy + (qrMm - lines.lines.length * lh) / 2 + lines.size;
      lines.lines.forEach((ln, i) =>
        svg.appendChild(text(qx - quiet, top + i * lh, ln, lines.size, "end", { "font-family": "monospace", "data-georef": "code-text" })),
      );
    } else {
      const avail = page.width - EDGE_CLEARANCE_MM - qx;
      const lines = fitLines(codeText, avail, qrMm);
      const lh = lines.size * 1.2;
      const bottom = qy - quiet;
      lines.lines.forEach((ln, i) =>
        svg.appendChild(
          text(qx, bottom - (lines.lines.length - 1 - i) * lh, ln, lines.size, "start", { "font-family": "monospace", "data-georef": "code-text" }),
        ),
      );
    }
  }

  return svg;
}

/** Chooses a font size (≤ 2mm, ≥ 1.2mm) and wrapping so the code text fits `availWidth` × `availHeight`. */
function fitLines(textStr: string, availWidth: number, availHeight: number): { lines: string[]; size: number } {
  for (let size = 2; size >= 1.2; size -= 0.1) {
    const maxChars = Math.floor(availWidth / (size * MONO_ADVANCE));
    const lines = wrapCodeText(textStr, maxChars);
    const tooWide = lines.some((l) => l.length > maxChars);
    if (!tooWide && lines.length * size * 1.2 <= Math.max(availHeight, size * 1.2 * 4)) {
      return { lines, size: Math.round(size * 10) / 10 };
    }
  }
  return { lines: wrapCodeText(textStr, 12), size: 1.2 };
}

/**
 * A plain north arrow (ZK1 5.2: the map is always north-up in this version),
 * as a standalone SVG sized in mm for the print footer.
 */
export function buildNorthArrow(heightMm: number): SVGSVGElement {
  const w = heightMm * 0.6;
  const svg = el("svg", {
    class: "print-north",
    xmlns: SVG_NS,
    viewBox: "0 0 6 10",
    width: `${fmt(w)}mm`,
    height: `${fmt(heightMm)}mm`,
  });
  svg.appendChild(el("path", { d: "M3 0L6 6L3 4.8L0 6Z", fill: "#222" }));
  const t = el("text", { x: 3, y: 9.8, "font-size": 3.6, "text-anchor": "middle", "font-family": "sans-serif", "font-weight": "bold", fill: "#222" });
  t.textContent = "N";
  svg.appendChild(t);
  return svg;
}

/**
 * The factor by which the snapshot gets shrunk (or grown) on paper:
 * printed image width in CSS px / the offscreen canvas's CSS width. The
 * scale bar is measured against the offscreen canvas, so its width must be
 * multiplied by this to match the map image beside it.
 */
export function printedScaleFactor(mapRect: RectMm, canvasCssWidth: number): number {
  const printedPx = (mapRect.width * 96) / 25.4;
  return printedPx / canvasCssWidth;
}
