import { useCallback, useEffect, useState } from 'react';
import { Activity, Clock, Cpu, RefreshCw, Sparkles, X } from 'lucide-react';
import { fetchUsageSummaryApi } from '../api/papers';
import type { UsageSummary } from '../types/workbench';

interface UsageModalProps {
  open: boolean;
  onClose: () => void;
}

export function UsageModal({ open, onClose }: UsageModalProps) {
  const [data, setData] = useState<UsageSummary | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadSummary = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const summary = await fetchUsageSummaryApi();
      setData(summary);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载用量统计失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (open) {
      void loadSummary();
    }
  }, [open, loadSummary]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const promptPct =
    data && data.total_tokens > 0
      ? Math.round((data.prompt_tokens / data.total_tokens) * 100)
      : 0;
  const cachePct = data ? Math.min(100, Math.max(0, data.avg_cache_hit_rate)) : 0;
  const routeLabels: Record<string, string> = {
    paper_qa: '论文问答',
    paper_translate: '全文/划词翻译',
    thread_compact: '上下文压缩',
    visual_direct: '图片直答',
    chitchat: '闲聊',
    clarify: '澄清',
    other: '其他',
  };
  const byRoute = data?.by_route ?? [];

  return (
    <div
      className="fixed inset-0 z-50 ios-modal-backdrop flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="ios-modal-enter w-full max-w-[490px] max-h-[calc(100dvh-2rem)] flex flex-col bg-white border border-black/10 rounded-[22px] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-[#ECEAE4] flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-[10px] bg-[#FEF3C7] border border-[#FDE68A] flex items-center justify-center text-[#B45309]">
              <Activity className="w-4 h-4" />
            </div>
            <h2 className="text-[15px] font-semibold text-[#1C1917] tracking-[-0.01em]">个人 AI 用量统计</h2>
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => void loadSummary()}
              disabled={loading}
              title="刷新统计"
              className="ios-press p-1.5 rounded-lg text-[#57534E] hover:bg-[#F5F3EE] disabled:opacity-50 cursor-pointer transition-colors"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={onClose}
              title="关闭"
              className="ios-press p-1.5 rounded-lg text-[#57534E] hover:bg-[#F5F3EE] cursor-pointer transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="p-5 overflow-y-auto flex-1 min-h-0">
          {error && (
            <div className="mb-3 px-3 py-2 rounded-lg bg-[#FEF2F2] border border-[#FECACA] text-[#B91C1C] text-[12.5px]">
              {error}
            </div>
          )}

          {loading && !data ? (
            <div className="py-12 text-center text-[12.5px] text-[#8C959F]">
              正在汇总用量账单…
            </div>
          ) : data ? (
            <div className="space-y-3.5">
              <div className="grid grid-cols-2 gap-3">
                <div className="p-3.5 rounded-xl bg-[#FAF9F6] border border-[#E6E4DD]">
                  <div className="flex items-center gap-1.5 text-[11.5px] text-[#57606A]">
                    <Cpu className="w-3.5 h-3.5" />
                    <span>总计账记录 / LLM 调用</span>
                  </div>
                  <div className="mt-1.5 text-[20px] font-semibold font-mono tabular-nums text-[#1F2328]">
                    {data.total_calls.toLocaleString()}
                    <span className="ml-1.5 text-[12px] font-normal text-[#8C959F]">
                      / {(data.total_llm_calls ?? 0).toLocaleString()} 次
                    </span>
                  </div>
                </div>

                <div className="p-3.5 rounded-xl bg-[#FAF9F6] border border-[#E6E4DD]">
                  <div className="flex items-center gap-1.5 text-[11.5px] text-[#57606A]">
                    <Clock className="w-3.5 h-3.5" />
                    <span>平均耗时 · 多模态图片</span>
                  </div>
                  <div className="mt-1.5 text-[20px] font-semibold font-mono tabular-nums text-[#1F2328]">
                    {Math.round(data.avg_duration_ms).toLocaleString()}
                    <span className="ml-0.5 text-[11.5px] font-normal text-[#8C959F]">ms</span>
                    <span className="mx-1.5 text-[12px] font-normal text-[#CBD5E1]">·</span>
                    <span className="text-[15px] font-medium text-[#57606A]">
                      {(data.total_sent_images ?? 0).toLocaleString()} 图
                    </span>
                  </div>
                </div>
              </div>

              {/* KV-Cache hit rate bar */}
              <div className="p-3.5 rounded-xl bg-[#ECFDF5] border border-[#A7F3D0]">
                <div className="flex items-center justify-between text-[12px] text-[#047857]">
                  <span className="inline-flex items-center gap-1.5 font-medium">
                    <Sparkles className="w-3.5 h-3.5" />
                    KV-Cache 平均命中率
                  </span>
                  <span className="font-mono font-semibold tabular-nums text-[14px]">
                    {data.avg_cache_hit_rate.toFixed(1)}%
                  </span>
                </div>
                <div className="mt-2 h-2 w-full rounded-full bg-[#D1FAE5] overflow-hidden">
                  <div
                    style={{ width: `${cachePct}%` }}
                    className="h-full rounded-full bg-[#059669] transition-all duration-300"
                  />
                </div>
                <div className="mt-1.5 text-[11px] font-mono tabular-nums text-[#047857]/85">
                  已命中缓存 {data.cached_tokens.toLocaleString()} / 输入{' '}
                  {data.prompt_tokens.toLocaleString()} tokens
                </div>
              </div>

              {/* Token breakdown bar */}
              <div className="p-3.5 rounded-2xl bg-[#FAF9F6] border border-[#E6E4DD]">
                <div className="flex items-center justify-between text-[12px]">
                  <span className="text-[#57534E] font-medium">累计 Token 消耗</span>
                  <span className="font-mono font-semibold tabular-nums text-[#1C1917] text-[14px]">
                    {data.total_tokens.toLocaleString()}
                  </span>
                </div>
                <div className="mt-2 h-2 w-full rounded-full bg-[#E5E7EB] overflow-hidden flex">
                  <div
                    style={{ width: `${promptPct}%` }}
                    className="h-full bg-[#F59E0B] transition-all duration-300"
                    title={`输入 Prompt: ${data.prompt_tokens}`}
                  />
                  <div
                    style={{ width: `${Math.max(0, 100 - promptPct)}%` }}
                    className="h-full bg-[#B45309] transition-all duration-300"
                    title={`输出 Completion: ${data.completion_tokens}`}
                  />
                </div>
                <div className="mt-2 flex items-center justify-between text-[11px] font-mono tabular-nums text-[#57534E]">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-full bg-[#F59E0B]" />
                    输入 {data.prompt_tokens.toLocaleString()}
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-full bg-[#B45309]" />
                    输出 {data.completion_tokens.toLocaleString()}
                  </span>
                </div>
              </div>

              {/* Per-route breakdown */}
              {byRoute.length > 0 && (
                <div className="p-3.5 rounded-2xl bg-[#FAF9F6] border border-[#E6E4DD] space-y-2">
                  <div className="flex items-center justify-between text-[12px]">
                    <span className="text-[#57534E] font-medium">分场景用量明细</span>
                    <span className="text-[11px] text-[#8C959F]">问答 · 翻译 · 压缩</span>
                  </div>
                  <div className="space-y-1.5">
                    {byRoute.map((item) => {
                      const share =
                        data.total_tokens > 0
                          ? Math.round((item.total_tokens / data.total_tokens) * 100)
                          : 0;
                      return (
                        <div
                          key={item.route}
                          className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-white border border-[#ECEAE4] text-[11.5px]"
                        >
                          <div className="min-w-0">
                            <span className="font-medium text-[#1F2328]">
                              {routeLabels[item.route] ?? item.route}
                            </span>
                            <span className="ml-1.5 text-[10.5px] font-mono text-[#8C959F]">
                              {item.calls} 次
                            </span>
                          </div>
                          <div className="font-mono tabular-nums text-[#57534E] shrink-0">
                            {item.total_tokens.toLocaleString()}
                            <span className="ml-1 text-[10.5px] text-[#8C959F]">({share}%)</span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
