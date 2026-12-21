import { Bookmark, ListTree, MessageSquare } from 'lucide-react';
import type { LeftTabKey, TocSubTab } from './types';

interface SidebarTabsProps {
  activeTab: LeftTabKey;
  onTabChange: (tab: LeftTabKey) => void;
  tocSubTab: TocSubTab;
  onTocSubTabChange: (subTab: TocSubTab) => void;
  totalNotesCount: number;
  freeThreadsCount: number;
}

export function SidebarTabs({
  activeTab,
  onTabChange,
  tocSubTab,
  onTocSubTabChange,
  totalNotesCount,
  freeThreadsCount,
}: SidebarTabsProps) {
  return (
    <div className="p-2 border-b border-[#E6E4DD] bg-[#FAF9F6] shrink-0 space-y-2">
      <div
        role="tablist"
        aria-label="左侧栏视图"
        className="ios-segment grid grid-cols-3 p-0.5"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'toc'}
          onClick={() => onTabChange('toc')}
          className={`py-1.5 px-1 text-[11.5px] font-medium inline-flex items-center justify-center gap-1 cursor-pointer transition-all rounded-[9px] ${
            activeTab === 'toc'
              ? 'ios-segment-active text-[#1F2328]'
              : 'text-[#57606A] hover:text-[#1F2328]'
          }`}
        >
          <ListTree className="w-3.5 h-3.5 shrink-0" />
          <span>目录</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'annotations'}
          onClick={() => onTabChange('annotations')}
          className={`py-1.5 px-1 text-[11.5px] font-medium inline-flex items-center justify-center gap-1 cursor-pointer transition-all rounded-[9px] ${
            activeTab === 'annotations'
              ? 'ios-segment-active text-[#1F2328]'
              : 'text-[#57606A] hover:text-[#1F2328]'
          }`}
        >
          <Bookmark className="w-3.5 h-3.5 shrink-0" />
          <span>批注</span>
          {totalNotesCount > 0 && (
            <span className="px-1 rounded-full bg-[#FEF3C7] text-[#92400E] text-[10px] font-mono tabular-nums">
              {totalNotesCount}
            </span>
          )}
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'threads'}
          onClick={() => onTabChange('threads')}
          className={`py-1.5 px-1 text-[11.5px] font-medium inline-flex items-center justify-center gap-1 cursor-pointer transition-all rounded-[9px] ${
            activeTab === 'threads'
              ? 'ios-segment-active text-[#1F2328]'
              : 'text-[#57606A] hover:text-[#1F2328]'
          }`}
        >
          <MessageSquare className="w-3.5 h-3.5 shrink-0" />
          <span>全篇</span>
          {freeThreadsCount > 0 && (
            <span className="px-1 rounded-full bg-[#FEF3C7] text-[#92400E] text-[10px] font-mono tabular-nums">
              {freeThreadsCount}
            </span>
          )}
        </button>
      </div>

      {/* TOC Sub-tabs: 大纲 | 缩略图 */}
      {activeTab === 'toc' && (
        <div
          role="tablist"
          aria-label="目录视图"
          className="ios-segment grid grid-cols-2 p-0.5"
        >
          <button
            type="button"
            role="tab"
            aria-selected={tocSubTab === 'outline'}
            onClick={() => onTocSubTabChange('outline')}
            className={`py-1 px-1 text-[11px] font-medium rounded-[8px] cursor-pointer transition-all ${
              tocSubTab === 'outline'
                ? 'ios-segment-active text-[#1F2328]'
                : 'text-[#57606A] hover:text-[#1F2328]'
            }`}
          >
            大纲目录
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tocSubTab === 'thumbnails'}
            onClick={() => onTocSubTabChange('thumbnails')}
            className={`py-1 px-1 text-[11px] font-medium rounded-[8px] cursor-pointer transition-all ${
              tocSubTab === 'thumbnails'
                ? 'ios-segment-active text-[#1F2328]'
                : 'text-[#57606A] hover:text-[#1F2328]'
            }`}
          >
            页面缩略图
          </button>
        </div>
      )}
    </div>
  );
}
