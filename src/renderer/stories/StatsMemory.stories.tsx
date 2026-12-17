import { DEFAULT_WORKLOAD_SETTINGS, type WorkloadSettings } from "@marion/contracts/ipc";
import { LocalMemoryStrip } from "@marion/ui/features/stats/LocalMemoryStrip";
import { StatsMemoryCard } from "@marion/ui/features/stats/StatsMemoryCard";
import { createMemo, createSignal } from "solid-js";
import type { Meta, StoryObj } from "storybook-solidjs-vite";
import { mockLocalMemory } from "../src/preview/mock-stats";

type MemoryState = "normal" | "near" | "paused" | "waiting" | "pressure" | "noOllama" | "unknown";

function memoryFor(state: MemoryState, settings: WorkloadSettings) {
  if (state === "unknown")
    return {
      ...mockLocalMemory(0, settings, { models: false }),
      totalBytes: null,
      availableBytes: null,
      usedBytes: null,
      usedPercent: null,
      pressure: null,
      modelServer: "absent" as const,
    };
  if (state === "near") return mockLocalMemory(82, settings, { pausedWork: null, pressure: "normal" });
  if (state === "paused") return mockLocalMemory(88, settings, { pausedWork: "local", pressure: "warning" });
  if (state === "waiting")
    return mockLocalMemory(88, settings, { pausedWork: "local", pressure: "normal", models: false });
  if (state === "pressure") return mockLocalMemory(64, settings, { pausedWork: "all", pressure: "critical" });
  if (state === "noOllama")
    return { ...mockLocalMemory(48, settings, { models: false }), modelServer: "absent" as const };
  return mockLocalMemory(62, settings, { pressure: "normal" });
}

function MemoryStory(props: { state: MemoryState; strip?: boolean }) {
  const [settings, setSettings] = createSignal<WorkloadSettings>(DEFAULT_WORKLOAD_SETTINGS);
  const memory = createMemo(() => memoryFor(props.state, settings()));
  return (
    <main class="stats-page" style={{ width: "720px", height: "auto", "min-height": "100vh" }}>
      {props.strip ? <LocalMemoryStrip memory={memory()} /> : null}
      <div class="stats-page-body">
        <div class="stats-content">
          <StatsMemoryCard memory={memory()} settings={settings()} onSettingsChange={setSettings} />
        </div>
      </div>
    </main>
  );
}

const meta = {
  title: "Pages/Stats/Memory",
  component: MemoryStory,
  args: { state: "normal" },
} satisfies Meta<typeof MemoryStory>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Normal: Story = {};
export const NearCeiling: Story = { args: { state: "near" } };
export const Paused: Story = { args: { state: "paused", strip: true } };
export const LocalWorkWaits: Story = { args: { state: "waiting", strip: true } };
export const PressurePause: Story = { args: { state: "pressure", strip: true } };
export const OllamaAbsent: Story = { args: { state: "noOllama" } };
export const Unknown: Story = { args: { state: "unknown" } };
export const LiveStrip: Story = { args: { state: "normal", strip: true } };
