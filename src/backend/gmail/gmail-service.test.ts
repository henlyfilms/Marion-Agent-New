import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EMPTY_GMAIL_STATUS, GMAIL_LIMITS, type GmailConnectorStatus } from "@marion/contracts/ipc";
import { redactSecrets } from "@marion/logging";
import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GatewayCredentialStore } from "../messaging-gateways/gateway-credential-store";
import { type FakeGmailOptions, FakeGmailServer, type FakeMail } from "./fake-gmail-server";
import type { GmailFailure } from "./gmail-failure";
import { GmailService, type GmailServiceOptions } from "./gmail-service";

const PASSWORD = "abcdefghijklmnop";
const PASTED = " abcd\u00a0efgh ijkl mnop ";
const VERIFIED = "Authentication-Results: mx.google.com; dkim=pass header.i=@shop.com; dmarc=pass header.from=shop.com";
const ALLOWED = /^(?:LOGIN|CAPABILITY|LIST|EXAMINE|UID SEARCH|LOGOUT)(?: |$)/u;
const ALLOWED_FETCH = /^UID FETCH [\d,]+ \(UID INTERNALDATE(?: BODY\.PEEK\[\]<0\.\d+>)?\)$/u;

const cipher = {
  encrypt: (value: string) => Buffer.from(value, "utf8").reverse(),
  decrypt: (value: Buffer) => Buffer.from(value).reverse().toString("utf8"),
};

let folder = "";
let services: GmailService[] = [];

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "marion-gmail-"));
  services = [];
});

afterEach(async () => {
  for (const service of services) service.dispose();
  await rm(folder, { recursive: true, force: true });
});

const credentialPath = () => join(folder, "credentials.json");

async function start(server: FakeGmailServer, options: Partial<GmailServiceOptions> = {}) {
  let status: GmailConnectorStatus = EMPTY_GMAIL_STATUS;
  const credentials = new GatewayCredentialStore(credentialPath(), cipher);
  await credentials.load();
  const service = new GmailService({
    store: {
      get: () => status,
      update: (change) =>
        Effect.sync(() => {
          status = change(status);
          return status;
        }),
    },
    credentials,
    agentExists: (agentId) => agentId.startsWith("agent-"),
    connect: server.connect,
    ...options,
  });
  services.push(service);
  return { service, credentials };
}

async function connected(options: FakeGmailOptions = {}, serviceOptions: Partial<GmailServiceOptions> = {}) {
  const server = new FakeGmailServer({ password: PASSWORD, ...options });
  const { service, credentials } = await start(server, serviceOptions);
  const status = await Effect.runPromise(service.connect({ address: "Ada@Gmail.com", appPassword: PASTED }));
  const accountId = status.accounts[0]?.id ?? "";
  return { server, service, credentials, accountId };
}

const failure = <A>(operation: Effect.Effect<A, GmailFailure>) => Effect.runPromise(Effect.flip(operation));

function receipt(uid: number, headers = VERIFIED, body = `<p>Receipt ${uid}</p>`): FakeMail {
  return {
    uid,
    raw: `${headers}\r\nFrom: Shop <billing@shop.com>\r\nSubject: R${uid}\r\nContent-Type: text/html\r\n\r\n${body}`,
  };
}

function mailWithPdf(textBytes: number): FakeMail {
  const raw = [
    VERIFIED,
    "From: Shop <billing@shop.com>",
    "Content-Type: multipart/mixed; boundary=x",
    "",
    "--x",
    "Content-Type: text/html",
    "",
    `<!--${"a".repeat(textBytes)}--><p>Total $99.14</p>`,
    "--x",
    "Content-Type: application/pdf",
    "",
    "A".repeat(5_000_000),
    "--x--",
  ].join("\r\n");
  return { uid: 7, raw };
}

describe("GmailService", () => {
  it("connects with a pasted app password, and never shows or stores it in clear text", async () => {
    const { service, credentials, accountId, server } = await connected();
    expect(service.status()).toMatchObject({
      accounts: [{ address: "ada@gmail.com", state: "connected" }],
      agentIds: [],
    });
    expect(server.commands[0]).toBe(`LOGIN "ada@gmail.com" "${PASSWORD}"`);
    expect(JSON.stringify(service.status())).not.toContain(PASSWORD);
    expect(credentials.get(accountId)).toEqual({ appPassword: PASSWORD });
    expect(await readFile(credentialPath(), "utf8")).not.toContain(PASSWORD);
    expect((await stat(credentialPath())).mode & 0o777).toBe(0o600);
    expect(redactSecrets(`x ${PASSWORD} y ${PASTED.trim()} z`)).not.toMatch(/abcd|mnop/u);
  });

  it("sends only commands that read, in a read-only folder", async () => {
    const { service, server, accountId } = await connected({ mails: [receipt(1), receipt(2), mailWithPdf(300_000)] });
    await Effect.runPromise(service.search({ accountId, query: "from:shop.com", limit: 10 }));
    await Effect.runPromise(service.search({ accountId, query: "café\r\nx DELETE", limit: 10 }));
    await Effect.runPromise(service.preview({ accountId, query: 'a"b\\c', limit: 10 }));
    await Effect.runPromise(service.read(accountId, 2));
    await Effect.runPromise(service.search({ accountId, query: "newest", limit: 1 }));
    await Effect.runPromise(service.check(accountId));
    await Effect.runPromise(service.disconnect(accountId));
    const others = server.commands.filter((command) => !ALLOWED.test(command) && !ALLOWED_FETCH.test(command));
    expect(others).toEqual([]);
    expect(server.commands).toContain('EXAMINE "[Gmail]/All Mail"');
    expect(server.commands).toContain('UID SEARCH X-GM-RAW "from:shop.com"');
    expect(server.commands).toContain("UID SEARCH CHARSET UTF-8 X-GM-RAW café x DELETE");
    expect(server.commands).toContain('UID SEARCH X-GM-RAW "a\\"b\\\\c"');
    await expect.poll(() => server.open).toBe(0);
  });

  it.each([
    ['* LIST (\\HasNoChildren \\All) "/" "[Gmail]/Alle Nachrichten"', 'EXAMINE "[Gmail]/Alle Nachrichten"'],
    ['* LIST (\\All) "/" {18}\r\n[Gmail]/T&AOk- "x"', 'EXAMINE "[Gmail]/T&AOk- \\"x\\""'],
    ['* LIST (\\HasNoChildren) "/" "INBOX"', 'EXAMINE "INBOX"'],
  ])("finds the folder with all mail: %s", async (line, command) => {
    const { server } = await connected({ folders: [line] });
    expect(server.commands).toContain(command);
  });

  it("keeps nothing when Google refuses, and tells a busy or lost server from a bad password", async () => {
    const input = { address: "ada@gmail.com", appPassword: PASSWORD };
    const attempts: [FakeGmailOptions, string][] = [
      [{ password: "qrstqrstqrstqrst" }, "refused"],
      [{ loginReply: "NO [UNAVAILABLE] Temporary System Error" }, "unreachable"],
      [{ loginReply: "NO Too many simultaneous connections. (Failure)" }, "unreachable"],
      [{ dropOn: "LOGIN" }, "unreachable"],
      [{ greeting: "* BYE no" }, "unreachable"],
    ];
    for (const [options, reason] of attempts) {
      const server = new FakeGmailServer(options);
      const { service, credentials } = await start(server);
      const refused = await failure(service.connect(input));
      expect(refused.reason).toBe(reason);
      expect(refused.message).not.toContain(PASSWORD);
      expect(service.status().accounts).toEqual([]);
      expect(credentials.get("any")).toBeNull();
      await expect.poll(() => server.open).toBe(0);
    }
  });

  it("refuses a bad address or password before it contacts Google", async () => {
    const server = new FakeGmailServer();
    const { service } = await start(server);
    for (const address of ["ada", "ada@", "a b@gmail.com", 'a"@gmail.com', "ada@gmail.com\r\nx", "ada@gmail"])
      expect((await failure(service.connect({ address, appPassword: PASSWORD }))).reason).toBe("invalid");
    for (const appPassword of ["my real password", "abcd", `${PASSWORD}q`])
      expect((await failure(service.connect({ address: "ada@gmail.com", appPassword }))).reason).toBe("invalid");
    expect(server.connections).toBe(0);
  });

  it("keeps the password when the network fails or Google refuses, and shows each state", async () => {
    let options: FakeGmailOptions = { password: PASSWORD, mails: [receipt(1)] };
    const connect = () => new FakeGmailServer(options).connect();
    const { service, accountId, credentials } = await connected({}, { connect });
    const state = () => service.status().accounts[0]?.state;
    const search = service.search({ accountId, query: "x", limit: 1 });
    options = { dropOn: "UID SEARCH" };
    expect((await failure(search)).reason).toBe("unreachable");
    expect(state()).toBe("unreachable");
    options = { password: "qrstqrstqrstqrst" };
    expect((await failure(search)).reason).toBe("refused");
    expect(state()).toBe("refused");
    expect(credentials.get(accountId)).toEqual({ appPassword: PASSWORD });
    options = { password: PASSWORD, mails: [receipt(1)] };
    expect(await Effect.runPromise(search)).toHaveLength(1);
    expect(state()).toBe("connected");
  });

  it("stops waiting for a silent server", async () => {
    const server = new FakeGmailServer({ silentOn: "LIST" });
    const { service } = await start(server, { timeouts: { connectMs: 1_000, silentMs: 20 } });
    const silent = await failure(service.connect({ address: "ada@gmail.com", appPassword: PASSWORD }));
    expect(silent.reason).toBe("unreachable");
    await expect.poll(() => server.open).toBe(0);
  });

  it("gives up to 1,000 mails, newest first, in small batches", async () => {
    const mails = Array.from({ length: 1_050 }, (_, index) => receipt(index + 1));
    const { service, server, accountId } = await connected({ mails });
    const found = await Effect.runPromise(service.search({ accountId, query: "x", limit: 5_000 }));
    expect(found.map((mail) => mail.uid)).toEqual(Array.from({ length: 1_000 }, (_, index) => 1_050 - index));
    const batches = server.commands.filter((command) => command.includes("BODY.PEEK"));
    expect(Math.max(...batches.map((command) => command.split(" ")[2]?.split(",").length ?? 0))).toBeLessThanOrEqual(
      20,
    );
    expect(await Effect.runPromise(service.search({ accountId, query: "x", limit: 3 }))).toHaveLength(3);
  });

  it("gives the full text of a mail with a large attachment, and reads again when the text was cut", async () => {
    for (const [textBytes, fetches] of [
      [10, 1],
      [400_000, 2],
    ] as const) {
      const { service, server, accountId } = await connected({ mails: [mailWithPdf(textBytes)] });
      const [mail] = await Effect.runPromise(service.search({ accountId, query: "x", limit: 1 }));
      expect(mail?.text).toBe("Total $99.14");
      expect(server.commands.filter((command) => command.startsWith("UID FETCH"))).toHaveLength(fetches);
    }
  });

  it("maps a mail and marks a forged sender", async () => {
    const forged =
      "Authentication-Results: mx.google.com; dkim=pass header.i=@evil.com; dmarc=fail header.from=shop.com";
    const planted = `Authentication-Results: mx.google.com; dmarc=fail header.from=shop.com\r\n${VERIFIED}`;
    const below = `From: Shop <billing@shop.com>\r\nX: y`;
    const twoSenders = `${VERIFIED}\r\nFrom: <a@evil.com>`;
    const mails = [
      { ...receipt(1), internalDate: " 5-Dec-2026 23:30:00 -0200" },
      receipt(2, forged),
      receipt(3, planted),
      receipt(4, twoSenders),
      { uid: 5, raw: `${below}\r\n${VERIFIED}\r\n\r\nx` },
      receipt(
        6,
        "Authentication-Results: mx.google.com; dkim=pass header.i=@shop.com; spf=pass smtp.mailfrom=shop.com",
      ),
    ];
    const { service, accountId } = await connected({ mails });
    const found = await Effect.runPromise(service.search({ accountId, query: "x", limit: 10 }));
    expect(found[0]).toEqual({
      accountId,
      account: "ada@gmail.com",
      uid: 1,
      messageId: "",
      from: { address: "billing@shop.com", name: "Shop" },
      subject: "R1",
      receivedAt: "2026-12-06T01:30:00.000Z",
      verified: true,
      text: "Receipt 1",
    });
    expect(found.slice(1).map((mail) => mail.verified)).toEqual([false, false, false, false, false]);
  });

  it("holds two accounts, updates a password for the same address, and reads both", async () => {
    const { service, accountId, credentials } = await connected({ password: undefined, mails: [receipt(1)] });
    await Effect.runPromise(service.connect({ address: "bo@gmail.com", appPassword: PASSWORD }));
    const again = await Effect.runPromise(
      service.connect({ address: "ADA@gmail.com", appPassword: "zyxwzyxwzyxwzyxw" }),
    );
    expect(again.accounts.map((account) => account.address)).toEqual(["ada@gmail.com", "bo@gmail.com"]);
    expect(credentials.get(accountId)).toEqual({ appPassword: "zyxwzyxwzyxwzyxw" });
    const found = await Effect.runPromise(
      Effect.forEach(service.accountIds(), (id) => service.search({ accountId: id, query: "x", limit: 1 }), {
        concurrency: "unbounded",
      }),
    );
    expect(found.flat().map((mail) => mail.account)).toEqual(["ada@gmail.com", "bo@gmail.com"]);
    for (let index = 2; index < GMAIL_LIMITS.accounts; index += 1)
      await Effect.runPromise(service.connect({ address: `c${index}@gmail.com`, appPassword: PASSWORD }));
    expect((await failure(service.connect({ address: "last@gmail.com", appPassword: PASSWORD }))).reason).toBe(
      "invalid",
    );
  });

  it("removes the account and its password on disconnect", async () => {
    const { service, accountId, credentials, server } = await connected();
    await Effect.runPromise(service.search({ accountId, query: "x", limit: 1 }));
    await Effect.runPromise(service.disconnect(accountId));
    expect(service.status().accounts).toEqual([]);
    expect(credentials.get(accountId)).toBeNull();
    expect((await failure(service.search({ accountId, query: "x", limit: 1 }))).reason).toBe("gone");
    await expect.poll(() => server.open).toBe(0);
  });

  it("stops a running read on disconnect, and starts none that waited", async () => {
    const { service, accountId, server } = await connected({ silentOn: "UID FETCH", mails: [receipt(1)] });
    const reads = ["x", "y"].map((query) => failure(service.search({ accountId, query, limit: 1 })));
    await expect.poll(() => server.commands.some((command) => command.startsWith("UID FETCH"))).toBe(true);
    const { connections } = server;
    await Effect.runPromise(service.disconnect(accountId));
    expect((await Promise.all(reads)).map((read) => read.reason)).toEqual(["gone", "gone"]);
    expect(server.connections).toBe(connections);
    await expect.poll(() => server.open).toBe(0);
  });

  it("lets a short search run between the batches of a long one, on one connection", async () => {
    const mails = Array.from({ length: 500 }, (_, index) => receipt(index + 1));
    const { service, accountId, server } = await connected({ mails });
    const fetches = () => server.commands.filter((command) => command.startsWith("UID FETCH")).length;
    const long = Effect.runPromise(service.search({ accountId, query: "long", limit: 500 }));
    await Effect.runPromise(service.preview({ accountId, query: "short", limit: 1 }));
    expect(fetches()).toBeLessThan(10);
    expect(await long).toHaveLength(500);
    expect(server.connections).toBe(2);
  });

  it("signs in again for a check, also while a read runs", async () => {
    const mails = Array.from({ length: 300 }, (_, index) => receipt(index + 1));
    const { service, accountId, server } = await connected({ mails });
    const long = Effect.runPromise(Effect.result(service.search({ accountId, query: "long", limit: 300 })));
    await expect.poll(() => server.commands.some((command) => command.startsWith("UID FETCH"))).toBe(true);
    server.options.password = "qrstqrstqrstqrst";
    const { accounts } = await Effect.runPromise(service.check(accountId));
    expect(accounts[0]?.state).toBe("refused");
    await long;
  });

  it("does not mark a repaired account because of a read with the old password", async () => {
    let options: FakeGmailOptions = { password: PASSWORD, mails: [receipt(1)] };
    const servers: FakeGmailServer[] = [];
    const connect = () => {
      const server = new FakeGmailServer(options);
      servers.push(server);
      return server.connect();
    };
    const { service, accountId } = await connected({}, { connect });
    options = { silentOn: "LOGIN" };
    const read = Effect.runPromise(service.search({ accountId, query: "x", limit: 1 }));
    await expect.poll(() => servers[1]?.commands).toHaveLength(1);
    options = { password: "qrstqrstqrstqrst", mails: [receipt(1)] };
    const states: string[] = [];
    service.onChanged((status) => states.push(status.accounts[0]?.state ?? ""));
    await Effect.runPromise(service.connect({ address: "ada@gmail.com", appPassword: "qrstqrstqrstqrst" }));
    servers[1]?.say("m1 NO [AUTHENTICATIONFAILED] Invalid credentials (Failure)");
    expect(await read).toHaveLength(1);
    expect(new Set(states)).toEqual(new Set(["connected"]));
  });

  it("reads the mails with the newest dates when it cannot read all", async () => {
    const days = ["19", "21", "20", "18"];
    const mails: FakeMail[] = [
      ...days.map((day, index) => ({ ...receipt(index + 1), internalDate: `${day}-Dec-2026 10:00:00 +0000` })),
      { ...receipt(9), internalDate: "01-Jan-2019 10:00:00 +0000" },
    ];
    const { service, accountId } = await connected({ mails });
    const uids = async (limit: number) =>
      (await Effect.runPromise(service.search({ accountId, query: "x", limit }))).map((mail) => mail.uid);
    expect(await uids(2)).toEqual([2, 3]);
    expect(await uids(5)).toEqual([2, 3, 1, 4, 9]);
  });

  it("fills the limit when a mail left Gmail or cannot be read, so a full page stays full", async () => {
    const mails: FakeMail[] = [
      receipt(1),
      receipt(2),
      receipt(3),
      { ...receipt(4), fetch: "refused" },
      { ...receipt(5), fetch: "expunged" },
    ];
    const { service, accountId } = await connected({ mails });
    const found = await Effect.runPromise(service.search({ accountId, query: "x", limit: 3 }));
    expect(found.map((mail) => mail.uid)).toEqual([3, 2, 1]);
  });

  it("reads the other mails when Gmail refuses one, and asks one more time for each missing mail", async () => {
    const mails: FakeMail[] = [
      receipt(1),
      { ...receipt(2), fetch: "refused" },
      { ...receipt(3), fetch: "expunged" },
      { uid: 4, raw: 'From: "Shop" <billing@shop.com> Total', fetch: "quoted" },
      { ...receipt(5), fetch: "empty" },
    ];
    const { service, accountId, server } = await connected({ mails });
    const onMissed = vi.fn();
    const found = await Effect.runPromise(service.search({ accountId, query: "x", limit: 10, onMissed }));
    expect(found.map((mail) => mail.uid)).toEqual([4, 1]);
    expect(onMissed).toHaveBeenCalledOnce();
    expect(found[0]?.from.address).toBe("billing@shop.com");
    const fetches = server.commands.filter((command) => command.startsWith("UID FETCH"));
    expect(fetches.map((command) => command.split(" ")[2])).toEqual(["5,4,3,2,1", "5", "3", "2"]);
    expect(await Effect.runPromise(service.read(accountId, 3))).toBeNull();
    expect((await failure(service.read(accountId, 2))).message).toContain("did not give this mail");
  });

  it("limits the whole time of a bot read, with the wait for a silent account", async () => {
    const { service, accountId, server } = await connected(
      { silentOn: "UID SEARCH", mails: [receipt(1)] },
      { timeouts: { silentMs: 60_000, quickMs: 300 } },
    );
    const reads = ["a", "b", "c"].map((query) => failure(service.preview({ accountId, query, limit: 1 })));
    expect((await Promise.all(reads)).map((read) => read.reason)).toEqual(["slow", "slow", "slow"]);
    server.options.silentOn = "LOGIN";
    expect((await failure(service.check(accountId))).reason).toBe("slow");
    expect(service.status().accounts[0]?.state).toBe("connected");
    await expect.poll(() => server.open).toBe(0);
  });

  it("limits one step of a long read, with the wait for a silent account", async () => {
    const { service, accountId } = await connected(
      { silentOn: "UID SEARCH", mails: [receipt(1)] },
      { timeouts: { silentMs: 60_000, stepMs: 50 } },
    );
    const reads = ["a", "b"].map((query) => failure(service.search({ accountId, query, limit: 1 })));
    expect((await Promise.all(reads)).map((read) => read.reason)).toEqual(["slow", "slow"]);
  });

  it("waits for a slow network while data arrives, but not without an end", async () => {
    const slow: FakeGmailOptions = { mails: [receipt(1)], slowBody: { bytes: 5, everyMs: 20 } };
    const patient = await connected(slow, { timeouts: { silentMs: 400 } });
    const search = { query: "x", limit: 1 };
    expect(await Effect.runPromise(patient.service.search({ accountId: patient.accountId, ...search }))).toHaveLength(
      1,
    );
    const limited = await connected(slow, { timeouts: { silentMs: 400, commandMs: 200 } });
    const cut = await failure(limited.service.search({ accountId: limited.accountId, ...search }));
    expect(cut.reason).toBe("unreachable");
  });

  it("tries one time again when the server dropped a kept connection", async () => {
    const { service, accountId, server } = await connected({ mails: [receipt(1)] });
    const search = service.search({ accountId, query: "x", limit: 1 });
    await Effect.runPromise(search);
    const { connections } = server;
    server.options.dropOnce = "UID SEARCH";
    expect(await Effect.runPromise(search)).toHaveLength(1);
    expect(server.connections).toBe(connections + 1);
    server.options.dropOn = "UID SEARCH";
    expect((await failure(search)).reason).toBe("unreachable");
    expect(server.connections).toBe(connections + 2);
  });

  it("tells a saved password that it cannot read from a refused sign-in", async () => {
    const { service, accountId, credentials, server } = await connected();
    await credentials.clear(accountId);
    const { connections } = server;
    const unread = await failure(service.search({ accountId, query: "x", limit: 1 }));
    expect(unread.reason).toBe("no-password");
    expect(unread.message).not.toContain("Google refused");
    expect(service.status().accounts[0]?.state).toBe("no-password");
    expect(server.connections).toBe(connections);
    await Effect.runPromise(service.connect({ address: "ada@gmail.com", appPassword: PASSWORD }));
    expect(service.status().accounts).toMatchObject([{ id: accountId, state: "connected" }]);
  });

  it("shows when only the Inbox can be read, until All Mail is there", async () => {
    let folders = ['* LIST (\\HasNoChildren) "/" "INBOX"'];
    const connect = () => new FakeGmailServer({ folders }).connect();
    const { service, accountId } = await connected({}, { connect });
    expect(service.status().accounts[0]?.inboxOnly).toBe(true);
    folders = ['* LIST (\\All) "/" "[Gmail]/All Mail"'];
    const { accounts } = await Effect.runPromise(service.check(accountId));
    expect(accounts[0]).not.toHaveProperty("inboxOnly");
  });

  it("marks a mail whose text is cut", async () => {
    const mails = [receipt(1, VERIFIED, "word ".repeat(20_000)), receipt(2)];
    const { service, accountId } = await connected({ mails });
    expect((await Effect.runPromise(service.read(accountId, 1)))?.truncated).toBe(true);
    expect(await Effect.runPromise(service.read(accountId, 2))).not.toHaveProperty("truncated");
  });

  it("keeps a deleted agent out when the save fails or an old list comes late", async () => {
    const agents = new Set(["agent-a", "agent-b"]);
    let status: GmailConnectorStatus = { accounts: [], agentIds: ["agent-a", "agent-b", "agent-gone"] };
    let broken = false;
    const { service } = await start(new FakeGmailServer(), {
      agentExists: (agentId) => agents.has(agentId),
      store: {
        get: () => status,
        update: (change) =>
          Effect.suspend(() => {
            if (broken) return Effect.fail({ cause: "disk" });
            status = change(status);
            return Effect.succeed(status);
          }),
      },
    });
    await Effect.runPromise(service.forgetMissingAgents());
    expect(status.agentIds).toEqual(["agent-a", "agent-b"]);
    agents.delete("agent-a");
    broken = true;
    expect((await failure(service.agentDeleted("agent-a"))).reason).toBe("invalid");
    expect(service.allows("agent-a")).toBe(false);
    expect(service.allows("agent-b")).toBe(true);
    broken = false;
    await Effect.runPromise(service.setAgents({ agentIds: ["agent-a", "agent-b"] }));
    expect(status.agentIds).toEqual(["agent-b"]);
  });

  it("gives access only to known agents, and takes it from a deleted agent", async () => {
    const { service } = await connected();
    const seen: GmailConnectorStatus[] = [];
    service.onChanged((status) => seen.push(status));
    expect(service.allows("agent-a")).toBe(false);
    await Effect.runPromise(service.setAgents({ agentIds: ["agent-a", "agent-b", "agent-a", "ghost"] }));
    expect(service.status().agentIds).toEqual(["agent-a", "agent-b"]);
    await Effect.runPromise(service.agentDeleted("agent-a"));
    expect(service.allows("agent-a")).toBe(false);
    expect(seen.map((status) => status.agentIds)).toEqual([["agent-a", "agent-b"], ["agent-b"]]);
  });

  it("opens nothing after the app quits, also for a read that waited", async () => {
    const { service, accountId, server } = await connected({ silentOn: "UID SEARCH" });
    const reads = ["x", "y"].map((query) => failure(service.search({ accountId, query, limit: 1 })));
    await expect.poll(() => server.commands.some((command) => command.startsWith("UID SEARCH"))).toBe(true);
    const { connections } = server;
    service.dispose();
    expect((await Promise.all(reads)).map((read) => read.reason)).toEqual(["unreachable", "gone"]);
    const late = service.connect({ address: "bo@gmail.com", appPassword: PASSWORD });
    expect((await failure(late)).reason).toBe("gone");
    expect(server.connections).toBe(connections);
    await expect.poll(() => server.open).toBe(0);
  });

  it("closes a running read when the app quits, and keeps the last state", async () => {
    const server = new FakeGmailServer({ silentOn: "UID SEARCH" });
    const { service } = await start(server);
    const { accounts } = await Effect.runPromise(service.connect({ address: "ada@gmail.com", appPassword: PASSWORD }));
    const running = failure(service.search({ accountId: accounts[0]?.id ?? "", query: "x", limit: 1 }));
    await expect.poll(() => server.commands.some((command) => command.startsWith("UID SEARCH"))).toBe(true);
    service.dispose();
    expect((await running).reason).toBe("unreachable");
    expect(service.status().accounts[0]?.state).toBe("connected");
    await expect.poll(() => server.open).toBe(0);
  });
});
