import { useEffect, useState } from 'react';
import {
  BookOpen,
  BookOpenText,
  Highlighter,
  KeyRound,
  Keyboard,
  Languages,
  MessageCircle,
  Sparkles,
  Users,
  X,
} from 'lucide-react';
import qqGroupQr from '../assets/qq-group-qr.jpg';

export type GuideSectionId =
  | 'quickstart'
  | 'library'
  | 'reader'
  | 'ai'
  | 'groups'
  | 'feedback';

interface UserGuideModalProps {
  open: boolean;
  initialSection?: GuideSectionId;
  onClose: () => void;
}

interface GuideNavItem {
  id: GuideSectionId;
  label: string;
  badge?: string;
}

const GUIDE_SECTIONS: GuideNavItem[] = [
  { id: 'quickstart', label: '快速开始与 AI 配置' },
  { id: 'library', label: '个人书架管理' },
  { id: 'reader', label: '精读、批注与翻译' },
  { id: 'ai', label: '多模态 AI 助手' },
  { id: 'groups', label: '科研小组协同' },
  { id: 'feedback', label: '常见问题与反馈', badge: 'QQ群' },
];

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
              const active = activeSection === item.id;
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
                  <span className="truncate">{item.label}</span>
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
          <div className="flex-1 min-h-0 overflow-y-auto p-5 sm:p-6 space-y-4 text-[13px] leading-relaxed text-[#292524]">
            {activeSection === 'quickstart' && (
              <>
                <div className="flex items-center gap-2 text-[15px] font-semibold text-[#1C1917]">
                  <KeyRound className="w-4 h-4 text-[#D97706]" />
                  <span>一、快速开始与 AI 配置（首次必看）</span>
                </div>
                <p className="text-[#57534E]">
                  Paper Reader 采用个人自带密钥（BYOK）模式，所有 API Key 均经 AES-256-GCM 加密存储，仅用于你本人的论文解析与多模态问答。
                </p>

                <div className="space-y-2.5">
                  <div className="p-3.5 rounded-xl bg-[#FAF9F6] border border-[#ECEAE4]">
                    <div className="font-semibold text-[#1C1917] mb-1">1. 打开「AI 配置」</div>
                    <p className="text-[#57534E] text-[12.5px]">
                      点击页面顶部导航栏中的 <strong>AI 配置</strong> 按钮。按钮右侧为<span className="text-[#2E9E5B] font-medium">绿点</span>表示已配置就绪，<span className="text-[#D97706] font-medium">橙点</span>表示尚未完成配置。
                    </p>
                  </div>
                  <div className="p-3.5 rounded-xl bg-[#FAF9F6] border border-[#ECEAE4]">
                    <div className="font-semibold text-[#1C1917] mb-1">2. 配置大模型供应商与 MinerU（两套额度相互独立）</div>
                    <ul className="list-disc pl-4 space-y-1 text-[#57534E] text-[12.5px]">
                      <li>
                        <strong>多套大模型供应商并存（直连一键切换）</strong>：可同时保存阿里云百炼、Command Code、DeepSeek、硅基流动、OpenRouter 或自定义 OpenAI 兼容接口（最多 20 套），点击卡片「启用」即可直连切换；填写后可点<strong>「获取模型」</strong>拉取可用列表，看图框选或粘贴截图推荐多模态视觉模型（如 Qwen-VL / GPT-4o）。
                      </li>
                      <li>
                        <strong>额度 / 余额展示说明</strong>：DeepSeek、硅基流动与 Command Code 支持仅凭 API Key 直查账户余额或滚动窗口额度（5 小时 / 每周 / 每月）；阿里云百炼等暂不提供仅凭 Key 查余额的公开接口，卡片会安静展示最近测通延迟与上下文窗口。
                      </li>
                      <li>
                        <strong>高级设置（上下文窗口与自定义请求头）</strong>：上下文窗口留空会自动识别/探测，也可手动覆盖（8,192–2,000,000）；自定义请求头最多 8 条，支持模板变量 <code>{'{{session_id}}'}</code>（同对话稳定 ID）与 <code>{'{{request_id}}'}</code>（每次请求唯一 ID），例如 Command Code 会话头与 OpenRouter 标识头；出于安全考虑禁止覆盖 Authorization、Cookie、Host 等受保护请求头。
                      </li>
                      <li>
                        <strong>在读书架自动预热图表增强</strong>：全局生效，默认开启，后台无感渐进增强图表语义（不阻塞入库阅读）；关闭后仅在打开论文阅读时按需增强，更省 API 费用。
                      </li>
                      <li>
                        <strong>MinerU Token（选填，与大模型 Key 独立计费）</strong>：专门用于新论文 PDF 公式、图表与排版深度解析。未填写时新解析消耗平台免费额度（全站 SHA-256 秒传论文不扣次）；前往{' '}
                        <a
                          href="https://mineru.net/apiManage"
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-[#1E40AF] underline underline-offset-2 font-medium"
                        >
                          MinerU 官网
                        </a>{' '}
                        免费申请个人 Token（每日免费 5000 页）填入后即可使用个人额度。
                      </li>
                    </ul>
                  </div>
                  <div className="p-3.5 rounded-xl bg-[#FAF9F6] border border-[#ECEAE4]">
                    <div className="font-semibold text-[#1C1917] mb-1">3. 测试连接与保存</div>
                    <p className="text-[#57534E] text-[12.5px]">
                      新增或编辑时可在表单内直接「测试连接」（支持未保存草稿实时测通，并同步携带自定义请求头），也可在卡片右上角「⋯ → 测试连接」一键复测；为防止误触，AI 供应商配置弹窗仅支持点击右上角「×」关闭。
                    </p>
                  </div>
                </div>
              </>
            )}

            {activeSection === 'library' && (
              <>
                <div className="flex items-center gap-2 text-[15px] font-semibold text-[#1C1917]">
                  <BookOpen className="w-4 h-4 text-[#D97706]" />
                  <span>二、在读书架与论文库管理</span>
                </div>
                <div className="space-y-2.5 text-[12.5px] text-[#57534E]">
                  <div className="p-3.5 rounded-xl bg-[#FAF9F6] border border-[#ECEAE4]">
                    <div className="font-semibold text-[#1C1917] mb-1">在读书架 / 论文库双层视图与合集标签</div>
                    <ul className="list-disc pl-4 space-y-1">
                      <li><strong>在读书架</strong>聚焦当前精读（上限 9 篇，超出自动移入论文库不删数据）；<strong>论文库</strong>支持待读 / 已读完 / 全部筛选及<strong>卡片 / 表格视图</strong>切换。</li>
                      <li>支持创建最多 <strong>3 层嵌套的私有合集/文件夹</strong>与 6 色<strong>自定义标签</strong>，配合右键菜单与<strong>多选批量整理</strong>高效归类。</li>
                    </ul>
                  </div>
                  <div className="p-3.5 rounded-xl bg-[#FAF9F6] border border-[#ECEAE4]">
                    <div className="font-semibold text-[#1C1917] mb-1">单篇 / 批量队列上传与秒传去重</div>
                    <p>
                      支持一次性拖拽或多选最多 20 篇 PDF 串行批量上传，按内容 SHA-256 全站秒传去重，单篇独立展示状态并支持失败项单独重试；主入库不再因视觉增强超时而整篇失败。
                    </p>
                  </div>
                  <div className="p-3.5 rounded-xl bg-[#FAF9F6] border border-[#ECEAE4]">
                    <div className="font-semibold text-[#1C1917] mb-1">阅读进度与主题</div>
                    <ul className="list-disc pl-4 space-y-1">
                      <li>支持自定义<strong>论文重命名</strong>（仅影响你的个人显示标题）。</li>
                      <li>支持切换<strong>在读 / 待读 / 已读完</strong>状态，自动记住上次阅读页码。</li>
                      <li>支持切换<strong>浅色 / 护眼 / 夜间</strong>三种阅读主题，适配不同光线环境。</li>
                    </ul>
                  </div>
                </div>
              </>
            )}

            {activeSection === 'reader' && (
              <>
                <div className="flex items-center gap-2 text-[15px] font-semibold text-[#1C1917]">
                  <Highlighter className="w-4 h-4 text-[#D97706]" />
                  <span>三、三栏精读、批注与全文翻译</span>
                </div>
                <div className="space-y-2.5 text-[12.5px] text-[#57534E]">
                  <div className="p-3.5 rounded-xl bg-[#FAF9F6] border border-[#ECEAE4]">
                    <div className="font-semibold text-[#1C1917] mb-1">1000% 缩放、抓手平移与纯净阅读</div>
                    <p>
                      点击目录精准定位并同步右侧译文；支持 <code>Ctrl/Cmd + 滚轮</code> 在 <strong>50%–1000%</strong> 间以光标为中心 60fps 丝滑缩放（高倍自动叠加局部高清层）；按 <code>P</code>、按住 <code>Space</code> 或鼠标中键可拖动平移画布；点击<strong>纯净阅读（眼睛图标）</strong>临时隐藏全部笔记不删数据，移近左右边缘自动浮现贴边收起把手。
                    </p>
                  </div>
                  <div className="p-3.5 rounded-xl bg-[#FAF9F6] border border-[#ECEAE4]">
                    <div className="font-semibold text-[#1C1917] mb-1">多色划线高亮与自由文字框</div>
                    <ul className="list-disc pl-4 space-y-1">
                      <li>划选正文支持 5 色高亮并在浮层一键切换<strong>荧光色块 / 彩色下划线</strong>风格，跨行自动防重叠、公式区自动跳过防误画。</li>
                      <li>开启顶部<strong>添加文字</strong>工具可插入自由笔记框，支持 <strong>6 色文字</strong>、<strong>透明 / 白底 / 便签</strong>三种底色与<strong>边框开关</strong>。</li>
                    </ul>
                  </div>
                  <div className="p-3.5 rounded-xl bg-[#FAF9F6] border border-[#ECEAE4]">
                    <div className="font-semibold text-[#1C1917] mb-1 flex items-center gap-1.5">
                      <Languages className="w-3.5 h-3.5 text-[#D97706]" />
                      <span>全文结构化翻译、独立字号与译文划词</span>
                    </div>
                    <p>
                      支持 <strong>原文 / 中英对照 / 纯译文</strong> 三种视图及 <strong>85%–160% 独立译文字号缩放</strong>；涵盖跨页表格保真、<strong>Algorithm 伪代码块翻译</strong>、限流退避重试与失败块回退原文；中英对照支持跨栏/跨页双框精准对齐，右侧译文划词可直接<strong>问 AI / 复制</strong>并联动左侧原文定位。
                    </p>
                  </div>
                </div>
              </>
            )}

            {activeSection === 'ai' && (
              <>
                <div className="flex items-center gap-2 text-[15px] font-semibold text-[#1C1917]">
                  <Sparkles className="w-4 h-4 text-[#D97706]" />
                  <span>四、多模态 AI 助手与原文溯源</span>
                </div>
                <div className="space-y-2.5 text-[12.5px] text-[#57534E]">
                  <div className="p-3.5 rounded-xl bg-[#FAF9F6] border border-[#ECEAE4]">
                    <div className="font-semibold text-[#1C1917] mb-1">全篇提问、框选提问 &amp; 粘贴截图提问</div>
                    <ul className="list-disc pl-4 space-y-1">
                      <li><strong>全篇提问</strong>：直接在右侧对话区提问，AI 结合混合检索与上下文回答。</li>
                      <li><strong>框选图表/公式提问</strong>：点击顶部<strong>框选</strong>按钮，拖拽圈出任意模型图、实验表或公式发起提问，AI 直接结合高清裁图精准解读。</li>
                      <li><strong>粘贴 / 上传截图</strong>：在输入框按 <code>Ctrl+V</code> 粘贴或点击上传图片（最多 <strong>3 张</strong>，PNG/JPEG/WebP，单张 ≤ 2 MB，自动压缩）。</li>
                    </ul>
                  </div>
                  <div className="p-3.5 rounded-xl bg-[#FAF9F6] border border-[#ECEAE4]">
                    <div className="font-semibold text-[#1C1917] mb-1">钉在原文上的标签与引用回指</div>
                    <ul className="list-disc pl-4 space-y-1">
                      <li>每次框选提问都会在原文对应区域生成持久化<strong>文档标签</strong>，外框支持事件穿透不挡二次划词/框选，点击左上角 <code>#xxxxxx</code> 角标即可恢复原会话。</li>
                      <li>回答中的 <code>[E1]</code> / <code>[R1]</code> 均为可点击引用，点击可<strong>一键跳页并高亮原文或图表框</strong>。</li>
                    </ul>
                  </div>
                  <div className="p-3.5 rounded-xl bg-[#FAF9F6] border border-[#ECEAE4]">
                    <div className="font-semibold text-[#1C1917] mb-1">会话压缩与用量统计</div>
                    <p>
                      多轮长对话支持一键压缩上下文以节省 Token；点击顶部「用量」可查看个人 Token 消耗与 KV-Cache 命中率。
                    </p>
                  </div>
                </div>
              </>
            )}

            {activeSection === 'groups' && (
              <>
                <div className="flex items-center gap-2 text-[15px] font-semibold text-[#1C1917]">
                  <Users className="w-4 h-4 text-[#D97706]" />
                  <span>五、科研小组协同</span>
                </div>
                <div className="space-y-2.5 text-[12.5px] text-[#57534E]">
                  <div className="p-3.5 rounded-xl bg-[#FAF9F6] border border-[#ECEAE4]">
                    <div className="font-semibold text-[#1C1917] mb-1">建组与口令加入</div>
                    <p>
                      切换顶部导航至「科研小组」，组长可创建小组、设置加组口令并分享邀请码；成员输入邀请码与口令即可加入同一课题组空间。
                    </p>
                  </div>
                  <div className="p-3.5 rounded-xl bg-[#FAF9F6] border border-[#ECEAE4]">
                    <div className="font-semibold text-[#1C1917] mb-1">批量共享论文库与组长推荐导读</div>
                    <ul className="list-disc pl-4 space-y-1">
                      <li>支持多选与一键全选将个人书架论文批量共享至小组，直接复用已有解析产物，零重复解析。</li>
                      <li>组长可将重点论文设为<strong>组内推荐</strong>（面向全组或指定成员）并附带导读语，帮助成员快速抓住精读重点。</li>
                    </ul>
                  </div>
                </div>
              </>
            )}

            {activeSection === 'feedback' && (
              <>
                <div className="flex items-center gap-2 text-[15px] font-semibold text-[#1C1917]">
                  <MessageCircle className="w-4 h-4 text-[#D97706]" />
                  <span>六、常见问题与用户反馈</span>
                </div>

                {/* QQ Group Feedback Card */}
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

                {/* Shortcuts & FAQ */}
                <div className="p-3.5 rounded-xl bg-[#FAF9F6] border border-[#ECEAE4] space-y-2 text-[12.5px] text-[#57534E]">
                  <div className="font-semibold text-[#1C1917] flex items-center gap-1.5">
                    <Keyboard className="w-3.5 h-3.5 text-[#D97706]" />
                    <span>常用快捷键</span>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white border border-[#E6E4DD] text-[12px]">
                      <kbd className="px-1.5 py-0.5 rounded bg-[#F5F3EE] font-mono text-[11px] text-[#1C1917]">
                        Ctrl/Cmd + B
                      </kbd>
                      <span>展开 / 收起左侧栏</span>
                    </span>
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white border border-[#E6E4DD] text-[12px]">
                      <kbd className="px-1.5 py-0.5 rounded bg-[#F5F3EE] font-mono text-[11px] text-[#1C1917]">
                        Alt / Option + J
                      </kbd>
                      <span>展开 / 收起右侧 AI</span>
                    </span>
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white border border-[#E6E4DD] text-[12px]">
                      <kbd className="px-1.5 py-0.5 rounded bg-[#F5F3EE] font-mono text-[11px] text-[#1C1917]">
                        Ctrl/Cmd + /
                      </kbd>
                      <span>聚焦 AI 提问框</span>
                    </span>
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white border border-[#E6E4DD] text-[12px]">
                      <kbd className="px-1.5 py-0.5 rounded bg-[#F5F3EE] font-mono text-[11px] text-[#1C1917]">
                        Ctrl/Cmd + F
                      </kbd>
                      <span>页内全文搜索</span>
                    </span>
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white border border-[#E6E4DD] text-[12px]">
                      <kbd className="px-1.5 py-0.5 rounded bg-[#F5F3EE] font-mono text-[11px] text-[#1C1917]">
                        P / Space / 中键
                      </kbd>
                      <span>抓手平移画布</span>
                    </span>
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white border border-[#E6E4DD] text-[12px]">
                      <kbd className="px-1.5 py-0.5 rounded bg-[#F5F3EE] font-mono text-[11px] text-[#1C1917]">
                        Ctrl/Cmd + ± / 0
                      </kbd>
                      <span>缩放 / 适应宽度</span>
                    </span>
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white border border-[#E6E4DD] text-[12px]">
                      <kbd className="px-1.5 py-0.5 rounded bg-[#F5F3EE] font-mono text-[11px] text-[#1C1917]">
                        Esc
                      </kbd>
                      <span>关闭弹窗 / 取消选区</span>
                    </span>
                  </div>
                </div>

                <div className="p-3.5 rounded-xl bg-[#FAF9F6] border border-[#ECEAE4] space-y-1.5 text-[12.5px] text-[#57534E]">
                  <div className="font-semibold text-[#1C1917]">常见问题速查</div>
                  <ul className="list-disc pl-4 space-y-1">
                    <li>
                      <strong>提问报错或无响应</strong>：请先检查顶部「AI 配置」中的 Base URL、Model ID 与 API Key 是否正确且有可用额度。
                    </li>
                    <li>
                      <strong>PDF 解析耗时较长</strong>：云端 MinerU 高峰期可能存在短暂排队，可稍候刷新状态；如提示鉴权失败请更新 MinerU Token。
                    </li>
                    <li>
                      <strong>账号安全管理</strong>：点击顶部「账号安全」可修改密码或一键退出全部登录设备。
                    </li>
                  </ul>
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
          {activeSection !== 'feedback' ? (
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
