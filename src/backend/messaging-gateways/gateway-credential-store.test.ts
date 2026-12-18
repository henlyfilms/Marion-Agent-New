import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GatewayCredentialStore } from "./gateway-credential-store";

let folder = "";
let locked = false;
const cipher = {
  encrypt: (value: string) => Buffer.from(value, "utf8"),
  decrypt: (value: Buffer) => {
    if (locked) throw new Error("The keychain is locked.");
    return value.toString("utf8");
  },
};

describe("GatewayCredentialStore", () => {
  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), "marion-gateway-credentials-"));
    locked = false;
    const store = new GatewayCredentialStore(join(folder, "credentials.json"), cipher);
    await store.load();
    await store.set("gateway:telegram", { token: "first-app-token" });
  });

  afterEach(async () => {
    await rm(folder, { recursive: true, force: true });
  });

  it("reads the file again before a change, so a short keychain problem loses no sign-in", async () => {
    const store = new GatewayCredentialStore(join(folder, "credentials.json"), cipher);
    locked = true;
    expect(await store.load()).toBe(false);
    locked = false;
    await store.set("gateway:slack", { token: "second-app-token" });
    const reopened = new GatewayCredentialStore(join(folder, "credentials.json"), cipher);
    expect(await reopened.load()).toBe(true);
    expect(reopened.get("gateway:telegram")).toEqual({ token: "first-app-token" });
    expect(reopened.get("gateway:slack")).toEqual({ token: "second-app-token" });
    expect(await readdir(folder)).toEqual(["credentials.json"]);
  });

  it("keeps a copy of a file that it cannot read before it writes a new one", async () => {
    const path = join(folder, "credentials.json");
    const before = await readFile(path, "utf8");
    const store = new GatewayCredentialStore(path, cipher);
    locked = true;
    expect(await store.load()).toBe(false);
    await store.set("gateway:slack", { token: "second-app-token" });
    expect(store.unreadable()).toBe(false);
    const copy = (await readdir(folder)).find((name) => name.startsWith("credentials.json.unreadable-"));
    expect(copy).toBeDefined();
    expect(await readFile(join(folder, copy ?? ""), "utf8")).toBe(before);
  });
});
