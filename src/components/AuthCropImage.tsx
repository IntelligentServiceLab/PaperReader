import { useEffect, useState } from 'react';
import { ImageOff, Loader2 } from 'lucide-react';
import { apiBlob, normalizeApiUrl } from '../api/client';

interface AuthCropImageProps {
  url: string;
  alt: string;
  caption: string;
  onPreview: (blobUrl: string, caption: string) => void;
}

export function AuthCropImage({ url, alt, caption, onPreview }: AuthCropImageProps) {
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

  return (
    <button
      type="button"
      disabled={!blobUrl}
      onClick={() => {
        if (blobUrl) onPreview(blobUrl, caption);
      }}
      className="flex flex-col items-center gap-1 p-1 border border-[#E5E7EB] rounded-md bg-[#F8F7F4] hover:border-[#2563EB] transition-colors cursor-pointer disabled:cursor-default"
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
