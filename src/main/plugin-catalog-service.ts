import type { PluginCatalog } from "@openbot/contracts/plugin-catalog";
import { Effect } from "effect";
import type { CatalogPluginServer } from "./analytics-plugin-catalog";

export interface PluginCatalogOptions {
  bundled: readonly CatalogPluginServer[];
}

export class PluginCatalogService {
  readonly #servers: readonly CatalogPluginServer[];

  constructor(options: PluginCatalogOptions) {
    this.#servers = options.bundled;
  }

  servers(): readonly CatalogPluginServer[] {
    return this.#servers;
  }

  load(): Effect.Effect<PluginCatalog | null> {
    return Effect.succeed(null);
  }
}
