import type { MarionStatsRange, MarionStatsSummary } from "@marion/contracts/ipc";
import { StatsAgentDetail } from "@marion/ui/features/stats/StatsAgentDetail";
import { StatsDashboard } from "@marion/ui/features/stats/StatsDashboard";
import { createMemo, Show } from "solid-js";
import { fn } from "storybook/test";
import type { Meta, StoryObj } from "storybook-solidjs-vite";
import { STORY_AGENTS } from "../src/preview/fixtures";
import { mockAgentDetail, mockStatsSummary } from "../src/preview/mock-stats";

function emptySummary(summary: MarionStatsSummary): MarionStatsSummary {
  return {
    ...summary,
    days: summary.days.map((day) => ({ ...day, messages: 0, runs: 0, tokens: 0, providers: [] })),
    agents: [],
    providers: [],
    models: [],
    totals: {
      userMessages: 0,
      totalMessages: 0,
      chats: 0,
      runs: 0,
      completedRuns: 0,
      tokens: { input: 0, output: 0, total: 0 },
      agentTimeMs: 0,
      activeDays: 0,
      activeAgents: 0,
    },
    streak: { current: 0, longest: 0, activeDays: 0, activeToday: false, lastActiveDate: null },
    insights: {
      busiestWeekday: null,
      peakHour: null,
      weekdayCounts: [0, 0, 0, 0, 0, 0, 0],
      hourCounts: Array.from({ length: 24 }, () => 0),
      avgMessagesPerActiveDay: 0,
      agentSuccessRate: null,
      topFolders: [],
    },
  };
}

function StatsStory(props: { range: MarionStatsRange; empty?: boolean; narrow?: boolean; agent?: boolean }) {
  const summary = createMemo(() => {
    const value = mockStatsSummary({ range: props.range, timeZone: "UTC" }, STORY_AGENTS);
    return props.empty ? emptySummary(value) : value;
  });
  const first = createMemo(() => summary().agents[0] ?? null);
  const detail = createMemo(() => {
    const agent = first();
    return agent ? mockAgentDetail({ range: props.range, timeZone: "UTC", key: agent.key }, STORY_AGENTS) : null;
  });
  return (
    <main class="stats-page" style={{ width: props.narrow ? "560px" : "100%", height: "auto", "min-height": "100vh" }}>
      <Show
        when={props.agent ? first() : null}
        fallback={
          <div class="stats-page-body">
            <StatsDashboard
              summary={summary()}
              agents={STORY_AGENTS}
              refreshing={false}
              onOpenAgent={fn()}
              onImport={fn()}
            />
          </div>
        }
      >
        {(agent) => (
          <StatsAgentDetail
            agent={agent()}
            live={STORY_AGENTS.find((candidate) => candidate.id === agent().agentId)}
            detail={detail()}
            phase="ready"
            errorReference={null}
            leaving={false}
            onClose={fn()}
            onRetry={fn()}
            onOpenChat={fn()}
          />
        )}
      </Show>
    </main>
  );
}

const meta = {
  title: "Pages/Stats",
  component: StatsStory,
  args: { range: "30d" },
} satisfies Meta<typeof StatsStory>;

export default meta;
type Story = StoryObj<typeof meta>;

export const ThirtyDays: Story = {};
export const SevenDays: Story = { args: { range: "7d" } };
export const AllTime: Story = { args: { range: "all" } };
export const Empty: Story = { args: { range: "7d", empty: true } };
export const Narrow: Story = { args: { range: "30d", narrow: true } };
export const AgentDetail: Story = { args: { range: "30d", agent: true } };
export const AgentDetailNarrow: Story = { args: { range: "30d", agent: true, narrow: true } };
