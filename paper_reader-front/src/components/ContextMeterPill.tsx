import type { ContextStatus } from '../types/workbench';

interface ContextMeterPillProps {
  contextStatus: ContextStatus | null;
  outputTokPerS?: number | null;
  fallbackWindowTokens?: number | null;
  fallbackWindowSource?: string | null;
  fallbackUsedTokens?: number | null;
  visible?: boolean;
}

const SOURCE_LABELS: Record<string, string> = {
  user: '手动设置',
  api: '接口探测',
  registry: '内置目录',
  default: '默认 128k',
  error: '报错自愈探测',
};

function formatCompactTokens(tokens: number): string {
  const n = Math.max(0, Math.round(tokens));
  if (n >= 1_000_000) {
    const m = n / 1_000_000;
    return `${m >= 10 ? Math.round(m) : Number(m.toFixed(1))}M`;
  }
  if (n >= 10_000) {
    return `${Math.round(n / 1_000)}k`;
  }
  if (n >= 1_000) {
    return `${Number((n / 1_000).toFixed(1))}k`;
  }
  return String(n);
}

function formatWindowLabel(tokens: number): string {
  const n = Math.max(1, Math.round(tokens));
  if (n >= 1_000_000) {
    return `${Number((n / 1_000_000).toFixed(1))}M`;
  }
  // 常见 2 的幂次窗口（131072/262144/65536）展示为更易读的 128k/256k/64k
  if (n % 1024 === 0 && n >= 16_384) {
    return `${n / 1024}k`;
  }
  return `${Math.round(n / 1_000)}k`;
}

/**
 * 紧凑型上下文计量与生成速度状态胶囊（参考 mainstream Agent 风格）：
 * `267tok/s · 18.4k/128k · [已压] [圆环]`
 */
export function ContextMeterPill({
  contextStatus,
  outputTokPerS,
  fallbackWindowTokens,
  fallbackWindowSource,
  fallbackUsedTokens,
  visible = true,
}: ContextMeterPillProps) {
  if (!visible) {
    return null;
  }

  const effectiveStatus: ContextStatus = contextStatus ?? {
    context_tokens: Math.max(0, Math.round(fallbackUsedTokens ?? 0)),
    context_window_tokens:
      fallbackWindowTokens && fallbackWindowTokens > 0 ? fallbackWindowTokens : 131_072,
    context_window_source: fallbackWindowSource || 'default',
    context_usage_ratio: 0,
    compact_threshold_tokens: Math.round(
      (fallbackWindowTokens && fallbackWindowTokens > 0 ? fallbackWindowTokens : 131_072) * 0.85
    ),
    is_estimated: Boolean(fallbackUsedTokens && fallbackUsedTokens > 0),
    epoch_index: 1,
    is_compacted: false,
    image_count: 0,
    max_images: 12,
  };

  const used = effectiveStatus.context_tokens ?? 0;
  const limit = effectiveStatus.context_window_tokens || 131_072;
  const ratio = Math.min(1, Math.max(0, limit > 0 ? used / limit : 0));
  const isCompacted = Boolean(effectiveStatus.is_compacted);
  const sourceLabel = SOURCE_LABELS[effectiveStatus.context_window_source ?? 'default'] ?? '默认 128k';
  const speedValue = typeof outputTokPerS === 'number' && outputTokPerS > 0 ? outputTokPerS : 0;

  // 圆环 SVG 参数
  const size = 14;
  const stroke = 2.4;
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference * (1 - Math.max(0.02, ratio));

  // 三档水位语义色（兼容浅色/护眼/夜间主题）
  const ringColor =
    ratio >= 0.85 ? '#DC2626' : ratio >= 0.65 ? '#D97706' : '#854D0E';
  const textTone =
    ratio >= 0.85
      ? 'text-[#DC2626]'
      : ratio >= 0.65
        ? 'text-[#B45309]'
        : 'text-[#15803D]';

  const tooltipLines = [
    `上下文占用：${used.toLocaleString()} / ${limit.toLocaleString()} tokens (${(ratio * 100).toFixed(1)}%)${effectiveStatus.is_estimated ? '（估算/回退）' : '（实测）'}`,
    `窗口上限来源：${sourceLabel}`,
    `自动压缩水位：${formatCompactTokens(effectiveStatus.compact_threshold_tokens)} (85%)`,
    `纪元序号：第 ${effectiveStatus.epoch_index} 纪元${isCompacted ? '（已压缩）' : ''}`,
    `纪元图片数：${effectiveStatus.image_count} / ${effectiveStatus.max_images}`,
    speedValue > 0 ? `回答生成速率：${speedValue.toFixed(1)} tok/s` : null,
  ].filter(Boolean);

  return (
    <div
      title={tooltipLines.join('\n')}
      className="inline-flex items-center gap-1.5 text-[11px] font-mono tabular-nums text-[#57606A] select-none shrink-0"
    >
      {speedValue > 0 && (
        <>
          <span className="text-[#475569]">{Math.round(speedValue)}tok/s</span>
          <span className="text-[#CBD5E1]">·</span>
        </>
      )}

      <span className={textTone}>
        {effectiveStatus.is_estimated ? '~' : ''}
        {formatCompactTokens(used)}/{formatWindowLabel(limit)}
      </span>
      {isCompacted && (
        <>
          <span className="text-[#CBD5E1]">·</span>
          <span className="px-1 py-[1px] rounded bg-[#E0F2F1] border border-[#B2DFDB] text-[#0F766E] text-[10px] font-sans font-medium leading-none">
            已压
          </span>
        </>
      )}
      <svg
        width={size}
        height={size}
        viewBox={`0 0 ${size} ${size}`}
        className="-rotate-90 shrink-0"
        aria-hidden="true"
      >
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="rgba(148, 163, 184, 0.35)"
          strokeWidth={stroke}
        />
        {used > 0 && (
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke={ringColor}
            strokeWidth={stroke}
            strokeDasharray={circumference}
            strokeDashoffset={dashOffset}
            strokeLinecap="round"
          />
        )}
      </svg>
    </div>
  );
}
