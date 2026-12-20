import {
  AGENT_COMPACTION_CUSTOM_MAX_TOKENS,
  AGENT_COMPACTION_CUSTOM_MIN_TOKENS,
  AGENT_COMPACTION_CUSTOM_STEP_TOKENS,
  AGENT_COMPACTION_CUSTOM_WINDOW_SHARE,
  AGENT_COMPACTION_PRESET_LIMITS,
  type AgentCompaction,
  type AgentCompactionPreset,
  type AgentRoleMode,
  resolveAgentCompaction,
} from "@marion/contracts/ipc";
import type { AppTextKey } from "@marion/i18n";
import { Button, SliderField, Text } from "@marion/ui";
import { createSignal, For, Show } from "solid-js";
import { RadioGroup } from "../../complex";
import { useText } from "../../text";

type CompactionChoice = "role" | AgentCompactionPreset | "custom";

const COMPACTION_CHOICES = ["role", "reporter", "builder", "custom"] as const satisfies readonly CompactionChoice[];

const CHOICE_LABEL = {
  role: "agentSettings.compaction.roleDefault",
  reporter: "agentSettings.compaction.reporter",
  builder: "agentSettings.compaction.builder",
  custom: "agentSettings.compaction.custom",
} as const satisfies Record<CompactionChoice, AppTextKey>;

const DEFAULT_CUSTOM_TOKENS = AGENT_COMPACTION_PRESET_LIMITS.builder.tokens;

function isCompactionChoice(value: unknown): value is CompactionChoice {
  return COMPACTION_CHOICES.some((choice) => choice === value);
}

export interface AgentCompactionControlProps {
  value: AgentCompaction | undefined;
  roleMode: AgentRoleMode;
  provider: string;
  disabled?: boolean | undefined;
  onChange: (next: AgentCompaction | null) => void;
}

export function AgentCompactionControl(props: AgentCompactionControlProps) {
  const { t, format } = useText();
  const [draftTokens, setDraftTokens] = createSignal<number | null>(null);
  const [details, setDetails] = createSignal(false);
  const choice = (): CompactionChoice => props.value?.mode ?? "role";
  const resolved = () => resolveAgentCompaction({ compaction: props.value, roleMode: props.roleMode });
  const customTokens = () =>
    draftTokens() ?? (props.value?.mode === "custom" ? props.value.tokens : DEFAULT_CUSTOM_TOKENS);
  const tokensText = (tokens: number) => format.compact(tokens);
  const presetDescription = () => {
    const current = resolved();
    if (current.mode === "custom")
      return t("agentSettings.compaction.customDescription", {
        percent: format.percent(AGENT_COMPACTION_CUSTOM_WINDOW_SHARE),
      });
    const limits = AGENT_COMPACTION_PRESET_LIMITS[current.mode];
    return t(
      choice() === "role" ? "agentSettings.compaction.roleDescription" : "agentSettings.compaction.presetDescription",
      {
        preset: t(CHOICE_LABEL[current.mode]),
        tokens: tokensText(limits.tokens),
        percent: format.percent(limits.windowShare),
      },
    );
  };
  const select = (next: CompactionChoice) => {
    if (next === choice()) return;
    setDraftTokens(null);
    if (next === "role") props.onChange(null);
    else if (next === "custom") props.onChange({ mode: "custom", tokens: customTokens() });
    else props.onChange({ mode: next });
  };
  return (
    <>
      <RadioGroup.Root
        class="agent-role-control"
        aria-label={t("agentSettings.compaction.label")}
        orientation="horizontal"
        value={choice()}
        disabled={props.disabled ?? false}
        onChange={(value) => {
          if (isCompactionChoice(value)) select(value);
        }}
      >
        <For each={COMPACTION_CHOICES}>
          {(item) => (
            <RadioGroup.Item class="agent-role-option" value={item}>
              <RadioGroup.ItemInput />
              <RadioGroup.ItemControl class="agent-role-option-control">
                <RadioGroup.ItemLabel class="agent-role-option-label">{t(CHOICE_LABEL[item])}</RadioGroup.ItemLabel>
              </RadioGroup.ItemControl>
            </RadioGroup.Item>
          )}
        </For>
      </RadioGroup.Root>
      <Show when={choice() === "custom"}>
        <SliderField
          class="agent-compaction-slider"
          label={t("agentSettings.compaction.customLabel")}
          value={customTokens()}
          minValue={AGENT_COMPACTION_CUSTOM_MIN_TOKENS}
          maxValue={AGENT_COMPACTION_CUSTOM_MAX_TOKENS}
          step={AGENT_COMPACTION_CUSTOM_STEP_TOKENS}
          disabled={props.disabled ?? false}
          formatValue={(value) => t("agentSettings.compaction.tokens", { tokens: tokensText(value) })}
          onChange={(value) => setDraftTokens(value)}
          onChangeEnd={(value) => {
            setDraftTokens(null);
            if (props.value?.mode !== "custom" || props.value.tokens !== value)
              props.onChange({ mode: "custom", tokens: value });
          }}
        />
      </Show>
      <div class="settings-link-note agent-role-note">
        <Text as="p" variant="caption" tone="secondary">
          {presetDescription()}
        </Text>
        <Text as="p" variant="caption" tone="secondary">
          {t("agentSettings.compaction.summary")}{" "}
          <Button
            type="button"
            size="sm"
            variant="link"
            class="agent-compaction-more"
            aria-expanded={details() ? "true" : "false"}
            onClick={() => setDetails(!details())}
          >
            {details() ? t("agentSettings.compaction.showLess") : t("agentSettings.compaction.learnMore")}
          </Button>
        </Text>
        <Show when={details()}>
          <Show when={props.provider === "claude"}>
            <Text as="p" variant="caption" tone="secondary">
              {t("agentSettings.compaction.claudeNote")}
            </Text>
          </Show>
          <Text as="p" variant="caption" tone="secondary">
            {t("agentSettings.compaction.repeats")}
          </Text>
        </Show>
      </div>
    </>
  );
}
