import { afterEach, expect, it, vi } from "vitest";
import { warmRouteChunks } from "./warmRouteChunks";

afterEach(() => vi.unstubAllGlobals());

it("warms the parts that open first before the route chunks", async () => {
  const order: string[] = [];
  vi.stubGlobal("window", { requestIdleCallback: (callback: () => void) => callback() });
  const router = {
    routesById: { settings: { id: "settings" }, usage: { id: "usage" } },
    loadRouteChunk: (route: { id: string }) => {
      order.push(route.id);
      return Promise.resolve();
    },
  };
  warmRouteChunks(router as unknown as Parameters<typeof warmRouteChunks>[0], [
    () => order.push("terminal"),
  ]);
  await vi.waitFor(() => expect(order).toEqual(["terminal", "settings", "usage"]));
});
