type PreviewLoadingListener = (ready: Promise<unknown>) => void;

const listeners = new Set<PreviewLoadingListener>();

export function onPreviewLoading(listener: PreviewLoadingListener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function notePreviewLoading(ready: Promise<unknown>): void {
  for (const listener of listeners) listener(ready);
}
