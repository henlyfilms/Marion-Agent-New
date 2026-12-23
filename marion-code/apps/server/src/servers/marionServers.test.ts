import { SshUnsupportedHostError } from "@marion-code/ssh/install";
import { assert, describe, it } from "@effect/vitest";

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
});
