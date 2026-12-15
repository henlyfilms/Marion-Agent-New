import { ProviderDriverKind } from "@marion-code/contracts";
import { defineProviderClient } from "@marion-code/provider-core/client";

import { OllamaSettings } from "./settings.ts";

const EARS = "M7 2.5h2.2v6H7zM14.8 2.5H17v6h-2.2z";
const HEAD = "M5.5 10.5a6.5 6.5 0 0 1 13 0V17a4.5 4.5 0 0 1-4.5 4.5h-4A4.5 4.5 0 0 1 5.5 17z";
const EYES =
  "M9 11.6a1.1 1.1 0 1 0 0 2.2 1.1 1.1 0 0 0 0-2.2zM15 11.6a1.1 1.1 0 1 0 0 2.2 1.1 1.1 0 0 0 0-2.2z";

export const ollamaClient = defineProviderClient({
  driverKind: ProviderDriverKind.make("ollama"),
  label: "Ollama",
  featured: false,
  settingsSchema: OllamaSettings,
  icon: {
    viewBox: "0 0 24 24",
    fill: { light: "#1F1F1F", dark: "#F1F1F1" },
    paths: [{ d: `${EARS}${HEAD}${EYES}`, fillRule: "evenodd" }],
  },
});
