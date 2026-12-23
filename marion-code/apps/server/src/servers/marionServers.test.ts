import { SshUnsupportedHostError } from "@marion-code/ssh/install";
import * as NetService from "@marion-code/shared/Net";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { FetchHttpClient } from "effect/http";
import * as Layer from "effect/Layer";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as MarionServers from "./MarionServers.ts";
import { serverProblem } from "./MarionServers.ts";
import { isHostWindow } from "./marionServersHttp.ts";

describe("Marion servers", () => {
  it("answers only the window inside Marion Agent", () => {
    const window = {
      origin: "http://127.0.0.1:24757",
      host: "127.0.0.1:24757",
      sessionId: "dev-auth-1",
      phone: undefined,
    };
    assert.isTrue(isHostWindow(window));
    assert.isTrue(isHostWindow({ ...window, origin: undefined }));
    assert.isFalse(isHostWindow({ ...window, origin: "https://example.com" }));
    assert.isFalse(isHostWindow({ ...window, origin: "http://127.0.0.1:3000" }));
    assert.isFalse(isHostWindow({ ...window, sessionId: "phone-1" }));
    assert.isFalse(isHostWindow({ ...window, sessionId: null }));
    assert.isFalse(isHostWindow({ ...window, phone: "1" }));
  });

  it("tells a problem that stays from a computer that is only away", () => {
    assert.equal(
      serverProblem(new SshUnsupportedHostError({ problem: "node", detail: "" })),
      "node",
    );
    assert.equal(serverProblem(new Error("henly@g14: Permission denied (publickey).")), "sign-in");
    assert.equal(serverProblem(new Error("Host key verification failed.")), "host-key");
    assert.equal(
      serverProblem(new Error("WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!")),
      "host-key-changed",
    );
    assert.isNull(serverProblem(new Error("mkdir: cannot create directory: Permission denied")));
    assert.isNull(serverProblem(new Error("connect to host g14 port 22: Operation timed out")));
  });

  it.effect("carries a sign-in only on the ports that Claude and Codex use", () =>
    Effect.gen(function* () {
      const servers = yield* MarionServers.MarionServers;
      const target = { alias: "g14", hostname: "g14", username: null, port: null };
      const answerFor = (port: number) =>
        Effect.map(Effect.flip(servers.signInReturn(target, port)), (error) => error.message);
      for (const port of [1454, 1456, 3000, 5432, 8080, 32_767, 65_536])
        assert.equal(yield* answerFor(port), "No known sign-in uses this port.", String(port));
      for (const port of [1455, 1457, 32_768, 44_389, 65_535])
        assert.equal(yield* answerFor(port), "That computer is not connected.", String(port));
    }).pipe(
      Effect.provide(
        MarionServers.layer.pipe(
          Layer.provide(ServerSecretStore.layer),
          Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "marion-servers-" })),
          Layer.provide(NetService.layer),
          Layer.provide(FetchHttpClient.layer),
          Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    ),
  );
});
