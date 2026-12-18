import type { KnipConfig } from "knip";

const CSS_IMPORT = /@import\s+["']([^"']+)["']/g;

function compileCss(text: string): string {
  return [...text.matchAll(CSS_IMPORT)].map(([, specifier]) => `import "${specifier}";`).join("\n");
}

const config: KnipConfig = {
  compilers: { css: compileCss },
  includeEntryExports: true,
  ignore: ["tools/**/fixtures/**", "marion-code/**"],
  ignoreIssues: {
    "relay/src/worker.ts": ["exports"],
    "src/phone/electron-shim.ts": ["exports"],
    "scripts/provider-live/e2e.config.ts": ["exports"],
    "tools/vitest/hermetic-global-setup.ts": ["exports"],
    "src/backend/migrations/[0-9]*.ts": ["exports"],
  },
  ignoreBinaries: [
    "xterm",
    "openssl",
    "sqlite3",
    "ditto",
    "say",
    "screencapture",
    "osascript",
    "swift",
    "mkfifo",
    "browser-harness",
    "vm_stat",
    "dbus-run-session",
    "Xvfb",
    "xdpyinfo",
    "openbox",
    "wmctrl",
    "picom",
    "ffmpeg",
    "gdbus",
    "import",
    "agy",
    "sips",
  ],
  workspaces: {
    ".": {
      entry: [
        "scripts/**/*.ts",
        "tools/**/*.ts",
        "src/renderer/stories/prototype-support.tsx",
        "src/phone/bridge.ts",
        "src/phone/electron-shim.ts",
        "relay/src/worker.ts",
        "relay/src/bun-server.ts",
      ],
      project: ["src/**/*.{ts,tsx,css}", "scripts/**/*.ts", "tools/**/*.ts", "relay/src/**/*.ts"],
      ignoreDependencies: [
        "cloudflare",
        "@speed-highlight/core",
        "class-variance-authority",
        "marked",
        "solid-recharts",
        "solid-sonner",
        "@noble/hashes",
      ],
    },
    "packages/*": {
      project: ["src/**/*.{ts,tsx,css}"],
    },
  },
};

export default config;
