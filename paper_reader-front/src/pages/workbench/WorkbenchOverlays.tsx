import { AlertCircle, KeyRound, X } from 'lucide-react';
import { AccountSecurityModal } from '../../components/AccountSecurityModal';
import { AiSettingsModal } from '../../components/AiSettingsModal';
import { ImagePreviewModal } from '../../components/ImagePreviewModal';
import { PptStudioModal } from '../../components/PptStudioModal';
import { UploadPaperModal, type BatchUploadSummary } from '../../components/UploadPaperModal';
import { UsageModal } from '../../components/UsageModal';
import { UserGuideModal } from '../../components/UserGuideModal';
import type { AiConfigStatus } from '../../types/workbench';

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
