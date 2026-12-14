import { afterEach, describe, expect, it } from "vitest";
import { buildSheetSection } from "../src/sheet";
import type { SnapshotResult } from "../src/snapshot";
import type { AtlasSheet } from "../src/types";

const A4 = { width: 210, height: 297 };
const BOUNDS: [number, number, number, number] = [102.630012, 17.970011, 102.637512, 17.980011];

// What snapshotSheet() returns for an unscaled A4 sheet — no MapLibre needed.
function fakeSnap(orientation: "portrait" | "landscape", scale = 1): SnapshotResult {
  const w = orientation === "portrait" ? 794 : 1123;
  const h = orientation === "portrait" ? 1123 : 794;
  return {
    dataUrl: "data:image/png;base64,",
    scaleHtml: '<div class="maplibregl-ctrl maplibregl-ctrl-scale" style="width: 100px;">100 m</div>',
    orientation,
    canvasSize: { width: w * scale, height: h * scale },
    bounds: BOUNDS,
  };
}

const sheet = (extra: Partial<AtlasSheet> = {}): AtlasSheet => ({ style: "x", headerLeft: "Zukaku", headerRight: "A1", ...extra });

afterEach(() => {
  document.body.innerHTML = "";
});

describe("buildSheetSection without georef", () => {
  it("keeps the previous layout (no inline map-box geometry, no overlay)", () => {
    const section = buildSheetSection(sheet(), "portrait", false, fakeSnap("portrait"), A4, 15);
    const box = section.querySelector<HTMLElement>(".print-map")!;
    expect(box.getAttribute("style")).toBeNull();
    expect(section.querySelector(".print-georef")).toBeNull();
    expect(section.dataset.mapBounds).toBeUndefined();
  });

  it("shrinks the scale bar by the printed image's factor (was ~17% too long on A4 portrait)", () => {
    const section = buildSheetSection(sheet(), "portrait", false, fakeSnap("portrait"), A4, 15);
    const bar = section.querySelector<HTMLElement>(".maplibregl-ctrl-scale")!;
    // 180mm printed / 794 css px ≈ 0.8568
    expect(parseFloat(bar.style.width)).toBeCloseTo(85.68, 1);
  });

  it("corrects a renderScale'd sheet by its true shrink, not just 1/renderScale", () => {
    const section = buildSheetSection(sheet({ renderScale: { x: 2, y: 2 } }), "portrait", false, fakeSnap("portrait", 2), A4, 15);
    const bar = section.querySelector<HTMLElement>(".maplibregl-ctrl-scale")!;
    expect(parseFloat(bar.style.width)).toBeCloseTo(42.84, 1); // was 50 (= 100 / 2)
  });
});

describe("buildSheetSection with georef", () => {
  const georef = {
    code: ({ bounds }: { bounds: number[] }) => `ZK1 7KQ2XMDA A1 ${bounds.map((v) => v.toFixed(6)).join(" ")}`,
    edgeLabels: { right: "A2", bottom: "B1" },
  };

  for (const orientation of ["portrait", "landscape"] as const) {
    it(`places the map box exactly on the snapshot rectangle and adds the cue overlay (${orientation})`, () => {
      const section = buildSheetSection(sheet({ georef }), orientation, false, fakeSnap(orientation), A4, 15);
      document.body.appendChild(section);
      const box = section.querySelector<HTMLElement>(".print-map")!;
      const [x, y, w, h] = section.dataset.mapRectMm!.split(" ").map(Number);
      expect(parseFloat(box.style.left)).toBeCloseTo(x, 3);
      expect(parseFloat(box.style.top)).toBeCloseTo(y, 3);
      expect(parseFloat(box.style.width)).toBeCloseTo(w, 3);
      expect(parseFloat(box.style.height)).toBeCloseTo(h, 3);
      // The box now has the snapshot's own aspect, so object-fit: contain leaves no bands.
      const snap = fakeSnap(orientation);
      expect(w / h).toBeCloseTo(snap.canvasSize.width / snap.canvasSize.height, 4);
      expect(section.querySelector(".print-georef [data-georef='markers']")).not.toBeNull();
      expect(section.querySelector(".print-georef [data-georef='qr']")).not.toBeNull();
      expect(section.querySelector(".print-footer .print-north")).not.toBeNull();
      expect(section.dataset.mapBounds).toBe("102.630012 17.970011 102.637512 17.980011");
      expect(section.dataset.georefCode).toBe("ZK1 7KQ2XMDA A1 102.630012 17.970011 102.637512 17.980011");
    });
  }

  it("leaves the map's size and position unchanged on A4 (look and scale kept, spec 5.4)", () => {
    const plain = buildSheetSection(sheet(), "portrait", false, fakeSnap("portrait"), A4, 15);
    void plain;
    const section = buildSheetSection(sheet({ georef }), "portrait", false, fakeSnap("portrait"), A4, 15);
    const [x, y, w, h] = section.dataset.mapRectMm!.split(" ").map(Number);
    expect([x, w]).toEqual([15, 180]);
    expect(h).toBeCloseTo(254.58, 1);
    expect(y).toBeCloseTo(21.21, 1);
  });

  it("can omit the north arrow and the QR", () => {
    const section = buildSheetSection(sheet({ georef: { northArrow: false } }), "portrait", false, fakeSnap("portrait"), A4, 15);
    expect(section.querySelector(".print-north")).toBeNull();
    expect(section.querySelector("[data-georef='qr']")).toBeNull();
    expect(section.querySelector("[data-georef='markers']")).not.toBeNull();
  });
});
