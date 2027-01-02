import { useEffect, useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  FileText,
  FileUp,
  HardDrive,
  Loader2,
  Plus,
  RotateCcw,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { formatClientError } from '../api/client';
import { uploadPaperApi } from '../api/papers';
import { computeSampledFileFingerprint } from '../utils/fileFingerprint';

const MAX_BATCH_FILES = 20;

type UploadItemStatus =
  | 'pending'
  | 'uploading'
  | 'ready'
  | 'processing'
  | 'local_only'
  | 'error';

interface UploadQueueItem {
  id: string;
  file: File;
  title: string;
  status: UploadItemStatus;
  paperId?: string;
  instantHit?: boolean;
  mineruQuotaExceeded?: boolean;
  message?: string;
}

export interface BatchUploadSummary {
  succeeded: Array<{
    paperId: string;
    parseStatus: string;
    instantHit: boolean;
    mineruQuotaExceeded: boolean;
  }>;
  failedCount: number;
}

interface UploadPaperModalProps {
  open: boolean;
  onClose: () => void;
  onPaperReady: (
    paperId: string,
    meta?: { parseStatus: string; instantHit: boolean }
  ) => Promise<void> | void;
  onItemUploaded?: (
    paperId: string,
    meta: { parseStatus: string; instantHit: boolean; mineruQuotaExceeded: boolean }
  ) => Promise<void> | void;
  onBatchComplete?: (summary: BatchUploadSummary) => Promise<void> | void;
}

function isPdfFile(file: File): boolean {
  return file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
}

function createFallbackFileId(): string {
  const randomPart =
    typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  return `fallback:${randomPart}`;
}

function formatFileSizeMb(bytes: number): string {
  return (bytes / (1024 * 1024)).toFixed(2);
}

function renderStatusBadge(item: UploadQueueItem) {
  switch (item.status) {
    case 'pending':
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#EFECE5] text-[#57606A] text-[11px] font-medium shrink-0">
          <Clock className="w-3 h-3" />
          待上传
        </span>
      );
    case 'uploading':
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#FFFBEB] border border-[#FDE68A] text-[#B45309] text-[11px] font-medium shrink-0">
          <Loader2 className="w-3 h-3 animate-spin" />
          上传中
        </span>
      );
    case 'ready':
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#ECFDF5] border border-[#A7F3D0] text-[#047857] text-[11px] font-medium shrink-0">
          <CheckCircle2 className="w-3 h-3" />
          {item.instantHit ? '秒传就绪' : '已就绪'}
        </span>
      );
    case 'processing':
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#FFFBEB] border border-[#FDE68A] text-[#92400E] text-[11px] font-medium shrink-0">
          <Sparkles className="w-3 h-3" />
          后台解析中
        </span>
      );
    case 'local_only':
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#EFECE5] border border-[#D1D5DB] text-[#57606A] text-[11px] font-medium shrink-0">
          <HardDrive className="w-3 h-3" />
          已入书架 · 仅本地阅读
        </span>
      );
    case 'error':
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#FEF2F2] border border-[#FECACA] text-[#B91C1C] text-[11px] font-medium shrink-0">
          <AlertCircle className="w-3 h-3" />
          上传失败
        </span>
      );
  }
}

export function UploadPaperModal({
  open,
  onClose,
  onPaperReady,
  onItemUploaded,
  onBatchComplete,
}: UploadPaperModalProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const mountedRef = useRef(true);
  const itemsRef = useRef<UploadQueueItem[]>([]);
  const appendSessionSeqRef = useRef(0);

  const [items, setItems] = useState<UploadQueueItem[]>([]);
  const [dragging, setDragging] = useState(false);

  const [uploading, setUploading] = useState(false);
  const [batchFinished, setBatchFinished] = useState(false);
  const [activeRunIndex, setActiveRunIndex] = useState(0);
  const [activeRunTotal, setActiveRunTotal] = useState(0);
  const [activeRunName, setActiveRunName] = useState('');
  const [progress, setProgress] = useState(0);

  const [instantMessage, setInstantMessage] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      appendSessionSeqRef.current += 1;
    };
  }, []);

  useEffect(() => {
    itemsRef.current = items;
  }, [items]);

  const resetQueueState = () => {
    appendSessionSeqRef.current += 1;
    itemsRef.current = [];
    setItems([]);
    setDragging(false);
    setBatchFinished(false);
    setActiveRunIndex(0);
    setActiveRunTotal(0);
    setActiveRunName('');
    setProgress(0);
    setInstantMessage(null);
    setWarning(null);
    setError(null);
  };

  const handleRequestClose = () => {
    if (uploading) return;
    resetQueueState();
    onClose();
  };

  useEffect(() => {
    if (!open) return;
    setError(null);
    setWarning(null);
    setInstantMessage(null);
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && !uploading) {
        resetQueueState();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, uploading, onClose]);

  if (!open) return null;

  const isBatch = items.length >= 2;
  const totalBytes = items.reduce((sum, it) => sum + it.file.size, 0);
  const hasPending = items.some((it) => it.status === 'pending');

  const readyInstantCount = items.filter((it) => it.status === 'ready' && it.instantHit).length;
  const readyNormalCount = items.filter((it) => it.status === 'ready' && !it.instantHit).length;
  const processingCount = items.filter((it) => it.status === 'processing').length;
  const localOnlyCount = items.filter((it) => it.status === 'local_only').length;
  const quotaExceededCount = items.filter((it) => it.mineruQuotaExceeded).length;
  const failedCount = items.filter((it) => it.status === 'error').length;
  const succeededCount =
    readyInstantCount + readyNormalCount + processingCount + localOnlyCount;

  const breakdownParts: string[] = [];
  if (readyInstantCount > 0) breakdownParts.push(`${readyInstantCount} 篇秒传`);
  if (readyNormalCount > 0) breakdownParts.push(`${readyNormalCount} 篇已就绪`);
  if (processingCount > 0) breakdownParts.push(`${processingCount} 篇后台解析中`);
  if (localOnlyCount > 0) breakdownParts.push(`${localOnlyCount} 篇仅本地阅读`);

  const appendFiles = async (fileList: FileList | File[]) => {
    const incoming = Array.from(fileList);
    if (incoming.length === 0) return;

    const sessionSeq = appendSessionSeqRef.current;
    const pdfFiles: File[] = [];
    let skippedNonPdf = 0;

    for (const file of incoming) {
      if (!isPdfFile(file)) {
        skippedNonPdf += 1;
        continue;
      }
      pdfFiles.push(file);
    }

    // 异步计算内容采样指纹（兼容 HTTP 非安全上下文，自动降级纯 TS SHA-256），
    // 单文件读取异常时降级生成随机唯一 ID 放行交给后端全量 SHA-256 精确去重。
    const fingerprinted = await Promise.all(
      pdfFiles.map(async (file) => {
        try {
          const fingerprint = await computeSampledFileFingerprint(file);
          return { file, id: fingerprint, isFallback: false };
        } catch {
          return { file, id: createFallbackFileId(), isFallback: true };
        }
      })
    );

    if (!mountedRef.current || sessionSeq !== appendSessionSeqRef.current) {
      return;
    }

    const existingIds = new Set(itemsRef.current.map((it) => it.id));
    const additions: UploadQueueItem[] = [];
    let skippedDup = 0;
    let skippedLimit = 0;

    for (const entry of fingerprinted) {
      if (!entry.isFallback && existingIds.has(entry.id)) {
        skippedDup += 1;
        continue;
      }
      if (itemsRef.current.length + additions.length >= MAX_BATCH_FILES) {
        skippedLimit += 1;
        continue;
      }
      if (!entry.isFallback) {
        existingIds.add(entry.id);
      }
      additions.push({
        id: entry.id,
        file: entry.file,
        title: entry.file.name.replace(/\.pdf$/i, ''),
        status: 'pending',
      });
    }

    const notices: string[] = [];
    if (skippedNonPdf > 0) {
      notices.push(`已跳过 ${skippedNonPdf} 个非 PDF 文件`);
    }
    if (skippedDup > 0) {
      notices.push(`已忽略 ${skippedDup} 个重复文件`);
    }
    if (skippedLimit > 0) {
      notices.push(`单次最多批量上传 ${MAX_BATCH_FILES} 篇 PDF`);
    }

    setError(null);
    setInstantMessage(null);
    if (additions.length > 0) {
      // 同步更新 itemsRef，确保并发拖入的两批指纹在 React commit 前也彼此可见
      const nextItems = [...itemsRef.current, ...additions];
      itemsRef.current = nextItems;
      setBatchFinished(false);
      setItems(nextItems);
    }
    if (notices.length > 0) {
      setWarning(notices.join('；'));
    } else {
      setWarning(null);
    }
  };

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    if (e.target.files) {
      void appendFiles(e.target.files);
    }
    // 重置 input 值，允许删除后重新选择同一文件
    e.target.value = '';
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    if (uploading || batchFinished) return;
    if (e.dataTransfer.files?.length) {
      void appendFiles(e.dataTransfer.files);
    }
  };

  const handleRemoveItem = (id: string) => {
    if (uploading) return;
    const nextItems = itemsRef.current.filter((it) => it.id !== id);
    itemsRef.current = nextItems;
    setItems(nextItems);
    setError(null);
    setWarning(null);
  };

  const handleUpdateSingleTitle = (nextTitle: string) => {
    setItems((prev) =>
      prev.map((it, idx) => (idx === 0 ? { ...it, title: nextTitle } : it))
    );
  };

  const handleSingleUpload = async (item: UploadQueueItem) => {
    setUploading(true);
    setError(null);
    setWarning(null);
    setInstantMessage(null);
    setActiveRunIndex(1);
    setActiveRunTotal(1);
    setActiveRunName(item.file.name);
    setProgress(28);

    try {
      const res = await uploadPaperApi(item.file, item.title);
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
          if (!mountedRef.current) return;
          resetQueueState();
          onClose();
        }, 450);
      } else {
        setProgress(100);
        await onPaperReady(res.paperId, {
          parseStatus: normalizedStatus,
          instantHit: false,
        });
        if (!mountedRef.current) return;
        resetQueueState();
        onClose();
      }
    } catch (err) {
      if (!mountedRef.current) return;
      setError(formatClientError(err, '上传失败，请稍后重试'));
      setProgress(0);
    } finally {
      if (mountedRef.current) {
        setUploading(false);
      }
    }
  };

  const handleBatchUpload = async (targetStatus: 'pending' | 'error') => {
    const targets = items.filter((it) => it.status === targetStatus);
    if (targets.length === 0) return;

    setUploading(true);
    setBatchFinished(false);
    setError(null);
    setWarning(null);
    setInstantMessage(null);
    setActiveRunTotal(targets.length);

    const newlySucceeded: BatchUploadSummary['succeeded'] = [];
    let runFailedCount = 0;

    // 严格串行上传（concurrency = 1），避免撞穿请求体上限、服务器内存峰值及免费解析额度并发竞态
    for (let i = 0; i < targets.length; i++) {
      const target = targets[i];
      if (!mountedRef.current) break;

      setActiveRunIndex(i + 1);
      setActiveRunName(target.file.name);
      setProgress(Math.min(99, Math.round(((i + 0.25) / targets.length) * 100)));
      setItems((prev) =>
        prev.map((it) =>
          it.id === target.id ? { ...it, status: 'uploading', message: undefined } : it
        )
      );

      try {
        const res = await uploadPaperApi(target.file, target.title);
        const isInstantHit = Boolean(res.instantHit ?? res.instant_hit);
        const isQuotaExceeded = Boolean(
          res.mineruQuotaExceeded ?? res.mineru_quota_exceeded
        );
        const normalizedStatus = (res.parseStatus || 'PROCESSING').toUpperCase();

        let nextStatus: UploadItemStatus = 'processing';
        if (isInstantHit || normalizedStatus === 'READY') {
          nextStatus = 'ready';
        } else if (normalizedStatus === 'LOCAL_ONLY') {
          nextStatus = 'local_only';
        }

        const itemResult = {
          paperId: res.paperId,
          parseStatus: normalizedStatus,
          instantHit: isInstantHit,
          mineruQuotaExceeded: isQuotaExceeded,
        };
        newlySucceeded.push(itemResult);

        if (mountedRef.current) {
          setItems((prev) =>
            prev.map((it) =>
              it.id === target.id
                ? {
                    ...it,
                    status: nextStatus,
                    paperId: res.paperId,
                    instantHit: isInstantHit,
                    mineruQuotaExceeded: isQuotaExceeded,
                    message: isQuotaExceeded
                      ? '免费解析额度已用完，可在 AI 配置中填入个人 MinerU Token'
                      : undefined,
                  }
                : it
            )
          );
        }

        if (onItemUploaded) {
          void Promise.resolve(
            onItemUploaded(res.paperId, {
              parseStatus: normalizedStatus,
              instantHit: isInstantHit,
              mineruQuotaExceeded: isQuotaExceeded,
            })
          ).catch(() => {
            // 单次刷新失败不阻断后续上传队列
          });
        }
      } catch (err) {
        runFailedCount += 1;
        const msg = err instanceof Error ? err.message : '上传失败，请稍后重试';
        if (mountedRef.current) {
          setItems((prev) =>
            prev.map((it) =>
              it.id === target.id ? { ...it, status: 'error', message: msg } : it
            )
          );
        }
      }

      if (mountedRef.current) {
        setProgress(Math.round(((i + 1) / targets.length) * 100));
      }
    }

    if (onBatchComplete) {
      try {
        await onBatchComplete({
          succeeded: newlySucceeded,
          failedCount: runFailedCount,
        });
      } catch {
        // 汇总刷新异常由父页面自行处理
      }
    }

    if (mountedRef.current) {
      setUploading(false);
      setBatchFinished(true);
    }
  };

  const handlePrimaryUpload = () => {
    if (uploading || items.length === 0) return;
    if (!isBatch) {
      void handleSingleUpload(items[0]);
      return;
    }
    void handleBatchUpload('pending');
  };

  const triggerFilePicker = () => {
    if (uploading || batchFinished) return;
    fileInputRef.current?.click();
  };

  return (
    <div
      className="ios-modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4"
      onClick={() => {
        if (!uploading) handleRequestClose();
      }}
    >
      <div
        className={`ios-modal-enter w-full ${
          isBatch ? 'max-w-[560px]' : 'max-w-[480px]'
        } max-h-[calc(100dvh-2rem)] flex flex-col bg-white overflow-hidden transition-[max-width] duration-200`}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-[#E6E4DD] flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-7.5 h-7.5 rounded-lg bg-[#FEF3C7] border border-[#FDE68A] flex items-center justify-center text-[#B45309]">
              <FileUp className="w-4 h-4" />
            </div>
            <h2 className="text-[14.5px] font-semibold text-[#1F2328]">
              {isBatch ? `批量上传论文 PDF（${items.length} 篇）` : '上传论文 PDF'}
            </h2>
          </div>
          <button
            type="button"
            disabled={uploading}
            onClick={handleRequestClose}
            title="关闭"
            className="p-1.5 rounded-md text-[#57606A] hover:bg-[#F5F3EE] disabled:opacity-40 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-4 overflow-y-auto flex-1 min-h-0">
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept=".pdf,application/pdf"
            onChange={handleFileChange}
            className="hidden"
          />

          {error && (
            <div className="px-3.5 py-2.5 rounded-lg bg-[#FEF2F2] border border-[#FECACA] text-[#B91C1C] text-[12.5px] flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {warning && (
            <div className="px-3.5 py-2.5 rounded-lg bg-[#FFFBEB] border border-[#FDE68A] text-[#92400E] text-[12px] flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-[#D97706]" />
              <span>{warning}</span>
            </div>
          )}

          {instantMessage && (
            <div className="px-3.5 py-2.5 rounded-lg bg-[#ECFDF5] border border-[#A7F3D0] text-[#047857] text-[12.5px] flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>{instantMessage}</span>
            </div>
          )}

          {/* Batch Summary Card (Scheme A: stay open after completion) */}
          {isBatch && batchFinished && (
            <div
              className={`px-3.5 py-3 rounded-xl border text-[12.5px] space-y-1.5 ${
                failedCount === 0
                  ? 'bg-[#ECFDF5] border-[#A7F3D0] text-[#047857]'
                  : succeededCount > 0
                    ? 'bg-[#FFFBEB] border-[#FDE68A] text-[#92400E]'
                    : 'bg-[#FEF2F2] border-[#FECACA] text-[#B91C1C]'
              }`}
            >
              <div className="flex items-start gap-2 font-medium">
                {failedCount === 0 ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                ) : (
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                )}
                <span>
                  {failedCount === 0
                    ? `已完成 ${succeededCount} / ${items.length} 篇导入${
                        breakdownParts.length > 0 ? `（${breakdownParts.join('、')}）` : ''
                      }`
                    : `成功 ${succeededCount} 篇，失败 ${failedCount} 篇${
                        breakdownParts.length > 0 ? `（${breakdownParts.join('、')}）` : ''
                      }`}
                </span>
              </div>
              {quotaExceededCount > 0 && (
                <p className="pl-6 text-[11.5px] leading-relaxed text-[#92400E]">
                  其中 {quotaExceededCount} 篇因免费解析额度已用完，已入书架供本地阅读；可在「AI 配置」中填入个人免费 MinerU Token 解锁解析。
                </p>
              )}
            </div>
          )}

          {/* Empty or Single-File View */}
          {!isBatch ? (
            <>
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  if (!uploading) setDragging(true);
                }}
                onDragLeave={() => setDragging(false)}
                onDrop={handleDrop}
                onClick={triggerFilePicker}
                className={`p-6 rounded-xl border-2 border-dashed text-center transition-colors cursor-pointer ${
                  dragging
                    ? 'border-[#D97706] bg-[#FFFBEB]'
                    : 'border-[#D1D5DB] bg-[#FAF9F6] hover:border-[#D97706]/70'
                } ${uploading ? 'opacity-60 cursor-not-allowed' : ''}`}
              >
                <FileUp className="w-7 h-7 text-[#D97706] mx-auto mb-2" />
                {items.length === 1 ? (
                  <div className="space-y-1">
                    <p className="text-[13px] font-medium text-[#1F2328] truncate px-2">
                      {items[0].file.name}
                    </p>
                    <p className="text-[11.5px] font-mono text-[#8C959F]">
                      {formatFileSizeMb(items[0].file.size)} MB · 点击或拖入可继续追加更多 PDF
                    </p>
                  </div>
                ) : (
                  <div className="space-y-1">
                    <p className="text-[13px] font-medium text-[#1F2328]">
                      拖拽 1 篇或多篇 PDF 到此处，或点击批量选择（单次最多 {MAX_BATCH_FILES} 篇）
                    </p>
                    <p className="text-[11.5px] text-[#8C959F]">
                      支持全站 SHA-256 秒传去重与后台自动解析入库
                    </p>
                  </div>
                )}
              </div>

              {items.length === 1 && (
                <div className="flex items-center justify-between gap-2 text-[12px]">
                  <button
                    type="button"
                    disabled={uploading}
                    onClick={triggerFilePicker}
                    className="inline-flex items-center gap-1 font-medium text-[#B45309] hover:underline disabled:opacity-45 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    追加更多 PDF
                  </button>
                  <button
                    type="button"
                    disabled={uploading}
                    onClick={() => handleRemoveItem(items[0].id)}
                    className="inline-flex items-center gap-1 text-[#78716C] hover:text-[#DC2626] disabled:opacity-45 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    移除
                  </button>
                </div>
              )}

              {/* Optional Custom Title */}
              <div className="space-y-1.5">
                <label htmlFor="uploadTitle" className="block text-[12px] font-medium text-[#57606A]">
                  论文显示标题（可选）
                </label>
                <input
                  id="uploadTitle"
                  type="text"
                  disabled={uploading || items.length === 0}
                  value={items[0]?.title ?? ''}
                  onChange={(e) => handleUpdateSingleTitle(e.target.value)}
                  placeholder="默认使用 PDF 文件名"
                  className="ios-input w-full h-10 px-3 text-[13px] disabled:opacity-60"
                />
              </div>
            </>
          ) : (
            /* Batch Queue View (items.length >= 2) */
            <div
              onDragOver={(e) => {
                e.preventDefault();
                if (!uploading && !batchFinished) setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={handleDrop}
              className={`space-y-2.5 rounded-xl transition-colors ${
                dragging ? 'ring-2 ring-[#D97706] bg-[#FFFBEB]/60 p-1' : ''
              }`}
            >
              {/* Queue Toolbar */}
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="text-[12.5px] text-[#57606A] font-mono tabular-nums">
                  已选 <strong className="text-[#1F2328]">{items.length}</strong> 篇（共{' '}
                  {formatFileSizeMb(totalBytes)} MB）
                </span>
                {!uploading && !batchFinished && (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={items.length >= MAX_BATCH_FILES}
                      onClick={triggerFilePicker}
                      className="ios-press h-7.5 px-2.5 rounded-lg border border-[#E6E4DD] bg-white hover:bg-[#FAF9F6] disabled:opacity-45 text-[11.5px] font-medium text-[#1F2328] inline-flex items-center gap-1 cursor-pointer disabled:cursor-not-allowed"
                    >
                      <Plus className="w-3.5 h-3.5 text-[#D97706]" />
                      继续添加
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        itemsRef.current = [];
                        setItems([]);
                        setWarning(null);
                        setError(null);
                      }}
                      className="ios-press h-7.5 px-2.5 rounded-lg border border-[#E6E4DD] bg-white hover:bg-[#FEF2F2] hover:border-[#FECACA] text-[11.5px] text-[#57606A] hover:text-[#B91C1C] inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Trash2 className="w-3 h-3" />
                      清空
                    </button>
                  </div>
                )}
              </div>

              {/* Scrollable File Queue */}
              <div className="max-h-[260px] overflow-y-auto rounded-xl border border-[#E6E4DD] bg-[#FAF9F6]">
                {items.map((item) => (
                  <div
                    key={item.id}
                    className="px-3.5 py-2.5 flex items-start justify-between gap-3 bg-white hover:bg-[#FAF9F6] border-b border-[#ECEAE4] last:border-b-0 transition-colors"
                  >
                    <div className="flex items-start gap-2.5 min-w-0 flex-1">
                      <FileText className="w-4 h-4 text-[#D97706] shrink-0 mt-0.5" />
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <p
                          title={item.file.name}
                          className="text-[12.5px] font-medium text-[#1F2328] truncate"
                        >
                          {item.file.name}
                        </p>
                        <p className="text-[11px] font-mono text-[#8C959F]">
                          {formatFileSizeMb(item.file.size)} MB
                        </p>
                        {item.status === 'error' && item.message && (
                          <p
                            title={item.message}
                            className="text-[11px] text-[#B91C1C] leading-snug break-words"
                          >
                            {item.message}
                          </p>
                        )}
                        {item.status === 'local_only' && item.mineruQuotaExceeded && (
                          <p className="text-[11px] text-[#92400E] leading-snug">
                            免费解析额度已用完，可在 AI 配置中填入个人 MinerU Token
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0 pt-0.5">
                      {renderStatusBadge(item)}
                      {item.status === 'pending' && !uploading && !batchFinished && (
                        <button
                          type="button"
                          onClick={() => handleRemoveItem(item.id)}
                          title="移除此文件"
                          aria-label={`移除 ${item.file.name}`}
                          className="p-1 rounded-md text-[#8C959F] hover:text-[#DC2626] hover:bg-[#FEF2F2] cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>

              {!uploading && !batchFinished && (
                <p className="text-[11px] text-[#8C959F]">
                  串行队列上传，单篇失败不影响其余论文；可将更多 PDF 直接拖到列表上方追加。
                </p>
              )}
            </div>
          )}

          {/* Upload Progress */}
          {uploading && (
            <div className="p-3.5 rounded-xl bg-[#FAF9F6] border border-[#E6E4DD] space-y-2">
              <div className="flex items-center justify-between gap-2 text-[12px]">
                <span className="inline-flex items-center gap-1.5 text-[#1F2328] font-medium min-w-0">
                  <Sparkles className="w-3.5 h-3.5 text-[#D97706] animate-pulse shrink-0" />
                  <span className="truncate">
                    {isBatch
                      ? `正在上传 ${activeRunIndex} / ${activeRunTotal} 篇 · ${activeRunName}`
                      : '正在上传 PDF 文件…'}
                  </span>
                </span>
                <span className="font-mono tabular-nums text-[#57606A] shrink-0">
                  {progress}%
                </span>
              </div>
              <div className="h-2 w-full rounded-full bg-[#E6E4DD] overflow-hidden">
                <div
                  style={{ width: `${progress}%` }}
                  className="h-full rounded-full bg-[#D97706] transition-all duration-300"
                />
              </div>
            </div>
          )}

          {/* Footer Actions */}
          <div className="flex items-center justify-end gap-2 pt-1">
            {isBatch && batchFinished ? (
              failedCount > 0 ? (
                <>
                  <button
                    type="button"
                    onClick={handleRequestClose}
                    className="ios-press h-9 px-3.5 rounded-xl border border-[#D1D5DB] bg-white hover:bg-[#F5F3EE] text-[13px] text-[#57606A] cursor-pointer"
                  >
                    关闭
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleBatchUpload('error')}
                    className="ios-press h-9 px-4 rounded-xl bg-[#D97706] hover:bg-[#B45309] text-white text-[13px] font-medium inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>仅重试失败项（{failedCount}）</span>
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={handleRequestClose}
                  className="ios-press h-9 px-5 rounded-xl bg-[#D97706] hover:bg-[#B45309] text-white text-[13px] font-medium cursor-pointer"
                >
                  完成
                </button>
              )
            ) : (
              <>
                <button
                  type="button"
                  disabled={uploading}
                  onClick={handleRequestClose}
                  className="ios-press h-9 px-3.5 rounded-xl border border-[#D1D5DB] bg-white hover:bg-[#F5F3EE] disabled:opacity-45 text-[13px] text-[#57606A] cursor-pointer"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={items.length === 0 || !hasPending || uploading}
                  onClick={handlePrimaryUpload}
                  className="ios-press h-9 px-4 rounded-xl bg-[#D97706] hover:bg-[#B45309] disabled:opacity-45 text-white text-[13px] font-medium inline-flex items-center gap-1.5 cursor-pointer disabled:cursor-not-allowed"
                >
                  {uploading && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>
                    {uploading
                      ? '上传中…'
                      : isBatch
                        ? `开始上传（${items.length} 篇）`
                        : '开始上传'}
                  </span>
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
