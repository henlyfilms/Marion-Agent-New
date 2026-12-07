import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import solidPlugin from "@solidjs/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig, externalizeDepsPlugin } from "electron-vite";
import type { Plugin } from "vite";
import { devWorktree } from "./scripts/dev-worktree-vite-plugin";

const rendererPort = readRendererPort(process.env.MARION_DEV_RENDERER_PORT);

const devWatch = { exclude: ["**/node_modules/**"] };

const benchBuild = process.env.MARION_BENCH_BUILD === "1";
const perfProbesDefine = { __MARION_PERF_PROBES__: JSON.stringify(benchBuild) };

const releasedMigrationAliases = {
  "@openbot/logging": resolve("packages/logging/src/released-migrations.ts"),
};

const SIGNALS_CHUNK = "signals";

const PHONE_BRIDGE_ENTRY = "phoneBridge";
const PHONE_BRIDGE_FILE = "phone-bridge.js";
const PHONE_ELECTRON_SHIM = resolve("src/phone/electron-shim.ts");
const PHONE_SOURCES = [resolve("src/phone"), resolve("src/preload")];

const rendererEntryFileNames = (chunk: { name: string }) =>
  chunk.name === PHONE_BRIDGE_ENTRY ? PHONE_BRIDGE_FILE : "assets/[name]-[hash].js";

const benchRendererOutput = {
  manualChunks: (id: string) => (id.includes("/@solidjs/signals/") ? SIGNALS_CHUNK : undefined),
  chunkFileNames: (chunk: { name: string }) =>
    chunk.name === SIGNALS_CHUNK ? "assets/signals/dist/[name]-[hash].js" : "assets/[name]-[hash].js",
};

export default defineConfig({
  main: {
    define: perfProbesDefine,
    resolve: { alias: releasedMigrationAliases },
    plugins: [
      benchBuildMarker(),
      externalizeDepsPlugin({
        exclude: [
          "@marion/brand",
          "@marion/contracts",
          "@marion/i18n",
          "@marion/logging",
          "@marion/team-client",
          "@marion/user-errors",
        ],
      }),
    ],
    build: {
      watch: devWatch,
      rollupOptions: {
        external: ["jimp", "sharp", "audio-decode", "link-preview-js"],
        input: {
          start: resolve("src/main/start.ts"),
          index: resolve("src/main/index.ts"),
          "agent-database-host": resolve("src/backend/agent-data/agent-database-host.ts"),
          "voice-transcription-host": resolve("src/main/voice-transcription-host.ts"),
          "voice-speech-host": resolve("src/main/voice-speech-host.ts"),
          "process-launcher-host": resolve("src/main/process-launcher-host.ts"),
          "usage-report-worker": resolve("src/backend/database/usage-report-worker.ts"),
        },
      },
    },
  },
  preload: {
    plugins: [externalizeDepsPlugin({ exclude: ["@marion/contracts"] })],
    build: {
      watch: devWatch,
      rollupOptions: {
        input: {
          index: resolve("src/preload/index.ts"),
          browserPage: resolve("src/preload/browser-page.ts"),
        },
        output: {
          format: "cjs",
          entryFileNames: "[name].cjs",
        },
      },
    },
  },
  renderer: {
    define: perfProbesDefine,
    plugins: [
      solidPlugin({
        performanceTracks: false,
        observe: benchBuild,
        ...(benchBuild ? { solid: { sourceNames: { locations: true } } } : {}),
      }),
      tailwindcss({ optimize: false }),
      devWorktree(resolve(".")),
      phoneElectronShim(),
    ],
    optimizeDeps: {
      exclude: ["@norbert_bodziony/bloub", "@norbert_bodziony/bloub/plush"],
    },
    resolve: {
      dedupe: ["solid-js", "@solidjs/web"],
    },
    ...(rendererPort ? { server: { port: rendererPort, strictPort: true } } : {}),
    build: {
      rollupOptions: {
        input: {
          index: resolve("src/renderer/index.html"),
          helper: resolve("src/renderer/helper.html"),
          browserPip: resolve("src/renderer/browser-pip.html"),
          browserPipControls: resolve("src/renderer/browser-pip-controls.html"),
          browserWindow: resolve("src/renderer/browser-window.html"),
          [PHONE_BRIDGE_ENTRY]: resolve("src/phone/bridge.ts"),
        },
        output: benchBuild
          ? { ...benchRendererOutput, entryFileNames: rendererEntryFileNames }
          : { entryFileNames: rendererEntryFileNames },
      },
      ...(benchBuild ? { minify: false } : {}),
    },
  },
});

function phoneElectronShim(): Plugin {
  return {
    name: "marion-phone-electron-shim",
    enforce: "pre",
    resolveId(source, importer) {
      if (source !== "electron" || !importer) return null;
      return PHONE_SOURCES.some((directory) => importer.startsWith(directory)) ? PHONE_ELECTRON_SHIM : null;
    },
  };
}

function benchBuildMarker(): Plugin {
  return {
    name: "marion-bench-build-marker",
    apply: "build",
    writeBundle(options) {
      if (!benchBuild || !options.dir) return;
      mkdirSync(options.dir, { recursive: true });
      writeFileSync(
        resolve(options.dir, "bench-build.json"),
        `${JSON.stringify({ perfProbes: true, solidObserve: true, builtAt: new Date().toISOString() })}\n`,
      );
    },
  };
}

function readRendererPort(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1_024 || port > 65_535) {
    throw new Error("MARION_DEV_RENDERER_PORT must be an integer from 1024 to 65535.");
  }
  return port;
}
