import { resolveMargin } from "./layout";
import {
  buildCueOverlay,
  buildNorthArrow,
  computeCueLayout,
  containRect,
  mapBoxMm,
  orientedPageMm,
  printedScaleFactor,
  qrMatrix,
} from "./georef";
import type { SnapshotResult } from "./snapshot";
import type { AtlasSheet, MarginInput, Orientation, PageSize, RectMm, SheetGeometry } from "./types";

/**
 * Lays out one printed sheet from its snapshot: header, map image, footer
 * (scale bar, north arrow) and — when `sheet.georef` is set — the
 * georeference cues around the map. Kept apart from index.ts so the layout
 * can be tested in jsdom with a fake snapshot (no WebGL).
 */
export function buildSheetSection(
  sheet: AtlasSheet,
  orientation: Orientation,
  rotated: boolean,
  snap: SnapshotResult,
  pageSize: PageSize,
  marginInput: MarginInput | undefined,
): HTMLElement {
  const section = document.createElement("section");
  section.className = `print-page ${orientation}-page${sheet.className ? ` ${sheet.className}` : ""}`;

  const inner = document.createElement("div");
  inner.className = `print-page-inner ${orientation}-page${rotated ? " rotated" : ""}`;

  // Where the snapshot actually lands on paper. Without georef this is
  // only used to size the scale bar; with georef the map box is placed
  // exactly here, so the box, the image and the cues all agree (no
  // letterbox bands — dwg7/zukaku ADR 0015 / spec ZK1 R-3).
  const page = orientedPageMm(pageSize, orientation);
  const margin = resolveMargin(marginInput);
  const aspect = snap.canvasSize.width / snap.canvasSize.height;
  let mapRect: RectMm = containRect(mapBoxMm(page, margin), aspect);

  const georef = sheet.georef;
  let overlay: SVGSVGElement | undefined;
  if (georef) {
    const geometryBefore: SheetGeometry = { bounds: snap.bounds, mapRect };
    const codeText = georef.code?.(geometryBefore);
    const qrModules = codeText ? qrMatrix(codeText).length : 0;
    const layout = computeCueLayout(page, mapRect, qrModules);
    if (layout.mapShrunk) {
      console.warn(
        `[maplibre-gl-atlas] georef: margins too small for the cues at minimum size; the map on sheet "${sheet.headerRight ?? ""}" was shrunk to fit them outside it.`,
      );
    }
    mapRect = layout.mapRect;
    overlay = buildCueOverlay({ page, layout, georef, codeText });
    section.dataset.mapBounds = snap.bounds.map((v) => v.toFixed(6)).join(" ");
    section.dataset.mapRectMm = [mapRect.x, mapRect.y, mapRect.width, mapRect.height].map((v) => v.toFixed(3)).join(" ");
    if (codeText) section.dataset.georefCode = codeText;
  }

  const header = document.createElement("div");
  header.className = "print-header";
  if (georef) {
    // Keep header text clear of the corner markers (which can reach into
    // the header band when the map is letterboxed horizontally).
    header.style.left = `${Math.max(margin.left, mapRect.x)}mm`;
    header.style.right = `${Math.max(margin.right, page.width - mapRect.x - mapRect.width)}mm`;
  }
  if (sheet.headerLeft) {
    const brand = document.createElement("div");
    brand.className = "print-brand";
    brand.textContent = sheet.headerLeft;
    header.appendChild(brand);
  }
  if (sheet.headerRight) {
    const ref = document.createElement("div");
    ref.className = "print-ref";
    ref.textContent = sheet.headerRight;
    header.appendChild(ref);
  }
  inner.appendChild(header);

  const mapBox = document.createElement("div");
  mapBox.className = "print-map";
  if (georef) {
    mapBox.style.top = `${mapRect.y}mm`;
    mapBox.style.left = `${mapRect.x}mm`;
    mapBox.style.width = `${mapRect.width}mm`;
    mapBox.style.height = `${mapRect.height}mm`;
    mapBox.style.right = "auto";
    mapBox.style.bottom = "auto";
  }
  const img = document.createElement("img");
  img.src = snap.dataUrl;
  img.alt = "";
  mapBox.appendChild(img);
  inner.appendChild(mapBox);

  if (sheet.footer !== false) {
    const footer = document.createElement("div");
    footer.className = "print-footer";
    if (georef) {
      footer.style.left = `${Math.max(margin.left, mapRect.x) + 1}mm`;
    }
    // scaleHtml is MapLibre's own ScaleControl markup — not user-supplied,
    // safe to carry over as static HTML (see snapshot.ts).
    footer.innerHTML = snap.scaleHtml;
    const scaleEl = footer.querySelector<HTMLElement>(".maplibregl-ctrl-scale");
    if (scaleEl) {
      const widthPx = parseFloat(scaleEl.style.width);
      if (!Number.isNaN(widthPx)) {
        scaleEl.style.width = `${widthPx * printedScaleFactor(mapRect, snap.canvasSize.width)}px`;
      }
    }
    if (georef && georef.northArrow !== false) {
      const arrow = buildNorthArrow(Math.min(8, margin.bottom * 0.5));
      arrow.style.marginLeft = "6mm";
      footer.appendChild(arrow);
    }
    inner.appendChild(footer);
  }

  if (overlay) inner.appendChild(overlay);

  section.appendChild(inner);
  return section;
}
