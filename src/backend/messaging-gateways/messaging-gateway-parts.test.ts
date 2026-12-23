// @vitest-environment node
import { describe, expect, it } from "vitest";
import { backoffDelay, GATEWAY_BACKOFF, retryAfterMs } from "./gateway-timing";
import { imapQuote } from "./imap-client";
import { dmarcPassed, mailAuthServer, mailSenderVerified, resultsAboveSender } from "./mail-auth";
import { mailAddress, mailText } from "./mail-text";
import { GATEWAY_TEXT_LIMITS, splitGatewayText } from "./message-split";

describe("splitGatewayText", () => {
  it("keeps a short answer in one part", () => {
    expect(splitGatewayText("  hello\r\nthere  ", 4096)).toEqual(["hello\nthere"]);
    expect(splitGatewayText("   ", 4096)).toEqual([]);
  });

  it("splits a long answer under each platform limit and keeps all words", () => {
    const words = Array.from({ length: 3000 }, (_, index) => `word${index}`);
    const text = words.join(" ");
    for (const limit of Object.values(GATEWAY_TEXT_LIMITS)) {
      const parts = splitGatewayText(text, limit);
      expect(parts.length).toBeGreaterThan(1);
      for (const part of parts) expect(part.length).toBeLessThanOrEqual(limit);
      expect(parts.join(" ").split(/\s+/u)).toEqual(words);
    }
  });

  it("never cuts a surrogate pair", () => {
    const parts = splitGatewayText("😀".repeat(3000), 2000);
    for (const part of parts) {
      expect(part.length).toBeLessThanOrEqual(2000);
      expect(/[\ud800-\udbff]$/u.test(part)).toBe(false);
    }
    expect(parts.join("")).toBe("😀".repeat(3000));
  });

  it("closes and opens a code fence across parts", () => {
    const code = Array.from({ length: 400 }, (_, index) => `line ${index}`).join("\n");
    const parts = splitGatewayText(`Look:\n\`\`\`\n${code}\n\`\`\`\nDone.`, 2000);
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) {
      expect(part.length).toBeLessThanOrEqual(2000);
      expect((part.match(/```/gu) ?? []).length % 2).toBe(0);
    }
  });
});

describe("gateway timing", () => {
  it("grows the backoff to the cap with jitter in the upper half", () => {
    expect(backoffDelay(0, GATEWAY_BACKOFF, 0)).toBe(500);
    expect(backoffDelay(0, GATEWAY_BACKOFF, 1)).toBe(1000);
    expect(backoffDelay(3, GATEWAY_BACKOFF, 1)).toBe(8000);
    expect(backoffDelay(40, GATEWAY_BACKOFF, 1)).toBe(60_000);
    expect(backoffDelay(40, GATEWAY_BACKOFF, 0)).toBe(30_000);
  });

  it("reads retry-after seconds and caps them", () => {
    expect(retryAfterMs(3, 1000)).toBe(3000);
    expect(retryAfterMs("1.5", 1000)).toBe(1500);
    expect(retryAfterMs("soon", 1000)).toBe(1000);
    expect(retryAfterMs(-1, 1000)).toBe(1000);
    expect(retryAfterMs(86_400, 1000)).toBe(15 * 60_000);
  });
});

describe("mail parts", () => {
  it("reads the sender address and name", () => {
    expect(mailAddress('"Ada L" <Ada@Example.com>')).toEqual({ address: "ada@example.com", name: "Ada L" });
    expect(mailAddress("bob@example.com")).toEqual({ address: "bob@example.com", name: "bob@example.com" });
    expect(mailAddress("=?UTF-8?B?w4lsaXNl?= <elise@example.com>").name).toBe("Élise");
  });

  it("takes the plain text part of a multipart mail and decodes it", () => {
    const headers = [
      "From: Ada <ada@example.com>",
      "Subject: =?UTF-8?Q?Caf=C3=A9_plan?=",
      'Content-Type: multipart/alternative; boundary="b1"',
      "",
    ].join("\r\n");
    const body = [
      "--b1",
      "Content-Type: text/plain; charset=utf-8",
      "Content-Transfer-Encoding: quoted-printable",
      "",
      "Caf=C3=A9 at 9 =",
      "o'clock.",
      "--b1",
      "Content-Type: text/html; charset=utf-8",
      "",
      "<p>ignored</p>",
      "--b1--",
    ].join("\r\n");
    const { text } = mailText(headers, body);
    expect(text).toBe("Café plan\n\nCafé at 9 o'clock.");
  });

  it("quotes IMAP strings and refuses line breaks", () => {
    expect(imapQuote('pa"ss\\word')).toBe('"pa\\"ss\\\\word"');
    expect(() => imapQuote("a\r\nb LOGOUT")).toThrow();
  });
});

describe("mailSenderVerified", () => {
  const from = "ada@example.test";
  const server = "mx.owner.test";
  const header = (lines: string[]) => `${lines.join("\r\n")}\r\nFrom: Ada <${from}>\r\n`;

  it("accepts a DMARC, aligned DKIM or aligned SPF pass from the owner's server in the top header", () => {
    expect(
      mailSenderVerified(
        header([`Authentication-Results: ${server}; dmarc=pass (p=NONE) header.from=example.test`]),
        from,
        server,
      ),
    ).toBe(true);
    expect(
      mailSenderVerified(
        header([
          `Authentication-Results: ${server};\r\n dkim=pass header.i=@mail.example.test header.s=s1;\r\n spf=fail`,
        ]),
        from,
        server,
      ),
    ).toBe(true);
    expect(
      mailSenderVerified(
        header([`Authentication-Results: MX.Owner.test; spf=pass smtp.mailfrom=bounce@example.test`]),
        from,
        server,
      ),
    ).toBe(true);
  });

  it("refuses a forged From line", () => {
    expect(mailSenderVerified(header([]), from, server)).toBe(false);
    expect(
      mailSenderVerified(
        header([`Authentication-Results: ${server}; dmarc=fail header.from=example.test`]),
        from,
        server,
      ),
    ).toBe(false);
    expect(
      mailSenderVerified(
        header([`Authentication-Results: ${server}; dkim=pass header.d=evil.test; spf=pass smtp.mailfrom=x@evil.test`]),
        from,
        server,
      ),
    ).toBe(false);
    expect(
      mailSenderVerified(
        header([
          `Authentication-Results: mx.evil.test; dmarc=pass header.from=example.test`,
          `Authentication-Results: ${server}; dmarc=fail header.from=example.test`,
        ]),
        from,
        server,
      ),
    ).toBe(false);
    expect(
      mailSenderVerified(
        header([
          `Authentication-Results: ${server}; dmarc=fail header.from=example.test`,
          `Authentication-Results: ${server}; dmarc=pass header.from=example.test`,
        ]),
        from,
        server,
      ),
    ).toBe(false);
    expect(
      mailSenderVerified(
        header([`Authentication-Results: ${server} (dmarc=pass header.from=example.test); none`]),
        from,
        server,
      ),
    ).toBe(false);
  });

  it.each([
    [
      "a quoted envelope address",
      'spf=pass smtp.mailfrom="\\"a; dmarc=pass header.from=example.test ; b\\"@evil.test"',
    ],
    ["a quoted DKIM identity", 'dkim=pass header.i="a; dmarc=pass header.from=example.test ;b"@evil.test'],
    ["words in a DKIM identity", 'dkim=pass header.i="a header.d=example.test b"@evil.test'],
    [
      "a comment that a quoted address closes",
      'spf=pass (domain of "a) ; dmarc=pass header.from=example.test ; ("@evil.test) smtp.mailfrom=x@evil.test',
    ],
    ["a quote that does not end", 'dmarc=pass header.from=example.test; spf=pass smtp.mailfrom="a'],
  ])("reads no result from %s", (_name, results) => {
    expect(mailSenderVerified(header([`Authentication-Results: ${server}; ${results}`]), from, server)).toBe(false);
  });

  it("refuses each mail that fails DMARC, also when DKIM or SPF passes", () => {
    const passes = "dkim=pass header.i=@example.test; spf=pass smtp.mailfrom=x@example.test";
    const verified = (results: string) =>
      mailSenderVerified(header([`Authentication-Results: ${server}; ${results}`]), from, server);
    expect(verified(passes)).toBe(true);
    expect(verified(`${passes}; dmarc=fail (p=NONE) header.from=example.test`)).toBe(false);
  });

  it.each([`evil.${server}`, `${server}.evil.test`, `x${server}`])("refuses results from the server %s", (name) => {
    expect(
      mailSenderVerified(
        header([`Authentication-Results: ${name}; dmarc=pass header.from=example.test`]),
        from,
        server,
      ),
    ).toBe(false);
  });

  it("accepts a quoted envelope address of the same domain", () => {
    expect(
      mailSenderVerified(
        header([`Authentication-Results: ${server}; spf=pass smtp.mailfrom="bounce@example.test"`]),
        from,
        server,
      ),
    ).toBe(true);
  });

  it("knows results that stand below what the sender wrote", () => {
    const results = `Authentication-Results: ${server}; dmarc=pass header.from=example.test`;
    expect(resultsAboveSender(header(["Received: by x", results]))).toBe(true);
    expect(resultsAboveSender(`From: ${from}\r\n${results}\r\n`)).toBe(false);
    expect(resultsAboveSender(`Subject: Hi\r\n${results}\r\nFrom: ${from}`)).toBe(false);
    expect(resultsAboveSender(header([]))).toBe(false);
  });

  it("takes only a DMARC pass of the same or a parent domain for Gmail", () => {
    const passed = (results: string, address = "ada@mail.example.test") =>
      dmarcPassed(header([`Authentication-Results: ${server}; ${results}`]), address, server);
    expect(passed("dmarc=pass header.from=mail.example.test")).toBe(true);
    expect(passed("dmarc=pass (p=REJECT) header.from=example.test")).toBe(true);
    for (const results of [
      "dkim=pass header.i=@mail.example.test; spf=pass smtp.mailfrom=x@mail.example.test",
      "dkim=pass header.i=@mail.example.test; dmarc=none header.from=mail.example.test",
      "dmarc=pass header.from=x.mail.example.test",
      "dmarc=pass header.from=ample.test",
      "dmarc=pass header.from=test",
      "dmarc=pass",
      "dmarc=pass header.from=example.test; dmarc=fail header.from=example.test",
    ])
      expect(passed(results)).toBe(false);
  });

  it("uses the configured server name, or mx.google.com for Gmail", () => {
    expect(mailAuthServer(" MX.Owner.test ", "imap.owner.test")).toBe("mx.owner.test");
    expect(mailAuthServer("", "imap.gmail.com")).toBe("mx.google.com");
    expect(mailAuthServer("", "imap.owner.test")).toBe("imap.owner.test");
  });
});
