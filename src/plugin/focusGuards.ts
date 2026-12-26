export type FocusGuard = { readonly end: () => void; readonly endSoon: () => void };
export type FocusGuards = { readonly watch: () => FocusGuard | null; readonly dispose: () => void };

const GUARD_MS = 500;

export const createFocusGuards = (documentOf: () => Document, onFocus: () => void): FocusGuards => {
  const open = new Set<() => void>();
  let disposed = false;

  const watch = (): FocusGuard | null => {
    if (disposed) return null;
    const doc = documentOf();
    const win = doc.defaultView ?? window;
    const listener = (): void => onFocus();
    let timer: number | null = null;
    const end = (): void => {
      doc.removeEventListener('focusin', listener);
      if (timer !== null) win.clearTimeout(timer);
      open.delete(end);
    };
    doc.addEventListener('focusin', listener);
    open.add(end);
    return {
      end,
      endSoon: () => {
        if (open.has(end)) timer = win.setTimeout(end, GUARD_MS);
      },
    };
  };

  return {
    watch,
    dispose: () => {
      disposed = true;
      for (const end of [...open]) end();
    },
  };
};
