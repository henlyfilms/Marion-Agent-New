import type { ReleaseBuildState, ReleaseBuildStatus, UpdateStatus } from "@marion/contracts/ipc";
import type { AppTextKey } from "@marion/i18n";

export type ReleaseBuildTone = "neutral" | "success" | "warning" | "danger";
export type ReleaseBuildIcon = "clock" | "ready" | "failed" | "stopped" | "unavailable";

export interface ReleaseBuildView {
  readonly build: ReleaseBuildStatus;
  readonly tone: ReleaseBuildTone;
  readonly icon: ReleaseBuildIcon;
  readonly title: AppTextKey;
  readonly description: AppTextKey | null;
  readonly etaAt: string | null;
}

const INSTALLABLE_PHASES = new Set<UpdateStatus["phase"]>(["available", "downloading", "ready"]);

const TERMINAL_VIEWS = {
  failed: {
    tone: "danger",
    icon: "failed",
    title: "settings.updates.releaseBuild.failedTitle",
    description: "settings.updates.releaseBuild.failedDescription",
  },
  canceled: {
    tone: "neutral",
    icon: "stopped",
    title: "settings.updates.releaseBuild.canceledTitle",
    description: "settings.updates.releaseBuild.canceledDescription",
  },
  superseded: {
    tone: "neutral",
    icon: "stopped",
    title: "settings.updates.releaseBuild.supersededTitle",
    description: "settings.updates.releaseBuild.supersededDescription",
  },
  unavailable: {
    tone: "warning",
    icon: "unavailable",
    title: "settings.updates.releaseBuild.unavailableTitle",
    description: "settings.updates.releaseBuild.unavailableDescription",
  },
} as const satisfies Record<
  Exclude<ReleaseBuildState, "queued" | "building" | "ready">,
  Omit<ReleaseBuildView, "build" | "etaAt">
>;

function readyBuildInstalled(build: ReleaseBuildStatus, status: UpdateStatus): boolean {
  if (status.phase !== "up-to-date" || status.checkedAt === null || build.completedAt === null) return false;
  const checked = Date.parse(status.checkedAt);
  const completed = Date.parse(build.completedAt);
  return Number.isFinite(checked) && Number.isFinite(completed) && checked >= completed;
}

export function releaseBuildView(status: UpdateStatus): ReleaseBuildView | null {
  const build = status.releaseBuild;
  if (!build) return null;
  if (build.status === "queued" || build.status === "building") {
    return {
      build,
      tone: "neutral",
      icon: "clock",
      title:
        build.status === "queued"
          ? "settings.updates.releaseBuild.queuedTitle"
          : "settings.updates.releaseBuild.buildingTitle",
      description: build.commitTitle ? null : "settings.updates.releaseBuild.description",
      etaAt: build.etaAt,
    };
  }
  if (build.status === "ready") {
    if (readyBuildInstalled(build, status)) return null;
    const installable = INSTALLABLE_PHASES.has(status.phase);
    return {
      build,
      tone: "success",
      icon: "ready",
      title: installable
        ? "settings.updates.releaseBuild.installableTitle"
        : "settings.updates.releaseBuild.readyTitle",
      description: installable
        ? "settings.updates.releaseBuild.installableDescription"
        : "settings.updates.releaseBuild.readyDescription",
      etaAt: null,
    };
  }
  return { build, ...TERMINAL_VIEWS[build.status], etaAt: null };
}
