import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowRight,
  BookOpen,
  BookOpenText,
  Moon,
  Sun,
  SunMedium,
} from 'lucide-react';
import { UserGuideModal } from '../components/UserGuideModal';
import { HeroWorkbenchPreview } from '../components/landing/HeroWorkbenchPreview';
import { LandingFaq } from '../components/landing/LandingFaq';
import {
  StepLibraryPreview,
  StepNotesPreview,
  StepReadingPreview,
} from '../components/landing/WorkflowPreviews';
import { useAuth } from '../context/AuthContext';
import type { ReaderTheme } from '../types/workbench';
import { applyStoredTheme, nextReaderTheme, readStoredTheme, THEME_META } from '../utils/theme';

const CURRENT_YEAR = new Date().getFullYear();

const NAV_SECTIONS = [
  { id: 'workflow', label: '精读流' },
  { id: 'faq', label: '问答' },
] as const;

export function LandingPage() {
  const { token } = useAuth();
  const isAuthed = Boolean(token);

  const [theme, setTheme] = useState<ReaderTheme>(() => readStoredTheme());
  const [guideOpen, setGuideOpen] = useState(false);
  const [activeNav, setActiveNav] = useState<string>('');
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 24);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  useEffect(() => {
    const onThemeChange = (ev: Event) => {
      const detail = (ev as CustomEvent<ReaderTheme>).detail;
      if (detail === 'paper' || detail === 'sepia' || detail === 'night') {
        setTheme(detail);
      }
    };
    window.addEventListener('pr:theme-change', onThemeChange);
    return () => window.removeEventListener('pr:theme-change', onThemeChange);
  }, []);

  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((e) => e.isIntersecting)
          .sort((a, b) => b.intersectionRatio - a.intersectionRatio);
        if (visible.length > 0) {
          setActiveNav(visible[0].target.id);
        }
      },
      { rootMargin: '-25% 0px -55% 0px', threshold: [0.1, 0.35, 0.6] }
    );
    NAV_SECTIONS.forEach(({ id }) => {
      const el = document.getElementById(id);
      if (el) observer.observe(el);
    });
    return () => observer.disconnect();
  }, []);

  const handleThemeToggle = () => {
    const next = nextReaderTheme(theme);
    setTheme(next);
    applyStoredTheme(next);
  };

  const scrollToSection = (id: string) => {
    setActiveNav(id);
    const target = document.getElementById(id);
    if (target) {
      target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  const themeMeta = THEME_META[theme];
  const isNight = theme === 'night';

  const headerStyle =
    isNight && !scrolled
      ? {
          backgroundColor: 'transparent',
          borderBottomColor: 'transparent',
          backdropFilter: 'none',
          WebkitBackdropFilter: 'none',
        }
      : undefined;

  return (
    <div className="themed-shell landing-page-root min-h-screen bg-[var(--bg-paper)] text-[var(--text-main)] overflow-x-clip">
      {/* 1. 顶部吸顶玻璃导航（夜间顶部完全融于杏花画布，滚动后平滑浮现轻磨砂） */}
      <div className="sticky top-0 z-30">
        <header
          style={headerStyle}
          className="ios-glass-bar h-14 px-3 sm:px-6 transition-[background-color,border-color] duration-200"
        >
          <div className="max-w-[1120px] h-full mx-auto flex items-center justify-between gap-2 sm:gap-4">
            <button
              type="button"
              onClick={() => {
                setActiveNav('');
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }}
              className="flex items-center gap-2.5 shrink-0 cursor-pointer group"
            >
              <div
                className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 shadow-2xs group-hover:scale-[1.03] transition-transform ${
                  isNight
                    ? 'bg-white/[0.07] border border-white/[0.14] text-[#DDD8D0]'
                    : 'bg-[#FEF3C7] border border-[#FDE68A] text-[#B45309]'
                }`}
              >
                <BookOpen className="w-4.5 h-4.5" />
              </div>
              <span className="text-[15px] sm:text-[16px] font-semibold tracking-tight text-[var(--text-main)] whitespace-nowrap">
                Paper Reader
              </span>
            </button>

            <nav aria-label="首页锚点导航" className="hidden md:flex items-center gap-1">
              {NAV_SECTIONS.map((nav) => {
                const isActive = activeNav === nav.id;
                return (
                  <button
                    key={nav.id}
                    type="button"
                    onClick={() => scrollToSection(nav.id)}
                    aria-current={isActive ? 'location' : undefined}
                    className={`ios-press px-3 py-1.5 rounded-lg text-[13px] font-medium cursor-pointer transition-colors whitespace-nowrap ${
                      isActive
                        ? 'text-[var(--text-main)] bg-[var(--bg-hover)]/85'
                        : 'text-[var(--text-sub)] hover:text-[var(--text-main)] hover:bg-[var(--bg-hover)]/60'
                    }`}
                  >
                    {nav.label}
                  </button>
                );
              })}
            </nav>

            <div className="flex items-center gap-1 sm:gap-2 shrink-0">
              <button
                type="button"
                onClick={handleThemeToggle}
                title={themeMeta.nextHint}
                aria-label={themeMeta.nextHint}
                className="ios-press h-8 w-8 rounded-full hover:bg-[var(--bg-hover)] text-[var(--text-sub)] hover:text-[var(--text-main)] inline-flex items-center justify-center cursor-pointer shrink-0 transition-colors"
              >
                {theme === 'paper' ? (
                  <Sun className="w-4 h-4 text-[var(--amber-accent)] shrink-0" />
                ) : theme === 'sepia' ? (
                  <SunMedium className="w-4 h-4 text-[var(--amber-deep)] shrink-0" />
                ) : (
                  <Moon className="w-4 h-4 text-[#F5D6B5] shrink-0" />
                )}
              </button>

              <button
                type="button"
                onClick={() => setGuideOpen(true)}
                aria-label="打开使用指南"
                className="ios-press h-8 w-8 sm:w-auto sm:px-2.5 rounded-full hover:bg-[var(--bg-hover)]/70 text-[13px] font-medium text-[var(--text-sub)] hover:text-[var(--text-main)] inline-flex items-center justify-center gap-1 cursor-pointer shrink-0 whitespace-nowrap transition-colors"
              >
                <BookOpenText className="w-3.5 h-3.5 sm:hidden text-[var(--amber-accent)] shrink-0" />
                <span className="hidden sm:inline">指南</span>
              </button>

              {isAuthed ? (
                <Link
                  to="/library"
                  className="ios-press landing-primary-cta h-8.5 px-3 sm:px-4 rounded-full bg-[#D97706] hover:bg-[#B45309] text-white text-[12.5px] font-medium inline-flex items-center gap-1 whitespace-nowrap shrink-0 shadow-2xs"
                >
                  <span>进入书架</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </Link>
              ) : (
                <>
                  <Link
                    to="/login"
                    className="ios-press h-8.5 px-2.5 rounded-full text-[13px] font-medium text-[var(--text-sub)] hover:text-[var(--text-main)] hover:bg-[var(--bg-hover)]/70 inline-flex items-center whitespace-nowrap shrink-0"
                  >
                    登录
                  </Link>
                  <Link
                    to="/login?mode=register"
                    className="ios-press landing-primary-cta h-8.5 px-3.5 sm:px-4 rounded-full bg-[#D97706] hover:bg-[#B45309] text-white text-[12.5px] font-medium inline-flex items-center whitespace-nowrap shrink-0 shadow-2xs"
                  >
                    开始
                  </Link>
                </>
              )}
            </div>
          </div>
        </header>
      </div>

      <main>
        {/* 2. 首屏 Hero（极简纯粹：标题 → 一句副标 → 按钮 → 主画框，零多余卡片堆叠） */}
        <section className="max-w-[1080px] mx-auto px-4 sm:px-6 lg:px-8 pt-12 sm:pt-16 pb-14 sm:pb-20">
          <div className="max-w-[660px] mx-auto text-center space-y-5 px-4 py-2">
            <h1 className="text-[30px] sm:text-[48px] lg:text-[54px] font-semibold tracking-[-0.032em] leading-[1.16] text-[var(--text-main)] text-balance">
              让每一篇论文，
              <br />
              都读得通透、留得住。
            </h1>

            <p className="text-[15px] sm:text-[16.5px] leading-[1.78] text-[var(--text-sub)] max-w-[440px] mx-auto text-balance">
              对照译文、追问图表、锚定批注。
              <br className="hidden sm:inline" />
              在一处安静的纸面上，从初读到沉淀。
            </p>

            <div className="pt-2 flex flex-wrap items-center justify-center gap-3">
              {isAuthed ? (
                <Link
                  to="/library"
                  className="ios-press landing-primary-cta h-10.5 px-6 rounded-full bg-[#D97706] hover:bg-[#B45309] text-white text-[14px] font-medium inline-flex items-center gap-1.5 shadow-sm"
                >
                  <span>进入我的论文</span>
                  <ArrowRight className="w-4 h-4" />
                </Link>
              ) : (
                <Link
                  to="/login?mode=register"
                  className="ios-press landing-primary-cta h-10.5 px-6 rounded-full bg-[#D97706] hover:bg-[#B45309] text-white text-[14px] font-medium inline-flex items-center gap-1.5 shadow-sm"
                >
                  <span>开始</span>
                  <ArrowRight className="w-4 h-4" />
                </Link>
              )}

              <button
                type="button"
                onClick={() => setGuideOpen(true)}
                className="ios-press h-10.5 px-5 rounded-full text-[var(--text-main)]/85 hover:text-[var(--text-main)] hover:bg-[var(--bg-hover)]/70 text-[14px] font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors"
              >
                <span>阅读指南</span>
                <ArrowRight className="w-3.5 h-3.5 opacity-65" />
              </button>
            </div>
          </div>

          {/* Hero 可交互三栏工作台微缩画框 */}
          <div className="mt-10 sm:mt-12">
            <HeroWorkbenchPreview />
            <p className="mt-3.5 text-center text-[12px] text-[var(--text-faint)]">
              可点按目录、视图或倍率；轻点 [E1] [E2] 定位原文证据。
            </p>
          </div>
        </section>

        {/* 3. 三步科研阅读流 */}
        <section
          id="workflow"
          className="scroll-mt-18 max-w-[1120px] mx-auto px-4 sm:px-6 lg:px-8 py-14 sm:py-18 border-t border-[var(--border-subtle)]"
        >
          <div className="max-w-[540px] mx-auto text-center space-y-2.5 mb-12 sm:mb-14 py-1 px-4">
            <div className="text-[12px] font-semibold tracking-[0.1em] text-[var(--amber-accent)]">
              精读流
            </div>
            <h2 className="text-[26px] sm:text-[32px] font-semibold tracking-[-0.025em] leading-[1.2] text-[var(--text-main)] text-balance">
              收拢、细读、沉淀
            </h2>
            <p className="text-[14.5px] leading-[1.7] text-[var(--text-sub)] text-balance">
              三步之间，把注意力留给论文本身。
            </p>
          </div>

          <div className="space-y-12 sm:space-y-16">
            {/* Step 01 */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-7 lg:gap-12 items-center">
              <div className="lg:col-span-5 space-y-3">
                <div className="inline-flex items-center gap-2 text-[12px] font-mono font-semibold text-[var(--amber-ink)]">
                  <span>01</span>
                  <span className="h-px w-6 bg-[var(--amber-accent)]/50" />
                </div>
                <h3 className="text-[22px] sm:text-[25px] font-semibold tracking-[-0.02em] leading-[1.28] text-[var(--text-main)] text-balance">
                  先安顿下来，再开始读
                </h3>
                <p className="text-[14px] leading-[1.82] text-[var(--text-sub)] max-w-[38ch]">
                  桌面只留当下在读的九篇，其余归入论文库。拖拽入库即秒传去重，合集与标签各司其职。
                </p>
              </div>
              <div className="lg:col-span-7">
                <StepLibraryPreview />
              </div>
            </div>

            {/* Step 02 */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-7 lg:gap-12 items-center">
              <div className="lg:col-span-5 lg:order-2 space-y-3">
                <div className="inline-flex items-center gap-2 text-[12px] font-mono font-semibold text-[var(--amber-ink)]">
                  <span>02</span>
                  <span className="h-px w-6 bg-[var(--amber-accent)]/50" />
                </div>
                <h3 className="text-[22px] sm:text-[25px] font-semibold tracking-[-0.02em] leading-[1.28] text-[var(--text-main)] text-balance">
                  对照着读，对着图问
                </h3>
                <p className="text-[14px] leading-[1.82] text-[var(--text-sub)] max-w-[38ch]">
                  原文、双语、纯译文随心切。划词即译，圈图与公式联合追问，每条结论都能跳回原文。
                </p>
              </div>
              <div className="lg:col-span-7 lg:order-1">
                <StepReadingPreview />
              </div>
            </div>

            {/* Step 03 */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-7 lg:gap-12 items-center">
              <div className="lg:col-span-5 space-y-3">
                <div className="inline-flex items-center gap-2 text-[12px] font-mono font-semibold text-[var(--amber-ink)]">
                  <span>03</span>
                  <span className="h-px w-6 bg-[var(--amber-accent)]/50" />
                </div>
                <h3 className="text-[22px] sm:text-[25px] font-semibold tracking-[-0.02em] leading-[1.28] text-[var(--text-main)] text-balance">
                  思绪落纸，知识归你
                </h3>
                <p className="text-[14px] leading-[1.82] text-[var(--text-sub)] max-w-[38ch]">
                  对话与笔记彼此解耦，双色图钉分置页边。干净 Markdown 一键带走，共享给小组无需重复解析。
                </p>
              </div>
              <div className="lg:col-span-7">
                <StepNotesPreview />
              </div>
            </div>
          </div>
        </section>

        {/* 4. 常见问题 FAQ */}
        <section
          id="faq"
          className="scroll-mt-18 max-w-[780px] mx-auto px-4 sm:px-6 lg:px-8 py-14 sm:py-18 border-t border-[var(--border-subtle)]"
        >
          <div className="text-center space-y-2.5 mb-9 sm:mb-10 py-1 px-4">
            <div className="text-[12px] font-semibold tracking-[0.1em] text-[var(--amber-accent)]">
              常见问题
            </div>
            <h2 className="text-[26px] sm:text-[32px] font-semibold tracking-[-0.025em] leading-[1.2] text-[var(--text-main)] text-balance">
              你可能想先了解
            </h2>
          </div>

          <LandingFaq />
        </section>

        {/* 5. 底部二次唤醒 Bottom CTA（去多余卡片边框，留出呼吸感） */}
        <section className="max-w-[1080px] mx-auto px-4 sm:px-6 lg:px-8 py-14 sm:py-20 border-t border-[var(--border-subtle)]">
          <div className="max-w-[540px] mx-auto text-center space-y-5 px-4 py-2">
            <h2 className="text-[26px] sm:text-[34px] font-semibold tracking-[-0.025em] leading-[1.22] text-[var(--text-main)] text-balance">
              安静地读完下一篇论文。
            </h2>
            <p className="text-[14.5px] leading-[1.72] text-[var(--text-sub)] text-balance">
              先翻翻使用指南，或接入你的密钥直接开始。
            </p>
            <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
              {isAuthed ? (
                <Link
                  to="/library"
                  className="ios-press landing-primary-cta h-10.5 px-6 rounded-full bg-[#D97706] hover:bg-[#B45309] text-white text-[14px] font-medium inline-flex items-center gap-1.5 shadow-sm"
                >
                  <span>进入我的论文</span>
                  <ArrowRight className="w-4 h-4" />
                </Link>
              ) : (
                <Link
                  to="/login?mode=register"
                  className="ios-press landing-primary-cta h-10.5 px-6 rounded-full bg-[#D97706] hover:bg-[#B45309] text-white text-[14px] font-medium inline-flex items-center gap-1.5 shadow-sm"
                >
                  <span>注册并开始</span>
                  <ArrowRight className="w-4 h-4" />
                </Link>
              )}
              <button
                type="button"
                onClick={() => setGuideOpen(true)}
                className="ios-press h-10.5 px-5 rounded-full text-[var(--text-main)]/85 hover:text-[var(--text-main)] hover:bg-[var(--bg-hover)]/70 text-[14px] font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors"
              >
                <span>阅读指南</span>
                <ArrowRight className="w-3.5 h-3.5 opacity-65" />
              </button>
            </div>
          </div>
        </section>
      </main>

      {/* 极简 Footer（采用玻璃磨砂底，保证夜间杏花背景下小字清晰干净） */}
      <footer className="border-t border-[var(--border-subtle)] bg-[var(--glass-bg)] backdrop-blur-md">
        <div className="max-w-[1120px] mx-auto px-4 sm:px-6 lg:px-8 py-7 flex flex-col gap-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-center gap-2.5 text-[13px] text-[var(--text-sub)]">
              <div
                className={`w-6.5 h-6.5 rounded-lg flex items-center justify-center shrink-0 ${
                  isNight
                    ? 'bg-white/[0.07] border border-white/[0.14] text-[#DDD8D0]'
                    : 'bg-[#FEF3C7] border border-[#FDE68A] text-[#B45309]'
                }`}
              >
                <BookOpen className="w-3.5 h-3.5" />
              </div>
              <span className="font-semibold text-[var(--text-main)]">Paper Reader</span>
              <span className="hidden sm:inline text-[var(--text-faint)]">·</span>
              <span className="text-[var(--text-sub)]">安静的科研精读工作台</span>
            </div>

            <div className="flex flex-wrap items-center gap-4 text-[13px] text-[var(--text-sub)]">
              <button
                type="button"
                onClick={() => setGuideOpen(true)}
                className="hover:text-[var(--text-main)] cursor-pointer transition-colors"
              >
                使用指南
              </button>
              <Link to="/login" className="hover:text-[var(--text-main)] transition-colors">
                登录
              </Link>
              <Link
                to="/login?mode=register"
                className="hover:text-[var(--text-main)] transition-colors"
              >
                注册
              </Link>
              <a
                href="https://github.com/IntelligentServiceLab/PaperReader"
                target="_blank"
                rel="noreferrer"
                className="hover:text-[var(--text-main)] transition-colors"
              >
                GitHub
              </a>
            </div>
          </div>

          {/* 取得正式 ICP 备案号后可在此行右侧展示 */}
          <div className="pt-3.5 border-t border-[var(--border-subtle)] flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-[12px] text-[var(--text-sub)]/80">
            <span>© {CURRENT_YEAR} Paper Reader</span>
            <span>为长期阅读而作</span>
          </div>
        </div>
      </footer>

      <UserGuideModal
        open={guideOpen}
        initialSection="quickstart"
        onClose={() => setGuideOpen(false)}
      />
    </div>
  );
}
