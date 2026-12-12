import { evaluatePassword } from '../utils/password';

interface PasswordStrengthMeterProps {
  password: string;
  username?: string;
}

export function PasswordStrengthMeter({ password, username }: PasswordStrengthMeterProps) {
  const result = evaluatePassword(password, username);

  const levelMeta =
    result.level === 'strong'
      ? { label: '强', bars: 3, barColor: 'bg-[#059669]', textColor: 'text-[#047857]' }
      : result.level === 'medium'
        ? { label: '中', bars: 2, barColor: 'bg-[#D97706]', textColor: 'text-[#B45309]' }
        : result.level === 'weak'
          ? { label: '弱', bars: 1, barColor: 'bg-[#DC2626]', textColor: 'text-[#B91C1C]' }
          : { label: '', bars: 0, barColor: 'bg-[#E5E7EB]', textColor: 'text-[#8C959F]' };

  return (
    <div className="space-y-1.5 pt-1">
      {password.length > 0 && (
        <div className="flex items-center gap-2">
          <div className="flex-1 grid grid-cols-3 gap-1.5">
            {[0, 1, 2].map((idx) => (
              <div
                key={idx}
                className={`h-1.5 rounded-full transition-colors ${
                  idx < levelMeta.bars ? levelMeta.barColor : 'bg-[#E6E4DD]'
                }`}
              />
            ))}
          </div>
          <span className={`text-[11.5px] font-medium ${levelMeta.textColor}`}>
            强度：{levelMeta.label}
          </span>
        </div>
      )}

      <p className="text-[11.5px] text-[#8C959F] leading-snug">
        8~64 位，包含大写/小写/数字/特殊字符中至少 3 类，且不能与用户名相同
        {password.length > 0 && !result.notSameAsUsername && (
          <span className="ml-1.5 text-[#B91C1C] font-medium">（当前与用户名相同）</span>
        )}
      </p>
    </div>
  );
}
