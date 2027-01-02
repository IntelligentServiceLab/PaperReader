export type BBox = [number, number, number, number];

export interface ViewportAnchor {
  page: number;
  yNorm: number;
}

export interface TocHighlightTarget {
  pdf_page: number;
  bbox: BBox;
  token: number;
}

export type ReaderTheme = 'paper' | 'sepia' | 'night';

/** PDF 画布交互工具单值互斥状态机（避免多布尔组合出非法态）。 */
export type PdfToolMode = 'select' | 'pan' | 'region' | 'textbox';

/** 画布持久化批注图层可见性（纯净阅读支持按图层多选过滤）。 */
export interface AnnotationLayerVisibility {
  aiAnnotations: boolean;
  threadPins?: boolean;
  highlights: boolean;
  textBoxes: boolean;
}

export interface UserProfile {
  id?: number | string;
  username: string;
  email?: string | null;
  role?: string;
}

export interface CaptchaResponse {
  captchaId: string;
  imageDataUrl: string;
  expiresInSeconds: number;
}

export interface ForgotPasswordSendCodeResponse {
  message: string;
  cooldownSeconds: number;
  expiresInSeconds: number;
}

export interface AuthResponse {
  token?: string;
  accessToken?: string;
  jwt?: string;
  user?: UserProfile;
  username?: string;
  email?: string | null;
}

export type ReadingStatus = 'READING' | 'LIBRARY' | 'COMPLETED';

export type PaperSourceType = 'UPLOAD' | 'GROUP_IMPORT';

export type TagColor = 'amber' | 'blue' | 'green' | 'purple' | 'rose' | 'slate';

export interface CollectionItem {
  id: number;
  parent_id: number | null;
  name: string;
  sort_order: number;
  paper_count: number;
  created_at?: string;
  updated_at?: string;
}

export interface PaperTagItem {
  id: number;
  name: string;
  color: TagColor;
  paper_count: number;
  created_at?: string;
  updated_at?: string;
}

export interface BatchOrganizePayload {
  paper_ids: string[];
  reading_status?: ReadingStatus;
  add_collection_ids?: number[];
  remove_collection_ids?: number[];
  add_tag_ids?: number[];
  remove_tag_ids?: number[];
}

export interface BatchOrganizeResponse {
  updated_count: number;
  reading_count: number;
  demoted_paper_ids: string[];
}

export interface PaperItem {
  paper_id: string;
  title?: string;
  alias_title?: string | null;
  original_title?: string;
  file_name?: string;
  file_size_bytes?: number;
  total_pages?: number;
  last_page?: number;
  reading_status?: ReadingStatus;
  source_type?: PaperSourceType;
  last_opened_at?: string | null;
  collection_ids?: number[];
  tag_ids?: number[];
  is_completed?: boolean;
  completed_at?: string | null;
  annotation_count?: number;
  thread_count?: number;
  parse_status?: string;
  error_message?: string | null;
  created_at?: string;
  updated_at?: string;
}

export type HighlightColor = 'yellow' | 'green' | 'blue' | 'pink' | 'purple' | 'ink';

export type HighlightKind = 'highlight' | 'textbox';

export type TextBoxBgStyle = 'transparent' | 'white' | 'tinted';

export interface TextBoxStyle {
  bg?: TextBoxBgStyle;
  border?: boolean;
}

export interface PdfHighlightItem {
  id: number;
  paper_id: string;
  pdf_page: number;
  kind?: HighlightKind;
  font_size?: number;
  style?: TextBoxStyle | null;
  rects: BBox[];
  color: HighlightColor;
  selected_text: string;
  comment?: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface TocItem {
  title: string;
  level: number;
  pdf_page: number;
  source_block_id?: string;
  bbox?: BBox | null;
  /** 目录条目来源：PDF 原生嵌入书签优先，缺失时回退 MinerU AI 解析目录 */
  source?: 'pdf_outline' | 'mineru';
  /** 标记 bbox 是否由原生书签目标纵坐标合成（仅用于精准滚动与高亮追踪，不绘制假矩形脉冲框） */
  isSyntheticBBox?: boolean;
}

export interface AnnotationItem {
  annotation_id: string;
  paper_id: string;
  thread_id: string;
  pdf_page: number;
  bbox: BBox;
  coord_space?: string;
  selected_text?: string;
  anchor_block_ids?: string[];
  note?: string;
  title?: string;
  created_at?: string;
}

export interface ThreadItem {
  thread_id: string;
  paper_id: string;
  annotation_id?: string | null;
  title: string;
  /** 可选 PDF 图钉页码（1-based，复用 user_annotation_acl.pdf_page）。 */
  pin_page?: number | null;
  /** 可选 PDF 图钉归一化坐标（通常为 [x, y, x, y]）。 */
  pin_bbox?: BBox | null;
  created_at?: string;
  updated_at?: string;
}

export interface UpdateThreadPinPayload {
  pdf_page?: number | null;
  bbox?: BBox | null;
  clear_pin?: boolean;
}

export interface UpdateThreadPinResponse {
  thread_id: string;
  paper_id: string;
  pin_page: number | null;
  pin_bbox: BBox | null;
}

export interface CitationHighlight {
  pdf_page: number;
  bbox: BBox;
  kind?: string;
  source_block_id?: string;
}

export interface CitationTarget {
  citation_id?: string;
  kind?: string;
  pdf_pages?: number[];
  highlights: CitationHighlight[];
  text?: string;
}

export interface UserImagePayload {
  data_url: string;
  name?: string;
}

export interface ChatUserImage {
  path?: string;
  name?: string;
  url?: string;
  /** 仅发送中的本地乐观预览用，不持久化 */
  previewUrl?: string;
}

export interface RegionCropItem extends ChatUserImage {
  /** 1-based 选区编号（与多选区 #1/#2 严格对应）。 */
  region_index?: number;
}

export interface RegionCropsMap {
  focus?: ChatUserImage;
  context?: ChatUserImage;
  /** 多选区局部裁图列表（A45）。 */
  items?: RegionCropItem[];
}

export interface RegionCropsPayload {
  focus?: UserImagePayload;
  context?: UserImagePayload;
}

export interface SentImage {
  citation_id?: string;
  kind?: string;
  path?: string;
  url?: string;
  pdf_pages?: number[];
}

export interface RunUsage {
  duration_ms: number;
  llm_calls: number;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  cached_tokens: number;
  cache_hit_rate?: number;
  answer_prompt_tokens?: number;
  answer_cache_hit_rate?: number;
  answer_ttft_ms?: number;
  answer_gen_ms?: number;
  output_tok_per_s?: number;
}

export interface ContextStatus {
  context_tokens: number;
  context_window_tokens: number;
  context_window_source: 'user' | 'api' | 'registry' | 'default' | 'error' | string;
  context_usage_ratio: number;
  compact_threshold_tokens: number;
  is_estimated: boolean;
  epoch_index: number;
  is_compacted: boolean;
  compacted_this_turn?: boolean;
  image_count: number;
  max_images: number;
}

export interface ToolTraceItem {
  step?: number;
  tool?: string;
  name?: string;
  args?: Record<string, unknown>;
  summary?: string;
  [key: string]: unknown;
}

export interface RunMeta {
  run_id?: string;
  thread_id?: string;
  thread_title?: string;
  paper_id?: string;
  annotation_id?: string | null;
  route?: string;
  status?: string;
  stop_reason?: string;
  step_count?: number;
  answer?: string;
  citation_targets?: Record<string, CitationTarget>;
  sent_images?: SentImage[];
  user_images?: ChatUserImage[];
  region_crops?: RegionCropsMap;
  tool_traces?: ToolTraceItem[];
  trace?: ToolTraceItem[];
  usage?: RunUsage;
  context_status?: ContextStatus;
}

export interface ChatMessageRegionMeta {
  pdf_page: number;
  bbox: BBox;
  selected_text?: string;
  region_index?: number;
}

export interface ChatRetryImage {
  id: string;
  name: string;
  dataUrl: string;
  sizeBytes: number;
}

export interface ChatRetryContext {
  question: string;
  region?: PendingRegion | null;
  regions?: PendingRegion[];
  images?: ChatRetryImage[];
}

export interface ChatMessage {
  message_id?: string;
  thread_id?: string;
  run_id?: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  citation_targets?: Record<string, CitationTarget>;
  user_images?: ChatUserImage[];
  region_crops?: RegionCropsMap;
  /** 后端持久化的本轮选区元数据（首项，兼容单选区回跳 PDF 原文）。 */
  region_meta?: ChatMessageRegionMeta | null;
  /** 后端持久化的本轮全部多选区元数据列表（A45，刷新后可逐个点击回跳）。 */
  regions_meta?: ChatMessageRegionMeta[];
  /** 前端即时回显本轮随问发送的选区坐标（兼容旧消息结构）。 */
  region_badge?: ChatMessageRegionMeta;
  /** 前端即时回显本轮随问发送的多选区坐标列表（A45）。 */
  region_badges?: ChatMessageRegionMeta[];
  created_at?: string;
  runMeta?: RunMeta | null;
  _runMeta?: RunMeta | null;
  isStreaming?: boolean;
  isError?: boolean;
  retryContext?: ChatRetryContext | null;
  statusStage?: string;
  statusMessage?: string;
}

export interface OpenAnnotationResponse {
  annotation_id?: string;
  thread_id: string;
  annotation: AnnotationItem;
  messages: ChatMessage[];
  latest_run: RunMeta | null;
  context_status?: ContextStatus | null;
}

export interface OpenThreadResponse {
  thread: ThreadItem;
  messages: ChatMessage[];
  latest_run: RunMeta | null;
  context_status?: ContextStatus | null;
}

export interface CompactThreadResponse {
  thread_id: string;
  epoch_index?: number;
  summary?: string;
  compacted?: boolean;
  usage?: RunUsage;
  context_status?: ContextStatus | null;
}

export interface PendingRegionCrop {
  id: string;
  name: string;
  dataUrl: string;
  sizeBytes: number;
}

export interface PendingRegion {
  /** 前端本地唯一标识，便于多选区芯片列表渲染与精准移除。 */
  id?: string;
  pdf_page: number;
  bbox: BBox;
  selected_text?: string;
  rects?: BBox[];
  /** 仅前端持有：通过 4 道门禁生成的高清局部裁图（发送时走独立 region_crops / regions[].crop_focus 字段）。 */
  crop_focus?: PendingRegionCrop;
}

export interface PaperUploadResponse {
  paperId: string;
  title: string;
  parseStatus: string;
  jobId?: string;
  instantHit?: boolean;
  instant_hit?: boolean;
  mineruQuotaExceeded?: boolean;
  mineru_quota_exceeded?: boolean;
}

export interface LlmProfile {
  id: number;
  display_name: string;
  provider_name: string;
  base_url: string;
  model_name: string;
  api_key_masked: string | null;
  context_window_tokens?: number | null;
  context_window_source?: string | null;
  custom_headers: Record<string, string>;
  is_active: boolean;
  quota_supported: boolean;
  last_verified_at?: string | null;
  last_test_ok?: boolean | null;
  last_test_latency_ms?: number | null;
  last_test_message?: string | null;
  sort_order?: number;
  updated_at?: string | null;
}

export interface UpsertLlmProfilePayload {
  display_name?: string;
  provider_name?: string;
  base_url?: string;
  model_name?: string;
  api_key?: string;
  context_window_tokens?: number;
  clear_context_window?: boolean;
  custom_headers?: Record<string, string>;
  activate_immediately?: boolean;
  active_paper_id?: string;
}

export interface QuotaWindowItem {
  label: string;
  remaining_pct: number | null;
  used?: string | null;
  cap?: string | null;
  reset_at?: string | null;
}

export interface ProviderQuota {
  profile_id: number | null;
  provider_name?: string | null;
  supported: boolean;
  status: 'ok' | 'unsupported' | 'error';
  kind: 'money' | 'windows' | 'none';
  currency?: string | null;
  total_balance?: string | null;
  granted_balance?: string | null;
  topped_up_balance?: string | null;
  is_available?: boolean | null;
  windows?: QuotaWindowItem[];
  message?: string | null;
  queried_at?: string | null;
  cached?: boolean;
}

export interface AiConfigStatus {
  llm_configured: boolean;
  provider_name: string | null;
  base_url: string | null;
  model_name: string | null;
  api_key_masked: string | null;
  mineru_configured: boolean;
  mineru_token_masked: string | null;
  platform_mineru_used: number;
  platform_mineru_limit: number;
  auto_enrich_on_shelf?: boolean;
  context_window_tokens?: number | null;
  context_window_source?: string | null;
  custom_headers?: Record<string, string>;
  active_profile_id?: number | null;
  active_profile_name?: string | null;
  profiles?: LlmProfile[];
  last_verified_at?: string | null;
}

export interface SaveAiConfigPayload {
  profile_id?: number;
  provider_name?: string;
  base_url?: string;
  model_name?: string;
  api_key?: string;
  mineru_token?: string;
  clear_mineru_token?: boolean;
  auto_enrich_on_shelf?: boolean;
  context_window_tokens?: number;
  clear_context_window?: boolean;
  custom_headers?: Record<string, string>;
  active_paper_id?: string;
}

export interface TestAiConfigResponse {
  ok: boolean;
  latency_ms?: number;
  message: string;
  context_window_tokens?: number | null;
  context_window_source?: string | null;
}

export interface PaperStatusResponse {
  paperId: string;
  parseStatus: string;
  stage: string;
  progress: number;
  errorMessage?: string | null;
}

export interface UpdateAnnotationRequest {
  title?: string;
  note?: string;
}

export interface RegionAttachmentRequest {
  pdf_page: number;
  bbox: BBox;
  selected_text?: string;
  crop_focus?: UserImagePayload;
}

export interface AskStreamRequest {
  question: string;
  images?: UserImagePayload[];
  thread_id?: string;
  annotation_id?: string;
  region?: Omit<PendingRegion, 'crop_focus' | 'id'>;
  regions?: RegionAttachmentRequest[];
  region_crops?: RegionCropsPayload;
  selected_text?: string;
  note?: string;
  pin_annotation?: boolean;
}

export interface QuickTranslateResponse {
  translated_text: string;
  usage?: Partial<RunUsage>;
}

export type OrganizeNoteMode = 'merge_dedup' | 'bullet_summary' | 'preserve_math';

export interface NoteTagSourceRef {
  thread_id?: string | null;
  message_id?: string | null;
}

export interface NoteTagItem {
  id: number;
  paper_id: string;
  title: string;
  content_md: string;
  pdf_page?: number | null;
  bbox?: BBox | null;
  selected_text?: string | null;
  source_refs?: NoteTagSourceRef[];
  legacy_annotation_id?: string | null;
  duplicate?: boolean | null;
  created_at?: string;
  updated_at?: string;
}

export interface CreateNoteTagPayload {
  title: string;
  content_md: string;
  pdf_page?: number | null;
  bbox?: BBox | null;
  selected_text?: string | null;
  source_ref?: NoteTagSourceRef | null;
  source_refs?: NoteTagSourceRef[];
}

export interface UpdateNoteTagPayload {
  title?: string;
  content_md?: string;
  pdf_page?: number | null;
  bbox?: BBox | null;
  selected_text?: string | null;
  clear_region?: boolean;
  source_ref?: NoteTagSourceRef | null;
  source_refs?: NoteTagSourceRef[];
}

export interface AppendNoteTagPayload {
  incoming_content: string;
  source_ref?: NoteTagSourceRef | null;
}

export interface OrganizeNotePreviewPayload {
  note_tag_id?: number | null;
  existing_note?: string;
  incoming_content: string;
  question_context?: string;
  mode: OrganizeNoteMode;
  custom_instruction?: string;
}

export interface OrganizeNotePreviewResponse {
  organized_md: string;
  usage?: Partial<RunUsage>;
}

export interface SaveToNoteDraft {
  incomingContent: string;
  suggestedTitle?: string;
  questionContext?: string;
  defaultRegion?: {
    pdf_page: number;
    bbox: BBox;
    selected_text?: string;
  } | null;
  sourceRef?: NoteTagSourceRef | null;
}

export interface UndoNoteBannerState {
  noteTagId: number;
  title: string;
  previousTitle: string;
  previousContentMd: string;
}

export type SseEvent =
  | {
      type: 'status';
      stage?: string;
      message?: string;
      run_id?: string;
    }
  | {
      type: 'token';
      content?: string;
      run_id?: string;
    }
  | {
      type: 'done';
      result: RunMeta & {
        answer: string;
        thread_id: string;
        annotation_id?: string | null;
      };
    }
  | {
      type: 'error';
      detail?: string;
      message?: string;
    };

export interface UsageRouteBreakdown {
  route: string;
  calls: number;
  llm_calls: number;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  cached_tokens: number;
  sent_images: number;
}

export interface UsageSummary {
  total_calls: number;
  total_llm_calls?: number;
  total_tokens: number;
  prompt_tokens: number;
  completion_tokens: number;
  cached_tokens: number;
  avg_cache_hit_rate: number;
  avg_duration_ms: number;
  total_sent_images?: number;
  by_route?: UsageRouteBreakdown[];
}

export type GroupRole = 'LEADER' | 'MEMBER';
export type GroupRecommendScope = 'ALL' | 'SPECIFIC';

export interface GroupSummary {
  id: number;
  group_code?: string | null;
  name: string;
  description: string | null;
  my_role: GroupRole;
  leader_username: string;
  member_count: number;
  paper_count: number;
  created_at: string;
}

export interface GroupMemberItem {
  user_id: number;
  username: string;
  role: GroupRole;
  joined_at: string;
}

export interface GroupDetail extends GroupSummary {
  members: GroupMemberItem[];
}

export interface GroupCompletedReader {
  user_id: number;
  username: string;
  completed_at?: string | null;
}

export interface GroupRecommendedMember {
  user_id: number;
  username: string;
}

export interface GroupPaperItem {
  paper_id: string;
  title: string;
  original_title?: string | null;
  file_name?: string | null;
  file_size_bytes?: number;
  total_pages?: number;
  parse_status?: string;
  shared_by_user_id: number;
  shared_by_username: string;
  is_recommended: boolean;
  recommend_scope?: GroupRecommendScope | null;
  recommended_members: GroupRecommendedMember[];
  recommended_to_me: boolean;
  guide_note?: string | null;
  completed_readers: GroupCompletedReader[];
  my_completed: boolean;
  in_my_shelf?: boolean;
  created_at?: string;
  updated_at?: string;
}

export type TranslationViewMode = 'off' | 'split' | 'only';

export type TranslationBlockType =
  | 'title'
  | 'text'
  | 'equation'
  | 'image'
  | 'table'
  | 'page_footnote'
  | 'ref_text'
  | (string & {});

export type TranslationPageStatus = 'idle' | 'translating' | 'done' | 'error';

export type TranslationBlockStatus =
  | 'idle'
  | 'pending'
  | 'translating'
  | 'done'
  | 'error'
  | 'skipped';

export interface SourceRegion {
  pdf_page: number;
  bbox: BBox;
}

export interface TranslationBlock {
  block_id: string;
  pdf_page: number;
  bbox?: BBox | null;
  source_regions?: SourceRegion[];
  block_type: TranslationBlockType;
  text_level?: number | null;
  source_text?: string | null;
  translated_text?: string | null;
  source_caption?: string | null;
  translated_caption?: string | null;
  html_body?: string | null;
  translated_html?: string | null;
  img_url?: string | null;
  status?: TranslationBlockStatus;
  error?: string | null;
  error_message?: string | null;
  order_idx?: number;
}

export interface TranslationPage {
  pdf_page: number;
  status: TranslationPageStatus;
  error?: string | null;
  blocks: TranslationBlock[];
}

export interface PaperTranslationState {
  paper_id: string;
  lang: string;
  total_pages: number;
  translated_pages?: number;
  status?: string;
  glossary: Record<string, string>;
  pages: TranslationPage[];
}

export type TranslationSseEvent =
  | {
      type: 'glossary';
      glossary: Record<string, string>;
    }
  | {
      type: 'page_start';
      pdf_page: number;
      total_blocks?: number;
    }
  | {
      type: 'block_done';
      pdf_page: number;
      block: TranslationBlock;
    }
  | {
      type: 'page_done';
      pdf_page: number;
      page?: TranslationPage;
    }
  | {
      type: 'page_error';
      pdf_page: number;
      message: string;
    }
  | {
      type: 'rate_limit_wait';
      wait_sec?: number;
      attempt?: number;
      detail?: string;
    }
  | {
      type: 'done';
      translated_pages?: number;
      total_pages?: number;
      status?: string;
      message?: string;
    }
  | {
      type: 'error';
      message: string;
    };
