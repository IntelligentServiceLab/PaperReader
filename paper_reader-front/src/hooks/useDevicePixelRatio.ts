import { useEffect, useState } from 'react';

function readDpr(): number {
  if (typeof window === 'undefined') return 1;
  const raw = window.devicePixelRatio;
  return Number.isFinite(raw) && raw > 0 ? raw : 1;
}

/**
 * 响应式监听浏览器缩放（Ctrl +/-）与跨屏拖拽引起的 devicePixelRatio 变化。
 * 结合 matchMedia(resolution) 与 resize 兜底，并通过防抖合并连续缩放，避免高频重绘。
 */
export function useDevicePixelRatio(debounceMs = 260): number {
  const [dpr, setDpr] = useState<number>(readDpr);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    let mq: MediaQueryList | null = null;
    let timer: number | null = null;
    let disposed = false;

    const scheduleUpdate = () => {
      if (disposed) return;
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (disposed) return;
        const next = readDpr();
        setDpr((prev) => (Math.abs(prev - next) > 0.001 ? next : prev));
      }, debounceMs);
    };

    const bindMediaQuery = () => {
      if (mq) {
        mq.removeEventListener('change', onMqChange);
        mq = null;
      }
      if (typeof window.matchMedia !== 'function') return;
      const current = readDpr();
      mq = window.matchMedia(`(resolution: ${current}dppx)`);
      mq.addEventListener('change', onMqChange);
    };

    const onMqChange = () => {
      scheduleUpdate();
      bindMediaQuery();
    };

    bindMediaQuery();
    window.addEventListener('resize', scheduleUpdate);

    return () => {
      disposed = true;
      if (timer !== null) window.clearTimeout(timer);
      if (mq) {
        mq.removeEventListener('change', onMqChange);
      }
      window.removeEventListener('resize', scheduleUpdate);
    };
  }, [debounceMs]);

  return dpr;
}
