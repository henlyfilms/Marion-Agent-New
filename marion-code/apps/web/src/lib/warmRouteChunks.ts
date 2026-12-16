import type { AnyRoute, AnyRouter } from "@tanstack/react-router";

type ChunkRouter = Partial<Pick<AnyRouter, "routesById" | "loadRouteChunk">>;

const idle = (callback: () => void) => {
  if (typeof window.requestIdleCallback === "function") {
    window.requestIdleCallback(callback, { timeout: 1500 });
    return;
  }
  window.setTimeout(callback, 50);
};

function loadChunk(router: ChunkRouter, route: AnyRoute): Promise<unknown> | undefined {
  try {
    return router.loadRouteChunk?.(route);
  } catch {
    return undefined;
  }
}

export function warmRouteChunks(
  router: ChunkRouter,
  warmFirst: ReadonlyArray<() => void> = [],
): void {
  if (typeof window === "undefined") return;
  for (const warm of warmFirst) idle(warm);
  if (!router.routesById || !router.loadRouteChunk) return;
  const routes: AnyRoute[] = Object.values(router.routesById);
  let index = 0;
  const next = () => {
    const route = routes[index];
    index += 1;
    if (!route) return;
    const pending = loadChunk(router, route);
    const continueLater = () => idle(next);
    if (pending) void pending.then(continueLater, continueLater);
    else continueLater();
  };
  idle(next);
}
