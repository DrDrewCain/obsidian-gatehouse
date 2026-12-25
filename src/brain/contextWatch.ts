export const watchContext = (canvas: EventTarget, tell: (lost: boolean) => void, signal: AbortSignal): void => {
  let lost = false;
  const change = (next: boolean): void => {
    if (lost === next) return;
    lost = next;
    tell(next);
  };
  canvas.addEventListener('webglcontextlost', () => change(true), { signal });
  canvas.addEventListener('webglcontextrestored', () => change(false), { signal });
};
