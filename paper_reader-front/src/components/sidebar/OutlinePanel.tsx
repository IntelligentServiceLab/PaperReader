import { useEffect, useRef } from 'react';
import type { TocItem } from '../../types/workbench';

interface OutlinePanelProps {
  toc: TocItem[];
  activeTocIndex: number;
  onJumpToTocItem: (item: TocItem, index: number) => void;
}

export function OutlinePanel({ toc, activeTocIndex, onJumpToTocItem }: OutlinePanelProps) {
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    if (activeTocIndex < 0) return;
    itemRefs.current[activeTocIndex]?.scrollIntoView({
      block: 'nearest',
      inline: 'nearest',
    });
  }, [activeTocIndex, toc]);

  if (!toc.length) {
    return (
      <div className="mt-4 p-4 rounded-xl border border-dashed border-[#E6E4DD] bg-[#FAF9F6] text-center text-[12px] text-[#8C959F]">
        当前论文暂无目录结构
      </div>
    );
  }

  return (
    <>
      {toc.map((item, idx) => {
        const isActive = idx === activeTocIndex;
        const indent = Math.max(0, (item.level || 1) - 1) * 12;
        return (
          <button
            key={`${item.source_block_id ?? idx}-${item.pdf_page}`}
            ref={(node) => {
              itemRefs.current[idx] = node;
            }}
            type="button"
            onClick={() => onJumpToTocItem(item, idx)}
            style={{ paddingLeft: `${10 + indent}px` }}
            className={`w-full text-left py-1.5 pr-2 rounded-lg text-[12.5px] leading-snug flex items-baseline justify-between gap-2 cursor-pointer transition-colors relative ${
              isActive
                ? 'bg-[#FFFBEB] text-[#92400E] font-medium'
                : 'text-[#1F2328] hover:bg-[#F5F3EE]'
            }`}
          >
            {isActive && (
              <span className="absolute left-0 top-1.5 bottom-1.5 w-[2.5px] rounded-full bg-[#D97706]" />
            )}
            <span className="truncate">{item.title}</span>
            <span
              className={`text-[11px] font-mono tabular-nums shrink-0 ${
                isActive ? 'text-[#B45309]' : 'text-[#8C959F]'
              }`}
            >
              p.{item.pdf_page}
            </span>
          </button>
        );
      })}
    </>
  );
}
