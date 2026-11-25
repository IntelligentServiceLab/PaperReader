import { useEffect } from 'react';
import { X } from 'lucide-react';

interface ImagePreviewModalProps {
  src: string | null;
  caption: string;
  onClose: () => void;
}

export function ImagePreviewModal({ src, caption, onClose }: ImagePreviewModalProps) {
  useEffect(() => {
    if (!src) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [src, onClose]);

  if (!src) return null;

  return (
    <div
      className="fixed inset-0 z-50 ios-modal-backdrop flex items-center justify-center p-6"
      onClick={onClose}
    >
      <div
        className="ios-modal-enter bg-white border border-black/10 rounded-[22px] p-4 max-w-[90vw] max-h-[90vh] flex flex-col gap-3 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="rounded-2xl bg-[#F8F7F4] border border-[#ECEAE4] p-2.5 flex items-center justify-center overflow-hidden">
          <img
            src={src}
            alt={caption || '官方裁图预览'}
            className="max-w-[84vw] max-h-[76vh] object-contain rounded-lg"
          />
        </div>
        <div className="flex items-center justify-between gap-4 px-1">
          <span className="text-[12px] text-[#57534E] font-mono truncate">{caption}</span>
          <button
            type="button"
            onClick={onClose}
            className="ios-press h-8 px-3.5 rounded-xl border border-[#D6D3CD] bg-white hover:bg-[#F5F3EE] text-[12px] text-[#1C1917] font-medium inline-flex items-center gap-1.5 cursor-pointer shrink-0 transition-colors"
          >
            <X className="w-3.5 h-3.5" />
            <span>关闭 (Esc)</span>
          </button>
        </div>
      </div>
    </div>
  );
}
