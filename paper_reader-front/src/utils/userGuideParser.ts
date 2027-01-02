export type GuideSectionId =
  | 'quickstart'
  | 'library'
  | 'reader'
  | 'ai'
  | 'groups'
  | 'feedback';

export interface GuideShortcutItem {
  keys: string;
  label: string;
}

export interface GuideCard {
  title: string;
  markdown: string;
  kind: 'card' | 'shortcuts';
  shortcuts?: GuideShortcutItem[];
}

export interface GuideSection {
  id: GuideSectionId;
  navLabel: string;
  badge?: string;
  heading: string;
  introMarkdown: string;
  hasQqFeedbackCard: boolean;
  cards: GuideCard[];
}

const VALID_SECTION_IDS = new Set<string>([
  'quickstart',
  'library',
  'reader',
  'ai',
  'groups',
  'feedback',
]);

const SECTION_MARKER_REGEX = /<!--\s*section:([a-z]+)\s*\|\s*nav:([^|\n>]+?)(?:\s*\|\s*badge:([^|\n>]+?))?\s*-->/g;
const QQ_FEEDBACK_BLOCK_REGEX = /<!--\s*qq-feedback-start\s*-->[\s\S]*?<!--\s*qq-feedback-end\s*-->/g;
const SHORTCUTS_BLOCK_REGEX = /<!--\s*shortcuts-start\s*-->([\s\S]*?)<!--\s*shortcuts-end\s*-->/;
const SHORTCUT_LINE_REGEX = /^\s*[-*]\s*`([^`]+)`\s*[：:]\s*(.+?)\s*$/;
const SECTION_HEADING_REGEX = /^##\s+(.+)$/m;
const CARD_HEADING_REGEX = /^###\s+(.+)$/gm;

function cleanMarkdownEdge(text: string): string {
  return text
    .replace(/^\s*(?:---+\s*\n+)+/, '')
    .replace(/(?:\n+\s*---+)+\s*$/, '')
    .trim();
}

function parseShortcutsBlock(blockBody: string): GuideShortcutItem[] {
  const items: GuideShortcutItem[] = [];
  for (const line of blockBody.split('\n')) {
    const match = line.match(SHORTCUT_LINE_REGEX);
    if (!match) continue;
    const keys = match[1]?.trim();
    const label = match[2]?.trim();
    if (keys && label) {
      items.push({ keys, label });
    }
  }
  return items;
}

function parseCardChunk(title: string, rawBody: string): GuideCard {
  const trimmedBody = cleanMarkdownEdge(rawBody);
  const shortcutsMatch = trimmedBody.match(SHORTCUTS_BLOCK_REGEX);
  if (shortcutsMatch) {
    const shortcuts = parseShortcutsBlock(shortcutsMatch[1] ?? '');
    const restMarkdown = cleanMarkdownEdge(trimmedBody.replace(SHORTCUTS_BLOCK_REGEX, ''));
    if (shortcuts.length > 0) {
      return {
        title,
        markdown: restMarkdown,
        kind: 'shortcuts',
        shortcuts,
      };
    }
  }
  return {
    title,
    markdown: trimmedBody,
    kind: 'card',
  };
}

/**
 * 将单一事实源 USER_GUIDE.md 解析为结构化章节与卡片数组。
 * 纯函数实现、零 React/DOM 依赖，便于 Node 22 直接单测。
 */
export function parseUserGuideMarkdown(raw: string): GuideSection[] {
  const normalized = (raw || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const markers: Array<{
    id: GuideSectionId;
    navLabel: string;
    badge?: string;
    startIndex: number;
    endIndex: number;
  }> = [];

  for (const match of normalized.matchAll(SECTION_MARKER_REGEX)) {
    const rawId = match[1]?.trim() ?? '';
    if (!VALID_SECTION_IDS.has(rawId) || match.index === undefined) continue;
    markers.push({
      id: rawId as GuideSectionId,
      navLabel: match[2]?.trim() ?? rawId,
      badge: match[3]?.trim() || undefined,
      startIndex: match.index,
      endIndex: match.index + match[0].length,
    });
  }

  if (markers.length === 0) return [];

  const sections: GuideSection[] = [];

  for (let i = 0; i < markers.length; i += 1) {
    const marker = markers[i];
    const nextStart = i + 1 < markers.length ? markers[i + 1].startIndex : normalized.length;
    let body = normalized.slice(marker.endIndex, nextStart);

    // 剥离 QQ 群反馈区块，防止弹窗重复渲染 Markdown 图片，并标记为展示原生暖琥珀卡片
    let hasQqFeedbackCard = false;
    body = body.replace(QQ_FEEDBACK_BLOCK_REGEX, () => {
      hasQqFeedbackCard = true;
      return '\n';
    });

    // 提取章内首个 ## 标题作为章节标题
    let heading = marker.navLabel;
    const headingMatch = body.match(SECTION_HEADING_REGEX);
    if (headingMatch && headingMatch.index !== undefined) {
      heading = headingMatch[1]?.trim() || marker.navLabel;
      body = body.slice(headingMatch.index + headingMatch[0].length);
    }

    // 按 ### 切分导语与卡片列表
    const cardHeadings: Array<{ title: string; startIndex: number; endIndex: number }> = [];
    for (const cm of body.matchAll(CARD_HEADING_REGEX)) {
      if (cm.index === undefined) continue;
      cardHeadings.push({
        title: cm[1]?.trim() ?? '',
        startIndex: cm.index,
        endIndex: cm.index + cm[0].length,
      });
    }

    const introMarkdown =
      cardHeadings.length > 0
        ? cleanMarkdownEdge(body.slice(0, cardHeadings[0].startIndex))
        : cleanMarkdownEdge(body);

    const cards: GuideCard[] = [];
    for (let j = 0; j < cardHeadings.length; j += 1) {
      const ch = cardHeadings[j];
      const nextCardStart = j + 1 < cardHeadings.length ? cardHeadings[j + 1].startIndex : body.length;
      const chunkBody = body.slice(ch.endIndex, nextCardStart);
      if (ch.title) {
        cards.push(parseCardChunk(ch.title, chunkBody));
      }
    }

    sections.push({
      id: marker.id,
      navLabel: marker.navLabel,
      badge: marker.badge,
      heading,
      introMarkdown,
      hasQqFeedbackCard,
      cards,
    });
  }

  return sections;
}
