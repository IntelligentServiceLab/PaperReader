import { Loader2, RefreshCw, ShieldCheck } from 'lucide-react';
import type { CaptchaResponse } from '../types/workbench';

interface CaptchaFieldProps {
  value: string;
  onChange: (value: string) => void;
  captcha: CaptchaResponse | null;
  loading: boolean;
  error: string | null;
  onRefresh: () => void;
  compact?: boolean;
}

export function CaptchaField({
  value,
  onChange,
  captcha,
  loading,
  error,
  onRefresh,
  compact = false,
}: CaptchaFieldProps) {
  const heightClass = compact ? 'h-10' : 'h-12';

  return (
    <div className="space-y-2">
      <label
        htmlFor="captchaCode"
        className="block text-[13.5px] font-medium text-[#57606A]"
      >
        图形验证码
      </label>
      <div className="flex items-stretch gap-2 sm:gap-3">
        <div className="relative flex-1 min-w-0">
          <ShieldCheck className="w-4 h-4 sm:w-4.5 sm:h-4.5 text-[#8C959F] absolute left-2.5 sm:left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            id="captchaCode"
            type="text"
            autoComplete="off"
            maxLength={8}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            placeholder="请输入验证码"
            className={`w-full ${heightClass} pl-8 sm:pl-11 pr-2.5 sm:pr-3.5 text-[14px] sm:text-[15px] tracking-wide sm:tracking-wider bg-[#FAF9F6] border border-[#D1D5DB] rounded-xl text-[#1F2328] placeholder:text-[#8C959F] placeholder:tracking-normal focus:outline-none focus:bg-white focus:border-[#2563EB] focus:ring-2 focus:ring-[#2563EB]/10 transition-colors`}
          />
        </div>

        <button
          type="button"
          onClick={onRefresh}
          disabled={loading}
          title="点击换一张"
          className={`group relative w-[104px] sm:w-[132px] ${heightClass} shrink-0 rounded-xl border border-[#D1D5DB] bg-[#FAF9F6] hover:border-[#2563EB] overflow-hidden flex items-center justify-center cursor-pointer transition-colors disabled:cursor-wait`}
        >
          {loading ? (
            <Loader2 className="w-4 h-4 text-[#8C959F] animate-spin" />
          ) : captcha?.imageDataUrl ? (
            <>
              <img
                src={captcha.imageDataUrl}
                alt="图形验证码"
                className="w-full h-full object-contain select-none"
              />
              <span className="absolute inset-0 bg-[#1F2328]/55 text-white text-[11px] font-medium opacity-0 group-hover:opacity-100 flex items-center justify-center gap-1 transition-opacity">
                <RefreshCw className="w-3 h-3" />
                <span>点击换一张</span>
              </span>
            </>
          ) : (
            <span className="inline-flex items-center gap-1 text-[11.5px] text-[#57606A]">
              <RefreshCw className="w-3.5 h-3.5" />
              <span>加载验证码</span>
            </span>
          )}
        </button>
      </div>
      {error && <p className="text-[12px] text-[#B91C1C]">{error}</p>}
    </div>
  );
}
