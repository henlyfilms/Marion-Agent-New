import { localModelName } from "@marion/brand/local-model-name";
import {
  type LocalMemorySnapshot,
  type MemoryPressureLevel,
  PARALLEL_REPLIES_MAX,
  RAM_CEILING_PERCENT_MAX,
  resumePercentFor,
  type WorkloadSettings,
} from "@marion/contracts/ipc";
import type { AppTextKey } from "@marion/i18n";
import {
  CirclePause,
  MemoryStick,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  SwitchField,
} from "@marion/ui";
import { createMemo, createUniqueId, For, Show } from "solid-js";
import { useText } from "../../text";

export interface StatsMemoryCardProps {
  memory: LocalMemorySnapshot | null;
  settings: WorkloadSettings | null;
  saving?: boolean | undefined;
  onSettingsChange?: ((settings: WorkloadSettings) => void) | undefined;
}

const CEILING_CHOICES = ["70", "75", "80", "85", "90", String(RAM_CEILING_PERCENT_MAX)] as const;
const PARALLEL_CHOICES = Array.from({ length: PARALLEL_REPLIES_MAX + 1 }, (_, index) => String(index));
const PRESSURE_KEYS = {
  normal: "stats.memory.pressure.normal",
  warning: "stats.memory.pressure.warning",
  critical: "stats.memory.pressure.critical",
} as const satisfies Record<MemoryPressureLevel, AppTextKey>;

function ceilingChoices(current: number): string[] {
  const choices = new Set<string>(CEILING_CHOICES);
  choices.add(String(current));
  return [...choices].sort((left, right) => Number(left) - Number(right));
}

export function StatsMemoryCard(props: StatsMemoryCardProps) {
  const text = useText();
  const { t, format } = text;
  const ceilingLabel = `stats-memory-ceiling-${createUniqueId()}`;
  const parallelLabel = `stats-memory-parallel-${createUniqueId()}`;
  const used = () => props.memory?.usedPercent ?? null;
  const ceiling = () => props.settings?.ramCeilingPercent ?? props.memory?.ceilingPercent ?? 85;
  const resume = () => props.settings?.ramResumePercent ?? props.memory?.resumePercent ?? resumePercentFor(ceiling());
  const tone = createMemo(() => {
    const memory = props.memory;
    if (!memory) return "calm";
    if (memory.pressure === "critical") return "critical";
    const percent = memory.usedPercent;
    if (memory.pausedWork !== null || memory.pressure === "warning" || (percent !== null && percent >= ceiling() - 5))
      return "warning";
    return "calm";
  });
  const pressureText = () => {
    const pressure = props.memory?.pressure ?? null;
    return t(pressure ? PRESSURE_KEYS[pressure] : "stats.memory.pressure.unknown");
  };
  const noteText = () => {
    const memory = props.memory;
    if (memory?.pausedWork === "all") return t("stats.memory.paused");
    if (memory?.pausedWork === "local")
      return t("stats.memory.pausedLocal", { percent: memory.models.length > 0 ? resume() : ceiling() });
    return t("stats.memory.running", { percent: ceiling() });
  };
  const percentText = (value: number) => t("stats.memory.percent", { percent: format.number(Math.round(value)) });
  const change = (next: Partial<WorkloadSettings>) => {
    const settings = props.settings;
    if (!settings || !props.onSettingsChange) return;
    props.onSettingsChange({ ...settings, ...next });
  };
  const parallelText = (value: string) =>
    value === "0"
      ? t("stats.memory.parallelOff")
      : t("stats.memory.parallelCount", { count: Number(value), amount: format.number(Number(value)) });
  return (
    <section class="stats-card stats-memory" data-tone={tone()} aria-label={t("stats.memory.title")}>
      <header class="stats-card-head">
        <h2>{t("stats.memory.title")}</h2>
        <span class="stats-memory-live">
          <i class="stats-memory-dot" aria-hidden="true" />
          {t("stats.memory.live")}
        </span>
      </header>
      <Show
        when={props.memory && used() !== null ? props.memory : null}
        fallback={<p class="stats-card-empty">{t("stats.memory.unknown")}</p>}
      >
        {(memory) => (
          <div class="stats-memory-gauge">
            <div class="stats-memory-figures">
              <strong class="stats-memory-percent">{percentText(memory().usedPercent ?? 0)}</strong>
              <span>
                {t("stats.memory.used", {
                  used: format.fileSize(memory().usedBytes ?? 0),
                  total: format.fileSize(memory().totalBytes ?? 0),
                })}
              </span>
              <span>{t("stats.memory.available", { available: format.fileSize(memory().availableBytes ?? 0) })}</span>
              <span class="stats-memory-pressure" data-pressure={memory().pressure ?? "unknown"}>
                {t("stats.memory.pressure")}
                <b>{pressureText()}</b>
              </span>
            </div>
            <div
              class="stats-memory-track"
              aria-hidden="true"
              style={{
                "--stats-fill": String(Math.min(1, (memory().usedPercent ?? 0) / 100)),
                "--stats-ceiling": String(ceiling() / 100),
              }}
            >
              <span class="stats-memory-fill" />
              <span class="stats-memory-ceiling" />
            </div>
          </div>
        )}
      </Show>
      <p class="stats-memory-note" role="status" data-paused={props.memory?.pausedWork ? "" : undefined}>
        <Show when={props.memory?.pausedWork}>
          <CirclePause aria-hidden="true" />
        </Show>
        {noteText()}
      </p>
      <div class="stats-memory-models">
        <h3>{t("stats.memory.models")}</h3>
        <Show
          when={(props.memory?.models.length ?? 0) > 0}
          fallback={
            <p class="stats-card-empty">
              {props.memory?.modelServer === "running" ? t("stats.memory.modelsNone") : t("stats.memory.modelsAbsent")}
            </p>
          }
        >
          <ul>
            <For each={props.memory?.models ?? []} keyed={(model) => model.name}>
              {(model) => (
                <li class="stats-memory-model">
                  <MemoryStick aria-hidden="true" />
                  <span class="stats-memory-model-name">{localModelName(model().name)}</span>
                  <span class="stats-memory-model-size">
                    {t("stats.memory.modelSize", { size: format.fileSize(model().sizeBytes) })}
                  </span>
                  <Show when={!model().usedHere}>
                    <span class="stats-memory-model-outside">{t("stats.memory.modelOutside")}</span>
                  </Show>
                  <Show when={model().gpuBytes > 0}>
                    <span class="stats-memory-model-gpu">
                      {t("stats.memory.modelGpu", { size: format.fileSize(model().gpuBytes) })}
                    </span>
                  </Show>
                  <span
                    class="stats-meter"
                    aria-hidden="true"
                    style={{
                      "--stats-fill": String(
                        props.memory?.totalBytes ? Math.min(1, model().sizeBytes / props.memory.totalBytes) : 0,
                      ),
                    }}
                  >
                    <span />
                  </span>
                </li>
              )}
            </For>
          </ul>
        </Show>
      </div>
      <Show when={props.settings}>
        {(settings) => (
          <div class="stats-memory-settings" aria-busy={props.saving ? "true" : "false"}>
            <div class="stats-memory-field">
              <span class="stats-memory-field-label" id={ceilingLabel}>
                {t("stats.memory.ceiling")}
              </span>
              <Select<string>
                options={ceilingChoices(settings().ramCeilingPercent)}
                value={String(settings().ramCeilingPercent)}
                disabled={!props.onSettingsChange}
                onChange={(next) => {
                  const percent = Number(next);
                  if (!next || percent === settings().ramCeilingPercent) return;
                  change({ ramCeilingPercent: percent, ramResumePercent: resumePercentFor(percent) });
                }}
                itemComponent={(item) => (
                  <SelectItem item={item.item}>
                    {t("stats.memory.ceilingOption", { percent: item.item.rawValue })}
                  </SelectItem>
                )}
              >
                <SelectTrigger size="sm" class="stats-memory-select" aria-labelledby={ceilingLabel}>
                  <SelectValue<string>>
                    {() => t("stats.memory.ceilingOption", { percent: settings().ramCeilingPercent })}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent />
              </Select>
            </div>
            <div class="stats-memory-field">
              <span class="stats-memory-field-label" id={parallelLabel}>
                {t("stats.memory.parallel")}
                <small class="stats-memory-field-detail">{t("stats.memory.parallelDetail")}</small>
              </span>
              <Select<string>
                options={PARALLEL_CHOICES}
                value={String(settings().parallelReplies)}
                disabled={!props.onSettingsChange}
                onChange={(next) => {
                  if (!next || Number(next) === settings().parallelReplies) return;
                  change({ parallelReplies: Number(next) });
                }}
                itemComponent={(item) => <SelectItem item={item.item}>{parallelText(item.item.rawValue)}</SelectItem>}
              >
                <SelectTrigger size="sm" class="stats-memory-select" aria-labelledby={parallelLabel}>
                  <SelectValue<string>>{() => parallelText(String(settings().parallelReplies))}</SelectValue>
                </SelectTrigger>
                <SelectContent />
              </Select>
            </div>
            <SwitchField
              class="stats-memory-switch"
              label={t("stats.memory.pauseOnPressure")}
              description={t("stats.memory.pauseOnPressureDetail")}
              checked={settings().pauseOnPressure}
              disabled={!props.onSettingsChange}
              onChange={(checked: boolean) => change({ pauseOnPressure: checked })}
            />
          </div>
        )}
      </Show>
    </section>
  );
}
