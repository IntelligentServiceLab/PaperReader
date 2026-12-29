import { AlertCircle, Check, KeyRound, RotateCcw, X } from 'lucide-react';
import { AccountSecurityModal } from '../../components/AccountSecurityModal';
import { AiSettingsModal } from '../../components/AiSettingsModal';
import { ImagePreviewModal } from '../../components/ImagePreviewModal';
import { PptStudioModal } from '../../components/PptStudioModal';
import { SaveToNoteModal } from '../../components/SaveToNoteModal';
import {
  NoteEditorModal,
  type NoteEditorSavePayload,
  type NoteEditorTarget,
} from '../../components/sidebar/NoteEditorModal';
import { UploadPaperModal, type BatchUploadSummary } from '../../components/UploadPaperModal';
import { UsageModal } from '../../components/UsageModal';
import { UserGuideModal } from '../../components/UserGuideModal';
import type {
  AiConfigStatus,
  AppendNoteTagPayload,
  CreateNoteTagPayload,
  NoteTagItem,
  OrganizeNotePreviewPayload,
  OrganizeNotePreviewResponse,
  SaveToNoteDraft,
  UndoNoteBannerState,
  UpdateNoteTagPayload,
} from '../../types/workbench';

interface WorkbenchOverlaysProps {
  uploadOpen: boolean;
  onCloseUpload: () => void;
  onPaperReady: (paperId: string) => void | Promise<void>;
  onItemUploaded?: (
    paperId: string,
    meta: { parseStatus: string; instantHit: boolean; mineruQuotaExceeded: boolean }
  ) => void | Promise<void>;
  onBatchComplete?: (summary: BatchUploadSummary) => void | Promise<void>;
  usageOpen: boolean;
  onCloseUsage: () => void;
  guideOpen: boolean;
  onCloseGuide: () => void;
  enablePptStudio: boolean;
  pptOpen: boolean;
  activePaperId: string | null;
  paperTitle: string | undefined;
  onClosePpt: () => void;
  aiSettingsOpen: boolean;
  aiConfig: AiConfigStatus | null;
  aiSettingsNotice: string | null;
  onCloseAiSettings: () => void;
  onAiConfigSaved: (cfg: AiConfigStatus) => void;
  securityOpen: boolean;
  username: string | undefined;
  onCloseSecurity: () => void;
  onLogoutAll: () => Promise<void>;
  previewImg: { src: string; caption: string } | null;
  onClosePreview: () => void;
  saveToNoteDraft: SaveToNoteDraft | null;
  noteTags: NoteTagItem[];
  onCloseSaveToNote: () => void;
  onCreateNoteTag: (payload: CreateNoteTagPayload) => Promise<NoteTagItem>;
  onAppendNoteTag: (id: number, payload: AppendNoteTagPayload) => Promise<NoteTagItem>;
  onUpdateNoteTag: (
    id: number,
    payload: UpdateNoteTagPayload,
    options?: { recordUndo?: boolean }
  ) => Promise<NoteTagItem>;
  onOrganizePreview: (
    payload: OrganizeNotePreviewPayload,
    signal?: AbortSignal
  ) => Promise<OrganizeNotePreviewResponse>;
  onBeforeAiOrganize?: () => boolean;
  onSavedNoteNotice?: (message: string) => void;
  createRegionNoteTarget: NoteEditorTarget | null;
  onCloseCreateRegionNote: () => void;
  onSaveCreateRegionNote: (target: NoteEditorTarget, payload: NoteEditorSavePayload) => Promise<void>;
  undoNoteBanner: UndoNoteBannerState | null;
  onUndoNoteOverwrite: () => void;
  onDismissUndoBanner: () => void;
  toastNotice: string | null;
  onDismissToast: () => void;
  gateHint: string | null;
  bannerError: string | null;
  onDismissBanner: () => void;
}

export function WorkbenchOverlays({
  uploadOpen,
  onCloseUpload,
  onPaperReady,
  onItemUploaded,
  onBatchComplete,
  usageOpen,
  onCloseUsage,
  guideOpen,
  onCloseGuide,
  enablePptStudio,
  pptOpen,
  activePaperId,
  paperTitle,
  onClosePpt,
  aiSettingsOpen,
  aiConfig,
  aiSettingsNotice,
  onCloseAiSettings,
  onAiConfigSaved,
  securityOpen,
  username,
  onCloseSecurity,
  onLogoutAll,
  previewImg,
  onClosePreview,
  saveToNoteDraft,
  noteTags,
  onCloseSaveToNote,
  onCreateNoteTag,
  onAppendNoteTag,
  onUpdateNoteTag,
  onOrganizePreview,
  onBeforeAiOrganize,
  onSavedNoteNotice,
  createRegionNoteTarget,
  onCloseCreateRegionNote,
  onSaveCreateRegionNote,
  undoNoteBanner,
  onUndoNoteOverwrite,
  onDismissUndoBanner,
  toastNotice,
  onDismissToast,
  gateHint,
  bannerError,
  onDismissBanner,
}: WorkbenchOverlaysProps) {
  return (
    <>
      <UploadPaperModal
        open={uploadOpen}
        onClose={onCloseUpload}
        onPaperReady={onPaperReady}
        onItemUploaded={onItemUploaded}
        onBatchComplete={onBatchComplete}
      />
      <UsageModal open={usageOpen} onClose={onCloseUsage} />
      <UserGuideModal open={guideOpen} onClose={onCloseGuide} />
      {enablePptStudio && (
        <PptStudioModal
          open={pptOpen}
          paperId={activePaperId}
          paperTitle={paperTitle}
          onClose={onClosePpt}
        />
      )}
      <AiSettingsModal
        open={aiSettingsOpen}
        initialConfig={aiConfig}
        notice={aiSettingsNotice}
        activePaperId={activePaperId}
        onClose={onCloseAiSettings}
        onSaved={onAiConfigSaved}
      />
      <AccountSecurityModal
        open={securityOpen}
        username={username}
        onClose={onCloseSecurity}
        onLogoutAll={onLogoutAll}
      />
      <ImagePreviewModal
        src={previewImg?.src ?? null}
        caption={previewImg?.caption ?? ''}
        onClose={onClosePreview}
      />

      <SaveToNoteModal
        draft={saveToNoteDraft}
        noteTags={noteTags}
        onClose={onCloseSaveToNote}
        onCreateNoteTag={onCreateNoteTag}
        onAppendNoteTag={onAppendNoteTag}
        onUpdateNoteTag={onUpdateNoteTag}
        onOrganizePreview={onOrganizePreview}
        onBeforeAiOrganize={onBeforeAiOrganize}
        onSavedNotice={onSavedNoteNotice}
      />

      <NoteEditorModal
        target={createRegionNoteTarget}
        onClose={onCloseCreateRegionNote}
        onSave={onSaveCreateRegionNote}
      />

      {/* 覆盖精读笔记后的 8 秒撤销横幅 */}
      {undoNoteBanner && (
        <div
          role="status"
          aria-live="polite"
          className="ios-card fixed bottom-5 left-1/2 -translate-x-1/2 z-50 bg-[#1C1917] text-white border border-white/15 rounded-2xl shadow-2xl px-4 py-2.5 flex items-center gap-3 max-w-[92vw]"
        >
          <span className="text-[12.5px] truncate">
            已更新精读笔记「{undoNoteBanner.title}」
          </span>
          <button
            type="button"
            onClick={onUndoNoteOverwrite}
            className="ios-press h-7 px-2.5 rounded-lg bg-[#D97706] hover:bg-[#B45309] text-white text-[11.5px] font-medium inline-flex items-center gap-1 cursor-pointer shrink-0"
          >
            <RotateCcw className="w-3 h-3" />
            <span>撤销</span>
          </button>
          <button
            type="button"
            onClick={onDismissUndoBanner}
            aria-label="关闭撤销提示"
            className="p-1 rounded-md text-white/60 hover:text-white cursor-pointer shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* 轻量成功提示 */}
      {toastNotice && !undoNoteBanner && (
        <div
          role="status"
          aria-live="polite"
          className="ios-card fixed bottom-5 left-1/2 -translate-x-1/2 z-40 bg-white border border-[#A7F3D0] shadow-lg rounded-2xl px-3.5 py-2 flex items-center gap-2 max-w-[90vw]"
        >
          <Check className="w-4 h-4 text-[#059669] shrink-0" />
          <span className="text-[12.5px] text-[#065F46] truncate">{toastNotice}</span>
          <button
            type="button"
            onClick={onDismissToast}
            aria-label="关闭提示"
            className="p-0.5 rounded text-[#6EE7B7] hover:text-[#065F46] cursor-pointer shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {gateHint && (
        <div
          role="status"
          aria-live="polite"
          className="ios-card fixed top-14 right-4 z-40 max-w-[340px] border-[#FDE68A] bg-[#FFFBEB] px-3.5 py-2.5 flex items-center gap-2.5 shadow-lg"
        >
          <KeyRound className="w-4 h-4 text-[#D97706] shrink-0" />
          <span className="text-[12px] text-[#92400E] leading-snug">{gateHint}</span>
        </div>
      )}

      {bannerError && (
        <div
          role="status"
          aria-live="polite"
          className="fixed top-14 left-4 z-40 max-w-[380px] bg-white border border-[#FECACA] rounded-xl shadow-[0_8px_24px_rgba(31,35,40,0.10)] px-3.5 py-3 flex items-start gap-2.5"
        >
          <div className="w-7 h-7 rounded-lg bg-[#FEF2F2] border border-[#FECACA] flex items-center justify-center text-[#DC2626] shrink-0 mt-0.5">
            <AlertCircle className="w-4 h-4" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-[12.5px] font-semibold text-[#1F2328]">提示</div>
            <p className="mt-0.5 text-[12px] text-[#57606A] leading-relaxed break-words">
              {bannerError}
            </p>
          </div>
          <button
            type="button"
            onClick={onDismissBanner}
            aria-label="关闭提示"
            className="p-1 rounded-md text-[#8C959F] hover:text-[#1F2328] hover:bg-[#F5F3EE] cursor-pointer shrink-0 transition-colors"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
    </>
  );
}
