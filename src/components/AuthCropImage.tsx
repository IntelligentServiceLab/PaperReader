import { useEffect, useState } from 'react';
import { ImageOff, Loader2 } from 'lucide-react';
import { apiBlob, normalizeApiUrl } from '../api/client';

interface AuthCropImageProps {
  url: string;
  alt: string;
  caption: string;
  onPreview: (blobUrl: string, caption: string) => void;
  variant?: 'thumb' | 'block';
  className?: string;
}

export function AuthCropImage({
  url,
  alt,
  caption,
  onPreview,
  variant = 'thumb',
  className,
}: AuthCropImageProps) {
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    let objectUrl: string | null = null;
    setBlobUrl(null);
    setFailed(false);

    const resolvedUrl = normalizeApiUrl(url);
    apiBlob(resolvedUrl, controller.signal)
      .then((blob) => {
        if (controller.signal.aborted) return;
        objectUrl = URL.createObjectURL(blob);
        setBlobUrl(objectUrl);
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setFailed(true);
        }
      });

    return () => {
      controller.abort();
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [url]);

  if (variant === 'block') {
    return (
      <button
        type="button"
        disabled={!blobUrl}
        onClick={(e) => {
          e.stopPropagation();
          if (blobUrl) onPreview(blobUrl, caption);
        }}
        title={blobUrl ? '点击查看大图' : undefined}
        className={`group/img relative w-full flex flex-col items-center justify-center rounded-xl border border-[#E6E4DD] bg-[#FAF9F6] hover:border-[#D97706]/60 p-2 overflow-hidden transition-colors cursor-pointer disabled:cursor-default ${className ?? ''}`}
      >
        {blobUrl ? (
          <img
            src={blobUrl}
            alt={alt}
            className="max-w-full max-h-[380px] object-contain rounded-lg"
          />
        ) : failed ? (
          <div className="h-28 w-full flex flex-col items-center justify-center gap-1.5 text-[#8C959F]">
            <ImageOff className="w-5 h-5" />
            <span className="text-[11.5px]">图片加载失败</span>
          </div>
        ) : (
          <div className="h-28 w-full flex flex-col items-center justify-center gap-1.5 text-[#8C959F]">
            <Loader2 className="w-5 h-5 animate-spin text-[#D97706]" />
            <span className="text-[11.5px]">正在加载原图…</span>
          </div>
        )}
      </button>
    );
  }

  return (
    <button
      type="button"
      disabled={!blobUrl}
      onClick={() => {
        if (blobUrl) onPreview(blobUrl, caption);
      }}
      className={`flex flex-col items-center gap-1 p-1 border border-[#E5E7EB] rounded-md bg-[#F8F7F4] hover:border-[#2563EB] transition-colors cursor-pointer disabled:cursor-default ${className ?? ''}`}
    >
      <div className="w-[74px] h-[54px] rounded overflow-hidden bg-[#F1EFEA] flex items-center justify-center">
        {blobUrl ? (
          <img src={blobUrl} alt={alt} className="w-full h-full object-cover" />
        ) : failed ? (
          <ImageOff className="w-4 h-4 text-[#8C959F]" />
        ) : (
          <Loader2 className="w-4 h-4 text-[#8C959F] animate-spin" />
        )}
      </div>
      <span className="text-[10.5px] font-mono text-[#57606A]">{alt}</span>
    </button>
  );
}
