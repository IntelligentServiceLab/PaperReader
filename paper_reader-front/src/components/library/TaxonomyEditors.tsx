import type { TagColor } from '../../types/workbench';
import { TAG_COLOR_OPTIONS } from '../../utils/taxonomy';

interface TagColorPickerProps {
  value: TagColor;
  onChange: (color: TagColor) => void;
  size?: 'sm' | 'md';
}

export function TagColorPicker({ value, onChange, size = 'md' }: TagColorPickerProps) {
  const dimClass = size === 'sm' ? 'w-3.5 h-3.5' : 'w-4 h-4';
  return (
    <div className="flex items-center gap-1.5">
      {TAG_COLOR_OPTIONS.map((opt) => (
        <button
          key={opt.key}
          type="button"
          title={opt.label}
          aria-label={opt.label}
          onClick={() => onChange(opt.key)}
          style={{ backgroundColor: opt.dot }}
          className={`${dimClass} rounded-full cursor-pointer transition-transform ${
            value === opt.key
              ? 'scale-110 ring-2 ring-offset-1 ring-[#D97706]'
              : 'opacity-75 hover:opacity-100'
          }`}
        />
      ))}
    </div>
  );
}

interface TaxonomyConfirmDeleteBarProps {
  message: string;
  confirmLabel?: string;
  busy?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
  indentPx?: number;
}

export function TaxonomyConfirmDeleteBar({
  message,
  confirmLabel = '确认',
  busy = false,
  onCancel,
  onConfirm,
  indentPx = 0,
}: TaxonomyConfirmDeleteBarProps) {
  return (
    <div
      style={indentPx > 0 ? { marginLeft: `${indentPx}px` } : undefined}
      className="px-2.5 py-1.5 rounded-xl bg-[#FEF2F2] border border-[#FECACA] text-[11px] text-[#B91C1C] flex items-center justify-between gap-2"
    >
      <span className="leading-snug">{message}</span>
      <div className="flex items-center gap-1 shrink-0">
        <button
          type="button"
          onClick={onCancel}
          className="h-5.5 px-1.5 rounded border border-[#D1D5DB] bg-white text-[#57606A] cursor-pointer"
        >
          取消
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={onConfirm}
          className="h-5.5 px-1.5 rounded bg-[#DC2626] text-white font-medium cursor-pointer disabled:opacity-50"
        >
          {confirmLabel}
        </button>
      </div>
    </div>
  );
}
