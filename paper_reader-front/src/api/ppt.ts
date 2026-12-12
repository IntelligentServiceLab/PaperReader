import { apiBlob, apiJson, extractErrorMessage, fetchWithAuth, unwrapApiResult } from './client';

export type PptRuleStatus = 'candidate' | 'active' | 'rejected' | 'deprecated';
export type PptRuleTier = 'pinned' | 'contextual';
export type PptRuleCategory = 'layout' | 'content' | 'style' | 'visual';
export type PptSceneTag =
  | 'general'
  | 'group_meeting'
  | 'thesis_defense'
  | 'conference_talk'
  | 'course_presentation';

export const PPT_SCENE_OPTIONS: { value: PptSceneTag; label: string }[] = [
  { value: 'group_meeting', label: '学术组会' },
  { value: 'thesis_defense', label: '论文答辩' },
  { value: 'conference_talk', label: '学术会议' },
  { value: 'course_presentation', label: '课程汇报' },
];

export interface PptRule {
  rule_id: string;
  category: PptRuleCategory;
  tier: PptRuleTier;
  scene_tags: string[];
  condition: string;
  instruction: string;
  status: PptRuleStatus;
  source: string;
  evidence_count: number;
  injected_count: number;
  static_clean_count: number;
  user_helpful_count: number;
  user_harmful_count: number;
  merged_from: string[];
  supersedes_rule_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface PptIssue {
  slide_index: number;
  layout: string;
  code: string;
  dimension: string;
  severity: 'error' | 'warning';
  message: string;
  suggested_fix: string;
}

export interface PptCheckReport {
  passed: boolean;
  summary?: string;
  blocking_issues?: PptIssue[];
  advisory_issues?: PptIssue[];
  clean_dimensions?: string[];
}

export interface PptInjection {
  rule_id: string;
  tier: PptRuleTier;
  category: PptRuleCategory;
  injection_order: number;
}

export interface PptGenerateResult {
  run_id: string;
  paper_id: string;
  title: string;
  scenes: string[];
  rule_version: number;
  injected_rule_ids: string[];
  consolidation_recommended: boolean;
  consolidation_required: boolean;
  slide_count: number;
  refine_count: number;
  check_report: PptCheckReport;
  rule_proposals: {
    created: PptRule[];
    superseded_candidates: PptRule[];
    reinforced: PptRule[];
    delete_suggestions: { rule_id: string; reason: string }[];
  };
}

export interface PptRunItem {
  run_id: string;
  paper_id: string;
  status: 'running' | 'completed' | 'failed';
  title: string;
  scenes: string[];
  rule_version: number;
  check_report: PptCheckReport;
  injections: PptInjection[];
  pptx_download_url: string | null;
  script_download_url: string | null;
  created_at: string;
  error?: string | null;
}

export interface PptSuspectedRule {
  rule_id: string;
  category: string;
  instruction: string;
  reason: string;
}

export interface PptFeedbackResult {
  run_id: string;
  proposals: PptGenerateResult['rule_proposals'];
  attribution_assist: { suspected_rules: PptSuspectedRule[] };
}

export interface PptDiagnosis {
  distribution: {
    total_active: number;
    total_pinned: number;
    total_contextual: number;
    total_tokens_estimate: number;
  };
  consolidation_recommended: boolean;
  low_performers: { rule_id: string; instruction: string }[];
  pinned_review_suggestions: { rule_id: string; instruction: string; reason: string }[];
  graduate_to_code_candidates: { rule_id: string; instruction: string; reason: string }[];
}

export interface PptVersionItem {
  version: number;
  change_summary: string;
  created_at: string | null;
  active_rule_ids: string[];
}

export interface PptRulesResponse {
  rules: PptRule[];
  latest_version: PptVersionItem;
  diagnosis: PptDiagnosis;
}

export interface PptConsolidateResult {
  needed: boolean;
  applied: boolean;
  preview_only: boolean;
  retire_rule_ids: string[];
  demote_rule_ids: string[];
  merge_groups: { source_rule_ids: string[]; instruction: string; tier: string }[];
  validation_errors: string[];
  change_summary: string;
  reason?: string;
}

export interface PptTemplateItem {
  template_id: string;
  name: string;
  slide_width_in: number;
  slide_height_in: number;
  preview_summary: string;
  created_at: string;
}

const P = '/api/v1';

export function generatePptApi(
  paperId: string,
  payload: {
    title?: string;
    audience?: string;
    scenes?: PptSceneTag[];
    template_id?: string | null;
    slide_count_hint?: number;
    max_refines?: number;
  }
): Promise<PptGenerateResult> {
  return apiJson<PptGenerateResult>(`${P}/papers/${encodeURIComponent(paperId)}/ppt/generate`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function listPptRunsApi(paperId: string): Promise<PptRunItem[]> {
  const res = await apiJson<{ runs: PptRunItem[] }>(
    `${P}/papers/${encodeURIComponent(paperId)}/ppt/runs`
  );
  return res.runs ?? [];
}

/** 带鉴权下载 .pptx / 讲稿 .md 并触发浏览器保存。 */
export async function downloadPptArtifact(
  runId: string,
  kind: 'pptx' | 'script',
  fileName: string
): Promise<void> {
  const blob = await apiBlob(`${P}/ppt/runs/${encodeURIComponent(runId)}/download?kind=${kind}`);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function submitPptFeedbackApi(
  runId: string,
  feedback: string,
  isNegative: boolean
): Promise<PptFeedbackResult> {
  return apiJson<PptFeedbackResult>(`${P}/ppt/runs/${encodeURIComponent(runId)}/feedback`, {
    method: 'POST',
    body: JSON.stringify({ feedback, is_negative: isNegative, use_llm: true }),
  });
}

export function recordPptOutcomeApi(
  runId: string,
  helpful: boolean,
  targetRuleIds?: string[]
): Promise<{ ok: boolean }> {
  return apiJson(`${P}/ppt/runs/${encodeURIComponent(runId)}/outcome`, {
    method: 'POST',
    body: JSON.stringify({ helpful, target_rule_ids: targetRuleIds ?? null }),
  });
}

export function listPptRulesApi(): Promise<PptRulesResponse> {
  return apiJson<PptRulesResponse>(`${P}/ppt/rules`);
}

export function approvePptRuleApi(ruleId: string, tier?: PptRuleTier): Promise<unknown> {
  return apiJson(`${P}/ppt/rules/${encodeURIComponent(ruleId)}/approve`, {
    method: 'POST',
    body: JSON.stringify({ tier: tier ?? null }),
  });
}

export function rejectPptRuleApi(ruleId: string): Promise<unknown> {
  return apiJson(`${P}/ppt/rules/${encodeURIComponent(ruleId)}/reject`, { method: 'POST' });
}

export function deprecatePptRuleApi(ruleId: string): Promise<unknown> {
  return apiJson(`${P}/ppt/rules/${encodeURIComponent(ruleId)}/deprecate`, { method: 'POST' });
}

export function setPptRuleTierApi(ruleId: string, tier: PptRuleTier): Promise<unknown> {
  return apiJson(`${P}/ppt/rules/${encodeURIComponent(ruleId)}/tier`, {
    method: 'POST',
    body: JSON.stringify({ tier }),
  });
}

export function consolidatePptRulesApi(apply: boolean): Promise<PptConsolidateResult> {
  return apiJson<PptConsolidateResult>(`${P}/ppt/rules/consolidate`, {
    method: 'POST',
    body: JSON.stringify({ apply }),
  });
}

export async function listPptVersionsApi(): Promise<PptVersionItem[]> {
  const res = await apiJson<{ versions: PptVersionItem[] }>(`${P}/ppt/versions`);
  return res.versions ?? [];
}

export function rollbackPptVersionApi(version: number): Promise<unknown> {
  return apiJson(`${P}/ppt/versions/${version}/rollback`, { method: 'POST' });
}

export async function listPptTemplatesApi(): Promise<PptTemplateItem[]> {
  const res = await apiJson<{ templates: PptTemplateItem[] }>(`${P}/ppt/templates`);
  return res.templates ?? [];
}

export async function uploadPptTemplateApi(file: File, name?: string): Promise<PptTemplateItem> {
  const formData = new FormData();
  formData.append('file', file);
  if (name && name.trim()) {
    formData.append('name', name.trim());
  }
  const resp = await fetchWithAuth(`${P}/ppt/templates`, {
    method: 'POST',
    body: formData,
  });
  if (!resp.ok) {
    throw new Error(await extractErrorMessage(resp));
  }
  const parsed: unknown = await resp.json();
  const data = unwrapApiResult<{ template: PptTemplateItem }>(parsed);
  return data.template;
}

export function deletePptTemplateApi(templateId: string): Promise<unknown> {
  return apiJson(`${P}/ppt/templates/${encodeURIComponent(templateId)}`, { method: 'DELETE' });
}
