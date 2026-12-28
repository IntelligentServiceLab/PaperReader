import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { BBox } from '../types/workbench';
import { MAX_IMAGE_BYTES, type PendingChatImage } from './imageUpload';

/** 局部裁图最大长边像素上限（平衡架构图小字可读性与视觉 Token 成本）。 */
const MAX_CROP_LONG_EDGE = 1200;
/** 默认可读超采样倍率（小框按此倍率清晰渲染，不强行放大到 1200px）。 */
const TARGET_CROP_SCALE = 2.2;
/** 局部裁剪安全外扩比例（单边 5%，避免紧贴框线截断箭头或字符边缘）。 */
const CROP_PAD_RATIO = 0.05;
/** 门禁 2：当用户框选覆盖某已知图表/公式面积 ≥ 65% 时，交由后端复用官方 MinerU 整图，避免双发。 */
export const FULL_FIGURE_COVERAGE_THRESHOLD = 0.65;

function bboxArea(box: BBox): number {
  return Math.max(0, box[2] - box[0]) * Math.max(0, box[3] - box[1]);
}

function intersectionArea(a: BBox, b: BBox): number {
  const ix0 = Math.max(a[0], b[0]);
  const iy0 = Math.max(a[1], b[1]);
  const ix1 = min(a[2], b[2]);
  const iy1 = min(a[3], b[3]);
  if (ix1 <= ix0 || iy1 <= iy0) return 0;
  return (ix1 - ix0) * (iy1 - iy0);
}

function min(a: number, b: number): number {
  return a < b ? a : b;
}

function estimateDataUrlBytes(dataUrl: string): number {
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx < 0) return dataUrl.length;
  const b64 = dataUrl.slice(commaIdx + 1);
  const padding = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((b64.length * 3) / 4) - padding);
}

function encodeCrispCanvas(canvas: HTMLCanvasElement): { dataUrl: string; ext: string } {
  // 门禁 3：优先无损 PNG 避免架构图细线/小字出现 JPEG 伪影；超 2MB 再降级高质 WebP/JPEG。
  const pngUrl = canvas.toDataURL('image/png');
  if (estimateDataUrlBytes(pngUrl) <= MAX_IMAGE_BYTES) {
    return { dataUrl: pngUrl, ext: 'png' };
  }
  const webpQualities = [0.91, 0.84, 0.72];
  for (const q of webpQualities) {
    const webpUrl = canvas.toDataURL('image/webp', q);
    if (
      webpUrl.startsWith('data:image/webp;base64,') &&
      estimateDataUrlBytes(webpUrl) <= MAX_IMAGE_BYTES
    ) {
      return { dataUrl: webpUrl, ext: 'webp' };
    }
  }
  const jpegUrl = canvas.toDataURL('image/jpeg', 0.86);
  return { dataUrl: jpegUrl, ext: 'jpg' };
}

function padNormalizedBBox(bbox: BBox, ratio: number = CROP_PAD_RATIO): BBox {
  const w = Math.max(1, bbox[2] - bbox[0]);
  const h = Math.max(1, bbox[3] - bbox[1]);
  const padX = w * ratio;
  const padY = h * ratio;
  return [
    Math.max(0, bbox[0] - padX),
    Math.max(0, bbox[1] - padY),
    Math.min(1000, bbox[2] + padX),
    Math.min(1000, bbox[3] + padY),
  ];
}

export interface CropGateDecision {
  shouldCrop: boolean;
  reason: 'visual_subregion' | 'unparsed_graphic' | 'skip_pure_text' | 'skip_full_figure';
  coverage?: number;
}

/**
 * 门禁 1 + 门禁 2：判断当前用户框选区域是否需要前端 `pdf.js` 局部高清裁图。
 *
 * - 门禁 1（按内容类型）：命中纯正文且无视觉块重叠 → 不裁图（0 视觉 Token）；
 * - 门禁 2（按覆盖比例）：命中已知图表/公式且覆盖面积 ≥ 65% → 不裁图，复用 MinerU 官方整图；
 * - 未命中任何文本块的自定义图形区（如未解析示意图）→ 裁图兜底。
 */
export function evaluateRegionCropGates(
  userBBox: BBox,
  visualBBoxes: BBox[] = [],
  textBBoxes: BBox[] = []
): CropGateDecision {
  const userArea = bboxArea(userBBox);
  if (userArea <= 0) {
    return { shouldCrop: false, reason: 'skip_pure_text' };
  }

  let bestCoverage = 0;
  let hitsVisual = false;
  for (const fig of visualBBoxes) {
    const figArea = bboxArea(fig);
    if (figArea <= 0) continue;
    const inter = intersectionArea(userBBox, fig);
    if (inter <= 0) continue;
    const overlapOnUser = inter / userArea;
    if (overlapOnUser >= 0.05) {
      hitsVisual = true;
      const coverage = inter / figArea;
      if (coverage > bestCoverage) {
        bestCoverage = coverage;
      }
    }
  }

  if (hitsVisual) {
    if (bestCoverage >= FULL_FIGURE_COVERAGE_THRESHOLD) {
      return {
        shouldCrop: false,
        reason: 'skip_full_figure',
        coverage: bestCoverage,
      };
    }
    return {
      shouldCrop: true,
      reason: 'visual_subregion',
      coverage: bestCoverage,
    };
  }

  let hitsText = false;
  for (const txt of textBBoxes) {
    const inter = intersectionArea(userBBox, txt);
    if (inter <= 0) continue;
    if (inter / userArea >= 0.15) {
      hitsText = true;
      break;
    }
  }

  if (hitsText) {
    return { shouldCrop: false, reason: 'skip_pure_text' };
  }

  return { shouldCrop: true, reason: 'unparsed_graphic' };
}

/**
 * 复用 `useHighZoomDetailLayer.ts` 已验证的 `page.getViewport({ scale, offsetX, offsetY })` + `transform`
 * 方案，在浏览器端精准截取用户框选的局部高清子图（零后端重依赖、零留白偏移）。
 */
export async function cropPdfRegionWithGates(
  pdfDoc: PDFDocumentProxy,
  pageNum: number,
  userBBox: BBox,
  visualBBoxes: BBox[] = [],
  textBBoxes: BBox[] = []
): Promise<{ crop: PendingChatImage | null; decision: CropGateDecision }> {
  const decision = evaluateRegionCropGates(userBBox, visualBBoxes, textBBoxes);
  if (!decision.shouldCrop) {
    return { crop: null, decision };
  }

  const page = await pdfDoc.getPage(pageNum);
  const baseVp = page.getViewport({ scale: 1.0 });
  const padded = padNormalizedBBox(userBBox, CROP_PAD_RATIO);

  const ptX0 = (padded[0] / 1000) * baseVp.width;
  const ptY0 = (padded[1] / 1000) * baseVp.height;
  const ptW = Math.max(1, ((padded[2] - padded[0]) / 1000) * baseVp.width);
  const ptH = Math.max(1, ((padded[3] - padded[1]) / 1000) * baseVp.height);

  // 门禁 3：按目标可读倍率渲染；小框不强行拉大，大框长边封顶 1200px，保持原始宽高比。
  const maxDimScale = MAX_CROP_LONG_EDGE / Math.max(ptW, ptH, 1);
  const cropScale = Math.max(0.5, Math.min(TARGET_CROP_SCALE, maxDimScale));

  const cssX0 = ptX0 * cropScale;
  const cssY0 = ptY0 * cropScale;
  const backingW = Math.max(1, Math.min(MAX_CROP_LONG_EDGE, Math.round(ptW * cropScale)));
  const backingH = Math.max(1, Math.min(MAX_CROP_LONG_EDGE, Math.round(ptH * cropScale)));
  const scaleX = backingW / Math.max(1, ptW * cropScale);
  const scaleY = backingH / Math.max(1, ptH * cropScale);

  const patchVp = page.getViewport({
    scale: cropScale,
    offsetX: -cssX0,
    offsetY: -cssY0,
  });

  const offscreen = document.createElement('canvas');
  offscreen.width = backingW;
  offscreen.height = backingH;
  const ctx = offscreen.getContext('2d');
  if (!ctx) {
    offscreen.width = 0;
    offscreen.height = 0;
    return { crop: null, decision };
  }

  try {
    // 先铺纯白底防止透明区域编码 PNG/JPEG 时发黑
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, backingW, backingH);
    const task = page.render({
      canvas: offscreen,
      viewport: patchVp,
      transform: [scaleX, 0, 0, scaleY, 0, 0],
    });
    await task.promise;

    const { dataUrl, ext } = encodeCrispCanvas(offscreen);
    const sizeBytes = estimateDataUrlBytes(dataUrl);
    if (sizeBytes > MAX_IMAGE_BYTES) {
      return { crop: null, decision };
    }
    const id = `crop-${pageNum}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    return {
      crop: {
        id,
        name: `region-p${pageNum}-focus.${ext}`,
        dataUrl,
        sizeBytes,
      },
      decision,
    };
  } finally {
    offscreen.width = 0;
    offscreen.height = 0;
  }
}
