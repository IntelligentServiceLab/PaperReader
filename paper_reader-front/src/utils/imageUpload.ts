/**
 * AI 对话框用户截图上传与客户端 Canvas 压缩工具。
 * 约束与 Spring Boot / Python 服务端三端严格对齐（适配 2C2G 部署环境）。
 */

export const MAX_CHAT_IMAGES = 3;
export const MAX_IMAGE_LONG_EDGE = 1280;
export const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
export const DEFAULT_VISUAL_QUESTION = '请结合图片内容进行详细解析。';
export const ALLOWED_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;

export interface PendingChatImage {
  id: string;
  name: string;
  dataUrl: string;
  sizeBytes: number;
}

function estimateDataUrlBytes(dataUrl: string): number {
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx < 0) return dataUrl.length;
  const b64 = dataUrl.slice(commaIdx + 1);
  const padding = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((b64.length * 3) / 4) - padding);
}

function canvasToDataUrl(canvas: HTMLCanvasElement, preferredMime: string, quality: number): string {
  const webp = canvas.toDataURL(preferredMime, quality);
  if (preferredMime === 'image/webp' && webp.startsWith('data:image/webp;base64,')) {
    return webp;
  }
  return canvas.toDataURL('image/jpeg', quality);
}

function loadImageElement(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('无法读取该图片文件，请确认文件未损坏。'));
    };
    img.src = objectUrl;
  });
}

/**
 * 校验并压缩单张图片（长边 ≤ 1280px，WebP/JPEG 质量 0.82；若超 2MB 自动降质重试）。
 */
export async function compressImageFile(file: File, fallbackIndex = 1): Promise<PendingChatImage> {
  const mime = (file.type || '').toLowerCase();
  if (!ALLOWED_IMAGE_TYPES.includes(mime as (typeof ALLOWED_IMAGE_TYPES)[number])) {
    throw new Error('仅支持 PNG、JPEG 或 WebP 格式的图片。');
  }

  let sourceWidth = 0;
  let sourceHeight = 0;
  let drawSource: CanvasImageSource;
  let bitmapToClose: ImageBitmap | null = null;

  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(file);
    bitmapToClose = bitmap;
    sourceWidth = bitmap.width;
    sourceHeight = bitmap.height;
    drawSource = bitmap;
  } else {
    const img = await loadImageElement(file);
    sourceWidth = img.naturalWidth || img.width;
    sourceHeight = img.naturalHeight || img.height;
    drawSource = img;
  }

  try {
    if (sourceWidth <= 0 || sourceHeight <= 0) {
      throw new Error('图片尺寸无效。');
    }

    const scale = Math.min(1, MAX_IMAGE_LONG_EDGE / Math.max(sourceWidth, sourceHeight));
    const targetWidth = Math.max(1, Math.round(sourceWidth * scale));
    const targetHeight = Math.max(1, Math.round(sourceHeight * scale));

    const canvas = document.createElement('canvas');
    canvas.width = targetWidth;
    canvas.height = targetHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('当前浏览器不支持图片压缩。');
    }
    ctx.drawImage(drawSource, 0, 0, targetWidth, targetHeight);

    const preferredMime = mime === 'image/png' ? 'image/webp' : mime;
    let dataUrl = canvasToDataUrl(canvas, preferredMime, 0.82);
    let sizeBytes = estimateDataUrlBytes(dataUrl);

    if (sizeBytes > MAX_IMAGE_BYTES) {
      dataUrl = canvasToDataUrl(canvas, 'image/jpeg', 0.68);
      sizeBytes = estimateDataUrlBytes(dataUrl);
    }
    if (sizeBytes > MAX_IMAGE_BYTES) {
      throw new Error('压缩后图片仍超过 2MB，请裁剪后再上传。');
    }

    const ext = dataUrl.startsWith('data:image/webp;') ? 'webp' : 'jpg';
    const rawName = (file.name || '').trim();
    const safeName = rawName || `screenshot-${fallbackIndex}.${ext}`;
    const id = `img_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

    return {
      id,
      name: safeName,
      dataUrl,
      sizeBytes,
    };
  } finally {
    bitmapToClose?.close();
  }
}
