import {
  DEFAULT_SERVER_SETTINGS,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  SecretProviderId,
  SecretProviderKind,
  type ServerSettings,
} from "@marion-code/contracts";
import { it as effectIt } from "@effect/vitest";
import * as HostProcess from "@marion-code/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { describe, expect, it } from "vite-plus/test";
import { ServerSettingsService } from "../serverSettings.ts";
import {
  deriveProviderInstanceConfigMap,
  reconcileCurrentSettings,
  layerSettingsWatcher,
  seedEmbeddedProviderInstances,
} from "./ProviderInstanceRegistryHydration.ts";
import { ProviderInstanceRegistryMutator } from "./ProviderInstanceRegistryMutator.ts";

const projectId = ProjectId.make("project-a");
const instanceId = ProviderInstanceId.make("codex_work");

function settingsWith(overrides: Partial<ServerSettings>): ServerSettings {
  return { ...DEFAULT_SERVER_SETTINGS, ...overrides };
}

describe("deriveProviderInstanceConfigMap", () => {
  it("turns a machine-disabled instance on when a project enables it", () => {
    const settings = settingsWith({
      providerInstances: {
        [instanceId]: { driver: ProviderDriverKind.make("codex"), enabled: false },
      },
      projectSettingsOverrides: {
        [projectId]: { providerInstances: { [instanceId]: { enabled: true } } },
      },
    });

    const merged = deriveProviderInstanceConfigMap(settings);

    expect(merged[instanceId]).toEqual({ driver: ProviderDriverKind.make("codex"), enabled: true });
  });

  it("ignores a project override that disables an instance, leaving the machine's config in charge", () => {
    const settings = settingsWith({
      providerInstances: {
        [instanceId]: { driver: ProviderDriverKind.make("codex"), enabled: true },
      },
      projectSettingsOverrides: {
        [projectId]: { providerInstances: { [instanceId]: { enabled: false } } },
      },
    });

    const merged = deriveProviderInstanceConfigMap(settings);

    expect(merged[instanceId]).toBe(settings.providerInstances[instanceId]);
  });
});

describe("reconcileCurrentSettings", () => {
  effectIt.effect("applies settings that were saved while it reconciled", () =>
    Effect.gen(function* () {
      const withCodex = (enabled: boolean) =>
        settingsWith({
          providerInstances: {
            [instanceId]: { driver: ProviderDriverKind.make("codex"), enabled },
          },
        });
      let current = withCodex(false);
      const applied: Array<boolean | undefined> = [];
      yield* reconcileCurrentSettings(
        {
          reconcile: (configMap) =>
            Effect.sync(() => {
              applied.push(configMap[instanceId]?.enabled);
              current = withCodex(true);
            }),
          reloadSecrets: () => Effect.void,
          rebuild: () => Effect.void,
          applySecret: () => Effect.succeed([]),
        },
        Effect.sync(() => current),
      );
      expect(applied).toEqual([false, true]);
    }),
  );
});

describe("layerSettingsWatcher", () => {
  const provider = (label: string) => ({
    [SecretProviderId.make("personal")]: {
      kind: SecretProviderKind.make("one_password"),
      label,
      config: { account: "my" },
    },
  });

  const watch = (initial: ServerSettings | undefined) =>
    Effect.gen(function* () {
      const changes = yield* Queue.unbounded<ServerSettings>();
      const reconciled = yield* Queue.unbounded<void>();
      let reloads = 0;
      const mutator = Layer.succeed(ProviderInstanceRegistryMutator, {
        reconcile: () => Queue.offer(reconciled, undefined),
        reloadSecrets: () => Effect.sync(() => void reloads++),
        rebuild: () => Effect.void,
        applySecret: () => Effect.succeed([]),
      });
      yield* Layer.build(
        layerSettingsWatcher(Stream.fromQueue(changes), initial).pipe(Layer.provide(mutator)),
      );
      return {
        reloads: () => reloads,
        // Changes run one at a time, so the repeat's reconcile means the first one's reload decision is done.
        change: (settings: ServerSettings) =>
          Queue.offerAll(changes, [settings, settings]).pipe(
            Effect.andThen(Queue.take(reconciled)),
            Effect.andThen(Queue.take(reconciled)),
          ),
      };
    });

  effectIt.effect(
    "retries unreadable secrets when a secret provider changes, not when it is renamed",
    () =>
      Effect.gen(function* () {
        const settings = yield* ServerSettingsService;
        const { reloads, change } = yield* watch(yield* settings.getSettings);

        yield* change(yield* settings.updateSettings({ secretProviders: provider("Personal") }));
        expect(reloads()).toBe(1);

        // A label is not read by any vault, so renaming a provider retries nothing.
        yield* change(yield* settings.updateSettings({ secretProviders: provider("Renamed") }));
        expect(reloads()).toBe(1);
      }).pipe(Effect.scoped, Effect.provide(ServerSettingsService.layerTest())),
  );
});

describe("seedEmbeddedProviderInstances", () => {
  const antigravity = ProviderInstanceId.make("antigravity");
  const opencode = ProviderInstanceId.make("opencode");

  effectIt.effect("turns Antigravity and OpenCode on inside Marion Agent", () =>
    Effect.gen(function* () {
      const settings = yield* ServerSettingsService;
      yield* seedEmbeddedProviderInstances();
      const instances = (yield* settings.getSettings).providerInstances;
      expect(instances[antigravity]).toEqual({
        driver: ProviderDriverKind.make("antigravity"),
        enabled: true,
      });
      expect(instances[opencode]).toEqual({
        driver: ProviderDriverKind.make("opencode"),
        enabled: true,
      });
    }).pipe(
      Effect.provideService(HostProcess.Environment, { MARION_CODE_EMBEDDED: "1" }),
      Effect.provide(ServerSettingsService.layerTest()),
    ),
  );

  effectIt.effect("keeps a provider the user turned off", () =>
    Effect.gen(function* () {
      const settings = yield* ServerSettingsService;
      yield* settings.updateProviderInstance({
        operation: "upsert",
        instanceId: opencode,
        instance: { driver: ProviderDriverKind.make("opencode"), enabled: false },
      });
      yield* seedEmbeddedProviderInstances();
      const instances = (yield* settings.getSettings).providerInstances;
      expect(instances[opencode]?.enabled).toBe(false);
      expect(instances[antigravity]?.enabled).toBe(true);
    }).pipe(
      Effect.provideService(HostProcess.Environment, { MARION_CODE_EMBEDDED: "1" }),
      Effect.provide(ServerSettingsService.layerTest()),
    ),
  );

  effectIt.effect("changes nothing outside Marion Agent", () =>
    Effect.gen(function* () {
      const settings = yield* ServerSettingsService;
      yield* seedEmbeddedProviderInstances();
      const instances = (yield* settings.getSettings).providerInstances;
      expect(instances[antigravity]).toBeUndefined();
      expect(instances[opencode]).toBeUndefined();
    }).pipe(
      Effect.provideService(HostProcess.Environment, {}),
      Effect.provide(ServerSettingsService.layerTest()),
    ),
  );
});
