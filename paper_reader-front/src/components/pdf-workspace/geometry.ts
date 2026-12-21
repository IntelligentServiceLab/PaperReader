import type { CSSProperties } from 'react';
import type { BBox } from '../../types/workbench';

export function bboxToStyle(bbox: BBox): CSSProperties {
  const [x0, y0, x1, y1] = bbox;
  return {
    left: `${(x0 / 10).toFixed(2)}%`,
    top: `${(y0 / 10).toFixed(2)}%`,
    width: `${(Math.max(1, x1 - x0) / 10).toFixed(2)}%`,
    height: `${(Math.max(1, y1 - y0) / 10).toFixed(2)}%`,
  };
}

export function extractNormalizedLineRects(range: Range, pageRect: DOMRect): BBox[] {
  const raw: BBox[] = [];
  for (const r of Array.from(range.getClientRects())) {
    if (r.width <= 1.5 || r.height <= 1.5) continue;
    if (
      r.right <= pageRect.left ||
      r.left >= pageRect.right ||
      r.bottom <= pageRect.top ||
      r.top >= pageRect.bottom
    ) {
      continue;
    }
    const left = Math.max(pageRect.left, r.left);
    const top = Math.max(pageRect.top, r.top);
    const right = Math.min(pageRect.right, r.right);
    const bottom = Math.min(pageRect.bottom, r.bottom);
    const x0 = Math.round(((left - pageRect.left) / pageRect.width) * 10000) / 10;
    const y0 = Math.round(((top - pageRect.top) / pageRect.height) * 10000) / 10;
    const x1 = Math.round(((right - pageRect.left) / pageRect.width) * 10000) / 10;
    const y1 = Math.round(((bottom - pageRect.top) / pageRect.height) * 10000) / 10;
    if (x1 - x0 >= 1.5 && y1 - y0 >= 1.5) {
      raw.push([x0, y0, x1, y1]);
    }
  }

  if (raw.length <= 1) return raw;
  raw.sort((a, b) => (Math.abs(a[1] - b[1]) < 4 ? a[0] - b[0] : a[1] - b[1]));

  const merged: BBox[] = [raw[0]];
  for (let i = 1; i < raw.length; i += 1) {
    const cur = raw[i];
    const prev = merged[merged.length - 1];
    if (
      Math.abs(prev[1] - cur[1]) < 6 &&
      Math.abs(prev[3] - cur[3]) < 6 &&
      cur[0] <= prev[2] + 8
    ) {
      merged[merged.length - 1] = [
        Math.min(prev[0], cur[0]),
        Math.min(prev[1], cur[1]),
        Math.max(prev[2], cur[2]),
        Math.max(prev[3], cur[3]),
      ];
    } else {
      merged.push(cur);
    }
  }
  return merged;
}
