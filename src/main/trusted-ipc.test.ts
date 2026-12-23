// @vitest-environment node

import { IPC_ENDPOINTS } from "@marion/contracts/ipc";
import { describe, expect, it, vi } from "vitest";
import {
  handleTrusted,
  handleTrustedWithEvent,
  handleTrustedWithSender,
  type IpcCallRecord,
  invokeFromOwnComputer,
  invokeFromPhone,
  setIpcCallObserver,
} from "./trusted-ipc";
import { isTrustedRendererUrl } from "./trusted-renderer";

const { registrations, app } = vi.hoisted(() => ({
  app: { isPackaged: false },
  registrations: new Map<string, (event: unknown, ...arguments_: unknown[]) => unknown>(),
}));

vi.mock("electron", () => ({
  app,
  ipcMain: {
    handle(channel: string, listener: (event: unknown, ...arguments_: unknown[]) => unknown) {
      registrations.set(channel, listener);
    },
  },
}));

const TRUSTED_EVENT = { senderFrame: { url: "marion-app://app/index.html" } };
const UNTRUSTED_EVENT = { senderFrame: { url: "https://evil.example/index.html" } };

describe("trusted IPC renderer boundary", () => {
  it("accepts only the packaged Marion Agent application origin", () => {
    expect(isTrustedRendererUrl("marion-app://app/index.html", undefined)).toBe(true);
    expect(isTrustedRendererUrl("marion-app://other/index.html", undefined)).toBe(false);
    expect(isTrustedRendererUrl("https://app.example/index.html", undefined)).toBe(false);
    expect(isTrustedRendererUrl(null, undefined)).toBe(false);
  });

  it("ignores renderer overrides in the packaged app, even when passed explicitly", () => {
    const other = "https://other.example";
    vi.stubEnv("ELECTRON_RENDERER_URL", other);
    app.isPackaged = true;
    try {
      expect(isTrustedRendererUrl(other)).toBe(false);
      expect(isTrustedRendererUrl(other, other)).toBe(false);
      expect(isTrustedRendererUrl("marion-app://app/index.html")).toBe(true);
      expect(isTrustedRendererUrl("marion-app://other/")).toBe(false);
    } finally {
      app.isPackaged = false;
      vi.unstubAllEnvs();
    }
  });

  it("accepts only the configured development origin", () => {
    const developmentUrl = "http://localhost:5173";
    expect(isTrustedRendererUrl("http://localhost:5173/src/App.tsx", developmentUrl)).toBe(true);
    expect(isTrustedRendererUrl("http://localhost:4173/", developmentUrl)).toBe(false);
    expect(isTrustedRendererUrl("https://localhost:5173/", developmentUrl)).toBe(false);
  });
});

describe("trusted IPC wrappers", () => {
  it("rejects a request from an untrusted renderer without running the handler", () => {
    let handled = 0;
    handleTrusted("test:reject", () => {
      handled += 1;
    });

    expect(() => registrations.get("test:reject")?.(UNTRUSTED_EVENT)).toThrow(
      "Rejected IPC request from an untrusted renderer.",
    );
    expect(handled).toBe(0);
  });

  it("decodes the payload before the handler sees it", () => {
    handleTrusted(
      "test:accept",
      (value) => `decoded:${String(value)}`,
      (payload) => [payload],
    );

    expect(registrations.get("test:accept")?.(TRUSTED_EVENT, "one")).toEqual(["decoded:one"]);
  });

  it("does not run the handler when the decoder rejects the payload", () => {
    let handled = 0;
    handleTrusted(
      "test:bad-payload",
      () => {
        throw new Error("Invalid payload.");
      },
      () => {
        handled += 1;
      },
    );

    expect(() => registrations.get("test:bad-payload")?.(TRUSTED_EVENT, "one")).toThrow("Invalid payload.");
    expect(handled).toBe(0);
  });

  it("rejects an untrusted renderer before decoding anything it sent", () => {
    let decoded = 0;
    handleTrusted(
      "test:reject-before-decode",
      (value) => {
        decoded += 1;
        return value;
      },
      (payload) => payload,
    );

    expect(() => registrations.get("test:reject-before-decode")?.(UNTRUSTED_EVENT, "one")).toThrow(
      "Rejected IPC request from an untrusted renderer.",
    );
    expect(decoded).toBe(0);
  });

  it("rejects an untrusted renderer for the event-carrying wrapper too", () => {
    let handled = 0;
    handleTrustedWithEvent("test:reject-with-event", () => {
      handled += 1;
    });

    expect(() => registrations.get("test:reject-with-event")?.(UNTRUSTED_EVENT)).toThrow(
      "Rejected IPC request from an untrusted renderer.",
    );
    expect(handled).toBe(0);
  });

  it("hands the event and the decoded payload to the handler once the renderer is trusted", () => {
    handleTrustedWithEvent(
      "test:accept-with-event",
      (value) => `decoded:${String(value)}`,
      (event, payload) => [event, payload],
    );

    expect(registrations.get("test:accept-with-event")?.(TRUSTED_EVENT, "one")).toEqual([TRUSTED_EVENT, "decoded:one"]);
  });

  it("authorizes the sender before decoding a payload it sent", () => {
    const order: string[] = [];
    handleTrustedWithEvent(
      "test:authorized",
      () => {
        order.push("authorize");
        throw new Error("Rejected Dynamic Island IPC request outside the main renderer.");
      },
      (value) => {
        order.push("decode");
        return value;
      },
      (_event, payload) => payload,
    );

    expect(() => registrations.get("test:authorized")?.(TRUSTED_EVENT, "one")).toThrowError(
      "Rejected Dynamic Island IPC request outside the main renderer.",
    );
    expect(order).toEqual(["authorize"]);
  });
});

describe("trusted IPC error references", () => {
  it("keeps the message and names the error after its reference", async () => {
    handleTrusted("test:refused", () =>
      Promise.reject(Object.assign(new Error("The host is busy."), { reference: "signal/host_busy" })),
    );
    handleTrusted("test:secret", () => Promise.reject(new Error("Request failed with apiKey=sk-secret-value.")));

    const refused = await Promise.resolve(registrations.get("test:refused")?.(TRUSTED_EVENT)).catch((error) => error);
    expect(String(refused)).toBe("Error[ref:signal/host_busy]: The host is busy.");
    const secret = await Promise.resolve(registrations.get("test:secret")?.(TRUSTED_EVENT)).catch((error) => error);
    expect(String(secret)).toContain("apiKey=[redacted]");
    if (!(secret instanceof Error)) throw new Error("Expected a sanitized error.");
    expect(String(secret.stack)).not.toContain("sk-secret-value");
    expect(secret.cause).toBeUndefined();
  });

  it("redacts runtime failures, untyped rejections and references before forwarding", async () => {
    handleTrusted("test:typed", () => {
      throw new TypeError("apiKey=sk-secret-value");
    });
    expect(() => registrations.get("test:typed")?.(TRUSTED_EVENT)).toThrow(TypeError);
    expect(() => registrations.get("test:typed")?.(TRUSTED_EVENT)).toThrow("apiKey=[redacted]");
    handleTrusted("test:untyped", () => Promise.reject("apiKey=sk-secret-value"));
    await expect(registrations.get("test:untyped")?.(TRUSTED_EVENT)).rejects.toThrow("apiKey=[redacted]");
    handleTrusted("test:carried", () =>
      Promise.reject(Object.assign(new Error("apiKey=sk-secret-value"), { reference: "signal/host_busy" })),
    );
    const carried = await Promise.resolve(registrations.get("test:carried")?.(TRUSTED_EVENT)).catch((error) => error);
    expect(String(carried)).toBe("Error[ref:signal/host_busy]: apiKey=[redacted]");
    if (!(carried instanceof Error)) throw new Error("Expected an error reference.");
    expect(carried.cause).toBeUndefined();
  });

  it("still rejects an untrusted renderer before the handler runs", () => {
    let handled = 0;
    handleTrusted("test:refused-untrusted", () => {
      handled += 1;
      return Promise.reject(Object.assign(new Error("Busy."), { reference: "signal/host_busy" }));
    });
    expect(() => registrations.get("test:refused-untrusted")?.(UNTRUSTED_EVENT)).toThrow(
      "Rejected IPC request from an untrusted renderer.",
    );
    expect(handled).toBe(0);
  });
});

describe("trusted IPC call observer", () => {
  it("records the channel and outcome and returns the handler's own result or rejection", async () => {
    const calls: IpcCallRecord[] = [];
    setIpcCallObserver((call) => calls.push(call));
    handleTrusted(
      "test:observed",
      (value) => String(value),
      (payload) =>
        payload === "fail" ? Promise.reject(new Error("Handler failed.")) : Promise.resolve(`ok:${payload}`),
    );
    handleTrusted("test:observed-untrusted", () => "never");

    await expect(registrations.get("test:observed")?.(TRUSTED_EVENT, "apiKey=sk-secret-value")).resolves.toBe(
      "ok:apiKey=sk-secret-value",
    );
    await expect(registrations.get("test:observed")?.(TRUSTED_EVENT, "fail")).rejects.toThrow("Handler failed.");
    expect(() => registrations.get("test:observed-untrusted")?.(UNTRUSTED_EVENT)).toThrow(
      "Rejected IPC request from an untrusted renderer.",
    );
    setIpcCallObserver(null);

    expect(calls.map(({ name, outcome }) => ({ name, outcome }))).toEqual([
      { name: "test:observed", outcome: "ok" },
      { name: "test:observed", outcome: "error" },
    ]);
    expect(Object.keys(calls[0] ?? {}).sort()).toEqual(["durationMs", "name", "outcome"]);
  });
});

function phoneCall(channel: string, payload: unknown): Promise<string | null> {
  return new Promise((resolve, reject) =>
    invokeFromPhone(channel, payload, {
      done: (value) => resolve(typeof value === "string" ? value : null),
      failed: reject,
    }),
  );
}

describe("phone calls", () => {
  it("keeps privileged actions on the desktop and serves chat and approvals on the phone", async () => {
    for (const endpoint of [
      IPC_ENDPOINTS.mcpServers.saveMcpServer,
      IPC_ENDPOINTS.mcpServers.testMcpServer,
      IPC_ENDPOINTS.customAgents.save,
      IPC_ENDPOINTS.customAgents.check,
      IPC_ENDPOINTS.vault.reveal,
      IPC_ENDPOINTS.vault.hostReveal,
      IPC_ENDPOINTS.vault.reset,
      IPC_ENDPOINTS.maintenance.exportData,
    ]) {
      const handler = vi.fn(() => "desktop");
      handleTrusted(endpoint.channel, handler);
      await expect(phoneCall(endpoint.channel, null)).rejects.toMatchObject({ name: "PhoneChannelUnavailable" });
      expect(handler).not.toHaveBeenCalled();
      expect(registrations.get(endpoint.channel)?.(TRUSTED_EVENT)).toBe("desktop");
    }
    for (const endpoint of [IPC_ENDPOINTS.agent.sendMessage, IPC_ENDPOINTS.agent.respondToApproval]) {
      handleTrusted(endpoint.channel, () => "allowed");
      await expect(phoneCall(endpoint.channel, null)).resolves.toBe("allowed");
    }
  });

  it("run the same decoder and handler as the desktop window", async () => {
    handleTrusted(
      "test:phone-decoded",
      (value) => {
        if (typeof value !== "string") throw new Error("Text is required.");
        return value;
      },
      (payload) => `handled:${payload}`,
    );

    await expect(phoneCall("test:phone-decoded", "one")).resolves.toBe("handled:one");
    await expect(phoneCall("test:phone-decoded", 42)).rejects.toThrow("Text is required.");
  });

  it("refuse channels that no handler registered", async () => {
    await expect(phoneCall("test:phone-missing", null)).rejects.toThrow(
      "Rejected phone request for an unknown channel.",
    );
  });

  it("refuse handlers that need a desktop window sender", async () => {
    let handled = 0;
    handleTrustedWithEvent("test:phone-window-only", () => {
      handled += 1;
    });

    await expect(phoneCall("test:phone-window-only", null)).rejects.toMatchObject({ name: "PhoneChannelUnavailable" });
    expect(handled).toBe(0);
  });
});

describe("calls from the other computer of the owner", () => {
  const reply = () => ({ done: vi.fn(), failed: vi.fn() });

  it("runs a desktop-only channel of the selected computer for it, and never for a phone", () => {
    const { channel } = IPC_ENDPOINTS.vault.reveal;
    handleTrusted(channel, () => "secret");
    const own = reply();
    const phone = reply();
    invokeFromOwnComputer(channel, undefined, own);
    invokeFromPhone(channel, undefined, phone);
    expect(own.failed).not.toHaveBeenCalled();
    expect(phone.failed).toHaveBeenCalledOnce();
  });

  it("does not run a desktop-only channel that belongs to the Mac", () => {
    const { channel } = IPC_ENDPOINTS.computers.answerMacStep;
    handleTrusted(channel, () => "added");
    const own = reply();
    invokeFromOwnComputer(channel, undefined, own);
    expect(own.failed).toHaveBeenCalledOnce();
  });

  it("tells a handler that a phone has no window", async () => {
    handleTrustedWithSender("test:sender", String, (sender, payload) => [sender, payload]);
    const answer = { done: vi.fn(), failed: vi.fn() };
    invokeFromPhone("test:sender", "one", answer);
    await vi.waitFor(() => expect(answer.done).toHaveBeenCalled());
    expect(JSON.stringify(answer.done.mock.calls[0]?.[0])).toBe('[null,"one"]');
    expect(registrations.get("test:sender")?.({ ...TRUSTED_EVENT, sender: "window" }, "one")).toEqual([
      "window",
      "one",
    ]);
  });
});
