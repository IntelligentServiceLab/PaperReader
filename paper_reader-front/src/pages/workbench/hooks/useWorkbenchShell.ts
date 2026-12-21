import { useCallback, useEffect, useState, type Dispatch, type SetStateAction } from 'react';
import { fetchAiConfigApi } from '../../../api/aiConfig';
import type { AiConfigStatus, ReaderTheme } from '../../../types/workbench';
import { applyStoredTheme, nextReaderTheme, readStoredTheme } from '../../../utils/theme';

/** 工作台外壳状态：主题、AI 配置与密钥门禁、弹窗开关、全局提示与横幅错误。 */
export function useWorkbenchShell() {
  const [theme, setTheme] = useState<ReaderTheme>(() => readStoredTheme());
  const [aiSettingsOpen, setAiSettingsOpen] = useState(false);
  const [aiSettingsNotice, setAiSettingsNotice] = useState<string | null>(null);
  const [aiConfig, setAiConfig] = useState<AiConfigStatus | null>(null);
  const [aiConfigLoaded, setAiConfigLoaded] = useState(false);
  const [gateHint, setGateHint] = useState<string | null>(null);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [usageOpen, setUsageOpen] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const [pptOpen, setPptOpen] = useState(false);
  const [securityOpen, setSecurityOpen] = useState(false);
  const [previewImg, setPreviewImg] = useState<{ src: string; caption: string } | null>(null);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [loggingOut, setLoggingOut] = useState(false);

  const openAiSettingsWithNotice = useCallback((notice?: string) => {
    setAiSettingsNotice(notice ?? null);
    setAiSettingsOpen(true);
    if (notice) {
      setGateHint(notice);
    }
  }, []);

  const requireLlmKey = useCallback(
    (reason: string): boolean => {
      if (aiConfigLoaded && !aiConfig?.llm_configured) {
        openAiSettingsWithNotice(reason);
        return false;
      }
      return true;
    },
    [aiConfigLoaded, aiConfig, openAiSettingsWithNotice]
  );

  useEffect(() => {
    if (!gateHint) return;
    const timer = window.setTimeout(() => setGateHint(null), 3600);
    return () => window.clearTimeout(timer);
  }, [gateHint]);

  useEffect(() => {
    let cancelled = false;
    fetchAiConfigApi()
      .then((cfg) => {
        if (!cancelled) setAiConfig(cfg);
      })
      .catch(() => {
        if (!cancelled) setAiConfig(null);
      })
      .finally(() => {
        if (!cancelled) setAiConfigLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    applyStoredTheme(theme);
  }, [theme]);

  const cycleTheme = () => {
    setTheme((prev) => nextReaderTheme(prev));
  };

  // 所有弹窗共用的唯一守卫：全局快捷键与 PdfWorkspace 的 Esc 处理都以此为准
  const anyModalOpen =
    uploadOpen ||
    usageOpen ||
    guideOpen ||
    pptOpen ||
    securityOpen ||
    aiSettingsOpen ||
    Boolean(previewImg);

  return {
    theme,
    cycleTheme,
    aiSettingsOpen,
    setAiSettingsOpen,
    aiSettingsNotice,
    setAiSettingsNotice,
    aiConfig,
    setAiConfig: setAiConfig as Dispatch<SetStateAction<AiConfigStatus | null>>,
    aiConfigLoaded,
    setAiConfigLoaded: setAiConfigLoaded as Dispatch<SetStateAction<boolean>>,
    gateHint,
    openAiSettingsWithNotice,
    requireLlmKey,
    uploadOpen,
    setUploadOpen: setUploadOpen as Dispatch<SetStateAction<boolean>>,
    usageOpen,
    setUsageOpen: setUsageOpen as Dispatch<SetStateAction<boolean>>,
    guideOpen,
    setGuideOpen: setGuideOpen as Dispatch<SetStateAction<boolean>>,
    pptOpen,
    setPptOpen: setPptOpen as Dispatch<SetStateAction<boolean>>,
    securityOpen,
    setSecurityOpen: setSecurityOpen as Dispatch<SetStateAction<boolean>>,
    previewImg,
    setPreviewImg: setPreviewImg as Dispatch<SetStateAction<{ src: string; caption: string } | null>>,
    bannerError,
    setBannerError: setBannerError as Dispatch<SetStateAction<string | null>>,
    loggingOut,
    setLoggingOut: setLoggingOut as Dispatch<SetStateAction<boolean>>,
    anyModalOpen,
  };
}
