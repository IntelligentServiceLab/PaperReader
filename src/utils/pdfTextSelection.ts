interface NavigatorUADataBrand {
  brand: string;
  version: string;
}

interface NavigatorWithUAData extends Navigator {
  userAgentData?: {
    brands?: NavigatorUADataBrand[];
  };
}

const activeTextLayers = new Map<HTMLDivElement, HTMLDivElement>();
let selectionChangeAC: AbortController | null = null;

function resetEndOfContent(endDiv: HTMLDivElement, textLayerDiv: HTMLDivElement): void {
  if (endDiv.parentNode !== textLayerDiv || textLayerDiv.lastChild !== endDiv) {
    textLayerDiv.append(endDiv);
  }
  endDiv.style.width = '';
  endDiv.style.height = '';
  endDiv.style.userSelect = '';
  textLayerDiv.classList.remove('selecting');
}

function detectFirefoxOrModernChromium(sampleEndDiv: HTMLDivElement): boolean {
  if (getComputedStyle(sampleEndDiv).getPropertyValue('-moz-user-select') === 'none') {
    return true;
  }
  const nav = navigator as NavigatorWithUAData;
  const chromiumVersion = nav.userAgentData?.brands
    ? nav.userAgentData.brands.find(({ brand }) => brand === 'Chromium')?.version
    : /\bChrome\/(\d+)\b/.exec(navigator.userAgent)?.[1];
  return Boolean(chromiumVersion && parseInt(chromiumVersion, 10) >= 148);
}

function findPrevNonEmptySibling(anchor: Node, textLayerRoot: HTMLDivElement): Node | null {
  let cursor: Node | null = anchor;
  while (cursor && cursor !== textLayerRoot) {
    while (cursor && !cursor.previousSibling) {
      cursor = cursor.parentNode;
      if (!cursor || cursor === textLayerRoot) {
        return null;
      }
    }
    if (!cursor) return null;
    cursor = cursor.previousSibling;
    if (cursor && cursor.childNodes.length > 0) {
      return cursor;
    }
  }
  return null;
}

function enableGlobalSelectionListener(): void {
  if (selectionChangeAC) return;

  selectionChangeAC = new AbortController();
  const { signal } = selectionChangeAC;

  let isPointerDown = false;
  let isFirefoxOrModernChromium: boolean | undefined;
  let prevRange: Range | undefined;

  document.addEventListener(
    'pointerdown',
    () => {
      isPointerDown = true;
    },
    { signal }
  );

  document.addEventListener(
    'pointerup',
    () => {
      isPointerDown = false;
      activeTextLayers.forEach(resetEndOfContent);
    },
    { signal }
  );

  window.addEventListener(
    'blur',
    () => {
      isPointerDown = false;
      activeTextLayers.forEach(resetEndOfContent);
    },
    { signal }
  );

  document.addEventListener(
    'keyup',
    () => {
      if (!isPointerDown) {
        activeTextLayers.forEach(resetEndOfContent);
      }
    },
    { signal }
  );

  document.addEventListener(
    'selectionchange',
    () => {
      const selection = document.getSelection();
      if (!selection || selection.rangeCount === 0) {
        activeTextLayers.forEach(resetEndOfContent);
        prevRange = undefined;
        return;
      }

      const layersWithSelection = new Set<HTMLDivElement>();
      for (let i = 0; i < selection.rangeCount; i += 1) {
        const range = selection.getRangeAt(i);
        if (range.collapsed && !isPointerDown) {
          continue;
        }
        for (const textLayerDiv of activeTextLayers.keys()) {
          if (!layersWithSelection.has(textLayerDiv) && range.intersectsNode(textLayerDiv)) {
            layersWithSelection.add(textLayerDiv);
          }
        }
      }

      for (const [textLayerDiv, endDiv] of activeTextLayers) {
        if (layersWithSelection.has(textLayerDiv)) {
          textLayerDiv.classList.add('selecting');
        } else {
          resetEndOfContent(endDiv, textLayerDiv);
        }
      }

      if (isFirefoxOrModernChromium === undefined) {
        const firstEndDiv = activeTextLayers.values().next().value;
        if (!firstEndDiv) return;
        isFirefoxOrModernChromium = detectFirefoxOrModernChromium(firstEndDiv);
      }
      if (isFirefoxOrModernChromium) {
        return;
      }

      const range = selection.getRangeAt(0);
      let modifyStart = false;
      if (prevRange) {
        try {
          modifyStart =
            range.compareBoundaryPoints(Range.END_TO_END, prevRange) === 0 ||
            range.compareBoundaryPoints(Range.START_TO_END, prevRange) === 0;
        } catch {
          modifyStart = false;
        }
      }

      let anchor: Node | null = modifyStart ? range.startContainer : range.endContainer;
      if (anchor.nodeType === Node.TEXT_NODE) {
        anchor = anchor.parentNode;
      }
      while (
        anchor instanceof Element &&
        (anchor.classList.contains('highlight') || anchor.classList.contains('pdf-search-match'))
      ) {
        anchor = anchor.parentNode;
      }

      const anchorTextLayer =
        anchor instanceof Element ? anchor.closest<HTMLDivElement>('.textLayer') : null;
      if (!anchorTextLayer || !activeTextLayers.has(anchorTextLayer)) {
        prevRange = range.cloneRange();
        return;
      }

      if (!modifyStart && range.endOffset === 0 && anchor && anchor !== anchorTextLayer) {
        const prevSibling = findPrevNonEmptySibling(anchor, anchorTextLayer);
        if (prevSibling) {
          anchor = prevSibling;
        }
      }

      const parentTextLayer =
        anchor instanceof Element
          ? anchor.parentElement?.closest<HTMLDivElement>('.textLayer') ?? null
          : null;
      const endDiv = parentTextLayer ? activeTextLayers.get(parentTextLayer) : undefined;
      if (
        endDiv &&
        parentTextLayer &&
        anchor instanceof Element &&
        anchor !== endDiv &&
        !endDiv.contains(anchor) &&
        anchor.parentElement &&
        parentTextLayer.contains(anchor.parentElement)
      ) {
        endDiv.style.width = parentTextLayer.style.width || '100%';
        endDiv.style.height = parentTextLayer.style.height || '100%';
        endDiv.style.userSelect = 'text';
        anchor.parentElement.insertBefore(endDiv, modifyStart ? anchor : anchor.nextSibling);
      }

      prevRange = range.cloneRange();
    },
    { signal }
  );
}

function removeGlobalSelectionListener(textLayerDiv: HTMLDivElement): void {
  activeTextLayers.delete(textLayerDiv);
  if (activeTextLayers.size === 0) {
    selectionChangeAC?.abort();
    selectionChangeAC = null;
  }
}

/**
 * Attaches PDF.js TextLayerBuilder-equivalent mouse & selectionchange handling
 * so dragging across gaps between positioned text spans does not jump to offset 0.
 */
export function bindTextLayerSelection(textLayerDiv: HTMLDivElement): () => void {
  const endOfContent = document.createElement('div');
  endOfContent.className = 'endOfContent';
  textLayerDiv.append(endOfContent);

  const localAC = new AbortController();
  textLayerDiv.addEventListener(
    'mousedown',
    () => {
      textLayerDiv.classList.add('selecting');
    },
    { signal: localAC.signal }
  );

  activeTextLayers.set(textLayerDiv, endOfContent);
  enableGlobalSelectionListener();

  return () => {
    localAC.abort();
    removeGlobalSelectionListener(textLayerDiv);
    textLayerDiv.classList.remove('selecting');
    endOfContent.remove();
  };
}
