import { afterEach, describe, expect, it } from "vitest";
import {
  ARUCO_4X4_50,
  CUE_SIZES,
  EDGE_CLEARANCE_MM,
  MARKER_CELLS,
  QR_QUIET_MODULES,
  buildCueOverlay,
  computeCueLayout,
  containRect,
  mapBoxMm,
  orientedPageMm,
  placeMarkers,
  printedScaleFactor,
  qrMatrix,
  wrapCodeText,
} from "../src/georef";
import { resolveMargin } from "../src/layout";
import { pageSizePx } from "../src/render-scale";
import type { RectMm } from "../src/types";

const A4 = { width: 210, height: 297 };
const ZK1_EXAMPLE = "ZK1 7KQ2XMDA A1 102.630012 17.970011 102.637512 17.980011";

function a4MapRect(orientation: "portrait" | "landscape"): RectMm {
  const px = pageSizePx(A4, orientation);
  return containRect(mapBoxMm(orientedPageMm(A4, orientation), resolveMargin(15)), px.width / px.height);
}

const overlaps = (a: RectMm, b: RectMm) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

afterEach(() => {
  document.body.innerHTML = "";
});

describe("ARUCO_4X4_50", () => {
  it("has 8 patterns of 16 bits, all distinct", () => {
    expect(ARUCO_4X4_50).toHaveLength(8);
    for (const p of ARUCO_4X4_50) expect(p).toMatch(/^[01]{16}$/);
    expect(new Set(ARUCO_4X4_50).size).toBe(8);
  });

  it("matches OpenCV's DICT_4X4_50 marker 0 (bytes 181, 50)", () => {
    expect(ARUCO_4X4_50[0]).toBe((181).toString(2).padStart(8, "0") + (50).toString(2).padStart(8, "0"));
  });
});

describe("containRect", () => {
  it("reproduces the A4 portrait letterbox from the spec (180 × ~254.6mm, ~6.2mm bands)", () => {
    const r = a4MapRect("portrait");
    expect(r.x).toBeCloseTo(15, 6);
    expect(r.width).toBeCloseTo(180, 6);
    expect(r.height).toBeCloseTo(254.58, 1);
    expect(r.y).toBeCloseTo(21.21, 1);
  });

  it("letterboxes horizontally in landscape", () => {
    const r = a4MapRect("landscape");
    expect(r.y).toBeCloseTo(15, 6);
    expect(r.height).toBeCloseTo(180, 6);
    expect(r.x).toBeCloseTo(21.21, 1);
  });
});

describe("placeMarkers", () => {
  const r = a4MapRect("portrait");
  const s = 8;
  const g = s / MARKER_CELLS;
  // Marker corners as an ArUco detector returns them: TL, TR, BR, BL.
  const corners = (m: { x: number; y: number; size: number }) => [
    [m.x, m.y],
    [m.x + m.size, m.y],
    [m.x + m.size, m.y + m.size],
    [m.x, m.y + m.size],
  ];
  const add = (p: number[], q: number[], k = 1) => [p[0] + k * q[0], p[1] + k * q[1]];
  const sub = (p: number[], q: number[]) => [p[0] - q[0], p[1] - q[1]];
  const mid = (p: number[], q: number[]) => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];

  it("puts the reference points exactly on the map corners and side midpoints (spec 3.2 formulas)", () => {
    const ms = placeMarkers(r, s);
    expect(ms.map((m) => m.id)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    const c = ms.map(corners);
    const ref = [
      add(c[0][2], sub(c[0][2], c[0][0]), 1 / 6), // NW: corner 2 + (2 − 0)/6
      add(c[1][3], sub(c[1][3], c[1][1]), 1 / 6), // NE: corner 3 + (3 − 1)/6
      add(c[2][0], sub(c[2][0], c[2][2]), 1 / 6), // SE: corner 0 + (0 − 2)/6
      add(c[3][1], sub(c[3][1], c[3][3]), 1 / 6), // SW: corner 1 + (1 − 3)/6
      add(mid(c[4][2], c[4][3]), sub(mid(c[4][2], c[4][3]), mid(c[4][0], c[4][1])), 1 / 6), // N
      add(mid(c[5][0], c[5][3]), sub(mid(c[5][0], c[5][3]), mid(c[5][1], c[5][2])), 1 / 6), // E
      add(mid(c[6][0], c[6][1]), sub(mid(c[6][0], c[6][1]), mid(c[6][2], c[6][3])), 1 / 6), // S
      add(mid(c[7][1], c[7][2]), sub(mid(c[7][1], c[7][2]), mid(c[7][0], c[7][3])), 1 / 6), // W
    ];
    const expected = [
      [r.x, r.y],
      [r.x + r.width, r.y],
      [r.x + r.width, r.y + r.height],
      [r.x, r.y + r.height],
      [r.x + r.width / 2, r.y],
      [r.x + r.width, r.y + r.height / 2],
      [r.x + r.width / 2, r.y + r.height],
      [r.x, r.y + r.height / 2],
    ];
    ref.forEach((p, i) => {
      expect(p[0]).toBeCloseTo(expected[i][0], 9);
      expect(p[1]).toBeCloseTo(expected[i][1], 9);
    });
  });

  it("keeps every marker one full cell clear of the map (R-1 and the white gap)", () => {
    const grown = { x: r.x - g + 1e-9, y: r.y - g + 1e-9, width: r.width + 2 * g - 2e-9, height: r.height + 2 * g - 2e-9 };
    for (const m of placeMarkers(r, s)) {
      expect(overlaps({ x: m.x, y: m.y, width: m.size, height: m.size }, grown)).toBe(false);
    }
  });
});

describe("qrMatrix", () => {
  it("encodes a full-length ZK1 line in version 4 or smaller (≤ 33 modules) at level Q", () => {
    const m = qrMatrix(ZK1_EXAMPLE);
    expect(m.length).toBeLessThanOrEqual(33);
    expect(m.every((row) => row.length === m.length)).toBe(true);
    // Worst case: 3-digit negative longitudes, 2-digit negative latitudes, a 3-char page ID.
    const worst = "ZK1 7KQ2XMDA C10 -179.999999 -89.999999 -179.999999 -89.999999";
    expect(qrMatrix(worst).length).toBeLessThanOrEqual(33);
  });

  it("carries error-correction level Q in its format information", () => {
    const m = qrMatrix(ZK1_EXAMPLE);
    // Format bits 14..10 sit at (row 8, cols 0..5,7) — read the first two (EC level),
    // undoing the fixed 101010000010010 mask. Q = 0b11.
    const b14 = m[8][0] ? 1 : 0;
    const b13 = m[8][1] ? 1 : 0;
    expect(((b14 << 1) | b13) ^ 0b10).toBe(0b11);
  });
});

describe("computeCueLayout", () => {
  const qr = qrMatrix(ZK1_EXAMPLE).length;

  it("fits the largest cue size on A4 portrait, with the QR in the bottom band", () => {
    const page = orientedPageMm(A4, "portrait");
    const l = computeCueLayout(page, a4MapRect("portrait"), qr);
    expect(l).toMatchObject({ markerMm: 8, moduleMm: 0.4, qrSide: "bottom", mapShrunk: false });
    expect(l.mapRect).toEqual(a4MapRect("portrait"));
  });

  it("puts the QR in the right band on A4 landscape", () => {
    const page = orientedPageMm(A4, "landscape");
    const l = computeCueLayout(page, a4MapRect("landscape"), qr);
    expect(l).toMatchObject({ markerMm: 8, qrSide: "right", mapShrunk: false });
  });

  it("shrinks the codes before the map when margins are tight (R-2)", () => {
    const page = orientedPageMm(A4, "portrait");
    const map = { x: 13, y: 13, width: 184, height: 263 }; // 13mm margins, 21mm below
    const l = computeCueLayout(page, map, qr);
    expect(l.mapShrunk).toBe(false);
    expect(l.markerMm).toBeLessThan(CUE_SIZES[0].marker);
  });

  it("shrinks the map only as a last resort, and never overlays it", () => {
    const page = orientedPageMm(A4, "portrait");
    const map = { x: 5, y: 5, width: 200, height: 287 };
    const l = computeCueLayout(page, map, qr);
    expect(l.mapShrunk).toBe(true);
    expect(l.markerMm).toBe(CUE_SIZES[CUE_SIZES.length - 1].marker);
    expect(l.mapRect.width).toBeLessThan(map.width);
    expect(l.mapRect.width / l.mapRect.height).toBeCloseTo(map.width / map.height, 9);
  });
});

describe("buildCueOverlay", () => {
  function overlayFor(orientation: "portrait" | "landscape") {
    const page = orientedPageMm(A4, orientation);
    const layout = computeCueLayout(page, a4MapRect(orientation), qrMatrix(ZK1_EXAMPLE).length);
    const svg = buildCueOverlay({
      page,
      layout,
      georef: { edgeLabels: { top: "A0", right: "B1", bottom: "A2", left: "Z1" } },
      codeText: ZK1_EXAMPLE,
    });
    document.body.appendChild(svg);
    return { svg, layout, page };
  }

  /** Bounding box of an SVG path made only of M/h/v/z commands (as georef.ts emits). */
  function pathBox(d: string): RectMm {
    let x = 0, y = 0, minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const [, cmd, args] of d.matchAll(/([MhvHVz])([^MhvHVz]*)/g)) {
      const n = args.trim().split(/[\s,]+/).filter(Boolean).map(Number);
      if (cmd === "M") [x, y] = n;
      else if (cmd === "h") x += n[0];
      else if (cmd === "v") y += n[0];
      minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    }
    return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
  }

  for (const orientation of ["portrait", "landscape"] as const) {
    it(`draws markers and QR outside the map and ≥ ${EDGE_CLEARANCE_MM}mm from the paper edge (${orientation})`, () => {
      const { svg, layout, page } = overlayFor(orientation);
      const markersPath = svg.querySelector('[data-georef="markers"]')!.getAttribute("d")!;
      const qrPathD = svg.querySelector('[data-georef="qr"]')!.getAttribute("d")!;
      const qrBox = pathBox(qrPathD);
      const quiet = QR_QUIET_MODULES * layout.moduleMm;
      const qrWithQuiet = { x: qrBox.x - quiet, y: qrBox.y - quiet, width: qrBox.width + 2 * quiet, height: qrBox.height + 2 * quiet };

      expect(overlaps(qrWithQuiet, layout.mapRect)).toBe(false);
      for (const m of placeMarkers(layout.mapRect, layout.markerMm)) {
        const mr = { x: m.x, y: m.y, width: m.size, height: m.size };
        expect(overlaps(mr, layout.mapRect)).toBe(false);
        expect(overlaps(mr, qrWithQuiet)).toBe(false);
        expect(m.x).toBeGreaterThanOrEqual(EDGE_CLEARANCE_MM - 1e-9);
        expect(m.y).toBeGreaterThanOrEqual(EDGE_CLEARANCE_MM - 1e-9);
        expect(m.x + m.size).toBeLessThanOrEqual(page.width - EDGE_CLEARANCE_MM + 1e-9);
        expect(m.y + m.size).toBeLessThanOrEqual(page.height - EDGE_CLEARANCE_MM + 1e-9);
      }
      expect(qrBox.x + qrBox.width).toBeLessThanOrEqual(page.width - EDGE_CLEARANCE_MM);
      expect(qrBox.y + qrBox.height).toBeLessThanOrEqual(page.height - EDGE_CLEARANCE_MM);
      expect(pathBox(markersPath).width).toBeGreaterThan(layout.mapRect.width); // spans both sides
    });
  }

  it("prints the code text and the neighbour labels", () => {
    const { svg } = overlayFor("portrait");
    const codeLines = [...svg.querySelectorAll('[data-georef="code-text"]')].map((t) => t.textContent);
    expect(codeLines.join(" ")).toBe(ZK1_EXAMPLE);
    const all = svg.textContent ?? "";
    for (const label of ["↑ A0", "→ B1", "↓ A2", "← Z1"]) expect(all).toContain(label);
  });
});

describe("wrapCodeText", () => {
  it("breaks only at spaces", () => {
    expect(wrapCodeText(ZK1_EXAMPLE, 22)).toEqual(["ZK1 7KQ2XMDA A1", "102.630012 17.970011", "102.637512 17.980011"]);
  });
});

describe("printedScaleFactor", () => {
  it("is ~0.857 for an A4 portrait detail sheet — the scale bar used to be ~17% too long", () => {
    const k = printedScaleFactor(a4MapRect("portrait"), pageSizePx(A4, "portrait").width);
    expect(k).toBeCloseTo(0.8568, 3);
    expect(1 / k - 1).toBeCloseTo(0.167, 2);
  });
});
