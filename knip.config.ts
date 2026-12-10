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
    "relay/src/worker.ts": ["exports", "types"],
    "src/phone/electron-shim.ts": ["exports"],
    "scripts/provider-live/e2e.config.ts": ["exports"],
    "tools/vitest/hermetic-global-setup.ts": ["exports"],
    "src/backend/migrations/[0-9]*.ts": ["exports"],
    "packages/contracts/src/team-protocol/webhook-tests-v1.ts": ["exports", "types"],
    "packages/contracts/src/ipc-approvals.ts": ["exports", "types"],
    "packages/contracts/src/ipc-learning.ts": ["exports", "types"],
    "src/main/host-events-service.ts": ["exports", "types"],
    "src/main/marion-import/*.ts": ["exports", "types"],
    "src/backend/learning/*.ts": ["exports", "types"],
    "src/backend/agent/approval-automation.ts": ["exports", "types"],
    "src/backend/agent/attention-registry.ts": ["exports", "types"],
    "src/backend/agent/learning-tools.ts": ["exports", "types"],
    "src/backend/agent/quota-fallback.ts": ["exports", "types"],
  },
  ignoreBinaries: [
    "xterm",
    "openssl",
    "sqlite3",
    "ditto",
    "say",
    "screencapture",
    "osascript",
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
