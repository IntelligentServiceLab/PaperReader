import { useEffect, useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import { CheckCircle2, FileUp, Loader2, Sparkles, X, AlertCircle } from 'lucide-react';
import { uploadPaperApi } from '../api/papers';

interface UploadPaperModalProps {
  open: boolean;
  onClose: () => void;
  onPaperReady: (
    paperId: string,
    meta?: { parseStatus: string; instantHit: boolean }
  ) => Promise<void> | void;
}

export function UploadPaperModal({ open, onClose, onPaperReady }: UploadPaperModalProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState('');
  const [dragging, setDragging] = useState(false);

  const [uploading, setUploading] = useState(false);
  const [stageText, setStageText] = useState('');
  const [progress, setProgress] = useState(0);
  const [instantMessage, setInstantMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setInstantMessage(null);
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && !uploading) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, uploading, onClose]);

  if (!open) return null;

  const acceptFile = (picked: File | null | undefined) => {
    if (!picked) return;
    const isPdf =
      picked.type === 'application/pdf' || picked.name.toLowerCase().endsWith('.pdf');
    if (!isPdf) {
      setError('请选择 PDF 格式文件（.pdf）。');
      return;
    }
    setError(null);
    setInstantMessage(null);
    setFile(picked);
    const baseName = picked.name.replace(/\.pdf$/i, '');
    setTitle(baseName);
  };

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    acceptFile(e.target.files?.[0]);
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    acceptFile(e.dataTransfer.files?.[0]);
  };

  const handleUpload = async () => {
    if (!file || uploading) return;
    setUploading(true);
    setError(null);
    setInstantMessage(null);
    setProgress(28);
    setStageText('正在上传 PDF 文件…');

    try {
      const res = await uploadPaperApi(file, title);
      const isInstantHit = Boolean(res.instantHit ?? res.instant_hit);
      const normalizedStatus = (res.parseStatus || 'PROCESSING').toUpperCase();

      if (isInstantHit || normalizedStatus === 'READY') {
        setProgress(100);
        setInstantMessage(
          isInstantHit
            ? '检测到相同内容的 PDF 已完成解析，已为你秒传并加入书架'
            : '上传并就绪，正在打开…'
        );
        await onPaperReady(res.paperId, {
          parseStatus: 'READY',
          instantHit: isInstantHit,
        });
        window.setTimeout(() => {
          setFile(null);
          setTitle('');
          onClose();
        }, 450);
      } else {
        setProgress(100);
        await onPaperReady(res.paperId, {
          parseStatus: normalizedStatus,
          instantHit: false,
        });
        setFile(null);
        setTitle('');
        onClose();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '上传失败，请稍后重试');
    } finally {
      setUploading(false);
    }
  };

  const busy = uploading;

  return (
    <div
      className="ios-modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4"
      onClick={() => {
        if (!busy) onClose();
      }}
    >
      <div
        className="ios-modal-enter w-full max-w-[480px] max-h-[calc(100dvh-2rem)] flex flex-col bg-white overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-[#E6E4DD] flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-7.5 h-7.5 rounded-lg bg-[#FEF3C7] border border-[#FDE68A] flex items-center justify-center text-[#B45309]">
              <FileUp className="w-4 h-4" />
            </div>
            <h2 className="text-[14.5px] font-semibold text-[#1F2328]">上传论文 PDF</h2>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            title="关闭"
            className="p-1.5 rounded-md text-[#57606A] hover:bg-[#F5F3EE] disabled:opacity-40 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 overflow-y-auto flex-1 min-h-0">
          {error && (
            <div className="px-3.5 py-2.5 rounded-lg bg-[#FEF2F2] border border-[#FECACA] text-[#B91C1C] text-[12.5px] flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {instantMessage && (
            <div className="px-3.5 py-2.5 rounded-lg bg-[#ECFDF5] border border-[#A7F3D0] text-[#047857] text-[12.5px] flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>{instantMessage}</span>
            </div>
          )}

          {/* Dropzone */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              if (!busy) setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={handleDrop}
            onClick={() => {
              if (!busy) fileInputRef.current?.click();
            }}
            className={`p-6 rounded-xl border-2 border-dashed text-center transition-colors cursor-pointer ${
              dragging
                ? 'border-[#D97706] bg-[#FFFBEB]'
                : 'border-[#D1D5DB] bg-[#FAF9F6] hover:border-[#D97706]/70'
            } ${busy ? 'opacity-60 cursor-not-allowed' : ''}`}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept=".pdf,application/pdf"
              onChange={handleFileChange}
              className="hidden"
            />
            <FileUp className="w-7 h-7 text-[#D97706] mx-auto mb-2" />
            {file ? (
              <div className="space-y-0.5">
                <p className="text-[13px] font-medium text-[#1F2328] truncate px-2">
                  {file.name}
                </p>
                <p className="text-[11.5px] font-mono text-[#8C959F]">
                  {(file.size / (1024 * 1024)).toFixed(2)} MB · 点击更换文件
                </p>
              </div>
            ) : (
              <div className="space-y-1">
                <p className="text-[13px] font-medium text-[#1F2328]">
                  拖拽 PDF 到此处，或点击选择文件
                </p>
                <p className="text-[11.5px] text-[#8C959F]">
                  支持全站 SHA-256 秒传去重与后台自动解析入库
                </p>
              </div>
            )}
          </div>

          {/* Optional Custom Title */}
          <div className="space-y-1.5">
            <label htmlFor="uploadTitle" className="block text-[12px] font-medium text-[#57606A]">
              论文显示标题（可选）
            </label>
            <input
              id="uploadTitle"
              type="text"
              disabled={busy}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="默认使用 PDF 文件名"
              className="ios-input w-full h-10 px-3 text-[13px] disabled:opacity-60"
            />
          </div>

          {/* Upload / Polling Progress */}
          {busy && (
            <div className="p-3.5 rounded-xl bg-[#FAF9F6] border border-[#E6E4DD] space-y-2">
              <div className="flex items-center justify-between text-[12px]">
                <span className="inline-flex items-center gap-1.5 text-[#1F2328] font-medium">
                  <Sparkles className="w-3.5 h-3.5 text-[#D97706] animate-pulse" />
                  <span>{stageText}</span>
                </span>
                <span className="font-mono tabular-nums text-[#57606A]">{progress}%</span>
              </div>
              <div className="h-2 w-full rounded-full bg-[#E6E4DD] overflow-hidden">
                <div
                  style={{ width: `${progress}%` }}
                  className="h-full rounded-full bg-[#D97706] transition-all duration-300"
                />
              </div>
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              disabled={busy}
              onClick={onClose}
              className="ios-press h-9 px-3.5 rounded-xl border border-[#D1D5DB] bg-white hover:bg-[#F5F3EE] disabled:opacity-45 text-[13px] text-[#57606A] cursor-pointer"
            >
              取消
            </button>
            <button
              type="button"
              disabled={!file || busy}
              onClick={() => void handleUpload()}
              className="ios-press h-9 px-4 rounded-xl bg-[#D97706] hover:bg-[#B45309] disabled:opacity-45 text-white text-[13px] font-medium inline-flex items-center gap-1.5 cursor-pointer disabled:cursor-not-allowed"
            >
              {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>{busy ? '处理中…' : '开始上传'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
