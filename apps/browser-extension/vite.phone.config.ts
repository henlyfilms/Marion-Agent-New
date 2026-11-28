import { renameSync } from "node:fs";
import { join } from "node:path";
import solidPlugin from "@solidjs/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig, type Plugin } from "vite";
import { lazyLanguageCatalogs } from "../../packages/i18n/src/vite-plugin";

const OUT_DIR = "dist-phone";

function phoneShellAsIndex(): Plugin {
  return {
    name: "phone-shell-as-index",
    apply: "build",
    closeBundle() {
      renameSync(join(OUT_DIR, "phone.html"), join(OUT_DIR, "index.html"));
    },
  };
}

export default defineConfig(({ mode }) => {
  const development = mode === "development";
  return {
    base: "./",
    publicDir: "phone-public",
    define: {
      "import.meta.env.VITE_OPENBOT_API_URL": JSON.stringify(""),
      "import.meta.env.VITE_OPENBOT_WEB_URL": JSON.stringify(""),
      "import.meta.env.VITE_OPENBOT_ANALYTICS_URL": JSON.stringify(""),
      "import.meta.env.VITE_OPENBOT_X_RULES_URL": JSON.stringify(""),
    },
    resolve: { dedupe: ["solid-js", "@solidjs/web", "@solidjs/signals"] },
    build: {
      outDir: OUT_DIR,
      emptyOutDir: true,
      minify: !development,
      sourcemap: development,
      target: "safari16",
      rolldownOptions: {
        input: { index: "phone.html" },
      },
    },
    plugins: [lazyLanguageCatalogs(), tailwindcss(), solidPlugin(), phoneShellAsIndex()],
  };
});
