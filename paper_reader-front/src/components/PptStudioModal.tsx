import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import {
  CheckCircle2,
  Download,
  FileText,
  History,
  Loader2,
  Presentation,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  PPT_SCENE_OPTIONS,
  approvePptRuleApi,
  consolidatePptRulesApi,
  deletePptTemplateApi,
  deprecatePptRuleApi,
  downloadPptArtifact,
  generatePptApi,
  listPptRulesApi,
  listPptRunsApi,
  listPptTemplatesApi,
  listPptVersionsApi,
  recordPptOutcomeApi,
  rejectPptRuleApi,
  rollbackPptVersionApi,
  setPptRuleTierApi,
  submitPptFeedbackApi,
  uploadPptTemplateApi,
  type PptConsolidateResult,
  type PptFeedbackResult,
  type PptGenerateResult,
  type PptRule,
  type PptRulesResponse,
  type PptRunItem,
  type PptSceneTag,
  type PptTemplateItem,
  type PptVersionItem,
} from '../api/ppt';

type TabKey = 'generate' | 'candidates' | 'rules';

interface PptStudioModalProps {
  open: boolean;
  paperId: string | null;
  paperTitle?: string;
  onClose: () => void;
}

const CATEGORY_LABEL: Record<string, string> = {
  layout: '版式',
  content: '内容',
  style: '风格',
  visual: '图表',
};

const SCENE_LABEL: Record<string, string> = {
  general: '通用',
  group_meeting: '学术组会',
  thesis_defense: '论文答辩',
  conference_talk: '学术会议',
  course_presentation: '课程汇报',
};

function errMsg(err: unknown, fallback: string): string {
  return err instanceof Error ? err.message : fallback;
}

function SceneBadges({ tags }: { tags: string[] }) {
  return (
    <>
      {tags.map((t) => (
        <span
          key={t}
          className="px-1.5 py-0.5 rounded-md bg-[#F1EFEA] text-[10.5px] text-[#57534E]"
        >
          {SCENE_LABEL[t] ?? t}
        </span>
      ))}
    </>
  );
}

function RuleCard({
  rule,
  allRules,
  actions,
}: {
  rule: PptRule;
  allRules: PptRule[];
  actions: React.ReactNode;
}) {
  const superseded = rule.supersedes_rule_id
    ? allRules.find((r) => r.rule_id === rule.supersedes_rule_id)
    : undefined;
  return (
    <div className="p-3 rounded-xl border border-[#E6E4DD] bg-[#FAF9F6] space-y-2">
      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
        <span className="px-1.5 py-0.5 rounded-md bg-[#FEF3C7] text-[#B45309] font-medium">
          {CATEGORY_LABEL[rule.category] ?? rule.category}
        </span>
        <span
          className={`px-1.5 py-0.5 rounded-md font-medium ${
            rule.tier === 'pinned' ? 'bg-[#DBEAFE] text-[#1D4ED8]' : 'bg-[#F1EFEA] text-[#57534E]'
          }`}
        >
          {rule.tier === 'pinned' ? 'Pinned 硬偏好' : 'Contextual'}
        </span>
        <SceneBadges tags={rule.scene_tags} />
        <span className="ml-auto text-[#8C959F] font-mono">
          注入 {rule.injected_count} · 静态通过 {rule.static_clean_count} · 👍{rule.user_helpful_count} 👎
          {rule.user_harmful_count}
        </span>
      </div>
      {superseded && (
        <div className="text-[12px] rounded-lg bg-[#FEF2F2] border border-[#FECACA] px-2.5 py-1.5 text-[#991B1B] line-through">
          旧：{superseded.instruction}
        </div>
      )}
      <div
        className={`text-[13px] text-[#1C1917] leading-relaxed ${
          superseded ? 'rounded-lg bg-[#F0FDF4] border border-[#BBF7D0] px-2.5 py-1.5' : ''
        }`}
      >
        {superseded ? '新：' : ''}
        {rule.instruction}
      </div>
      {rule.condition && <div className="text-[11.5px] text-[#8C959F]">适用：{rule.condition}</div>}
      <div className="flex flex-wrap gap-1.5 pt-0.5">{actions}</div>
    </div>
  );
}

const btnBase =
  'ios-press h-7 px-2.5 rounded-lg border text-[12px] font-medium inline-flex items-center gap-1 cursor-pointer transition-colors disabled:opacity-50';
const btnNeutral = `${btnBase} border-[#E6E4DD] bg-white hover:bg-[#F1EFEA] text-[#1F2328]`;
const btnPrimary = `${btnBase} border-[#D97706] bg-[#D97706] hover:bg-[#B45309] text-white`;
const btnDanger = `${btnBase} border-[#FECACA] bg-white hover:bg-[#FEF2F2] text-[#B91C1C]`;

export function PptStudioModal({ open, paperId, paperTitle, onClose }: PptStudioModalProps) {
  const [tab, setTab] = useState<TabKey>('generate');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // 生成与下载
  const [title, setTitle] = useState('');
  const [scenes, setScenes] = useState<PptSceneTag[]>(['group_meeting']);
  const [slideHint, setSlideHint] = useState(7);
  const [generating, setGenerating] = useState(false);
  const [lastResult, setLastResult] = useState<PptGenerateResult | null>(null);
  const [runs, setRuns] = useState<PptRunItem[]>([]);
  const [feedbackRunId, setFeedbackRunId] = useState<string | null>(null);
  const [feedbackText, setFeedbackText] = useState('');
  const [feedbackBusy, setFeedbackBusy] = useState(false);
  const [feedbackResult, setFeedbackResult] = useState<PptFeedbackResult | null>(null);
  const [templates, setTemplates] = useState<PptTemplateItem[]>([]);
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>('');
  const [templateUploading, setTemplateUploading] = useState(false);
  const templateFileRef = useRef<HTMLInputElement | null>(null);

  // 规则与版本
  const [rulesData, setRulesData] = useState<PptRulesResponse | null>(null);
  const [versions, setVersions] = useState<PptVersionItem[]>([]);
  const [rulesLoading, setRulesLoading] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [consolidatePreview, setConsolidatePreview] = useState<PptConsolidateResult | null>(null);

  const loadRuns = useCallback(async () => {
    if (!paperId) return;
    try {
      const list = await listPptRunsApi(paperId);
      setRuns(list);
      setFeedbackRunId((prev) => prev ?? list[0]?.run_id ?? null);
    } catch (err) {
      setError(errMsg(err, '加载历史记录失败'));
    }
  }, [paperId]);

  const loadRules = useCallback(async () => {
    setRulesLoading(true);
    try {
      const [rulesRes, versionsRes] = await Promise.all([listPptRulesApi(), listPptVersionsApi()]);
      setRulesData(rulesRes);
      setVersions(versionsRes);
    } catch (err) {
      setError(errMsg(err, '加载规则库失败'));
    } finally {
      setRulesLoading(false);
    }
  }, []);

  const loadTemplates = useCallback(async () => {
    try {
      const list = await listPptTemplatesApi();
      setTemplates(list);
    } catch {
      // 模板列表加载失败时不阻塞主界面
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setNotice(null);
    void loadRuns();
    void loadRules();
    void loadTemplates();
  }, [open, loadRuns, loadRules, loadTemplates]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const candidates = useMemo(
    () => (rulesData?.rules ?? []).filter((r) => r.status === 'candidate'),
    [rulesData]
  );
  const activeRules = useMemo(
    () => (rulesData?.rules ?? []).filter((r) => r.status === 'active'),
    [rulesData]
  );

  if (!open) return null;

  const runAction = async (key: string, fn: () => Promise<unknown>, okMsg: string) => {
    setBusyKey(key);
    setError(null);
    try {
      await fn();
      setNotice(okMsg);
      await loadRules();
    } catch (err) {
      setError(errMsg(err, '操作失败'));
    } finally {
      setBusyKey(null);
    }
  };

  const handleGenerate = async () => {
    if (!paperId || generating) return;
    setGenerating(true);
    setError(null);
    setNotice(null);
    setFeedbackResult(null);
    try {
      const res = await generatePptApi(paperId, {
        title: title.trim() || undefined,
        audience: scenes.length ? SCENE_LABEL[scenes[0]] : '学术组会',
        scenes: scenes.length ? scenes : undefined,
        template_id: selectedTemplateId || undefined,
        slide_count_hint: slideHint,
      });
      setLastResult(res);
      setFeedbackRunId(res.run_id);
      setNotice(`已生成 ${res.slide_count} 页 PPT（自动返工 ${res.refine_count} 轮）`);
      await Promise.all([loadRuns(), loadRules()]);
    } catch (err) {
      setError(errMsg(err, 'PPT 生成失败'));
    } finally {
      setGenerating(false);
    }
  };

  const handleDownload = async (runId: string, kind: 'pptx' | 'script', name: string) => {
    setError(null);
    try {
      const safe = (name || runId).replace(/[\\/:*?"<>|]+/g, '_').slice(0, 60);
      await downloadPptArtifact(runId, kind, kind === 'pptx' ? `${safe}.pptx` : `${safe}_讲稿.md`);
    } catch (err) {
      setError(errMsg(err, '下载失败'));
    }
  };

  const handleFeedback = async (isNegative: boolean) => {
    if (!feedbackRunId || !feedbackText.trim() || feedbackBusy) return;
    setFeedbackBusy(true);
    setError(null);
    try {
      const res = await submitPptFeedbackApi(feedbackRunId, feedbackText.trim(), isNegative);
      setFeedbackResult(res);
      setFeedbackText('');
      setNotice('反馈已提交，候选规则已生成，请到「候选规则审核」标签页确认');
      await loadRules();
    } catch (err) {
      setError(errMsg(err, '提交反馈失败'));
    } finally {
      setFeedbackBusy(false);
    }
  };

  const toggleScene = (s: PptSceneTag) =>
    setScenes((prev) => (prev.includes(s) ? prev.filter((x) => x !== s) : [...prev, s]));

  const handleTemplateUpload = async (ev: ChangeEvent<HTMLInputElement>) => {
    const file = ev.target.files?.[0];
    ev.target.value = '';
    if (!file) return;
    setTemplateUploading(true);
    setError(null);
    setNotice(null);
    try {
      const created = await uploadPptTemplateApi(file);
      setTemplates((prev) => [created, ...prev]);
      setSelectedTemplateId(created.template_id);
      setNotice(`已上传模板「${created.name}」（${created.preview_summary}）`);
    } catch (err) {
      setError(errMsg(err, '上传 .pptx 模板失败'));
    } finally {
      setTemplateUploading(false);
    }
  };

  const handleDeleteTemplate = async (templateId: string, name: string) => {
    setError(null);
    try {
      await deletePptTemplateApi(templateId);
      setTemplates((prev) => prev.filter((t) => t.template_id !== templateId));
      if (selectedTemplateId === templateId) {
        setSelectedTemplateId('');
      }
      setNotice(`已删除模板「${name}」`);
    } catch (err) {
      setError(errMsg(err, '删除模板失败'));
    }
  };

  const tabs: { key: TabKey; label: string; badge?: number }[] = [
    { key: 'generate', label: '生成与下载' },
    { key: 'candidates', label: '候选规则审核', badge: candidates.length },
    { key: 'rules', label: '生效规则与版本' },
  ];

  const report = lastResult?.check_report;

  return (
    <div
      className="fixed inset-0 z-50 ios-modal-backdrop flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="ios-modal-enter w-full max-w-[760px] max-h-[88vh] flex flex-col bg-white border border-black/10 rounded-[22px] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-[#ECEAE4] flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-[10px] bg-[#FEF3C7] border border-[#FDE68A] flex items-center justify-center text-[#B45309] shrink-0">
              <Presentation className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-[15px] font-semibold text-[#1C1917] tracking-[-0.01em]">
                论文 PPT 工作室
              </h2>
              {paperTitle && (
                <p className="text-[11.5px] text-[#8C959F] truncate max-w-[420px]">{paperTitle}</p>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            title="关闭"
            className="ios-press p-1.5 rounded-lg text-[#57534E] hover:bg-[#F5F3EE] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-5 pt-3 flex gap-1 border-b border-[#ECEAE4] shrink-0">
          {tabs.map((t) => (
            <button
              key={t.key}
              type="button"
              onClick={() => setTab(t.key)}
              className={`px-3 py-2 text-[12.5px] font-medium border-b-2 -mb-px cursor-pointer transition-colors ${
                tab === t.key
                  ? 'border-[#D97706] text-[#B45309]'
                  : 'border-transparent text-[#57534E] hover:text-[#1C1917]'
              }`}
            >
              {t.label}
              {t.badge ? (
                <span className="ml-1.5 px-1.5 py-0.5 rounded-full bg-[#D97706] text-white text-[10px]">
                  {t.badge}
                </span>
              ) : null}
            </button>
          ))}
        </div>

        <div className="p-5 overflow-y-auto space-y-3.5">
          {error && (
            <div className="px-3 py-2 rounded-lg bg-[#FEF2F2] border border-[#FECACA] text-[#B91C1C] text-[12.5px]">
              {error}
            </div>
          )}
          {notice && (
            <div className="px-3 py-2 rounded-lg bg-[#F0FDF4] border border-[#BBF7D0] text-[#166534] text-[12.5px] flex items-center gap-1.5">
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
              {notice}
            </div>
          )}

          {tab === 'generate' && (
            <>
              {!paperId ? (
                <div className="py-10 text-center text-[12.5px] text-[#8C959F]">请先打开一篇论文</div>
              ) : (
                <>
                  <div className="p-3.5 rounded-xl border border-[#E6E4DD] bg-[#FAF9F6] space-y-3">
                    <input
                      value={title}
                      onChange={(e) => setTitle(e.target.value)}
                      placeholder="PPT 标题（留空则使用论文标题）"
                      className="w-full h-9 px-3 rounded-lg border border-[#E6E4DD] bg-white text-[13px] outline-none focus:border-[#D97706]"
                    />
                    <div>
                      <div className="text-[11.5px] text-[#57606A] mb-1.5">汇报场景（可多选，不选则为通用）</div>
                      <div className="flex flex-wrap gap-1.5">
                        {PPT_SCENE_OPTIONS.map((o) => (
                          <button
                            key={o.value}
                            type="button"
                            onClick={() => toggleScene(o.value)}
                            className={`ios-press px-2.5 h-7 rounded-lg border text-[12px] cursor-pointer ${
                              scenes.includes(o.value)
                                ? 'border-[#D97706] bg-[#FEF3C7] text-[#B45309] font-medium'
                                : 'border-[#E6E4DD] bg-white text-[#57534E]'
                            }`}
                          >
                            {o.label}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div>
                      <div className="flex items-center justify-between mb-1.5">
                        <span className="text-[11.5px] text-[#57606A]">PPT 模板（支持上传自己的 .pptx 母版）</span>
                        <div>
                          <input
                            ref={templateFileRef}
                            type="file"
                            accept=".pptx"
                            className="hidden"
                            onChange={handleTemplateUpload}
                          />
                          <button
                            type="button"
                            disabled={templateUploading}
                            onClick={() => templateFileRef.current?.click()}
                            className={btnNeutral}
                          >
                            {templateUploading ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Upload className="w-3.5 h-3.5" />
                            )}
                            上传 .pptx 模板
                          </button>
                        </div>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        <button
                          type="button"
                          onClick={() => setSelectedTemplateId('')}
                          className={`ios-press px-2.5 h-7 rounded-lg border text-[12px] cursor-pointer ${
                            !selectedTemplateId
                              ? 'border-[#D97706] bg-[#FEF3C7] text-[#B45309] font-medium'
                              : 'border-[#E6E4DD] bg-white text-[#57534E]'
                          }`}
                        >
                          默认内置学术模板
                        </button>
                        {templates.map((tpl) => {
                          const active = selectedTemplateId === tpl.template_id;
                          return (
                            <div
                              key={tpl.template_id}
                              className={`inline-flex items-center rounded-lg border text-[12px] overflow-hidden ${
                                active
                                  ? 'border-[#D97706] bg-[#FEF3C7] text-[#B45309] font-medium'
                                  : 'border-[#E6E4DD] bg-white text-[#57534E]'
                              }`}
                            >
                              <button
                                type="button"
                                onClick={() => setSelectedTemplateId(tpl.template_id)}
                                title={tpl.preview_summary}
                                className="px-2.5 h-7 cursor-pointer"
                              >
                                {tpl.name}
                              </button>
                              <button
                                type="button"
                                title="删除该模板"
                                onClick={() => void handleDeleteTemplate(tpl.template_id, tpl.name)}
                                className="px-1.5 h-7 hover:bg-black/5 text-[#8C959F] hover:text-[#B91C1C] cursor-pointer"
                              >
                                <Trash2 className="w-3 h-3" />
                              </button>
                            </div>
                          );
                        })}
                      </div>
                      {selectedTemplateId && (
                        <div className="mt-1 text-[11px] text-[#8C959F]">
                          {templates.find((t) => t.template_id === selectedTemplateId)?.preview_summary}
                        </div>
                      )}
                    </div>
                    <div className="flex items-center gap-3">
                      <label className="text-[12px] text-[#57606A] flex items-center gap-2">
                        目标页数
                        <input
                          type="number"
                          min={3}
                          max={20}
                          value={slideHint}
                          onChange={(e) =>
                            setSlideHint(Math.max(3, Math.min(20, Number(e.target.value) || 7)))
                          }
                          className="w-16 h-8 px-2 rounded-lg border border-[#E6E4DD] bg-white text-[13px] outline-none focus:border-[#D97706]"
                        />
                      </label>
                      <button
                        type="button"
                        onClick={() => void handleGenerate()}
                        disabled={generating}
                        className={`${btnPrimary} ml-auto h-9 px-4 text-[13px]`}
                      >
                        {generating ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Sparkles className="w-3.5 h-3.5" />
                        )}
                        {generating ? '生成中（规划→出片→质检→返工）…' : '生成 PPT'}
                      </button>
                    </div>
                  </div>

                  {lastResult && report && (
                    <div className="p-3.5 rounded-xl border border-[#E6E4DD] space-y-2">
                      <div className="flex items-center gap-2 text-[13px] font-medium">
                        <span
                          className={`px-2 py-0.5 rounded-md text-[11.5px] ${
                            report.passed ? 'bg-[#DCFCE7] text-[#166534]' : 'bg-[#FEE2E2] text-[#991B1B]'
                          }`}
                        >
                          {report.passed ? '质检通过' : '仍有阻塞项'}
                        </span>
                        <span className="text-[#57534E] text-[12px]">
                          规则 v{lastResult.rule_version} · 注入 {lastResult.injected_rule_ids.length} 条
                        </span>
                      </div>
                      {lastResult.consolidation_recommended && (
                        <div className="text-[12px] text-[#B45309] bg-[#FFFBEB] border border-[#FDE68A] rounded-lg px-2.5 py-1.5">
                          {lastResult.consolidation_required
                            ? '规则总量已超出 Token 预算，部分规则被截断，请尽快到「生效规则与版本」执行睡眠整理。'
                            : '规则库规模偏大，建议到「生效规则与版本」预览睡眠整理。'}
                        </div>
                      )}
                      {[...(report.blocking_issues ?? []), ...(report.advisory_issues ?? [])].map(
                        (it, idx) => (
                          <div
                            key={`${it.code}-${idx}`}
                            className="text-[12px] text-[#57534E] leading-relaxed"
                          >
                            <span
                              className={
                                it.severity === 'error' ? 'text-[#B91C1C] font-medium' : 'text-[#B45309]'
                              }
                            >
                              {it.severity === 'error' ? '阻塞' : '建议'}
                            </span>{' '}
                            {it.message}
                            <span className="text-[#8C959F]"> → {it.suggested_fix}</span>
                          </div>
                        )
                      )}
                    </div>
                  )}

                  <div className="space-y-2">
                    <div className="flex items-center gap-1.5 text-[12.5px] font-medium text-[#1C1917]">
                      <History className="w-3.5 h-3.5" />
                      历史生成记录
                      <button
                        type="button"
                        onClick={() => void loadRuns()}
                        className="ml-auto p-1 rounded-md hover:bg-[#F5F3EE] cursor-pointer"
                        title="刷新"
                      >
                        <RefreshCw className="w-3 h-3" />
                      </button>
                    </div>
                    {runs.length === 0 && (
                      <div className="text-[12px] text-[#8C959F] py-3 text-center">暂无记录</div>
                    )}
                    {runs.map((run) => (
                      <div
                        key={run.run_id}
                        className={`p-2.5 rounded-xl border bg-[#FAF9F6] flex items-center gap-2 ${
                          feedbackRunId === run.run_id ? 'border-[#D97706]' : 'border-[#E6E4DD]'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => setFeedbackRunId(run.run_id)}
                          className="flex-1 min-w-0 text-left cursor-pointer"
                          title="选中后可在下方提交反馈"
                        >
                          <div className="text-[13px] text-[#1C1917] truncate">
                            {run.title || run.run_id}
                          </div>
                          <div className="text-[11px] text-[#8C959F]">
                            {run.status === 'failed' ? '失败' : run.check_report?.passed ? '通过' : '有缺陷'} · 规则 v
                            {run.rule_version} · 注入 {run.injections.length} 条 ·{' '}
                            {run.scenes.map((s) => SCENE_LABEL[s] ?? s).join('/')}
                          </div>
                        </button>
                        {run.pptx_download_url && (
                          <button
                            type="button"
                            className={btnNeutral}
                            onClick={() => void handleDownload(run.run_id, 'pptx', run.title)}
                          >
                            <Download className="w-3 h-3" />
                            PPTX
                          </button>
                        )}
                        {run.script_download_url && (
                          <button
                            type="button"
                            className={btnNeutral}
                            onClick={() => void handleDownload(run.run_id, 'script', run.title)}
                          >
                            <FileText className="w-3 h-3" />
                            讲稿
                          </button>
                        )}
                      </div>
                    ))}
                  </div>

                  {feedbackRunId && (
                    <div className="p-3.5 rounded-xl border border-[#E6E4DD] bg-[#FAF9F6] space-y-2">
                      <div className="text-[12.5px] font-medium text-[#1C1917]">
                        对选中记录提交反馈（提炼为候选规则，需您审核后才生效）
                      </div>
                      <textarea
                        value={feedbackText}
                        onChange={(e) => setFeedbackText(e.target.value)}
                        rows={2}
                        placeholder="例如：每页要点不要超过 3 条；组会配色改用极简灰绿主题"
                        className="w-full px-3 py-2 rounded-lg border border-[#E6E4DD] bg-white text-[13px] outline-none focus:border-[#D97706] resize-none"
                      />
                      <div className="flex gap-2">
                        <button
                          type="button"
                          disabled={feedbackBusy || !feedbackText.trim()}
                          onClick={() => void handleFeedback(true)}
                          className={btnPrimary}
                        >
                          {feedbackBusy && <Loader2 className="w-3 h-3 animate-spin" />}
                          提交改进意见
                        </button>
                        <button
                          type="button"
                          disabled={feedbackBusy || !feedbackText.trim()}
                          onClick={() => void handleFeedback(false)}
                          className={btnNeutral}
                        >
                          提交正向反馈
                        </button>
                      </div>
                      {feedbackResult && feedbackResult.attribution_assist.suspected_rules.length > 0 && (
                        <div className="rounded-lg bg-white border border-[#E6E4DD] p-2.5 space-y-1.5">
                          <div className="text-[12px] font-medium text-[#1C1917]">
                            疑似引发该反馈的已注入规则（仅建议，需您确认后才会记为有害）
                          </div>
                          {feedbackResult.attribution_assist.suspected_rules.map((s) => (
                            <div key={s.rule_id} className="flex items-start gap-2 text-[12px]">
                              <div className="flex-1 text-[#57534E]">
                                {s.instruction}
                                <span className="text-[#8C959F]"> （{s.reason}）</span>
                              </div>
                              <button
                                type="button"
                                disabled={busyKey === `harm-${s.rule_id}`}
                                onClick={() =>
                                  void runAction(
                                    `harm-${s.rule_id}`,
                                    () => recordPptOutcomeApi(feedbackRunId, false, [s.rule_id]),
                                    '已记录该规则的负向归因'
                                  )
                                }
                                className={btnDanger}
                              >
                                确认有害
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </>
              )}
            </>
          )}

          {tab === 'candidates' && (
            <>
              {rulesLoading && candidates.length === 0 && (
                <div className="py-10 text-center text-[12.5px] text-[#8C959F]">加载中…</div>
              )}
              {!rulesLoading && candidates.length === 0 && (
                <div className="py-10 text-center text-[12.5px] text-[#8C959F]">
                  暂无待审核的候选规则。生成 PPT 或提交反馈后，系统会在这里给出建议。
                </div>
              )}
              {candidates.map((rule) => (
                <RuleCard
                  key={rule.rule_id}
                  rule={rule}
                  allRules={rulesData?.rules ?? []}
                  actions={
                    <>
                      <button
                        type="button"
                        disabled={busyKey === `ap-${rule.rule_id}`}
                        className={btnPrimary}
                        onClick={() =>
                          void runAction(
                            `ap-${rule.rule_id}`,
                            () => approvePptRuleApi(rule.rule_id),
                            rule.supersedes_rule_id ? '已采纳并替换旧规则' : '已采纳，下次生成生效'
                          )
                        }
                      >
                        采纳
                      </button>
                      <button
                        type="button"
                        disabled={busyKey === `ap-p-${rule.rule_id}`}
                        className={btnNeutral}
                        onClick={() =>
                          void runAction(
                            `ap-p-${rule.rule_id}`,
                            () => approvePptRuleApi(rule.rule_id, 'pinned'),
                            '已作为 Pinned 硬偏好采纳'
                          )
                        }
                      >
                        采纳为 Pinned
                      </button>
                      <button
                        type="button"
                        disabled={busyKey === `rj-${rule.rule_id}`}
                        className={btnDanger}
                        onClick={() =>
                          void runAction(
                            `rj-${rule.rule_id}`,
                            () => rejectPptRuleApi(rule.rule_id),
                            '已拒绝该候选规则'
                          )
                        }
                      >
                        拒绝
                      </button>
                    </>
                  }
                />
              ))}
            </>
          )}

          {tab === 'rules' && (
            <>
              {rulesData && (
                <div className="grid grid-cols-4 gap-2.5">
                  {[
                    ['生效规则', rulesData.diagnosis.distribution.total_active],
                    ['Pinned', rulesData.diagnosis.distribution.total_pinned],
                    ['估算 Token', rulesData.diagnosis.distribution.total_tokens_estimate],
                    ['当前版本', `v${rulesData.latest_version.version}`],
                  ].map(([k, v]) => (
                    <div key={String(k)} className="p-2.5 rounded-xl bg-[#FAF9F6] border border-[#E6E4DD]">
                      <div className="text-[11px] text-[#57606A]">{k}</div>
                      <div className="text-[18px] font-semibold font-mono text-[#1F2328]">{v}</div>
                    </div>
                  ))}
                </div>
              )}

              {rulesData?.diagnosis.graduate_to_code_candidates.map((g) => (
                <div
                  key={g.rule_id}
                  className="text-[12px] rounded-lg bg-[#EFF6FF] border border-[#BFDBFE] px-2.5 py-1.5 text-[#1E40AF]"
                >
                  建议下沉为硬代码：{g.instruction}（{g.reason}）
                </div>
              ))}

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={busyKey === 'cons-preview'}
                  className={btnNeutral}
                  onClick={async () => {
                    setBusyKey('cons-preview');
                    setError(null);
                    try {
                      setConsolidatePreview(await consolidatePptRulesApi(false));
                    } catch (err) {
                      setError(errMsg(err, '预览失败'));
                    } finally {
                      setBusyKey(null);
                    }
                  }}
                >
                  {busyKey === 'cons-preview' && <Loader2 className="w-3 h-3 animate-spin" />}
                  睡眠整理预览
                </button>
                {consolidatePreview?.needed && (
                  <button
                    type="button"
                    disabled={busyKey === 'cons-apply' || consolidatePreview.validation_errors.length > 0}
                    className={btnPrimary}
                    title={
                      consolidatePreview.validation_errors.length > 0
                        ? '存在校验错误，无法落库'
                        : '确认后原子落库并生成新版本快照'
                    }
                    onClick={() =>
                      void runAction(
                        'cons-apply',
                        async () => {
                          await consolidatePptRulesApi(true);
                          setConsolidatePreview(null);
                        },
                        '睡眠整理已落库，可随时回滚到旧版本'
                      )
                    }
                  >
                    确认应用整理
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void loadRules()}
                  className="ml-auto p-1.5 rounded-md hover:bg-[#F5F3EE] cursor-pointer"
                  title="刷新"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${rulesLoading ? 'animate-spin' : ''}`} />
                </button>
              </div>

              {consolidatePreview && (
                <div className="p-3 rounded-xl border border-[#E6E4DD] text-[12px] space-y-1 text-[#57534E]">
                  {!consolidatePreview.needed && (
                    <div>{consolidatePreview.reason ?? '当前规则集无需整理。'}</div>
                  )}
                  {consolidatePreview.change_summary && <div>摘要：{consolidatePreview.change_summary}</div>}
                  {consolidatePreview.retire_rule_ids.length > 0 && (
                    <div>将淘汰 {consolidatePreview.retire_rule_ids.length} 条低效规则</div>
                  )}
                  {consolidatePreview.demote_rule_ids.length > 0 && (
                    <div>将降级 {consolidatePreview.demote_rule_ids.length} 条 Pinned 规则</div>
                  )}
                  {consolidatePreview.merge_groups.map((g, i) => (
                    <div key={i}>
                      合并 {g.source_rule_ids.length} 条 → <span className="text-[#1C1917]">{g.instruction}</span>
                    </div>
                  ))}
                  {consolidatePreview.validation_errors.map((e, i) => (
                    <div key={i} className="text-[#B91C1C]">
                      校验：{e}
                    </div>
                  ))}
                </div>
              )}

              {activeRules.length === 0 && !rulesLoading && (
                <div className="py-6 text-center text-[12.5px] text-[#8C959F]">暂无生效规则</div>
              )}
              {activeRules.map((rule) => (
                <RuleCard
                  key={rule.rule_id}
                  rule={rule}
                  allRules={rulesData?.rules ?? []}
                  actions={
                    <>
                      <button
                        type="button"
                        disabled={busyKey === `tier-${rule.rule_id}`}
                        className={btnNeutral}
                        onClick={() =>
                          void runAction(
                            `tier-${rule.rule_id}`,
                            () =>
                              setPptRuleTierApi(
                                rule.rule_id,
                                rule.tier === 'pinned' ? 'contextual' : 'pinned'
                              ),
                            rule.tier === 'pinned' ? '已降级为 Contextual' : '已升级为 Pinned'
                          )
                        }
                      >
                        {rule.tier === 'pinned' ? '降级' : '升为 Pinned'}
                      </button>
                      <button
                        type="button"
                        disabled={busyKey === `dp-${rule.rule_id}`}
                        className={btnDanger}
                        onClick={() =>
                          void runAction(
                            `dp-${rule.rule_id}`,
                            () => deprecatePptRuleApi(rule.rule_id),
                            '已停用该规则'
                          )
                        }
                      >
                        停用
                      </button>
                    </>
                  }
                />
              ))}

              <div className="space-y-2 pt-2">
                <div className="text-[12.5px] font-medium text-[#1C1917] flex items-center gap-1.5">
                  <History className="w-3.5 h-3.5" />
                  版本历史（回滚时保留持续活跃规则的实时计数）
                </div>
                {versions.map((v) => (
                  <div
                    key={v.version}
                    className="p-2.5 rounded-xl border border-[#E6E4DD] bg-[#FAF9F6] flex items-center gap-2"
                  >
                    <div className="flex-1 min-w-0">
                      <div className="text-[13px] text-[#1C1917] truncate">
                        v{v.version} · {v.change_summary || '规则变更'}
                      </div>
                      <div className="text-[11px] text-[#8C959F]">
                        {v.active_rule_ids.length} 条生效 · {v.created_at ?? ''}
                      </div>
                    </div>
                    {v.version !== rulesData?.latest_version.version && (
                      <button
                        type="button"
                        disabled={busyKey === `rb-${v.version}`}
                        className={btnNeutral}
                        onClick={() => {
                          if (window.confirm(`确认回滚到规则版本 v${v.version}？`)) {
                            void runAction(
                              `rb-${v.version}`,
                              () => rollbackPptVersionApi(v.version),
                              `已回滚到 v${v.version}`
                            );
                          }
                        }}
                      >
                        <RotateCcw className="w-3 h-3" />
                        回滚
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
