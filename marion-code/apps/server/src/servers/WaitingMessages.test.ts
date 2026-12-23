import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  MessageId,
  ProviderInstanceId,
  ThreadId,
  type WaitingMessage,
} from "@marion-code/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import * as WaitingMessages from "./WaitingMessages.ts";

const message = (id: string, text = id): WaitingMessage => ({
  messageId: MessageId.make(id),
  commandId: CommandId.make(`command-${id}`),
  environmentId: EnvironmentId.make("laptop"),
  threadId: ThreadId.make("chat"),
  createdAt: "2026-12-22T00:00:00.000Z",
  text,
  draftText: text,
  attachments: [],
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "test" },
  titleSeed: text,
  runtimeMode: "full-access",
  interactionMode: "default",
  freshContext: false,
  tried: false,
  refusal: null,
});

const layerConfig = ServerConfig.layerTest(process.cwd(), { prefix: "waiting-messages-" }).pipe(
  Layer.provideMerge(NodeServices.layer),
);

/** Each use reads the files again, as after a restart. */
const waiting = <A, E>(
  use: (service: WaitingMessages.WaitingMessages["Service"]) => Effect.Effect<A, E>,
) =>
  Effect.flatMap(WaitingMessages.WaitingMessages, use).pipe(
    Effect.provide(Layer.fresh(WaitingMessages.layer)),
  );

it.layer(layerConfig)("waiting messages", (it) => {
  it.effect("keeps the order over a restart, also when one is changed or gone", () =>
    Effect.gen(function* () {
      assert.deepEqual(yield* waiting((service) => service.list), []);
      for (const id of ["z", "a", "m"]) yield* waiting((service) => service.save(message(id)));
      yield* waiting((service) => service.save({ ...message("z"), refusal: "No." }));
      const listed = yield* waiting((service) => service.list);
      assert.deepEqual(
        listed.map(({ messageId, refusal }) => [messageId, refusal]),
        [
          ["z", "No."],
          ["a", null],
          ["m", null],
        ],
      );
      yield* waiting((service) => service.remove(MessageId.make("a")));
      yield* waiting((service) => service.remove(MessageId.make("a")));
      yield* waiting((service) => service.save(message("b")));
      assert.deepEqual(
        (yield* waiting((service) => service.list)).map(({ messageId }) => messageId),
        ["z", "m", "b"],
      );
    }),
  );

  it.effect("still lists the others when one file is damaged, and keeps that file", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { stateDir } = yield* ServerConfig.ServerConfig;
      yield* waiting((service) => service.save(message("whole")));
      const damaged = path.join(stateDir, "waiting-messages", "damaged.json");
      yield* fileSystem.writeFileString(damaged, "{");
      const listed = yield* waiting((service) => service.list);
      assert.isTrue(listed.some(({ messageId }) => messageId === "whole"));
      assert.isTrue(yield* fileSystem.exists(damaged));
    }),
  );
});
