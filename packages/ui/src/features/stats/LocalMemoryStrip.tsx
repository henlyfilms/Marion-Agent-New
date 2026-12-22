import { localModelName } from "@marion/brand/local-model-name";
import type { LocalMemorySnapshot, PausedWork } from "@marion/contracts/ipc";
import type { AppTextKey } from "@marion/i18n";
import { Button, CirclePause, MemoryStick, Send } from "@marion/ui";
import { Show } from "solid-js";
import { useText } from "../../text";

const PAUSED_KEYS = {
  local: "stats.memory.strip.pausedLocal",
  all: "stats.memory.strip.paused",
} as const satisfies Record<PausedWork, AppTextKey>;

function ownModels(memory: LocalMemorySnapshot) {
  return memory.models.filter((model) => model.usedHere);
}

function shownPause(memory: LocalMemorySnapshot): PausedWork | null {
  const { pausedWork } = memory;
  return pausedWork === "all" || memory.workWaiting || ownModels(memory).length > 0 ? pausedWork : null;
}

export function localMemoryStripShown(memory: LocalMemorySnapshot | null): boolean {
  return memory !== null && (shownPause(memory) !== null || ownModels(memory).length > 0);
}

export function LocalMemoryStrip(props: {
  memory: LocalMemorySnapshot;
  onRunAnyway?: (() => void) | undefined;
  runningAnyway?: boolean | undefined;
}) {
  const { t, format } = useText();
  const paused = () => shownPause(props.memory);
  const pausedText = () => {
    const work = paused();
    return work === null ? modelText() : t(PAUSED_KEYS[work]);
  };
  const modelBytes = () => ownModels(props.memory).reduce((total, model) => total + model.sizeBytes, 0);
  const modelText = () => {
    const models = ownModels(props.memory);
    const first = models[0];
    if (models.length === 1 && first)
      return t("stats.memory.strip.model", {
        model: localModelName(first.name),
        size: format.fileSize(first.sizeBytes),
      });
    return t("stats.memory.strip.models", {
      count: models.length,
      amount: format.number(models.length),
      size: format.fileSize(modelBytes()),
    });
  };
  return (
    <section
      class="local-memory-strip"
      role="status"
      aria-label={t("stats.memory.strip.label")}
      data-paused={paused() ? "" : undefined}
    >
      <span class="local-memory-strip-icon" aria-hidden="true">
        <Show when={paused()} fallback={<MemoryStick />}>
          <CirclePause />
        </Show>
      </span>
      <span class="local-memory-strip-text">{pausedText()}</span>
      <Show when={props.memory.usedPercent}>
        {(percent) => (
          <span class="local-memory-strip-used">
            <span
              class="local-memory-strip-meter"
              aria-hidden="true"
              style={{ "--stats-fill": String(Math.min(1, percent() / 100)) }}
            >
              <span class="local-memory-strip-fill" />
            </span>
            {t("stats.memory.strip.used", { percent: format.number(Math.round(percent())) })}
          </span>
        )}
      </Show>
      <Show when={paused() && props.onRunAnyway}>
        {(run) => (
          <Button
            type="button"
            variant="outline"
            size="xs"
            class="local-memory-strip-run"
            disabled={props.runningAnyway === true}
            onClick={() => run()()}
          >
            <Send aria-hidden="true" />
            <span>{t("stats.memory.strip.runAnyway")}</span>
          </Button>
        )}
      </Show>
    </section>
  );
}
