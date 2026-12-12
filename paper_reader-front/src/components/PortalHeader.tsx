import { useEffect, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  BarChart3,
  BookOpen,
  BookOpenText,
  KeyRound,
  LogOut,
  Moon,
  Shield,
  Sun,
  SunMedium,
  Users,
} from 'lucide-react';
import { fetchAiConfigApi } from '../api/aiConfig';
import { useAuth } from '../context/AuthContext';
import type { AiConfigStatus, ReaderTheme } from '../types/workbench';
import { nextReaderTheme, THEME_META } from '../utils/theme';
import { AccountSecurityModal } from './AccountSecurityModal';
import { AiSettingsModal } from './AiSettingsModal';
import { UsageModal } from './UsageModal';
import { UserGuideModal } from './UserGuideModal';

interface PortalHeaderProps {
  activeSection: 'library' | 'groups';
  theme: ReaderTheme;
  onThemeChange: (next: ReaderTheme) => void;
  extraActions?: ReactNode;
}

export function PortalHeader({
  activeSection,
  theme,
  onThemeChange,
  extraActions,
}: PortalHeaderProps) {
  const navigate = useNavigate();
  const { user, signOut, signOutAll } = useAuth();

  const [aiConfig, setAiConfig] = useState<AiConfigStatus | null>(null);
  const [aiSettingsOpen, setAiSettingsOpen] = useState(false);
  const [usageOpen, setUsageOpen] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const [securityOpen, setSecurityOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetchAiConfigApi()
      .then((cfg) => {
        if (!cancelled) setAiConfig(cfg);
      })
      .catch(() => {
        // Ignore silent fetch error in portal header
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleLogout = async () => {
    if (loggingOut) return;
    setLoggingOut(true);
    try {
      await signOut();
      navigate('/login', { replace: true });
    } finally {
      setLoggingOut(false);
    }
  };

  const handleLogoutAll = async () => {
    await signOutAll();
    setSecurityOpen(false);
    navigate('/login', { replace: true });
  };

  const userInitial = user?.username ? user.username.slice(0, 1).toUpperCase() : 'U';
  const themeMeta = THEME_META[theme];

  return (
    <>
      <header className="ios-glass-bar h-14 px-6 flex items-center justify-between gap-4 sticky top-0 z-30">
        <div className="flex items-center gap-3.5 min-w-0">
          <button
            type="button"
            onClick={() => navigate('/library')}
            className="flex items-center gap-2.5 shrink-0 cursor-pointer group"
          >
            <div className="w-8 h-8 rounded-xl bg-[#FEF3C7] border border-[#FDE68A] flex items-center justify-center text-[#B45309] shrink-0 shadow-2xs group-hover:scale-[1.03] transition-transform">
              <BookOpen className="w-4.5 h-4.5" />
            </div>
            <span className="text-[16px] font-semibold tracking-tight text-[#1F2328] hidden sm:inline">
              Paper Reader
            </span>
          </button>

          {/* Apple-style Segmented Portal Switcher */}
          <nav
            aria-label="主导航"
            className="ios-segment inline-flex items-center shrink-0"
          >
            <button
              type="button"
              onClick={() => navigate('/library')}
              className={`ios-press h-7.5 px-3 rounded-[9px] text-[12.5px] font-medium inline-flex items-center gap-1.5 cursor-pointer ${
                activeSection === 'library'
                  ? 'ios-segment-active'
                  : 'text-[#57606A] hover:text-[#1F2328]'
              }`}
            >
              <BookOpen className="w-3.5 h-3.5 text-[#D97706]" />
              <span>我的书架</span>
            </button>
            <button
              type="button"
              onClick={() => navigate('/groups')}
              className={`ios-press h-7.5 px-3 rounded-[9px] text-[12.5px] font-medium inline-flex items-center gap-1.5 cursor-pointer ${
                activeSection === 'groups'
                  ? 'ios-segment-active'
                  : 'text-[#57606A] hover:text-[#1F2328]'
              }`}
            >
              <Users className="w-3.5 h-3.5 text-[#D97706]" />
              <span>科研小组</span>
            </button>
          </nav>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {extraActions}

          <button
            type="button"
            onClick={() => onThemeChange(nextReaderTheme(theme))}
            title={themeMeta.nextHint}
            className="ios-press h-8.5 px-2.5 rounded-full border border-[#E6E4DD] bg-[#FAF9F6] hover:bg-[#F1EFEA] text-[12px] font-medium text-[#1F2328] inline-flex items-center gap-1.5 cursor-pointer"
          >
            {theme === 'paper' ? (
              <Sun className="w-3.5 h-3.5 text-[#D97706]" />
            ) : theme === 'sepia' ? (
              <SunMedium className="w-3.5 h-3.5 text-[#B45309]" />
            ) : (
              <Moon className="w-3.5 h-3.5 text-[#F59E0B]" />
            )}
            <span className="hidden md:inline">{themeMeta.label}</span>
          </button>

          <button
            type="button"
            onClick={() => setAiSettingsOpen(true)}
            title="配置个人 LLM API Key 与 MinerU Token"
            className="ios-press h-8.5 px-2.5 rounded-full border border-[#E6E4DD] bg-[#FAF9F6] hover:bg-[#F1EFEA] text-[12px] font-medium text-[#1F2328] inline-flex items-center gap-1.5 cursor-pointer"
          >
            <KeyRound className="w-3.5 h-3.5 text-[#D97706]" />
            <span className="hidden lg:inline">AI 配置</span>
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                aiConfig?.llm_configured ? 'bg-[#2E9E5B]' : 'bg-[#D97706]'
              }`}
            />
          </button>

          <button
            type="button"
            onClick={() => setGuideOpen(true)}
            title="查看使用文档与用户反馈 QQ 群"
            className="ios-press h-8.5 px-2.5 rounded-full border border-[#E6E4DD] bg-[#FAF9F6] hover:bg-[#F1EFEA] text-[12px] font-medium text-[#1F2328] inline-flex items-center gap-1.5 cursor-pointer"
          >
            <BookOpenText className="w-3.5 h-3.5 text-[#D97706]" />
            <span className="hidden lg:inline">使用文档</span>
          </button>

          <button
            type="button"
            onClick={() => setUsageOpen(true)}
            title="AI 用量统计"
            className="ios-press h-8.5 px-2.5 rounded-full border border-[#E6E4DD] bg-[#FAF9F6] hover:bg-[#F1EFEA] text-[12px] font-medium text-[#1F2328] inline-flex items-center gap-1.5 cursor-pointer"
          >
            <BarChart3 className="w-3.5 h-3.5 text-[#D97706]" />
            <span className="hidden lg:inline">AI 用量</span>
          </button>

          <button
            type="button"
            onClick={() => setSecurityOpen(true)}
            title="账号安全"
            className="ios-press h-8.5 px-2.5 rounded-full border border-[#E6E4DD] bg-[#FAF9F6] hover:bg-[#F1EFEA] text-[12px] font-medium text-[#1F2328] inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Shield className="w-3.5 h-3.5 text-[#B45309]" />
            <span className="hidden lg:inline">账号安全</span>
          </button>

          {user?.username && (
            <div className="h-8.5 pl-1.5 pr-3 rounded-full bg-[#FAF9F6] border border-[#E6E4DD] hidden sm:inline-flex items-center gap-2 max-w-[140px]">
              <span className="w-5.5 h-5.5 rounded-full bg-[#D97706] text-white text-[11px] font-semibold flex items-center justify-center shrink-0">
                {userInitial}
              </span>
              <span className="text-[12.5px] text-[#1F2328] truncate">{user.username}</span>
            </div>
          )}

          <button
            type="button"
            onClick={() => void handleLogout()}
            disabled={loggingOut}
            className="ios-press h-8.5 px-2.5 rounded-full border border-[#E6E4DD] bg-white hover:bg-[#FEF2F2] hover:border-[#FECACA] hover:text-[#DC2626] disabled:opacity-50 text-[12px] text-[#57606A] inline-flex items-center gap-1.5 cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span className="hidden md:inline">{loggingOut ? '退出中' : '退出'}</span>
          </button>
        </div>
      </header>

      <UsageModal open={usageOpen} onClose={() => setUsageOpen(false)} />
      <UserGuideModal open={guideOpen} onClose={() => setGuideOpen(false)} />
      <AiSettingsModal
        open={aiSettingsOpen}
        initialConfig={aiConfig}
        onClose={() => setAiSettingsOpen(false)}
        onSaved={(cfg) => setAiConfig(cfg)}
      />
      <AccountSecurityModal
        open={securityOpen}
        username={user?.username}
        onClose={() => setSecurityOpen(false)}
        onLogoutAll={handleLogoutAll}
      />
    </>
  );
}
