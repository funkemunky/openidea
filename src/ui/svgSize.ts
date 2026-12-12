/**
 * Intrinsic CSS pixel dimensions of SVGs and Markdown preview images, so
 * diagrams and embedded `.svg` / raster assets scale with `--markdown-zoom-scale`.
 */

const UNIT_PX: Record<string, number> = {
  "": 1,
  px: 1,
  pt: 96 / 72,
  pc: 16,
  in: 96,
  cm: 96 / 2.54,
  mm: 96 / 25.4,
};

/** Parses an absolute SVG/HTML length into CSS pixels (ignoring `%`, `em`, etc.). */
export function parseLengthPx(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const m = /^\s*(\d+(?:\.\d+)?|\.\d+)\s*([a-z%]*)\s*$/i.exec(raw);
  if (!m) return null;
  const factor = UNIT_PX[m[2]!.toLowerCase()];
  if (!factor) return null;
  const n = Number(m[1]) * factor;
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** Parses `viewBox="minX minY width height"` into `{ w, h }`. */
export function parseViewBoxSize(raw: string | null | undefined): { w: number; h: number } | null {
  if (!raw) return null;
  const parts = raw
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  if (parts.length !== 4) return null;
  const w = parts[2]!;
  const h = parts[3]!;
  return Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0 ? { w, h } : null;
}
