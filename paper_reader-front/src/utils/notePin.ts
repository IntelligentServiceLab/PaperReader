import type { BBox } from '../types/workbench';

/** 纯图钉点锚框的宽/高容差阈值（0–1000 归一化空间）。 */
export const PIN_POINT_EPSILON = 2;

/** 将归一化坐标夹紧至留有边距的 [12, 988] 范围，避免图钉贴边被容器裁切。 */
export function clampNormalizedPinPoint(x: number, y: number): { x: number; y: number } {
  const safeX = Number.isFinite(x) ? Math.min(988, Math.max(12, Math.round(x * 10) / 10)) : 500;
  const safeY = Number.isFinite(y) ? Math.min(988, Math.max(12, Math.round(y * 10) / 10)) : 500;
  return { x: safeX, y: safeY };
}

/** 构造零面积图钉点坐标 [x, y, x, y]。 */
export function pointToPinBBox(x: number, y: number): BBox {
  const pt = clampNormalizedPinPoint(x, y);
  return [pt.x, pt.y, pt.x, pt.y];
}

/** 判断坐标是否为纯图钉点锚框（而非带面积的 PDF 选区矩形）。 */
export function isPinAnchorBBox(bbox: BBox | null | undefined): boolean {
  if (!Array.isArray(bbox) || bbox.length !== 4) return false;
  const [x0, y0, x1, y1] = bbox;
  if (![x0, y0, x1, y1].every((v) => typeof v === 'number' && Number.isFinite(v))) {
    return false;
  }
  return Math.abs(x1 - x0) <= PIN_POINT_EPSILON && Math.abs(y1 - y0) <= PIN_POINT_EPSILON;
}

/** 从图钉点或历史选区矩形中提取图钉渲染坐标（矩形取左上角）。 */
export function getPinAnchorPoint(bbox: BBox): { x: number; y: number } {
  return clampNormalizedPinPoint(bbox[0], bbox[1]);
}

/** 当前 PDF 图钉放置模式的目标实体（精读笔记或全局对话）。 */
export type PinPlacementTarget =
  | { kind: 'note_tag'; id: number; title: string }
  | { kind: 'thread'; id: string; title: string };
