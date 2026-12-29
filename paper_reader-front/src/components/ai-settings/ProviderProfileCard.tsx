import { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  Copy,
  Loader2,
  MoreHorizontal,
  Pencil,
  Power,
  RefreshCw,
  Trash2,
  Wifi,
} from 'lucide-react';
import type { LlmProfile, ProviderQuota } from '../../types/workbench';
import { formatContextWindowLabel, getPresetById } from './presets';

interface ProviderProfileCardProps {
  profile: LlmProfile;
  quota?: ProviderQuota;
  quotaLoading?: boolean;
  activating?: boolean;
  testing?: boolean;
  busy?: boolean;
  onActivate: (profile: LlmProfile) => void;
  onEdit: (profile: LlmProfile) => void;
  onDuplicate: (profile: LlmProfile) => void;
  onTest: (profile: LlmProfile) => void;
  onRefreshQuota: (profile: LlmProfile) => void;
  onDelete: (profile: LlmProfile) => void;
}

function formatResetCountdown(resetAt?: string | null): string | null {
  if (!resetAt) return null;
  const trimmed = String(resetAt).trim();
  if (!trimmed || trimmed === '0') return null;

  let ts: number;
  if (/^\d+$/.test(trimmed)) {
    const num = Number(trimmed);
    if (!Number.isFinite(num) || num <= 0) return null;
    ts = num < 1e12 ? num * 1000 : num;
  } else {
    ts = Date.parse(trimmed);
  }
  if (!Number.isFinite(ts) || ts <= 0) return null;
  const diffMs = ts - Date.now();
  if (diffMs <= 0) return '即将重置';
  const totalMinutes = Math.round(diffMs / 60000);
  const days = Math.floor(totalMinutes / (60 * 24));
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
  const mins = totalMinutes % 60;
  if (days > 0) return `${days}d${hours}h`;
  if (hours > 0) return `${hours}h${mins}m`;
  return `${Math.max(1, mins)}m`;
}

function summarizeQuotaError(message?: string | null): string {
  const msg = (message ?? '').trim();
  if (!msg) return '额度查询失败';
  if (msg.includes('超时')) return '额度查询超时';
  const httpMatch = msg.match(/HTTP\s*(\d{3})/i);
  if (httpMatch) return `额度 HTTP ${httpMatch[1]}`;
  if (msg.includes('解析') || msg.includes('结构')) return '额度解析失败';
  if (msg.includes('连接失败')) return '额度连接失败';
  return msg.length > 12 ? `${msg.slice(0, 12)}…` : msg;
}

function formatCurrencySymbol(currency?: string | null): string {
  const upper = (currency ?? '').toUpperCase();
  if (upper === 'CNY' || upper === 'RMB') return '¥';
  if (upper === 'USD') return '$';
  if (upper === 'EUR') return '€';
  return upper ? `${upper} ` : '';
}

function pctColorClass(pct: number | null): string {
  if (pct == null) return 'text-[#57534E]';
  if (pct <= 15) return 'text-[#DC2626]';
  if (pct <= 35) return 'text-[#D97706]';
  return 'text-[#047857]';
}

export function ProviderProfileCard({
  profile,
  quota,
  quotaLoading = false,
  activating = false,
  testing = false,
  busy = false,
  onActivate,
  onEdit,
  onDuplicate,
  onTest,
  onRefreshQuota,
  onDelete,
}: ProviderProfileCardProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (ev: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(ev.target as Node)) {
        setMenuOpen(false);
        setConfirmDelete(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [menuOpen]);

  const preset = getPresetById(profile.provider_name);
  const headerCount = Object.keys(profile.custom_headers ?? {}).length;
  const ctxLabel = formatContextWindowLabel(profile.context_window_tokens);

  const renderQuotaOrStatus = () => {
    if (testing) {
      return (
        <div className="inline-flex items-center gap-1 text-[11px] font-medium text-[#B45309] shrink-0">
          <Loader2 className="w-3 h-3 animate-spin text-[#D97706]" />
          <span>测试连接中…</span>
        </div>
      );
    }

    if (profile.quota_supported) {
      if (quotaLoading) {
        return (
          <div className="inline-flex items-center gap-1 text-[11px] text-[#78716C] shrink-0">
            <Loader2 className="w-3 h-3 animate-spin" />
            <span>查询额度…</span>
          </div>
        );
      }
      if (quota?.status === 'ok' && quota.kind === 'windows' && quota.windows?.length) {
        const primary = quota.windows[0];
        const rest = quota.windows.slice(1, 3);
        const primaryReset = formatResetCountdown(primary.reset_at);
        return (
          <div className="flex flex-col items-end gap-0.5 text-[10.5px] leading-tight shrink-0">
            <div className="inline-flex items-center gap-1 tabular-nums">
              <span className="text-[#57534E]">{primary.label}</span>
              <span className={`font-semibold ${pctColorClass(primary.remaining_pct)}`}>
                {primary.remaining_pct != null ? `${primary.remaining_pct}%` : '-'}
              </span>
              {primaryReset && (
                <span className="inline-flex items-center gap-0.5 text-[#8C959F]">
                  <Clock className="w-2.5 h-2.5" />
                  {primaryReset}
                </span>
              )}
              <button
                type="button"
                disabled={busy}
                onClick={(e) => {
                  e.stopPropagation();
                  onRefreshQuota(profile);
                }}
                title="刷新额度"
                aria-label="刷新额度"
                className="p-0.5 rounded hover:bg-black/5 text-[#8C959F] hover:text-[#1C1917] cursor-pointer"
              >
                <RefreshCw className="w-2.5 h-2.5" />
              </button>
            </div>
            {rest.length > 0 && (
              <div className="inline-flex items-center gap-1.5 text-[#78716C] tabular-nums">
                {rest.map((w) => {
                  const r = formatResetCountdown(w.reset_at);
                  return (
                    <span key={w.label} className="inline-flex items-center gap-0.5">
                      <span>{w.label}</span>
                      <span className={`font-medium ${pctColorClass(w.remaining_pct)}`}>
                        {w.remaining_pct != null ? `${w.remaining_pct}%` : '-'}
                      </span>
                      {r && <span className="text-[#A8A29E]">{r}</span>}
                    </span>
                  );
                })}
              </div>
            )}
          </div>
        );
      }
      if (quota?.status === 'ok' && quota.kind === 'money') {
        const sym = formatCurrencySymbol(quota.currency);
        const detail = [
          quota.granted_balance ? `赠送 ${sym}${quota.granted_balance}` : null,
          quota.topped_up_balance ? `充值 ${sym}${quota.topped_up_balance}` : null,
        ]
          .filter(Boolean)
          .join(' · ');
        return (
          <div
            title={detail || undefined}
            className="inline-flex items-center gap-1 text-[11px] tabular-nums shrink-0"
          >
            <span className="text-[#78716C]">余额</span>
            <span
              className={`font-mono font-semibold ${
                quota.is_available === false ? 'text-[#DC2626]' : 'text-[#047857]'
              }`}
            >
              {sym}
              {quota.total_balance ?? '0.00'}
            </span>
            <button
              type="button"
              disabled={busy}
              onClick={(e) => {
                e.stopPropagation();
                onRefreshQuota(profile);
              }}
              title="刷新余额"
              aria-label="刷新余额"
              className="p-0.5 rounded hover:bg-black/5 text-[#8C959F] hover:text-[#1C1917] cursor-pointer"
            >
              <RefreshCw className="w-2.5 h-2.5" />
            </button>
          </div>
        );
      }
      if (quota?.status === 'error') {
        const shortErr = summarizeQuotaError(quota.message);
        return (
          <div
            title={quota.message ?? '额度查询失败'}
            className="inline-flex items-center gap-1 text-[10.5px] text-[#B45309] shrink-0"
          >
            <span className="truncate max-w-[116px]">{shortErr}</span>
            <button
              type="button"
              disabled={busy}
              onClick={(e) => {
                e.stopPropagation();
                onRefreshQuota(profile);
              }}
              title="重试查询额度"
              aria-label="重试查询额度"
              className="p-0.5 rounded hover:bg-black/5 text-[#B45309] cursor-pointer"
            >
              <RefreshCw className="w-2.5 h-2.5" />
            </button>
          </div>
        );
      }
    }

    // 不支持 Key 直查额度的服务商（如阿里云百炼、OpenAI）安静展示最近测通延迟或上下文窗口
    if (profile.last_test_ok === true) {
      return (
        <span className="inline-flex items-center gap-1 text-[11px] font-mono text-[#047857] tabular-nums shrink-0">
          <CheckCircle2 className="w-3 h-3 text-[#2E9E5B]" />
          {profile.last_test_latency_ms != null ? `${profile.last_test_latency_ms}ms` : '已测通'}
        </span>
      );
    }
    if (profile.last_test_ok === false) {
      return (
        <span
          title={profile.last_test_message ?? '最近一次测试未通过'}
          className="text-[11px] text-[#DC2626] shrink-0"
        >
          测试未通过
        </span>
      );
    }
    return ctxLabel ? (
      <span className="text-[11px] font-mono text-[#8C959F] shrink-0">{ctxLabel}</span>
    ) : null;
  };

  return (
    <div
      className={`rounded-2xl border px-3.5 py-3 transition-all flex items-center justify-between gap-3 ${
        profile.is_active
          ? 'bg-[#ECFDF5]/60 border-[#2E9E5B] ring-1 ring-[#2E9E5B]/20 shadow-xs'
          : 'bg-white border-[#E6E4DD] hover:border-[#D6D3CD]'
      }`}
    >
      {/* Left: Badge + Info */}
      <div className="flex items-center gap-3 min-w-0 flex-1">
        <div
          className={`w-9 h-9 rounded-xl border text-[12px] font-bold flex items-center justify-center shrink-0 ${preset.badgeClass}`}
        >
          {preset.shortBadge}
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
            <span className="text-[13px] font-semibold text-[#1C1917] truncate">
              {profile.display_name}
            </span>
            <span className="px-1.5 py-0.5 rounded-md bg-[#FAF9F6] border border-[#E6E4DD] text-[10px] font-medium text-[#57534E] shrink-0">
              {preset.label}
            </span>
            {headerCount > 0 && (
              <span
                title={`已配置 ${headerCount} 条自定义请求头`}
                className="px-1.5 py-0.5 rounded-md bg-[#FFFBEB] border border-[#FDE68A] text-[10px] font-mono text-[#B45309] shrink-0"
              >
                Headers {headerCount}
              </span>
            )}
          </div>
          <div
            title={`${profile.model_name} · ${profile.base_url}`}
            className="mt-0.5 text-[11px] font-mono text-[#78716C] truncate"
          >
            {profile.model_name}
            <span className="mx-1.5 text-[#D6D3CD]">·</span>
            {profile.base_url}
          </div>
          <div className="mt-0.5 flex items-center gap-2 text-[10.5px] font-mono text-[#8C959F]">
            <span>{profile.api_key_masked || '已加密保存'}</span>
            {ctxLabel && profile.quota_supported && <span>· {ctxLabel}</span>}
          </div>
        </div>
      </div>

      {/* Right: Quota / Status + Actions */}
      <div className="flex items-center gap-2.5 shrink-0">
        <div className="hidden sm:flex items-center">{renderQuotaOrStatus()}</div>

        {profile.is_active ? (
          <span className="inline-flex items-center gap-1 px-2 py-1 rounded-full bg-[#ECFDF5] border border-[#A7F3D0] text-[#047857] text-[11px] font-semibold whitespace-nowrap shrink-0">
            <span className="w-1.5 h-1.5 rounded-full bg-[#2E9E5B]" />
            生效中
          </span>
        ) : (
          <button
            type="button"
            disabled={busy || activating}
            onClick={() => onActivate(profile)}
            className="ios-press h-7 px-2.5 rounded-lg border border-[#E6E4DD] bg-[#FAF9F6] hover:bg-[#ECFDF5] hover:border-[#A7F3D0] hover:text-[#047857] disabled:opacity-50 text-[11.5px] font-medium text-[#1C1917] inline-flex items-center gap-1 whitespace-nowrap cursor-pointer shrink-0 transition-colors"
          >
            {activating ? (
              <Loader2 className="w-3 h-3 animate-spin" />
            ) : (
              <Power className="w-3 h-3" />
            )}
            <span>启用</span>
          </button>
        )}

        <button
          type="button"
          disabled={busy}
          onClick={() => onEdit(profile)}
          title="编辑供应商配置"
          aria-label="编辑供应商配置"
          className="ios-press h-7 w-7 rounded-lg text-[#57534E] hover:bg-[#F5F3EE] hover:text-[#1C1917] disabled:opacity-45 inline-flex items-center justify-center cursor-pointer shrink-0"
        >
          <Pencil className="w-3.5 h-3.5" />
        </button>

        <div ref={menuRef} className="relative">
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setMenuOpen((v) => !v);
              setConfirmDelete(false);
            }}
            title="更多操作"
            aria-label="更多操作"
            className="ios-press h-7 w-7 rounded-lg text-[#57534E] hover:bg-[#F5F3EE] hover:text-[#1C1917] disabled:opacity-45 inline-flex items-center justify-center cursor-pointer shrink-0"
          >
            {testing ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin text-[#D97706]" />
            ) : (
              <MoreHorizontal className="w-4 h-4" />
            )}
          </button>

          {menuOpen && (
            <div className="ios-popover-enter absolute right-0 top-full mt-1 z-30 w-36 rounded-xl border border-[#E6E4DD] bg-white shadow-[0_10px_28px_rgba(28,25,23,0.14)] p-1 space-y-0.5">
              <button
                type="button"
                disabled={busy || testing}
                onClick={() => {
                  setMenuOpen(false);
                  onTest(profile);
                }}
                className="w-full px-2.5 py-1.5 rounded-lg hover:bg-[#FAF9F6] text-[12px] text-[#1C1917] flex items-center gap-2 cursor-pointer"
              >
                <Wifi className="w-3.5 h-3.5 text-[#D97706]" />
                <span>测试连接</span>
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setMenuOpen(false);
                  onDuplicate(profile);
                }}
                className="w-full px-2.5 py-1.5 rounded-lg hover:bg-[#FAF9F6] text-[12px] text-[#1C1917] flex items-center gap-2 cursor-pointer"
              >
                <Copy className="w-3.5 h-3.5 text-[#57534E]" />
                <span>复制档案</span>
              </button>
              <div className="h-px bg-[#ECEAE4] my-0.5 mx-1" />
              {confirmDelete ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setMenuOpen(false);
                    setConfirmDelete(false);
                    onDelete(profile);
                  }}
                  className="w-full px-2.5 py-1.5 rounded-lg bg-[#DC2626] hover:bg-[#B91C1C] text-[12px] font-medium text-white flex items-center gap-2 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>确认删除</span>
                </button>
              ) : (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setConfirmDelete(true)}
                  className="w-full px-2.5 py-1.5 rounded-lg hover:bg-[#FEF2F2] text-[12px] text-[#DC2626] flex items-center gap-2 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>删除</span>
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
