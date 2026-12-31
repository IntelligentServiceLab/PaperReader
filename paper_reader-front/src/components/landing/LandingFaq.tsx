import { useState } from 'react';
import { ChevronDown } from 'lucide-react';

interface FaqItem {
  id: string;
  question: string;
  answer: string;
}

const FAQ_ITEMS: FaqItem[] = [
  {
    id: 'faq-zotero',
    question: '已有 Zotero 或 Obsidian，它放在哪个环节？',
    answer:
      '专司「把一篇 PDF 真正读透」。读完按需勾选笔记与高亮，导出干净 Markdown 无缝回流你的知识库。',
  },
  {
    id: 'faq-billing',
    question: '模型密钥和 MinerU 解析额度怎么算？',
    answer:
      '两套独立。问答与翻译采用 BYOK 直连你的服务商；MinerU 仅用于新 PDF 解析，全站秒传不扣次。',
  },
  {
    id: 'faq-security',
    question: '我的 API Key 和论文安全吗？',
    answer:
      '密钥经 AES-256-GCM 加密存库。个人书架、合集与批注默认完全私有，未主动共享前他人不可见。',
  },
  {
    id: 'faq-hallucination',
    question: '怎么核验 AI 回答有没有幻觉？',
    answer:
      '关键结论附 [E1] / [E2] 引用胶囊，轻点即可跳页高亮对应段落或图框，随时回到原文眼见为实。',
  },
  {
    id: 'faq-group',
    question: '适合课题组一起读论文吗？',
    answer:
      '适合。口令建组后可一键批量共享论文，直接复用解析结果，成员各自笔记依然严格隔离。',
  },
];

export function LandingFaq() {
  const [openId, setOpenId] = useState<string>(FAQ_ITEMS[0].id);

  return (
    <div className="space-y-2.5">
      {FAQ_ITEMS.map((item) => {
        const isOpen = openId === item.id;
        const panelId = `${item.id}-panel`;
        return (
          <div
            key={item.id}
            className={`ios-card overflow-hidden transition-colors ${
              isOpen ? 'border-[var(--amber-tint-border)]' : ''
            }`}
          >
            <button
              type="button"
              aria-expanded={isOpen}
              aria-controls={panelId}
              onClick={() => setOpenId(isOpen ? '' : item.id)}
              className="w-full px-5 py-3.5 text-left flex items-center justify-between gap-4 cursor-pointer hover:bg-[var(--bg-subtle)]/70 transition-colors"
            >
              <span className="text-[14.5px] font-medium text-[var(--text-main)] leading-snug">
                {item.question}
              </span>
              <ChevronDown
                className={`w-4 h-4 text-[var(--text-faint)] shrink-0 transition-transform duration-200 ${
                  isOpen ? 'rotate-180 text-[var(--amber-accent)]' : ''
                }`}
              />
            </button>
            <div
              id={panelId}
              role="region"
              aria-label={item.question}
              className={`grid transition-[grid-template-rows,opacity] duration-200 ease-out ${
                isOpen ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'
              }`}
            >
              <div className="overflow-hidden">
                <p className="px-5 pb-4 pt-0.5 text-[13.5px] leading-[1.72] text-[var(--text-sub)]">
                  {item.answer}
                </p>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
