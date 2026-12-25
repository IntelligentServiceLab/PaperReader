import type {
  CollectionItem,
  PaperItem,
  ReadingStatus,
  TagColor,
} from '../types/workbench';

export const READING_SHELF_LIMIT = 9;
export const MAX_COLLECTION_DEPTH = 3;

export const TAG_COLOR_OPTIONS: Array<{ key: TagColor; label: string; dot: string }> = [
  { key: 'amber', label: '琥珀', dot: '#D97706' },
  { key: 'blue', label: '海蓝', dot: '#2563EB' },
  { key: 'green', label: '青翠', dot: '#059669' },
  { key: 'purple', label: '藤紫', dot: '#7C3AED' },
  { key: 'rose', label: '玫红', dot: '#E11D48' },
  { key: 'slate', label: '石板', dot: '#64748B' },
];

export function getTagDotColor(color?: string | null): string {
  const found = TAG_COLOR_OPTIONS.find((item) => item.key === color);
  return found ? found.dot : '#D97706';
}

export function getTagPillClass(color?: string | null): string {
  switch (color) {
    case 'blue':
      return 'tag-pill-blue';
    case 'green':
      return 'tag-pill-green';
    case 'purple':
      return 'tag-pill-purple';
    case 'rose':
      return 'tag-pill-rose';
    case 'slate':
      return 'tag-pill-slate';
    case 'amber':
    default:
      return 'tag-pill-amber';
  }
}

export function getEffectiveReadingStatus(paper: PaperItem): ReadingStatus {
  if (paper.reading_status === 'READING' || paper.reading_status === 'LIBRARY' || paper.reading_status === 'COMPLETED') {
    return paper.reading_status;
  }
  return paper.is_completed ? 'COMPLETED' : 'LIBRARY';
}

export function isOnReadingShelf(paper: PaperItem): boolean {
  return getEffectiveReadingStatus(paper) === 'READING' && !paper.is_completed;
}

export function getProgressPct(paper: PaperItem): number {
  const total = paper.total_pages ?? 0;
  if (total <= 0) return 0;
  const last = Math.max(1, paper.last_page ?? 1);
  return Math.min(100, Math.round((last / total) * 100));
}

export interface CollectionTreeNode {
  item: CollectionItem;
  depth: number;
  children: CollectionTreeNode[];
}

export function buildCollectionTree(collections: CollectionItem[]): CollectionTreeNode[] {
  const byParent = new Map<number | null, CollectionItem[]>();
  const idSet = new Set(collections.map((c) => c.id));

  for (const col of collections) {
    const key = col.parent_id !== null && idSet.has(col.parent_id) ? col.parent_id : null;
    const list = byParent.get(key) ?? [];
    list.push(col);
    byParent.set(key, list);
  }

  const sortFn = (a: CollectionItem, b: CollectionItem) =>
    (a.sort_order ?? 0) - (b.sort_order ?? 0) || a.id - b.id;

  const visit = (parentId: number | null, depth: number): CollectionTreeNode[] => {
    const list = (byParent.get(parentId) ?? []).slice().sort(sortFn);
    return list.map((item) => ({
      item,
      depth,
      children: visit(item.id, depth + 1),
    }));
  };

  return visit(null, 1);
}

export function flattenCollectionTree(
  nodes: CollectionTreeNode[]
): Array<{ item: CollectionItem; depth: number }> {
  const out: Array<{ item: CollectionItem; depth: number }> = [];
  const walk = (list: CollectionTreeNode[]) => {
    for (const node of list) {
      out.push({ item: node.item, depth: node.depth });
      if (node.children.length > 0) {
        walk(node.children);
      }
    }
  };
  walk(nodes);
  return out;
}

export function collectCollectionSubtreeIds(
  collections: CollectionItem[],
  rootId: number
): Set<number> {
  const childrenMap = new Map<number, number[]>();
  for (const c of collections) {
    if (c.parent_id !== null) {
      const arr = childrenMap.get(c.parent_id) ?? [];
      arr.push(c.id);
      childrenMap.set(c.parent_id, arr);
    }
  }
  const visited = new Set<number>();
  const stack = [rootId];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (visited.has(cur)) continue;
    visited.add(cur);
    const kids = childrenMap.get(cur);
    if (kids) {
      for (const k of kids) stack.push(k);
    }
  }
  return visited;
}
