import { assert, it } from "@effect/vitest";
import { ProviderDriverKind, ThreadId } from "@marion-code/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ThreadHostLaunchOptions from "./ThreadHostLaunchOptions.ts";

const secrets = new Map<string, Uint8Array>();
let failWriteNumber = 0;
let writes = 0;

const layerSecrets = Layer.mock(ServerSecretStore.ServerSecretStore)({
  directory: undefined,
  get: (name) => Effect.sync(() => Option.fromUndefinedOr(secrets.get(name))),
  set: (name, value) =>
    Effect.gen(function* () {
      writes += 1;
      if (writes === failWriteNumber) {
        return yield* new ServerSecretStore.SecretStorePersistError({
          resource: name,
          cause: "The test refuses this write.",
        });
      }
      secrets.set(name, value);
    }),
  remove: (name) => Effect.sync(() => void secrets.delete(name)),
});

const layer = ThreadHostLaunchOptions.layer.pipe(
  Layer.provideMerge(layerSecrets),
  Layer.provideMerge(SqlitePersistence.layerMemory),
);

const server = (token: string) => ({
  enabled: true,
  transport: {
    type: "stdio" as const,
    command: "/usr/bin/true",
    args: [],
    env: [{ name: "TOKEN", value: token, sensitive: true }],
  },
});

it.layer(layer)("ThreadHostLaunchOptionsStore", (it) => {
  it.effect("removes the secrets it wrote when it cannot save the options", () =>
    Effect.gen(function* () {
      const store = yield* ThreadHostLaunchOptions.ThreadHostLaunchOptionsStore;
      const threadId = ThreadId.make("thread:host-options-failed");
      secrets.clear();
      writes = 0;
      failWriteNumber = 2;
      const failed = yield* store
        .set(threadId, { mcpServers: { first: server("one"), second: server("two") } })
        .pipe(Effect.flip);
      assert.equal(failed._tag, "ThreadHostLaunchOptionsError");
      assert.equal(writes, 2);
      assert.deepStrictEqual([...secrets.keys()], []);
      assert.isUndefined(yield* store.get(threadId));
    }),
  );

  it.effect("replaces the options of a saved thread and keeps its session folder", () =>
    Effect.gen(function* () {
      const store = yield* ThreadHostLaunchOptions.ThreadHostLaunchOptionsStore;
      const threadId = ThreadId.make("thread:host-options-updated");
      secrets.clear();
      writes = 0;
      failWriteNumber = 0;
      yield* ThreadHostLaunchOptions.updateHostLaunchOptions(store, threadId, {
        compactionWindowTokens: 100_000,
      });
      yield* store.set(threadId, { compactionWindowTokens: 100_000, sessionDirectory: "/tmp/s" });
      yield* ThreadHostLaunchOptions.updateHostLaunchOptions(store, threadId, {
        mcpServers: { first: server("one") },
        additionalDirectories: ["/tmp/a"],
      });
      assert.equal(writes, 1);
      const updated = yield* store.get(threadId);
      assert.deepStrictEqual(Object.keys(updated?.mcpServers ?? {}), ["first"]);
      assert.deepStrictEqual(updated?.additionalDirectories, ["/tmp/a"]);
      assert.isUndefined(updated?.compactionWindowTokens);
      assert.equal(updated?.sessionDirectory, "/tmp/s");
      yield* ThreadHostLaunchOptions.updateHostLaunchOptions(store, threadId, {
        additionalDirectories: ["/tmp/a"],
        mcpServers: { first: server("one") },
      });
      assert.equal(writes, 1);
      yield* ThreadHostLaunchOptions.updateHostLaunchOptions(store, threadId, {});
      assert.deepStrictEqual(yield* store.get(threadId), { sessionDirectory: "/tmp/s" });
      assert.deepStrictEqual([...secrets.keys()], []);
    }),
  );

  it.effect("keeps the secrets of options it saved before", () =>
    Effect.gen(function* () {
      const store = yield* ThreadHostLaunchOptions.ThreadHostLaunchOptionsStore;
      const threadId = ThreadId.make("thread:host-options-kept");
      secrets.clear();
      writes = 0;
      failWriteNumber = 0;
      yield* store.set(threadId, { mcpServers: { first: server("one") } });
      const saved = [...secrets.keys()];
      assert.lengthOf(saved, 1);
      failWriteNumber = 2;
      yield* store
        .set(threadId, { mcpServers: { first: server("one"), second: server("two") } })
        .pipe(Effect.flip);
      assert.deepStrictEqual([...secrets.keys()], saved);
      const kept = yield* store.get(threadId);
      assert.deepStrictEqual(
        kept?.mcpServers?.first?.transport.type === "stdio"
          ? kept.mcpServers.first.transport.env
          : undefined,
        [{ name: "TOKEN", value: "one", sensitive: true, valueRedacted: true }],
      );
    }),
  );

  it.effect("keeps the folder a session ran in apart from the host's inputs", () =>
    Effect.gen(function* () {
      const store = yield* ThreadHostLaunchOptions.ThreadHostLaunchOptionsStore;
      const threadId = ThreadId.make("thread:host-options-session");
      yield* store.set(threadId, { sessionDirectory: "/agents/claude-bot" });
      assert.deepStrictEqual(yield* store.get(threadId), {
        sessionDirectory: "/agents/claude-bot",
      });
      assert.deepStrictEqual(
        ThreadHostLaunchOptions.planHostLaunchOptions(ProviderDriverKind.make("claudeAgent"), {
          sessionDirectory: "/agents/claude-bot",
        }),
        { applied: [], notApplied: [] },
      );
    }),
  );

  it("gives the session folder only to the provider that resumes by folder", () => {
    const options = { sessionDirectory: "/agents/claude-bot" };
    const forDriver = (driver: string) =>
      ThreadHostLaunchOptions.hostLaunchOptionsForDriver(ProviderDriverKind.make(driver), options)
        ?.sessionDirectory;
    assert.strictEqual(forDriver("claudeAgent"), "/agents/claude-bot");
    assert.isUndefined(forDriver("codex"));
    assert.isUndefined(forDriver("opencode"));
  });
});
