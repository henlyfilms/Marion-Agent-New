import type {
  DesktopDiscoveredSshHost,
  DesktopSshEnvironmentBootstrap,
  DesktopSshEnvironmentEnsureOptions,
  DesktopSshEnvironmentTarget,
} from "@marion-code/contracts";
import * as SshAuth from "@marion-code/ssh/auth";
import { resolveSshTarget, targetConnectionKey } from "@marion-code/ssh/command";
import { discoverSshHosts } from "@marion-code/ssh/config";
import {
  installRemoteServer,
  MARION_SERVER_HOME,
  type RemoteInstallStage,
  type RemoteServerInstallation,
  SshUnsupportedHostError,
} from "@marion-code/ssh/install";
import { isProviderSignInPort } from "@marion-code/shared/providerSignInPorts";
import type { SshCommandError } from "@marion-code/ssh/errors";
import { carrySignInReturn } from "@marion-code/ssh/signInReturn";
import * as SshTunnel from "@marion-code/ssh/tunnel";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import { readServerBundle } from "./ServerBundle.ts";

const CATALOG_SECRET = "marion-servers-catalog";
const encoder = new TextEncoder();
const decoder = new TextDecoder();

export class MarionServersError extends Schema.TaggedError<MarionServersError>()(
  "MarionServersError",
  {
    message: Schema.String,
    /** Trying again cannot help until something changes on that computer. */
    problem: Schema.NullOr(Schema.String),
  },
) {}

export interface ServerProgress {
  readonly stage: RemoteInstallStage | "connecting" | "connected" | "failed";
  readonly update: RemoteServerInstallation["update"];
  readonly staysOn: boolean;
}

export interface MarionServersShape {
  readonly discover: Effect.Effect<ReadonlyArray<DesktopDiscoveredSshHost>, MarionServersError>;
  readonly resolve: (
    alias: string,
  ) => Effect.Effect<DesktopSshEnvironmentTarget, MarionServersError>;
  readonly ensure: (
    target: DesktopSshEnvironmentTarget,
    options?: DesktopSshEnvironmentEnsureOptions,
  ) => Effect.Effect<DesktopSshEnvironmentBootstrap, MarionServersError>;
  readonly release: (claim: string) => Effect.Effect<void>;
  readonly disconnect: (
    target: DesktopSshEnvironmentTarget,
  ) => Effect.Effect<void, MarionServersError>;
  /** Lets a sign-in page in this Mac's browser answer to a program that waits on `target`. */
  readonly signInReturn: (
    target: DesktopSshEnvironmentTarget,
    port: number,
  ) => Effect.Effect<void, MarionServersError>;
  readonly progress: (target: DesktopSshEnvironmentTarget) => Effect.Effect<ServerProgress | null>;
  readonly readCatalog: Effect.Effect<string | null, MarionServersError>;
  readonly writeCatalog: (
    catalog: string,
    claim?: string,
  ) => Effect.Effect<void, MarionServersError>;
}

/** The other computers that this Mac installs, starts and reaches through SSH. */
export class MarionServers extends Context.Service<MarionServers, MarionServersShape>()(
  "marion-code/servers/MarionServers",
) {}

const isUnsupportedHost = Schema.is(SshUnsupportedHostError);

export const serverProblem = (cause: unknown): string | null => {
  if (isUnsupportedHost(cause)) return cause.problem;
  const message = cause instanceof Error ? cause.message : String(cause);
  if (/identification has changed/iu.test(message)) return "host-key-changed";
  if (/permission denied \(|too many authentication failures/iu.test(message)) return "sign-in";
  return /host key verification failed/iu.test(message) ? "host-key" : null;
};

const toServersError = (cause: unknown) =>
  new MarionServersError({
    message: cause instanceof Error ? cause.message : String(cause),
    problem: serverProblem(cause),
  });

const make = Effect.gen(function* () {
  const manager = yield* SshTunnel.SshEnvironmentManager;
  const installations = yield* Installations;
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const context = yield* Effect.context<
    | Effect.Services<ReturnType<typeof manager.ensureEnvironment>>
    | ServerSecretStore.ServerSecretStore
  >();
  const progress = new Map<string, ServerProgress>();
  const locks = new Map<string, Semaphore.Semaphore>();
  const scope = yield* Effect.scope;
  const signInReturns = new Map<
    string,
    {
      readonly ready: Deferred.Deferred<void, SshCommandError>;
      readonly ended: Deferred.Deferred<void>;
      ending: boolean;
    }
  >();
  const lockFor = Effect.fnUntraced(function* (key: string) {
    const known = locks.get(key);
    if (known !== undefined) return known;
    const created = yield* Semaphore.make(1);
    const raced = locks.get(key) ?? created;
    locks.set(key, raced);
    return raced;
  });
  const note = (key: string, change: Partial<ServerProgress>) =>
    Effect.sync(() => {
      const previous = progress.get(key) ?? {
        stage: "checking",
        update: "ready",
        staysOn: true,
      };
      progress.set(key, { ...previous, ...change });
    });

  const ensure: MarionServersShape["ensure"] = Effect.fn("MarionServers.ensure")(
    function* (target, options) {
      const key = targetConnectionKey(target);
      const lock = yield* lockFor(key);
      return yield* lock.withPermits(1)(
        Effect.gen(function* () {
          const installation = yield* installRemoteServer(target, yield* readServerBundle(), {
            auth: { batchMode: "yes", interactiveAuth: false },
            onStage: (stage) => note(key, { stage }),
          });
          installations.set(key, installation);
          yield* note(key, {
            stage: "connecting",
            update: installation.update,
            staysOn: installation.staysOn,
          });
          const bootstrap = yield* manager.ensureEnvironment(target, options);
          yield* note(key, { stage: "connected" });
          return bootstrap;
        }).pipe(Effect.tapError(() => note(key, { stage: "failed" }))),
      );
    },
    Effect.mapError(toServersError),
    Effect.provide(context),
  );

  return MarionServers.of({
    discover: discoverSshHosts({}).pipe(Effect.mapError(toServersError), Effect.provide(context)),
    resolve: Effect.fn("MarionServers.resolve")(
      (alias) => resolveSshTarget(alias),
      Effect.mapError(toServersError),
      Effect.provide(context),
    ),
    ensure,
    release: Effect.fn("MarionServers.release")((claim) => manager.finishTunnelClaim(claim, false)),
    disconnect: Effect.fn("MarionServers.disconnect")(
      function* (target) {
        yield* manager.disconnectEnvironment(target);
        progress.delete(targetConnectionKey(target));
      },
      Effect.mapError(toServersError),
      Effect.provide(context),
    ),
    signInReturn: Effect.fn("MarionServers.signInReturn")(
      function* (target, port) {
        if (!isProviderSignInPort(port))
          return yield* new MarionServersError({
            message: "No known sign-in uses this port.",
            problem: null,
          });
        if (!installations.has(targetConnectionKey(target)))
          return yield* new MarionServersError({
            message: "That computer is not connected.",
            problem: null,
          });
        const key = `${targetConnectionKey(target)}:${port}`;
        for (;;) {
          const running = signInReturns.get(key);
          if (running === undefined) break;
          if (!running.ending) return yield* Deferred.await(running.ready);
          yield* Deferred.await(running.ended);
        }
        const carried = {
          ready: Deferred.makeUnsafe<void, SshCommandError>(),
          ended: Deferred.makeUnsafe<void>(),
          ending: false,
        };
        signInReturns.set(key, carried);
        const onEnding = Effect.sync(() => {
          carried.ending = true;
        });
        yield* carrySignInReturn(target, port, carried.ready, onEnding).pipe(
          Effect.ensuring(
            Effect.suspend(() => {
              signInReturns.delete(key);
              return Deferred.succeed(carried.ended, undefined);
            }),
          ),
          Effect.forkIn(scope),
        );
        yield* Deferred.await(carried.ready);
      },
      Effect.mapError(toServersError),
      Effect.provide(context),
    ),
    progress: Effect.fn("MarionServers.progress")((target) =>
      Effect.sync(() => progress.get(targetConnectionKey(target)) ?? null),
    ),
    readCatalog: secrets.get(CATALOG_SECRET).pipe(
      Effect.map((stored) =>
        Option.match(stored, { onNone: () => null, onSome: (bytes) => decoder.decode(bytes) }),
      ),
      Effect.mapError(toServersError),
    ),
    writeCatalog: Effect.fn("MarionServers.writeCatalog")(function* (catalog, claim) {
      yield* secrets.set(CATALOG_SECRET, encoder.encode(catalog));
      if (claim !== undefined) yield* manager.finishTunnelClaim(claim, true);
    }, Effect.mapError(toServersError)),
  });
});

class Installations extends Context.Service<Installations, Map<string, RemoteServerInstallation>>()(
  "marion-code/servers/MarionServers/Installations",
) {}

const layerManager = Layer.unwrap(
  Effect.map(Installations, (installations) =>
    SshTunnel.SshEnvironmentManager.layer({
      homeDirectory: MARION_SERVER_HOME,
      resolveCliRunnerFor: (target) =>
        Effect.sync(() => ({
          nodeScriptPath: installations.get(targetConnectionKey(target))?.nodeScriptPath ?? null,
        })),
    }),
  ),
);

export const layer = Layer.effect(MarionServers, make).pipe(
  Layer.provide(layerManager),
  Layer.provide(Layer.sync(Installations, () => new Map())),
  Layer.provide(SshAuth.SshPasswordPrompt.disabledLayer),
);
