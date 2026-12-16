import { type AgentProviderId, isAgentProvider } from "@marion/contracts/ipc";

const series = (name: string): string => `var(--marion-chart-series-${name})`;
const hue = (degrees: number): string => `oklch(from ${series("extra-1")} l c ${degrees})`;

const PROVIDER_COLORS: Readonly<Record<AgentProviderId, string>> = {
  codex: series("codex"),
  claude: series("claude"),
  grok: series("grok"),
  antigravity: series("extra-4"),
  ollama: series("extra-1"),
  opencode: series("extra-3"),
  kimi: hue(120),
  openrouter: hue(285),
  deepseek: hue(232),
  mistral: hue(55),
  copilot: hue(185),
  cline: hue(335),
  hermes: hue(100),
  devin: hue(140),
  pi: hue(22),
  muse: hue(350),
  inception: hue(200),
  acp: hue(270),
};

export function providerSeriesColor(provider: string): string {
  if (provider === "local") return series("extra-2");
  return isAgentProvider(provider) ? PROVIDER_COLORS[provider] : series("other");
}
