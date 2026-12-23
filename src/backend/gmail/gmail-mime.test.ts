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

  it.each([
    ["<p>Total $20<sup>00</sup></p>", "Total $20.00"],
    ['US$1,234<span style="vertical-align:super"> 50 </span>/mo', "US$1,234.50 /mo"],
    ["<sup>$</sup>19<sup>99</sup>", "$19.99"],
    ["EUR 20<sup>00<p>next", "EUR 20.00\nnext"],
    ["$20<sup>.00</sup>", "$20.00"],
    ["$20.00<sup>12</sup>", "$20.00 12"],
    ["$20<sup>1</sup> and $20<sub>00</sub>", "$20 1 and $20 00"],
    ["Room 20<sup>12</sup>", "Room 20 12"],
    ["Note<sup>1</sup>20.00", "Note1 20.00"],
    ["December 5<sup>th</sup>, 2026", "December 5th, 2026"],
  ])("keeps raised digits apart: %s", (html, text) => {
    expect(htmlToText(html)).toBe(text);
  });

  it.each([
    ["<table><tr><td>Total</td><td width=>$20.00</td></tr></table>", "Total\t$20.00"],
    ["<p>Total <a href= >$20.00</a> paid</p>", "Total $20.00 paid"],
    ["<td style=>$20.00</td><p>next</p>", "$20.00\nnext"],
  ])("reads the text after an empty attribute: %s", (html, text) => {
    expect(htmlToText(html)).toBe(text);
  });

  it.each([
    ['<span style="display:block">Total $20</span><span style="display:block">12 seats</span>', "Total $20\n12 seats"],
    ['Paid $20<b style="display:flex">12 seats</b>3', "Paid $20\n12 seats\n3"],
    ['$20.00<span style="display:inline-block">15</span>4', "$20.00 15 4"],
    ['<i style="display:table-cell">Qty 1</i><i style="display:table-cell">20.00</i>', "Qty 1\t20.00"],
    ['<div style="display:flex"><span>Qty 1</span><span>20.00</span></div>', "Qty 1 20.00"],
    ['<i style="float:left">Qty 1</i><i style="float:right">20.00</i>', "Qty 1 20.00"],
    ["<label>Qty 1</label><label>20.00</label><button>5</button><button>6</button>", "Qty 1 20.00 5 6"],
    ["<select><option>1<option>20</select><legend>3</legend>4<details><summary>5</summary>6", "1\n20\n3\n4\n5\n6"],
    ['$20.00<img alt="x">12', "$20.00 12"],
    ['$<label>20</label><span style="display:inline-block">.00</span>', "$20.00"],
    ['1<img style="display:none">2', "12"],
  ])("keeps numbers apart that a browser shows apart: %s", (html, text) => {
    expect(htmlToText(html)).toBe(text);
  });

  it.each([
    ["Total&nbsp20.00 &pound20.00 &yen500 &nbspUSD 5", "Total 20.00 £20.00 ¥500 USD 5"],
    ["&ZeroWidthSpace;$5&hairsp;6&numsp;7&plus;", "$5 6 7+"],
    ["&notit; &AMP5 &COPY;2026", "¬it; &5 ©2026"],
    ["&euro20 &unknown; &NBSP;", "&euro20 &unknown; &NBSP;"],
  ])("reads entities as a browser does: %s", (html, text) => {
    expect(htmlToText(html)).toBe(text);
  });

  it("ends an open link at the next link", () => {
    expect(htmlToText('<a style="display:none">x<a href="y">Total $5</a><p>End $6')).toBe("Total $5\nEnd $6");
    expect(htmlToText("<a hidden>x<table><tr><td><a>secret</a></td></tr></table></a>z")).toBe("z");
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

  it("takes the HTML of a later mixed part before a plain stub", () => {
    const part = (boundary: string, lines: readonly string[]) => [`--${boundary}`, ...lines];
    const mail = crlf([
      "Content-Type: multipart/alternative; boundary=a",
      "",
      ...part("a", ["Content-Type: text/plain", "", "Please view this mail in an HTML reader."]),
      ...part("a", ["Content-Type: multipart/mixed; boundary=b", ""]),
      ...part("b", ["Content-Type: text/html", "", "<p>Total $20.00</p>"]),
      ...part("b", ["Content-Type: application/pdf", "", "x"]),
      ...part("b", ["Content-Type: text/html", "", "<p>Tax $2.00</p>"]),
      "--b--",
      "--a--",
    ]);
    expect(readMail(mail).text).toBe("Total $20.00\nTax $2.00");
  });

  it.each([
    ["boundary*0=ab;\r\n boundary*1=cd"],
    ["boundary*1*=%64; boundary*0*=us-ascii'en'%61bc"],
    ["boundary*=us-ascii''%61bcd"],
  ])("reads a boundary in parts: %s", (parameters) => {
    const lines = [`Content-Type: multipart/mixed; ${parameters}`, "", "--abcd", "", "Total $20", "--abcd--"];
    expect(readMail(crlf(lines)).text).toBe("Total $20");
  });

  it("reads base64 in padded pieces, and an encoding with a comment", () => {
    const pieces = ["Total", " $20", ".00"].map((text) => Buffer.from(text).toString("base64"));
    for (const body of [crlf(pieces), pieces.join("")])
      expect(readMail(`Content-Transfer-Encoding: base64\r\n\r\n${body}`).text).toBe("Total $20.00");
    const quoted = "Content-Transfer-Encoding: Quoted-Printable (soft)\r\n\r\nTotal =2420";
    expect(readMail(quoted).text).toBe("Total $20");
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

  it.each([
    ["Acme, Inc. <b@acme.com>", "b@acme.com"],
    ['"X" <b@acme.com> (Acme)', "b@acme.com"],
    ['"a@b.com, X" <b@acme.com>', "b@acme.com"],
    ["b@acme.com (Acme, Inc.)", "b@acme.com"],
  ])("sees one sender in %s", (from, address) => {
    expect(readMail(`From: ${from}\r\n\r\nx`)).toMatchObject({ oneSender: true, from: { address } });
  });

  it.each([
    "a@b.com, Acme <b@acme.com>",
    "Acme <b@acme.com>, a@b.com",
    "Acme <b@acme.com> (a@b.com)",
    "(a <a@b.com>) <b@acme.com>",
    'a\\"b <a@b.com> "<b@acme.com>',
    "<@b.com:b@acme.com>",
    "G: <b@acme.com>;",
    `<b@acme.com>${" ".repeat(4_000)}, <a@b.com>`,
  ])("does not trust an unclear sender: %s", (from) => {
    expect(readMail(`From: ${from}\r\n\r\nx`).oneSender).toBe(false);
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
