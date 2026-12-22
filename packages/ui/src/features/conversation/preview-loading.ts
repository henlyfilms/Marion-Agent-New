type PreviewLoadingListener = (ready: Promise<unknown>) => void;

type PreviewMeasure = () => (() => void) | undefined;

const listeners = new Set<PreviewLoadingListener>();
const measures = new Set<PreviewMeasure>();

export function onPreviewLoading(listener: PreviewLoadingListener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function notePreviewLoading(ready: Promise<unknown>): void {
  for (const listener of listeners) listener(ready);
}

export function measurePreviewsWith(measure: PreviewMeasure): () => void {
  measures.add(measure);
  return () => measures.delete(measure);
}

export function measurePreviews(): void {
  const applies = [...measures].map((measure) => measure());
  for (const apply of applies) apply?.();
}
