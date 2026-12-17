import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import {
  DEFAULT_LINUX_COMPUTER_SETTINGS,
  LINUX_COMPUTER_SHARE_FOLDER,
  type LinuxComputerAgentView,
  type LinuxComputerControl,
  type LinuxComputerFrame,
  type LinuxComputerImageState,
  type LinuxComputerLeftover,
  type LinuxComputerOverview,
  type LinuxComputerSettings,
  type SetLinuxComputerSettingsInput,
} from "@marion/contracts/ipc";
import { isBoolean, isDynamicRecord } from "@marion/contracts/runtime-values";
import { sourceText } from "@marion/i18n/source";
import { createMarionLogger, redactText } from "@marion/logging";
import { Effect, Schema } from "effect";
import type { LinuxComputerToolsHost } from "../backend/agent/linux-computer-tools";
import { isComputerAgentId, isShareFolderPath } from "../backend/linux-computer/computer-rules";
import type { ComputerFailed, ComputerRuntimeShape } from "../backend/linux-computer/computer-runtime";
import type { DockerCli } from "../backend/linux-computer/docker-cli";
import { dockerImageReady, dockerVolumeCreatedAt, dockerVolumes } from "../backend/linux-computer/docker-runtime";
import { IdleHibernation } from "../backend/linux-computer/idle-hibernation";
import { type TeachLinuxProbe, teachLinuxProbe } from "../backend/task-teach/teach-linux-probe";
import { PreferenceStore } from "./preference-file";

export const LINUX_COMPUTER_SETTINGS_FILE = "marion-linux-computers-v1.json";
const LINUX_COMPUTER_SWEEP_MS = 60_000;
export const LINUX_COMPUTER_VIEWER_WINDOW_MS = 5000;
const BUILD_TIMEOUT_MS = 30 * 60_000;
const PROGRESS_LIMIT = 200;
const ERROR_LIMIT = 500;

const logger = createMarionLogger("linux-computer");

interface DeletedLinuxComputerAgent {
  name: string;
  deletedAt: number;
}

export interface StoredLinuxComputers {
  agents: Record<string, LinuxComputerSettings>;
  deleted?: Record<string, DeletedLinuxComputerAgent>;
}

const DELETED_NAME_LIMIT = 200;

function decodeDeletedAgents(value: unknown): Record<string, DeletedLinuxComputerAgent> {
  if (!isDynamicRecord(value)) return {};
  const deleted: Record<string, DeletedLinuxComputerAgent> = {};
  for (const [agentId, entry] of Object.entries(value)) {
    if (!isComputerAgentId(agentId) || !isDynamicRecord(entry)) continue;
    if (typeof entry.name !== "string" || typeof entry.deletedAt !== "number" || !Number.isFinite(entry.deletedAt))
      continue;
    deleted[agentId] = { name: entry.name.slice(0, DELETED_NAME_LIMIT), deletedAt: entry.deletedAt };
  }
  return deleted;
}

export function decodeLinuxComputersFile(parsed: unknown): StoredLinuxComputers | null {
  if (!isDynamicRecord(parsed) || parsed.version !== 1 || !isDynamicRecord(parsed.agents)) return null;
  const agents: Record<string, LinuxComputerSettings> = {};
  for (const [agentId, value] of Object.entries(parsed.agents)) {
    if (!isComputerAgentId(agentId) || !isDynamicRecord(value)) continue;
    agents[agentId] = {
      enabled: isBoolean(value.enabled) ? value.enabled : false,
      alwaysOn: isBoolean(value.alwaysOn) ? value.alwaysOn : false,
    };
  }
  return { agents, deleted: decodeDeletedAgents(parsed.deleted) };
}

export function linuxComputerOwner(userDataPath: string): string {
  return createHash("sha256").update(userDataPath).digest("hex").slice(0, 16);
}

export function linuxComputersStore(path: string): PreferenceStore<StoredLinuxComputers> {
  return new PreferenceStore({ path, defaultValue: { agents: {} }, decode: decodeLinuxComputersFile });
}

export class LinuxComputerFailed extends Schema.TaggedError<LinuxComputerFailed>()("LinuxComputerFailed", {
  cause: Schema.Defect(),
}) {}

function refused(message: string): LinuxComputerFailed {
  return new LinuxComputerFailed({ cause: new Error(message) });
}

const fromComputer = (failure: ComputerFailed) => refused(failure.message);

export interface LinuxComputerAgentSource {
  id: string;
  workspacePath: string;
}

export interface LinuxComputerServiceOptions {
  settings: PreferenceStore<StoredLinuxComputers>;
  owner: string;
  claimsUnmarkedDisks: boolean;
  runtime: ComputerRuntimeShape;
  cli: DockerCli;
  image: string;
  imageSource: string;
  agents(): readonly LinuxComputerAgentSource[];
  changed(overview: LinuxComputerOverview): void;
  now?: (() => number) | undefined;
  observeControl?:
    | ((agentId: string, control: LinuxComputerControl, probe: TeachLinuxProbe | null) => void)
    | undefined;
  teachProbe?: ((agentId: string) => boolean) | undefined;
  sweepMs?: number | undefined;
  idle?: IdleHibernation | undefined;
}

export function shareFolderFor(workspacePath: string): string | null {
  if (!isAbsolute(workspacePath)) return null;
  const folder = join(workspacePath, LINUX_COMPUTER_SHARE_FOLDER);
  return isShareFolderPath(folder) ? folder : null;
}

export class LinuxComputerService {
  readonly #options: LinuxComputerServiceOptions;
  readonly #now: () => number;
  readonly #idle: IdleHibernation;
  readonly #viewerSeen = new Map<string, number>();
  readonly #inFlight = new Map<string, number>();
  #image: LinuxComputerImageState = "unknown";
  #progress: string | null = null;
  #buildError: string | null = null;
  #timer: NodeJS.Timeout | null = null;
  #sweeping = false;

  constructor(options: LinuxComputerServiceOptions) {
    this.#options = options;
    this.#now = options.now ?? Date.now;
    this.#idle = options.idle ?? new IdleHibernation();
  }

  get toolsHost(): LinuxComputerToolsHost {
    return {
      runtime: this.#options.runtime,
      enabled: (agentId) => this.#agent(agentId) !== null && this.settings(agentId).enabled,
      begin: (agentId) => {
        this.#inFlight.set(agentId, (this.#inFlight.get(agentId) ?? 0) + 1);
        this.#idle.touch(agentId, this.#now());
      },
      end: (agentId) => {
        const left = (this.#inFlight.get(agentId) ?? 1) - 1;
        if (left > 0) this.#inFlight.set(agentId, left);
        else this.#inFlight.delete(agentId);
        this.#idle.touch(agentId, this.#now());
      },
    };
  }

  shareFolder(agentId: string): Effect.Effect<string | null> {
    const agent = this.#agent(agentId);
    const folder = agent ? shareFolderFor(agent.workspacePath) : null;
    if (folder === null) return Effect.succeed(null);
    return Effect.tryPromise(() => mkdir(folder, { recursive: true })).pipe(
      Effect.as<string | null>(folder),
      Effect.catch(() => Effect.succeed<string | null>(null)),
    );
  }

  viewerOpen(agentId: string): boolean {
    const seen = this.#viewerSeen.get(agentId);
    return (
      this.#agent(agentId) !== null &&
      this.settings(agentId).enabled &&
      seen !== undefined &&
      this.#now() - seen <= LINUX_COMPUTER_VIEWER_WINDOW_MS
    );
  }

  settings(agentId: string): LinuxComputerSettings {
    return this.#options.settings.get().agents[agentId] ?? DEFAULT_LINUX_COMPUTER_SETTINGS;
  }

  #agent(agentId: string): LinuxComputerAgentSource | null {
    return this.#options.agents().find((agent) => agent.id === agentId) ?? null;
  }

  readonly overview = Effect.fn("LinuxComputerService.overview")(function* (this: LinuxComputerService) {
    const docker = yield* this.#options.runtime.docker();
    if (this.#image !== "building" && docker === "found") {
      const ready = yield* dockerImageReady(this.#options.cli, this.#options.image);
      this.#image = ready ? "ready" : this.#image === "failed" ? "failed" : "missing";
    }
    const overview: LinuxComputerOverview = {
      docker,
      image: docker === "found" ? this.#image : this.#image === "building" ? "building" : "unknown",
      imageName: this.#options.image,
      progress: this.#progress,
      error: this.#buildError,
      leftovers: docker === "found" ? yield* this.#leftovers() : [],
    };
    return overview;
  });

  #ownLeftoverVolumes() {
    const known = new Set(this.#options.agents().map((agent) => agent.id));
    const deleted = this.#options.settings.get().deleted ?? {};
    const isOwn = (volume: { agentId: string; owner: string | null }) =>
      volume.owner === null
        ? this.#options.claimsUnmarkedDisks || deleted[volume.agentId] !== undefined
        : volume.owner === this.#options.owner;
    return dockerVolumes(this.#options.cli).pipe(
      Effect.map((volumes) => volumes.filter((volume) => !known.has(volume.agentId) && isOwn(volume))),
    );
  }

  #leftovers(): Effect.Effect<LinuxComputerLeftover[]> {
    const deleted = this.#options.settings.get().deleted ?? {};
    return this.#ownLeftoverVolumes().pipe(
      Effect.flatMap((volumes) =>
        dockerVolumeCreatedAt(
          this.#options.cli,
          volumes.map((volume) => volume.name),
        ).pipe(
          Effect.catch((failure) =>
            Effect.sync(() => {
              logger.warn("Could not read the dates of the Linux computer disks.", { error: failure._tag });
              return new Map<string, number>();
            }),
          ),
          Effect.map((created) =>
            volumes.map(
              (volume): LinuxComputerLeftover => ({
                agentId: volume.agentId,
                volume: volume.name,
                agentName: deleted[volume.agentId]?.name ?? null,
                deletedAt: deleted[volume.agentId]?.deletedAt ?? null,
                createdAt: created.get(volume.name) ?? null,
              }),
            ),
          ),
        ),
      ),
      Effect.catch((failure) =>
        Effect.sync(() => {
          logger.warn("Could not list the Linux computer disks.", { error: failure._tag });
          return [];
        }),
      ),
    );
  }

  #announce(): void {
    Effect.runFork(
      this.overview().pipe(
        Effect.tap((overview) => Effect.sync(() => this.#options.changed(overview))),
        Effect.catchCause(() => Effect.void),
      ),
    );
  }

  readonly buildImage = Effect.fn("LinuxComputerService.buildImage")(function* (this: LinuxComputerService) {
    if (this.#image === "building") return yield* this.overview();
    const docker = yield* this.#options.runtime.docker();
    if (docker === "missing") return yield* refused(sourceText("error.computerUse.linuxDockerMissing"));
    if (docker === "not-running") return yield* refused(sourceText("error.computerUse.linuxDockerDown"));
    if (!existsSync(join(this.#options.imageSource, "Dockerfile")))
      return yield* refused(sourceText("error.computerUse.linuxImageSourceMissing"));
    this.#image = "building";
    this.#progress = null;
    this.#buildError = null;
    Effect.runFork(this.#build());
    return yield* this.overview();
  });

  #build() {
    let lastAnnounce = 0;
    return this.#options.cli
      .run(["build", "--pull", "--tag", this.#options.image, this.#options.imageSource], {
        timeoutMs: BUILD_TIMEOUT_MS,
        onOutput: (text) => {
          const line = text
            .split("\n")
            .map((part) => part.trim())
            .findLast((part) => part.length > 0);
          if (!line) return;
          this.#progress = redactText(line).slice(0, PROGRESS_LIMIT);
          if (this.#now() - lastAnnounce < 1000) return;
          lastAnnounce = this.#now();
          this.#announce();
        },
      })
      .pipe(
        Effect.tap((result) =>
          Effect.sync(() => {
            this.#image = result.exitCode === 0 ? "ready" : "failed";
            this.#buildError =
              result.exitCode === 0
                ? null
                : sourceText("error.computerUse.linuxImageBuildFailed", {
                    detail: redactText(
                      result.timedOut ? "timeout" : result.stderr.trim().split("\n").slice(-3).join(" "),
                    ).slice(-ERROR_LIMIT),
                  });
            this.#progress = null;
          }),
        ),
        Effect.catch(() =>
          Effect.sync(() => {
            this.#image = "failed";
            this.#buildError = sourceText("error.computerUse.linuxDockerMissing");
          }),
        ),
        Effect.ensuring(Effect.sync(() => this.#announce())),
      );
  }

  readonly removeLeftover = Effect.fn("LinuxComputerService.removeLeftover")(function* (
    this: LinuxComputerService,
    agentId: string,
  ) {
    if (this.#agent(agentId) !== null) return yield* refused(sourceText("error.computerUse.linuxLeftoverInUse"));
    const own = yield* this.#ownLeftoverVolumes().pipe(
      Effect.mapError(() => refused(sourceText("error.computerUse.linuxDockerDown"))),
    );
    if (!own.some((volume) => volume.agentId === agentId))
      return yield* refused(sourceText("error.computerUse.linuxLeftoverNotOwn"));
    yield* this.#options.runtime.remove(agentId, { volume: true }).pipe(Effect.mapError(fromComputer));
    if (this.#options.settings.get().deleted?.[agentId] !== undefined)
      yield* this.#options.settings
        .update((stored) => ({
          ...stored,
          deleted: Object.fromEntries(Object.entries(stored.deleted ?? {}).filter(([id]) => id !== agentId)),
        }))
        .pipe(
          Effect.catch((failure) =>
            Effect.sync(() =>
              logger.warn("Could not forget a removed Linux computer disk.", { agentId, error: failure._tag }),
            ),
          ),
        );
    return yield* this.overview();
  });

  readonly agentView = Effect.fn("LinuxComputerService.agentView")(function* (
    this: LinuxComputerService,
    agentId: string,
  ) {
    const agent = this.#agent(agentId);
    const settings = this.settings(agentId);
    const status =
      agent && settings.enabled
        ? yield* this.#options.runtime.status(agentId)
        : { state: "absent" as const, error: null };
    const view: LinuxComputerAgentView = {
      agentId,
      settings,
      state: status.state,
      error: status.error,
      shareFolder: agent ? shareFolderFor(agent.workspacePath) : null,
    };
    return view;
  });

  readonly setSettings = Effect.fn("LinuxComputerService.setSettings")(function* (
    this: LinuxComputerService,
    input: SetLinuxComputerSettingsInput,
  ) {
    if (this.#agent(input.agentId) === null) return yield* refused(sourceText("error.computerUse.linuxInvalidAgent"));
    const current = this.settings(input.agentId);
    const next: LinuxComputerSettings = {
      enabled: input.enabled ?? current.enabled,
      alwaysOn: input.alwaysOn ?? current.alwaysOn,
    };
    yield* this.#options.settings
      .update((stored) => ({ ...stored, agents: { ...stored.agents, [input.agentId]: next } }))
      .pipe(Effect.mapError(() => refused(sourceText("error.computerUse.linuxSettingsSaveFailed"))));
    if (current.enabled && !next.enabled)
      yield* this.#options.runtime.hibernate(input.agentId).pipe(Effect.catch(() => Effect.void));
    return yield* this.agentView(input.agentId);
  });

  #requireEnabled(agentId: string): Effect.Effect<void, LinuxComputerFailed> {
    if (this.#agent(agentId) === null) return Effect.fail(refused(sourceText("error.computerUse.linuxInvalidAgent")));
    if (!this.settings(agentId).enabled) return Effect.fail(refused(sourceText("error.computerUse.linuxOff")));
    return Effect.void;
  }

  readonly wake = Effect.fn("LinuxComputerService.wake")(function* (this: LinuxComputerService, agentId: string) {
    yield* this.#requireEnabled(agentId);
    yield* this.#options.runtime.ensure(agentId).pipe(Effect.mapError(fromComputer));
    this.#idle.touch(agentId, this.#now());
    return yield* this.agentView(agentId);
  });

  readonly hibernate = Effect.fn("LinuxComputerService.hibernate")(function* (
    this: LinuxComputerService,
    agentId: string,
  ) {
    yield* this.#options.runtime.hibernate(agentId).pipe(Effect.mapError(fromComputer));
    this.#idle.forget(agentId);
    return yield* this.agentView(agentId);
  });

  readonly frame = Effect.fn("LinuxComputerService.frame")(function* (this: LinuxComputerService, agentId: string) {
    if (this.#agent(agentId) === null || !this.settings(agentId).enabled) return null;
    const status = yield* this.#options.runtime.status(agentId);
    if (status.state !== "running") return null;
    const shot = yield* this.#options.runtime.screenshot(agentId).pipe(Effect.mapError(fromComputer));
    this.#viewerSeen.set(agentId, this.#now());
    const frame: LinuxComputerFrame = {
      agentId,
      imageUrl: `data:image/jpeg;base64,${Buffer.from(shot.jpeg).toString("base64")}`,
      width: shot.width,
      height: shot.height,
      capturedAt: this.#now(),
    };
    return frame;
  });

  readonly control = Effect.fn("LinuxComputerService.control")(function* (
    this: LinuxComputerService,
    agentId: string,
    control: LinuxComputerControl,
  ) {
    yield* this.#requireEnabled(agentId);
    const seen = this.#viewerSeen.get(agentId);
    if (seen === undefined || this.#now() - seen > LINUX_COMPUTER_VIEWER_WINDOW_MS)
      return yield* refused(sourceText("error.computerUse.linuxControlHidden"));
    const { runtime } = this.#options;
    const probe =
      control.kind === "click" && this.#options.teachProbe?.(agentId)
        ? yield* teachLinuxProbe(runtime, agentId, control.x, control.y)
        : null;
    const action =
      control.kind === "click"
        ? runtime.click(agentId, control)
        : control.kind === "type"
          ? runtime.type(agentId, control.text)
          : control.kind === "key"
            ? runtime.key(agentId, control.keys)
            : runtime.scroll(agentId, control);
    yield* action.pipe(Effect.mapError(fromComputer));
    this.#options.observeControl?.(agentId, control, probe);
    this.#idle.touch(agentId, this.#now());
  });

  readonly sweep = Effect.fn("LinuxComputerService.sweep")(function* (this: LinuxComputerService) {
    if (this.#sweeping) return [];
    this.#sweeping = true;
    try {
      if ((yield* this.#options.runtime.docker()) !== "found") return [];
      const running = yield* this.#options.runtime.running().pipe(Effect.catch(() => Effect.succeed<string[]>([])));
      const due = this.#idle.due({
        running,
        now: this.#now(),
        alwaysOn: (agentId) => this.#agent(agentId) !== null && this.settings(agentId).alwaysOn,
        busy: (agentId) => this.#inFlight.has(agentId),
      });
      for (const agentId of due) {
        logger.info("Hibernating an idle Linux computer.", { agentId });
        yield* this.#options.runtime.hibernate(agentId).pipe(
          Effect.tap(() => Effect.sync(() => this.#idle.forget(agentId))),
          Effect.catch((failure) =>
            Effect.sync(() => {
              logger.warn("Could not hibernate a Linux computer.", { agentId, error: failure.message });
              this.#idle.touch(agentId, this.#now());
            }),
          ),
        );
      }
      return due;
    } finally {
      this.#sweeping = false;
    }
  });

  start(): void {
    if (this.#timer) return;
    this.#timer = setInterval(() => {
      Effect.runFork(this.sweep().pipe(Effect.catchCause(() => Effect.void)));
    }, this.#options.sweepMs ?? LINUX_COMPUTER_SWEEP_MS);
    this.#timer.unref?.();
  }

  readonly agentDeleted = Effect.fn("LinuxComputerService.agentDeleted")(function* (
    this: LinuxComputerService,
    agentId: string,
    agentName: string,
  ) {
    this.#idle.forget(agentId);
    this.#viewerSeen.delete(agentId);
    if (!isComputerAgentId(agentId)) return;
    yield* this.#options.runtime
      .remove(agentId, { volume: false })
      .pipe(
        Effect.catch((failure) =>
          Effect.sync(() =>
            logger.warn("Could not remove a deleted agent's Linux computer.", { agentId, error: failure.message }),
          ),
        ),
      );
    if (this.#options.settings.get().agents[agentId] === undefined) return;
    const deletedAt = this.#now();
    yield* this.#options.settings
      .update((stored) => ({
        agents: Object.fromEntries(Object.entries(stored.agents).filter(([id]) => id !== agentId)),
        deleted: {
          ...stored.deleted,
          [agentId]: { name: agentName.slice(0, DELETED_NAME_LIMIT), deletedAt },
        },
      }))
      .pipe(
        Effect.catch((failure) =>
          Effect.sync(() =>
            logger.warn("Could not save the Linux computer settings of a deleted agent.", {
              agentId,
              error: failure._tag,
            }),
          ),
        ),
      );
    this.#announce();
  });

  dispose(): Promise<void> {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
    return Effect.runPromise(
      this.#options.runtime.docker().pipe(
        Effect.andThen((docker) => (docker === "found" ? this.#options.runtime.stopAll() : Effect.void)),
        Effect.catch((failure) =>
          Effect.sync(() => logger.warn("Could not stop the Linux computers.", { error: failure.message })),
        ),
      ),
    );
  }
}
