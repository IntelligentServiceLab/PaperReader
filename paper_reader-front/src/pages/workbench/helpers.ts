import type { TranslationViewMode } from '../../types/workbench';
import { ZOOM_STEPS } from './constants';

export function stepZoomIn(current: number): number {
  const next = ZOOM_STEPS.find((step) => step > current + 0.005);
  return next ?? ZOOM_STEPS[ZOOM_STEPS.length - 1];
}

export function stepZoomOut(current: number): number {
  for (let i = ZOOM_STEPS.length - 1; i >= 0; i -= 1) {
    if (ZOOM_STEPS[i] < current - 0.005) {
      return ZOOM_STEPS[i];
    }
  }
  return ZOOM_STEPS[0];
}

export function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    target.isContentEditable
  );
}

export function computeEffectiveSidebarWidths({
  leftCollapsed,
  rightCollapsed,
  leftWidth,
  rightWidth,
  viewportWidth,
  translationViewMode,
}: {
  leftCollapsed: boolean;
  rightCollapsed: boolean;
  leftWidth: number;
  rightWidth: number;
  viewportWidth: number;
  translationViewMode: TranslationViewMode;
}): { effectiveLeftWidth: number; effectiveRightWidth: number } {
  const minCenterWidth = translationViewMode === 'split' ? 520 : 380;
  const rawLeft = leftCollapsed ? 0 : leftWidth;
  const rawRight = rightCollapsed ? 0 : rightWidth;
  const sidebarBudget = Math.max(0, viewportWidth - minCenterWidth);
  let effectiveLeftWidth = rawLeft;
  let effectiveRightWidth = rawRight;
  if (rawLeft + rawRight > sidebarBudget && rawLeft + rawRight > 0) {
    if (rawLeft > 0 && rawRight > 0) {
      const ratio = sidebarBudget / (rawLeft + rawRight);
      effectiveLeftWidth = Math.max(180, Math.min(rawLeft, Math.floor(rawLeft * ratio)));
      effectiveRightWidth = Math.max(260, Math.min(rawRight, Math.floor(rawRight * ratio)));
    } else if (rawLeft > 0) {
      effectiveLeftWidth = Math.max(180, Math.min(rawLeft, sidebarBudget));
    } else if (rawRight > 0) {
      effectiveRightWidth = Math.max(260, Math.min(rawRight, sidebarBudget));
    }
  }
  return { effectiveLeftWidth, effectiveRightWidth };
}
