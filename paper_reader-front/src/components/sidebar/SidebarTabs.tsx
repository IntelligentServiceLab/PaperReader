import { Bookmark, ListTree, MessageSquare } from 'lucide-react';
import type { LeftTabKey, NotesSubTab, TocSubTab } from './types';

interface SidebarTabsProps {
  activeTab: LeftTabKey;
  onTabChange: (tab: LeftTabKey) => void;
  tocSubTab: TocSubTab;
  onTocSubTabChange: (subTab: TocSubTab) => void;
  notesSubTab: NotesSubTab;
  onNotesSubTabChange: (subTab: NotesSubTab) => void;
  highlightsCount: number;
  noteTagsCount: number;
  totalNotesCount: number;
  freeThreadsCount: number;
}

export function SidebarTabs({
  activeTab,
  onTabChange,
  tocSubTab,
  onTocSubTabChange,
  notesSubTab,
  onNotesSubTabChange,
  highlightsCount,
  noteTagsCount,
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
          <span>标注</span>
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
          <span>对话</span>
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

      {/* Annotations/Notes Sub-tabs: 批注 | 笔记 */}
      {activeTab === 'annotations' && (
        <div
          role="tablist"
          aria-label="批注与笔记视图"
          className="ios-segment grid grid-cols-2 p-0.5"
        >
          <button
            type="button"
            role="tab"
            aria-selected={notesSubTab === 'annotations'}
            onClick={() => onNotesSubTabChange('annotations')}
            className={`py-1 px-1 text-[11px] font-medium rounded-[8px] inline-flex items-center justify-center gap-1 cursor-pointer transition-all ${
              notesSubTab === 'annotations'
                ? 'ios-segment-active text-[#1F2328]'
                : 'text-[#57606A] hover:text-[#1F2328]'
            }`}
          >
            <span>批注</span>
            {highlightsCount > 0 && (
              <span className="font-mono tabular-nums text-[9.5px] opacity-75">
                {highlightsCount}
              </span>
            )}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={notesSubTab === 'notes'}
            onClick={() => onNotesSubTabChange('notes')}
            className={`py-1 px-1 text-[11px] font-medium rounded-[8px] inline-flex items-center justify-center gap-1 cursor-pointer transition-all ${
              notesSubTab === 'notes'
                ? 'ios-segment-active text-[#1F2328]'
                : 'text-[#57606A] hover:text-[#1F2328]'
            }`}
          >
            <span>笔记</span>
            {noteTagsCount > 0 && (
              <span className="font-mono tabular-nums text-[9.5px] opacity-75">
                {noteTagsCount}
              </span>
            )}
          </button>
        </div>
      )}
    </div>
  );
}
