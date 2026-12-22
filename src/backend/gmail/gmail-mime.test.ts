import { GMAIL_LIMITS } from "@marion/contracts/ipc";
import { describe, expect, it } from "vitest";
import { htmlToText } from "./gmail-html";
import { decodeMailWords, readMail } from "./gmail-mime";

const crlf = (lines: readonly string[]) => lines.join("\r\n");

describe("htmlToText", () => {
  it("keeps table cells and rows, and drops spacer cells", () => {
    const html =
      "<html><head><title>T</title><style>td{color:red}</style></head><body><table><tr><td>Max plan</td><td>&nbsp;</td><td>$200.00</td></tr><tr><td>Tax</td><td></td><td>$17.50</td></tr></table><p>Paid&nbsp;December 5</p></body></html>";
    expect(htmlToText(html)).toBe("Max plan\t$200.00\nTax\t$17.50\nPaid December 5");
  });

  it("keeps the label and the amount of nested receipt tables on one line", () => {
    const html =
      "<table><tr><td><table><tr><td><p>Total</p></td></tr></table></td><td><div>$99.14</div></td></tr></table>";
    expect(htmlToText(html)).toBe("Total\t$99.14");
  });

  it("drops hidden preheaders, scripts, comments and zero-width characters", () => {
    const html =
      '<div style="display:none;max-height:0">Preview <div>inner</div> text</div><span hidden>no</span><script>if (a < b) alert("</p>")</script><!-- <b>secret</b> --><p>A\u200bmount&zwnj; &#36;5 &#x20AC;6 &eacute; &amp;lt; R&D &#146;</p>';
    expect(htmlToText(html)).toBe("Amount $5 €6 é &lt; R&D ’");
  });

  it.each([
    '<div style="display:none ! important">',
    '<div style="display:/**/none">',
    '<div style="/* x: y; */display:none">',
    '<div style="display:n\\6f ne">',
    '<div style="visibility:collapse">',
    '<div style="height:0;overflow:hidden">',
    '<div style="display:none!important;display:block">',
  ])("drops text in %s", (tag) => {
    expect(htmlToText(`${tag}secret</div><p>Total $5</p>`)).toBe("Total $5");
  });

  it.each([
    '<div style="display:none;display:block">',
    '<div style="color:red" style="display:none">',
    '<div style="height:0;min-height:20px;overflow:hidden">',
    '<div style="mso-hide:all">',
    '<div style="font-size:0">',
  ])("keeps text in %s", (tag) => {
    expect(htmlToText(`${tag}Total $5</div>`)).toBe("Total $5");
  });

  it.each([
    ['<p style="display:none">pre<p>Hello $5</p>', "Hello $5"],
    ['<p style="display:none">pre<div>Total $5</div>', "Total $5"],
    ['<table><tr><td style="display:none">x<td>Total<td>$5</table><p>End</p>', "Total\t$5\nEnd"],
    ['<table><tr style="display:none"><td>x<tr><td>Total<td>$5</table>', "Total\t$5"],
    ['<table><tr><td><span style="display:none">x</td><td>Total $5</td></tr></table>', "Total $5"],
    ["<ul><li hidden>x<li>Total $5</ul>", "Total $5"],
    ["<div><span hidden>x</div><p>Total $5</p>", "Total $5"],
    ["<b hidden>x<div>y</b>Total $5</div>", "Total $5"],
  ])("ends hidden text where a browser ends it: %s", (html, text) => {
    expect(htmlToText(html)).toBe(text);
  });

  it.each([
    "<div hidden></section>secret</div>",
    "<div hidden><td>secret</td></div>",
    "<b><div hidden>x</b>secret</div>",
    "<div hidden><table></div>secret</table></div>",
    "<div hidden></body></html>secret</div>",
    "<table hidden><tr><td>x<table><tr><td>secret</td></tr></table>secret</td></tr></table>",
  ])("stays hidden for a tag that closes nothing: %s", (html) => {
    expect(htmlToText(`${html}<p>Total $5</p>`)).toBe("Total $5");
  });

  it("does not hide what follows a void element or an unquoted greater sign", () => {
    expect(
      htmlToText('<img style="display:none" src="https://t.example/x.gif">Paid<br>5 < 6 <a title="a>b">ok</a>'),
    ).toBe("Paid\n5 < 6 ok");
  });

  it("reads hostile markup in linear time and keeps the text limit", () => {
    const started = performance.now();
    for (const piece of [
      "<",
      "<div ",
      "<!--",
      '<a "',
      "<span>",
      "<span></b>",
      "<b></i>",
      "<p><li>",
      "&#",
      "<table><tr><td>",
      "</",
      "<style>",
      "<p style='",
    ])
      htmlToText(piece.repeat(200_000));
    expect(performance.now() - started).toBeLessThan(5_000);
    expect(htmlToText("<p>word</p>".repeat(20_000)).length).toBeLessThanOrEqual(GMAIL_LIMITS.text);
  });
});

describe("readMail", () => {
  it("reads nested multipart with base64 HTML and quoted-printable text, and skips the attachment", () => {
    const html = Buffer.from("<table><tr><td>Total</td><td>€22,50</td></tr></table>", "utf8").toString("base64");
    const mail = readMail(
      crlf([
        "From: =?UTF-8?Q?Anthropic=2C_PBC?= <Invoice@Mail.Anthropic.com>",
        "Subject: =?UTF-8?B?UmVjZWlwdCA=?=",
        " =?UTF-8?B?4oKsMjI=?=",
        "Message-ID: <a@b>",
        'Content-Type: multipart/mixed; boundary="outer"',
        "",
        "--outer",
        "Content-Type: multipart/alternative; boundary=inner",
        "",
        "--inner",
        "Content-Type: text/plain; charset=iso-8859-1",
        "Content-Transfer-Encoding: quoted-printable",
        "",
        "Total =A322 so=",
        "ft",
        "--inner",
        "Content-Type: text/html; charset=utf-8",
        "Content-Transfer-Encoding: base64",
        "",
        html,
        "--inner--",
        "--outer",
        "Content-Type: application/pdf",
        "Content-Disposition: attachment; filename=r.pdf",
        "Content-Transfer-Encoding: base64",
        "",
        "SGVsbG8=",
        "--outer--",
      ]),
    );
    expect(mail).toMatchObject({
      subject: "Receipt €22",
      from: { address: "invoice@mail.anthropic.com", name: "Anthropic, PBC" },
      oneSender: true,
      messageId: "<a@b>",
      text: "Total\t€22,50",
      complete: true,
    });
  });

  it("uses the plain part when there is no HTML, with its charset", () => {
    const raw = crlf([
      "From: a@b.com",
      "Content-Type: text/plain; charset=iso-8859-1",
      "Content-Transfer-Encoding: quoted-printable",
      "",
      "Total =A322 so=",
      "ft",
    ]);
    expect(readMail(raw).text).toBe("Total £22 soft");
  });

  it("falls back for an unknown charset and for no charset", () => {
    const head = "From: a@b.com\r\nContent-Type: text/plain; charset=x-nothing\r\n\r\n";
    expect(readMail(`${head}é`).text).toBe("é");
    expect(readMail(Buffer.concat([Buffer.from(head), Buffer.from([0xe9])])).text).toBe("é");
  });

  it("knows if the cut part is the text or only the attachment", () => {
    const start = [
      "From: a@b.com",
      "Content-Type: multipart/mixed; boundary=x",
      "",
      "--x",
      "Content-Type: text/html",
      "",
      "<p>Total $20.00</p>",
    ];
    const pdf = crlf([...start, "--x", "Content-Type: application/pdf", "", "AAAA"]);
    expect(readMail(pdf, { truncated: true })).toMatchObject({ text: "Total $20.00", complete: true });
    expect(readMail(crlf(start), { truncated: true })).toMatchObject({ text: "Total $20.00", complete: false });
    expect(readMail(crlf([...start, "--x", "Content-Ty"]), { truncated: true }).complete).toBe(false);
  });

  it("knows when the text is longer than the limit", () => {
    const words = (count: number) => "word ".repeat(count);
    for (const type of ["html", "plain"]) {
      const mail = (body: string) => readMail(`Content-Type: text/${type}\r\n\r\n${body}`);
      expect(mail(words(100)).cut).toBe(false);
      expect(mail(`${"x".repeat(GMAIL_LIMITS.text)} `).cut).toBe(false);
      const long = mail(words(20_000));
      expect(long.cut).toBe(true);
      expect(long.text.length).toBeLessThanOrEqual(GMAIL_LIMITS.text);
    }
  });

  it("reads an address with its name in a comment", () => {
    expect(readMail("From: billing@stripe.com (Stripe)\r\n\r\nx")).toMatchObject({
      oneSender: true,
      from: { address: "billing@stripe.com", name: "Stripe" },
    });
  });

  it("sees more than one sender", () => {
    expect(readMail("From: a@b.com, c@d.com\r\n\r\nx").oneSender).toBe(false);
    expect(readMail("From: <a@b.com>\r\nFrom: <c@d.com>\r\n\r\nx").oneSender).toBe(false);
    expect(readMail('From: "Doe, <x@y.com>" <a@b.com>\r\n\r\nx')).toMatchObject({
      oneSender: true,
      from: { address: "a@b.com" },
    });
  });

  it("reads hostile MIME in bounded time", () => {
    const started = performance.now();
    const nested = Array.from({ length: 5_000 }, (_, index) =>
      crlf([`Content-Type: multipart/mixed; boundary=b${index}`, "", `--b${index}`, ""]),
    ).join("");
    readMail(nested);
    readMail(`Content-Type: multipart/mixed; boundary=x\r\n\r\n${"--x\r\n".repeat(200_000)}`);
    readMail(`Subject: ${"=?utf-8?q?".repeat(100_000)}\r\n\r\n`);
    readMail(`\r\n${" \r\n".repeat(300_000)}`);
    readMail(`From: ${'"\\'.repeat(100_000)}\r\n\r\n`);
    expect(performance.now() - started).toBeLessThan(5_000);
  });

  it("joins words that split a character", () => {
    expect(decodeMailWords("=?utf-8?B?4oI=?= =?utf-8?B?rA==?= x")).toBe("€ x");
  });
});
