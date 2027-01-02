import { useEffect, useState, type ComponentType, type MouseEvent } from 'react';
import {
  BookOpen,
  BookOpenText,
  Highlighter,
  KeyRound,
  Keyboard,
  MessageCircle,
  Sparkles,
  Users,
  X,
} from 'lucide-react';
import qqGroupQr from '../assets/qq-group-qr.jpg';
import userGuideRaw from '../content/USER_GUIDE.md?raw';
import {
  parseUserGuideMarkdown,
  type GuideSectionId,
} from '../utils/userGuideParser';
import { MarkdownContent } from './MarkdownContent';

export type { GuideSectionId } from '../utils/userGuideParser';

interface UserGuideModalProps {
  open: boolean;
  initialSection?: GuideSectionId;
  onClose: () => void;
}

const GUIDE_SECTIONS = parseUserGuideMarkdown(userGuideRaw);

const SECTION_ICONS: Record<GuideSectionId, ComponentType<{ className?: string }>> = {
  quickstart: KeyRound,
  library: BookOpen,
  reader: Highlighter,
  ai: Sparkles,
  groups: Users,
  feedback: MessageCircle,
};

export function UserGuideModal({
  open,
  initialSection = 'quickstart',
  onClose,
}: UserGuideModalProps) {
  const [activeSection, setActiveSection] = useState<GuideSectionId>(initialSection);
  const [prevOpen, setPrevOpen] = useState(open);

  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open) {
      setActiveSection(initialSection);
    }
  }

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const currentSection =
    GUIDE_SECTIONS.find((section) => section.id === activeSection) ?? GUIDE_SECTIONS[0];
  const SectionIcon = currentSection ? SECTION_ICONS[currentSection.id] : BookOpenText;

  // 拦截正文中的外部链接，强制在新标签页安全打开，避免跳转覆盖当前阅读器页面
  const handleContentClick = (ev: MouseEvent<HTMLDivElement>) => {
    const target = ev.target;
    if (!(target instanceof Element)) return;
    const anchor = target.closest('a[href]');
    if (!anchor) return;
    const rawHref = anchor.getAttribute('href');
    if (!rawHref) return;
    try {
      const parsed = new URL(rawHref, window.location.href);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        ev.preventDefault();
        window.open(parsed.toString(), '_blank', 'noopener,noreferrer');
      }
    } catch {
      // 忽略异常链接格式，不阻塞弹窗交互
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 ios-modal-backdrop flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="ios-modal-enter w-full max-w-[820px] h-[min(640px,86vh)] bg-white border border-black/10 rounded-[22px] shadow-2xl overflow-hidden flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-[#ECEAE4] flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-[10px] bg-[#FEF3C7] border border-[#FDE68A] flex items-center justify-center text-[#B45309]">
              <BookOpenText className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-[15px] font-semibold text-[#1C1917] tracking-[-0.01em]">
                Paper Reader 使用文档
              </h2>
              <p className="text-[11.5px] text-[#78716C]">
                快速上手论文精读、全文翻译、多模态问答与科研小组协同
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            title="关闭 (Esc)"
            className="ios-press p-1.5 rounded-lg text-[#57534E] hover:bg-[#F5F3EE] cursor-pointer transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 min-h-0 flex flex-col sm:flex-row overflow-hidden">
          {/* Left Navigation */}
          <nav
            aria-label="使用文档目录"
            className="sm:w-[210px] shrink-0 border-b sm:border-b-0 sm:border-r border-[#ECEAE4] bg-[#FAF9F6] p-2.5 flex sm:flex-col gap-1 overflow-x-auto sm:overflow-y-auto"
          >
            {GUIDE_SECTIONS.map((item) => {
              const active = currentSection?.id === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveSection(item.id)}
                  className={`ios-press px-3 py-2 rounded-xl text-left text-[12.5px] font-medium flex items-center justify-between gap-2 shrink-0 cursor-pointer transition-colors ${
                    active
                      ? 'bg-[#FEF3C7] text-[#92400E] border border-[#FDE68A]'
                      : 'text-[#57534E] hover:bg-[#F1EFEA] hover:text-[#1C1917] border border-transparent'
                  }`}
                >
                  <span className="truncate">{item.navLabel}</span>
                  {item.badge && (
                    <span
                      className={`text-[10px] px-1.5 py-0.5 rounded-full font-semibold shrink-0 ${
                        active
                          ? 'bg-[#D97706] text-white'
                          : 'bg-[#E7E5E4] text-[#57534E]'
                      }`}
                    >
                      {item.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>

          {/* Right Content */}
          <div
            onClick={handleContentClick}
            className="flex-1 min-h-0 overflow-y-auto p-5 sm:p-6 space-y-4 text-[13px] leading-relaxed text-[#292524]"
          >
            {currentSection && (
              <>
                <div className="flex items-center gap-2 text-[15px] font-semibold text-[#1C1917]">
                  <SectionIcon className="w-4 h-4 text-[#D97706] shrink-0" />
                  <span>{currentSection.heading}</span>
                </div>

                {currentSection.introMarkdown && (
                  <MarkdownContent
                    content={currentSection.introMarkdown}
                    className="markdown-body-guide text-[#57534E]"
                  />
                )}

                {/* QQ Group Feedback Card */}
                {currentSection.hasQqFeedbackCard && (
                  <div className="p-4 rounded-2xl bg-[#FFFBEB] border border-[#FDE68A] flex flex-col sm:flex-row items-center gap-4">
                    <div className="p-2 bg-white rounded-xl border border-[#FDE68A] shadow-2xs shrink-0">
                      <img
                        src={qqGroupQr}
                        alt="Paper Reader 用户交流与反馈 QQ 群二维码"
                        className="w-36 h-36 object-contain rounded-lg"
                      />
                    </div>
                    <div className="space-y-2 text-center sm:text-left">
                      <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-[#FEF3C7] text-[#B45309] text-[11px] font-semibold">
                        <MessageCircle className="w-3 h-3" />
                        <span>官方交流与反馈 QQ 群</span>
                      </div>
                      <h3 className="text-[14px] font-semibold text-[#1C1917]">
                        扫码加入用户反馈群，直接对话开发者
                      </h3>
                      <p className="text-[12.5px] text-[#57534E]">
                        使用过程中遇到任何 Bug、解析或翻译异常，或者有新功能建议，欢迎使用手机 QQ 扫描左侧二维码进群反馈。
                      </p>
                      <p className="text-[11.5px] text-[#78716C]">
                        反馈 Bug 时建议附上：<strong>所在页面 + 操作步骤 + 报错提示或截图</strong>，我们会第一时间跟进处理。
                      </p>
                    </div>
                  </div>
                )}

                {/* Structured Cards */}
                <div className="space-y-2.5">
                  {currentSection.cards.map((card) => {
                    if (card.kind === 'shortcuts' && card.shortcuts && card.shortcuts.length > 0) {
                      return (
                        <div
                          key={card.title}
                          className="p-3.5 rounded-xl bg-[#FAF9F6] border border-[#ECEAE4] space-y-2.5 text-[12.5px] text-[#57534E]"
                        >
                          <div className="font-semibold text-[#1C1917] flex items-center gap-1.5">
                            <Keyboard className="w-3.5 h-3.5 text-[#D97706] shrink-0" />
                            <span>{card.title}</span>
                          </div>
                          <div className="flex flex-wrap gap-2">
                            {card.shortcuts.map((shortcut) => (
                              <span
                                key={`${shortcut.keys}-${shortcut.label}`}
                                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white border border-[#E6E4DD] text-[12px]"
                              >
                                <kbd className="px-1.5 py-0.5 rounded bg-[#F5F3EE] font-mono text-[11px] text-[#1C1917]">
                                  {shortcut.keys}
                                </kbd>
                                <span>{shortcut.label}</span>
                              </span>
                            ))}
                          </div>
                          {card.markdown && (
                            <MarkdownContent
                              content={card.markdown}
                              className="markdown-body-guide text-[#57534E]"
                            />
                          )}
                        </div>
                      );
                    }

                    return (
                      <div
                        key={card.title}
                        className="p-3.5 rounded-xl bg-[#FAF9F6] border border-[#ECEAE4]"
                      >
                        <div className="font-semibold text-[#1C1917] mb-1.5 text-[13px]">
                          {card.title}
                        </div>
                        {card.markdown && (
                          <MarkdownContent
                            content={card.markdown}
                            className="markdown-body-guide text-[#57534E]"
                          />
                        )}
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-[#ECEAE4] bg-[#FAF9F6] flex items-center justify-between gap-3 shrink-0">
          <span className="text-[11.5px] text-[#78716C]">
            遇到问题或有功能建议？欢迎扫码加入反馈群
          </span>
          {currentSection?.id !== 'feedback' ? (
            <button
              type="button"
              onClick={() => setActiveSection('feedback')}
              className="ios-press h-8 px-3 rounded-xl bg-[#FEF3C7] hover:bg-[#FDE68A] border border-[#FDE68A] text-[#92400E] text-[12px] font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors"
            >
              <MessageCircle className="w-3.5 h-3.5" />
              <span>去扫码反馈</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={onClose}
              className="ios-press h-8 px-3.5 rounded-xl bg-[#D97706] hover:bg-[#B45309] text-white text-[12px] font-medium cursor-pointer transition-colors"
            >
              我知道了
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
