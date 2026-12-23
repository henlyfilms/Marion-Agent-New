import { describe, expect, it } from "vitest";
import type { GmailMail } from "../../backend/gmail/gmail-mail";
import { type MailFact, readBillingMail } from "./billing-mails";

const STRIPE = "invoice+statements@mail.anthropic.com";

function mail(change: Partial<GmailMail> & { sender?: string }): GmailMail {
  const { sender = STRIPE, ...rest } = change;
  return {
    accountId: "one",
    account: "owner@example.com",
    uid: 1,
    messageId: "<a@example>",
    from: { address: sender, name: "Sender" },
    subject: "Your receipt from Anthropic, PBC #2345-6789-0123",
    receivedAt: "2026-12-09T20:00:00.000Z",
    verified: true,
    text: "",
    ...rest,
  };
}

function read(change: Partial<GmailMail> & { sender?: string }): Partial<MailFact> | null {
  return readBillingMail(mail(change));
}

const CLAUDE_PLAN = `Anthropic, PBC
Receipt from Anthropic, PBC
$108.25
Paid December 9, 2026
Receipt number\t2345-6789-0123
Invoice number\tABCD1234-0004
Payment method\tVisa - 4242
Receipt #2345-6789-0123
Dec 9, 2026 – Jan 9, 2027
Max plan - 5x
Qty 1\t$100.00
Subtotal\t$100.00
Total excluding tax\t$100.00
Sales Tax - Texas (8.25% on $100.00)\t$8.25
Total\t$108.25
Amount paid\t$108.25
Questions? Visit our support site.`;

const CLAUDE_CREDIT = `Receipt from Anthropic, PBC
$27.06
Paid December 3, 2026
Receipt number\t2999-0001
Invoice number\tAPI99-0001
One-time credit purchase
Qty 1\t$25.00
Subtotal\t$25.00
Sales Tax (8.25% on $25.00)\t$2.06
Total\t$27.06
Amount paid\t$27.06`;

describe("billing mails", () => {
  it("reads a Claude plan receipt with tax, plan and period", () => {
    expect(read({ text: CLAUDE_PLAN })).toMatchObject({
      kind: "payment",
      service: "claude",
      date: "2026-12-09",
      amountUsd: 108.25,
      taxUsd: 8.25,
      plan: "Max 5x",
      interval: "month",
      periodStart: "2026-12-09",
      nextDate: "2027-01-09",
      full: true,
    });
  });

  it("keeps Claude API credits apart from the plan", () => {
    expect(read({ text: CLAUDE_CREDIT })).toMatchObject({
      kind: "payment",
      service: "claude-api",
      date: "2026-12-03",
      amountUsd: 27.06,
      taxUsd: 2.06,
      plan: null,
      full: false,
    });
  });

  it("reads labels and values that are on their own lines", () => {
    const text = CLAUDE_PLAN.replaceAll("\t", "\n");
    expect(read({ text })).toMatchObject({ kind: "payment", service: "claude", amountUsd: 108.25, taxUsd: 8.25 });
  });

  it("reads an upgrade that was charged for a part of the month", () => {
    const text = `Receipt from Anthropic, PBC
$71.50
Paid December 20, 2026
Invoice number\tABCD1234-0005
Dec 20, 2026 – Jan 9, 2027
Remaining time on Max plan - 5x after 20 Dec 2026
Qty 1\t$79.17
Unused time on Claude Pro after 20 Dec 2026
Qty 1\t-$13.12
Subtotal\t$66.05
Tax\t$5.45
Total\t$71.50
Amount paid\t$71.50`;
    expect(read({ text, receivedAt: "2026-12-20T20:00:00.000Z" })).toMatchObject({
      kind: "payment",
      amountUsd: 71.5,
      taxUsd: 5.45,
      plan: "Max 5x",
      nextDate: "2027-01-09",
      full: false,
    });
  });

  it("reads a Google AI order with tax", () => {
    const text = `Thank you. You've made a subscription purchase from Google LLC on Google Play.
Order number: GPA.3333-4444-5555-66666
Order date: Dec 8, 2026 10:12:13 AM PST
Item\tPrice
Google AI Ultra 5x (Google One)\t$91.59/month
Auto-renewing subscription
Tax: $7.55
Total: $99.14/month
Payment method: Visa-4242`;
    expect(
      read({
        sender: "googleplay-noreply@google.com",
        subject: "Your Google Play Order Receipt from Dec 8, 2026",
        text,
      }),
    ).toMatchObject({
      kind: "payment",
      service: "google",
      date: "2026-12-08",
      amountUsd: 99.14,
      taxUsd: 7.55,
      plan: "AI Ultra 5x",
      interval: "month",
    });
  });

  it("reads OpenAI plans and API credits from both senders", () => {
    const plan = `Receipt from OpenAI, LLC
$21.65
Paid November 16, 2026
Receipt number\t1111-2222
Nov 16 – Dec 16, 2026
ChatGPT Plus Subscription
Qty 1\t$20.00
Subtotal\t$20.00
Tax\t$1.65
Total\t$21.65
Amount paid\t$21.65`;
    expect(
      read({
        sender: "invoice+statements+acct_1@stripe.com",
        subject: "Your receipt from OpenAI, LLC #1111-2222",
        text: plan,
        receivedAt: "2026-11-16T20:00:00.000Z",
      }),
    ).toMatchObject({
      service: "chatgpt",
      plan: "Plus",
      periodStart: "2026-11-16",
      nextDate: "2026-12-16",
      taxUsd: 1.65,
    });
    expect(
      read({
        sender: "noreply@tm.openai.com",
        subject: "Your OpenAI API account has been funded",
        text: "Hi,\nWe charged $15.00 to your credit card ending in 4242 to fund your OpenAI API credit balance.",
      }),
    ).toMatchObject({ kind: "payment", service: "openai-api", amountUsd: 15, taxUsd: null });
  });

  it("tells Gemini API, Colab, Modal and unclear Google Cloud payments apart", () => {
    const google = (text: string) =>
      read({ sender: "payments-noreply@google.com", subject: "Google Payments: your receipt", text });
    expect(google("Payment received\nGemini API prepayment\t$5.00\nTotal\t$5.00")).toMatchObject({
      kind: "payment",
      service: "gemini-api",
      amountUsd: 5,
    });
    expect(google("Google Colab\nPay As You Go 100 compute units\t$9.99\nTotal\t$9.99")).toMatchObject({
      service: "colab",
      amountUsd: 9.99,
    });
    expect(google("Google Cloud Platform\nTotal\t$5.00")).toMatchObject({
      kind: "problem",
      problem: "service",
      service: "gemini-api",
      amountUsd: 5,
    });
    expect(google("YouTube Premium\nTotal\t$13.99")).toBeNull();
    expect(
      read({
        sender: "invoice+statements+acct_2@stripe.com",
        subject: "Your receipt from Modal Labs, Inc. #1-2",
        text: "Amount paid\t$0.01",
      }),
    ).toMatchObject({ service: "modal", amountUsd: 0.01 });
  });

  it("counts a refund as money back", () => {
    const text = "Refund from Anthropic, PBC\nReceipt number\t2345-6789-0123\nClaude Pro\t$20.00\nRefund\t$21.65";
    expect(read({ subject: "Your refund from Anthropic, PBC #2345", text })).toMatchObject({
      kind: "refund",
      service: "claude",
      amountUsd: -21.65,
    });
  });

  it("never counts a mail from a sender that it cannot confirm", () => {
    expect(read({ text: CLAUDE_PLAN, verified: false })).toMatchObject({ kind: "problem", problem: "sender" });
    expect(read({ text: CLAUDE_PLAN, sender: "billing@anthropic.com.example.net" })).toBeNull();
    expect(read({ text: CLAUDE_PLAN, sender: "billing@notanthropic.com" })).toBeNull();
    expect(
      read({ text: CLAUDE_PLAN, sender: "receipts@stripe.com", subject: "Your receipt from Some Shop" }),
    ).toBeNull();
  });

  it("asks when an amount is missing, unclear or in another currency", () => {
    expect(read({ text: "Thank you for your payment. See the attached PDF. Claude Pro" })).toMatchObject({
      kind: "problem",
      problem: "amount",
      service: "claude",
    });
    expect(read({ text: "Claude Pro\nTotal\t$20.00\nTotal\t$21.65" })).toMatchObject({ problem: "amount" });
    expect(read({ text: "Claude Pro\nAmount paid\t€21.65" })).toMatchObject({ problem: "currency", amountUsd: null });
    expect(read({ text: "Claude Pro\nAmount paid\tCA$21.65" })).toMatchObject({ problem: "currency" });
  });

  it.each([
    [
      "a failed payment",
      "Your payment to Anthropic failed",
      "We could not charge your card. Claude Pro\nTotal\t$20.00",
    ],
    [
      "an upcoming charge",
      "Your plan renews soon",
      "Your Claude Pro plan renews. You will be charged $20.00 on Jan 9.",
    ],
    ["news with a price", "New in Claude", "Claude Pro is $20.00 a month. Total freedom."],
    ["a sign-in code", "Your sign-in link", "Use this link to sign in to Claude Pro."],
  ])("ignores %s", (_name, subject, text) => {
    expect(read({ subject, text })).toBeNull();
  });

  const OPENAI = "noreply@tm.openai.com";
  const PLAY = "googleplay-noreply@google.com";

  it.each([
    ["a charge that was not possible", OPENAI, "Action needed", "We couldn’t process your payment of $21.65."],
    ["a card that failed", STRIPE, "Payment problem", "We couldn't charge your card for Claude Pro.\nTotal\t$21.65"],
    ["a problem with the payment", STRIPE, "There was a problem with your payment", "Claude Max plan\nTotal\t$108.25"],
    ["a table of the next payment", STRIPE, "Your subscription will renew soon", "Claude Pro\nTotal\t$216.50"],
    ["a new price", STRIPE, "Changes to your Claude subscription price", "New monthly total: $25.00\nClaude Pro"],
    ["an unpaid invoice", STRIPE, "New invoice from Anthropic", "Claude API\nTotal\t$12.34\nAmount due\t$12.34"],
    ["free credits", STRIPE, "Claim your API credits", "Total credits: $50.00\nClaude API"],
    ["a gift", STRIPE, "Your subscription gift", "Total value\t$20.00\nClaude Pro"],
    ["a total below zero", STRIPE, "Your invoice from Anthropic", "Claude Pro\nTotal\t-$76.80"],
    ["a policy mail", STRIPE, "Updates to our cancellation policy", "How subscription refunds work. Claude Pro"],
    ["a condition", OPENAI, "Changes to ChatGPT Plus", "If your subscription is canceled, you keep access."],
    ["a service status", STRIPE, "Service restored: errors", "Claude Pro and Max"],
    [
      "a phone with a free Google AI plan",
      PLAY,
      "Your order receipt",
      "Order number: GS.1234-5678\nPixel 11 Pro\t$999.00\nGoogle AI Pro (12 months)\t$0.00\nTotal\t$999.00",
    ],
    [
      "another Google service with Google One in the footer",
      PLAY,
      "Your Google Play Order Receipt",
      "Order number: GPA.1111-2222\nYouTube Premium\t$13.99/month\nTotal: $13.99/month\nGet more with Google One.",
    ],
  ])("does not count %s", (_name, sender, subject, text) => {
    expect(read({ sender, subject, text })).toBeNull();
  });

  it("asks about a Google order with more than one paid item, and an invoice that does not say paid", () => {
    const text = "Order number: GPA.1111-2222\nGame\t$5.00\nGoogle AI Pro\t$19.99\nTotal\t$24.99";
    expect(read({ sender: PLAY, subject: "Your order receipt", text })).toMatchObject({ problem: "service" });
    expect(read({ subject: "Your invoice from Anthropic", text: "Claude Pro\nTotal\t$21.65" })).toMatchObject({
      kind: "problem",
      problem: "unproven",
      amountUsd: 21.65,
    });
  });

  it("counts a real payment that also tells about cancels and problems", () => {
    expect(
      read({
        sender: OPENAI,
        subject: "Your OpenAI API account has been funded",
        text: "We charged $15.00 to your credit card. If this charge was not made by you, contact support.",
      }),
    ).toMatchObject({ kind: "payment", service: "openai-api", amountUsd: 15 });
    expect(
      read({
        sender: OPENAI,
        subject: "You've subscribed to ChatGPT Plus",
        text: "ChatGPT Plus\t$20.00\nTotal\t$21.65\nYour subscription renews each month until it is canceled.",
      }),
    ).toMatchObject({ kind: "payment", service: "chatgpt", amountUsd: 21.65, plan: "Plus" });
  });

  it.each(["$21.65 CAD", "$34.00 AUD", "A$34.00"])("does not read %s as US dollars", (amount) => {
    expect(read({ text: `Claude Pro\nAmount paid\t${amount}` })).toMatchObject({ problem: "currency" });
  });

  it("keeps extra usage apart from the plan, and the price apart from an applied balance", () => {
    const extra = "Extra usage, Max plan - 5x\nQty 1\t$20.00\nTax\t$1.65\nTotal\t$21.65\nAmount paid\t$21.65";
    expect(read({ text: extra })).toMatchObject({ kind: "payment", service: "claude", plan: null, full: false });
    expect(read({ text: "Extra usage credits\t$20.00\nAmount paid\t$20.00" })).toMatchObject({
      kind: "payment",
      service: "claude",
    });
    const applied = CLAUDE_PLAN.replace("$108.25\nPaid", "$88.25\nPaid").replace(
      "Amount paid\t$108.25",
      "Applied balance\t-$20.00\nAmount paid\t$88.25",
    );
    expect(read({ text: applied })).toMatchObject({ amountUsd: 88.25, priceUsd: 108.25, taxUsd: 8.25, full: true });
  });

  it("reads an upgrade with the plan names on their own lines", () => {
    const text = `Dec 10, 2026 – Jan 1, 2027
Unused time on
ChatGPT Plus Subscription after 10 Dec 2026
Qty 1\t-$14.19
Remaining time on
ChatGPT Pro Subscription after 10 Dec 2026
Qty 1\t$172.25
Subtotal\t$158.06
Tax\t$13.04
Amount paid\t$171.10`;
    expect(read({ sender: OPENAI, subject: "Your receipt from OpenAI, LLC", text })).toMatchObject({
      amountUsd: 171.1,
      plan: "Pro",
      full: false,
    });
  });

  it("reads the receipt number and the tax of a refund", () => {
    const text = "One-time credit purchase\nQty 1\t$25.00\nTax\t$2.06\nSubtotal\t$25.00\nRefund\t$27.06";
    expect(read({ subject: "Your refund from Anthropic, PBC #2999-0001", text })).toMatchObject({
      kind: "refund",
      service: "claude-api",
      amountUsd: -27.06,
      taxUsd: 2.06,
      references: ["2999-0001"],
    });
  });

  it("takes the end of the access as the end date of a cancel, and no plan from a signature", () => {
    const subject = "Your Claude subscription has been canceled";
    const text = "Your plan was canceled on December 10, 2026. You can use it until January 9, 2027.\nThe Claude Team";
    expect(read({ subject, text })).toMatchObject({ kind: "cancelled", nextDate: "2027-01-09", plan: null });
  });

  it.each([
    [
      "a reminder",
      PLAY,
      "Your Google Play subscription payment reminder",
      "Google AI Pro (annual)\nOrder number: GPA.1111-2222\nTotal: $199.99/year\nYou'll be charged on Jan 8, 2027.",
    ],
    [
      "a new price",
      PLAY,
      "Your subscription price is changing",
      "Order number: GPA.1111-2222\nGoogle AI Pro\t$19.99/month\nNew total: $24.99/month",
    ],
    ["a plan on hold", PLAY, "Your subscription is on hold", "Google AI Pro\nOrder number: GPA.1\nTotal: $19.99"],
    [
      "an earlier charge in a renewal mail",
      STRIPE,
      "Your annual subscription renews soon",
      "Claude Pro\nOn January 9, 2026 you were charged $200.00.",
    ],
    [
      "an earlier charge in a mail about changes",
      OPENAI,
      "Changes to your ChatGPT subscription",
      "Last month you were charged $20.00. From January your price is $25.00.",
    ],
    [
      "an earlier charge in a mail about a low balance",
      OPENAI,
      "Your OpenAI API credit balance is low",
      "Your balance is $2.10. Last time you were charged $10.00 on Dec 1.",
    ],
    [
      "a refund that was asked for",
      STRIPE,
      "We received your refund request",
      "Claude Pro\nRefund amount\t$21.65\nWe will review it.",
    ],
    [
      "a refund that was denied",
      PLAY,
      "Your refund request update",
      "Google AI Pro\nRefund amount: $19.99\nThis purchase is not eligible for a refund.",
    ],
    [
      "a payment that was stopped",
      STRIPE,
      "Your payment was canceled",
      "Claude Pro\nTotal\t$20.00\nYou were not charged.",
    ],
    ["an old cancel", STRIPE, "Come back to Claude", "You canceled your Claude Pro plan last month."],
  ])("does not count %s in a mail that is no receipt", (_name, sender, subject, text) => {
    expect(read({ sender, subject, text })).toBeNull();
  });

  it.each([
    [
      OPENAI,
      "Your OpenAI API account has been funded",
      "We charged $15.00 to your credit card and your credits will be available shortly.",
      { kind: "payment", amountUsd: 15 },
    ],
    [
      OPENAI,
      "Your OpenAI API account has been funded",
      "This is a confirmation that we have just\ncharged $15.00 to the card that ends in 4242.",
      { kind: "payment", amountUsd: 15 },
    ],
    [
      OPENAI,
      "Your OpenAI API account has been funded",
      "Your credits are ready.",
      { kind: "problem", problem: "amount", amountUsd: null },
    ],
    [
      OPENAI,
      "Your refund from OpenAI",
      "Your refund of $21.65 for ChatGPT Plus is on its way and will take 5-10 business days.",
      { kind: "problem", problem: "unproven", amountUsd: -21.65 },
    ],
    [
      PLAY,
      "Your Google Play refund",
      "A refund of $19.99 for Google AI Pro will be issued to your card.",
      { kind: "problem", problem: "unproven", amountUsd: -19.99 },
    ],
    [
      PLAY,
      "Your Google Play order has been canceled",
      "Order number: GPA.1111-2222\nGoogle AI Pro\t$19.99\nTotal\t$19.99",
      { kind: "problem", problem: "unproven", amountUsd: -19.99 },
    ],
    [
      PLAY,
      "Your Google Play Order Receipt",
      "Order number: GPA.1111-2222\nClaude Pro (Claude by Anthropic)\t$21.65/month\nTotal: $21.65/month",
      { kind: "problem", problem: "service", service: "claude", amountUsd: 21.65 },
    ],
    [
      STRIPE,
      "Your receipt from Anthropic #1111-2222",
      "Workspace\nQty 1\t$25.00\nAmount paid\t$25.00\nQuestions about your Max plan?",
      { kind: "problem", problem: "service", amountUsd: 25 },
    ],
  ])("keeps a real amount from %s with the subject %s", (sender, subject, text, expected) => {
    expect(read({ sender, subject, text })).toMatchObject(expected);
  });

  it("books a refund on its own day, with only the tax that the amounts prove", () => {
    const subject = "Your refund from Anthropic, PBC #2345-6789";
    const text = "$20.00\nPaid December 30, 2026\nClaude Pro\nTax\t$1.65\nAmount refunded\t$20.00";
    const receivedAt = "2027-01-05T20:00:00.000Z";
    expect(read({ subject, text, receivedAt })).toMatchObject({ kind: "refund", date: "2027-01-05", taxUsd: null });
    const dated = "Refunded on January 4, 2027\nPaid December 30, 2026\nClaude Pro\nAmount refunded\t$20.00";
    expect(read({ subject, text: dated, receivedAt })).toMatchObject({ date: "2027-01-04", amountUsd: -20 });
  });

  it("reads a column of labels next to a column of amounts, and asks when they do not match", () => {
    const paid = { kind: "payment", amountUsd: 21.65, taxUsd: 1.65 };
    expect(
      read({ text: "Subtotal\nTax\nTotal\nAmount paid\n$20.00\n$1.65\n$21.65\n$21.65\nClaude Pro" }),
    ).toMatchObject(paid);
    expect(
      read({ text: "Subtotal\nTax\nTotal\nAmount paid\t$20.00\n$1.65\n$21.65\n$21.65\nClaude Pro" }),
    ).toMatchObject(paid);
    expect(
      read({ text: "Subtotal\nTax\nTotal\nAmount paid\n$20.00\n$20.00\n$1.65\n$21.65\n$21.65\nClaude Pro" }),
    ).toMatchObject({ kind: "problem", problem: "amount" });
  });

  it("takes no regular price from a free or reduced month", () => {
    const free = CLAUDE_PLAN.replaceAll("$108.25", "$0.00").replace(
      "Subtotal",
      "Free month (100% off)\t-$100.00\nSubtotal",
    );
    expect(read({ text: free })).toMatchObject({ kind: "payment", amountUsd: 0, full: false });
    const reduced = CLAUDE_PLAN.replace("Subtotal", "Launch\t-$50.00\nSubtotal");
    expect(read({ text: reduced })).toMatchObject({ amountUsd: 108.25, full: false });
  });

  it("does not call the tax zero when the price includes it", () => {
    const text = "Claude Pro\nSubtotal\t$20.00\nTotal\t$20.00\nAmount paid\t$20.00";
    expect(read({ text })).toMatchObject({ taxUsd: 0 });
    expect(read({ text: `${text}\nIncludes VAT of $3.33` })).toMatchObject({ taxUsd: 3.33 });
    expect(read({ text: `${text}\nPrices include tax` })).toMatchObject({ taxUsd: null });
  });

  it("reads a cancel that was taken back, and a storage plan by its size first", () => {
    const text = "Your Claude Pro subscription continues.";
    expect(read({ subject: "Your cancellation has been reversed", text })).toMatchObject({ kind: "resumed" });
    const order = "Order number: GPA.1111-2222\n2 TB (Google One)\t$9.99/month\nTotal: $9.99/month";
    expect(read({ sender: PLAY, subject: "Your Google Play Order Receipt", text: order })).toMatchObject({
      kind: "payment",
      plan: "Google One 2 TB",
    });
  });

  it.each([
    [
      STRIPE,
      "Your invoice from Anthropic, PBC #ABCD1234-0004",
      "Paid December 9, 2026\nClaude Pro\t$21.65\nAmount paid\t$21.65\nYou will be charged automatically each month.",
    ],
    [
      OPENAI,
      "ChatGPT - Your new plan",
      "Order date: Dec 9, 2026\nChatGPT Plus\t$21.65\nTotal\t$21.65\nYour card will be charged each month.",
    ],
    [
      PLAY,
      "Your Google One order",
      "Order date: Dec 9, 2026\nGoogle AI Pro\t$21.65/month\nTotal: $21.65/month\nYou'll be charged automatically.",
    ],
    [STRIPE, "Payment received: Visa ending in 4242", "Claude Pro\nAmount paid\t$21.65"],
    [STRIPE, "Thank you for your payment with the card ending in 4242", "Claude Pro\nAmount paid\t$21.65"],
    [STRIPE, "Invoice paid for your plan change", "Claude Pro\nAmount paid\t$21.65"],
    [
      STRIPE,
      "Your receipt from Anthropic",
      "Receipt from Anthropic, PBC\n$21.65\nPaid December 9, 2026\nMax plan - 5x\nPayment method\tVisa 4242",
    ],
    [
      STRIPE,
      "Your receipt from Anthropic",
      "Claude Pro\nBilled monthly\nDec 9, 2026 – Jan 9, 2027\nQty 1\n$21.65\nAmount paid\t$21.65",
    ],
  ])("counts a real payment from %s with the subject %s", (sender, subject, text) => {
    expect(read({ sender, subject, text })).toMatchObject({ kind: "payment", problem: null, amountUsd: 21.65 });
  });

  it.each([
    [
      PLAY,
      "Your Google AI Pro trial is ending in 3 days",
      "Order date: Dec 2, 2026\nGoogle AI Pro (Google One)\t$19.99/month\nTotal: $19.99/month\nYou'll be charged on Dec 12, 2026 unless you cancel.",
    ],
    [
      PLAY,
      "Your Google AI Pro free trial has started",
      "Order date: Dec 2, 2026\nGoogle AI Pro (Google One)\t$19.99/month\nTotal: $19.99/month\nYou'll be charged on Dec 12, 2026.",
    ],
    [
      STRIPE,
      "Changes to our paid plans",
      "You paid $20.00 for Claude Pro on December 9, 2026. From January it is $25.00.",
    ],
    [STRIPE, "Your paid plan will renew soon", "Claude Pro\nTotal\t$20.00"],
    [
      PLAY,
      "Your Google Play Order Receipt",
      "YouTube Premium\n$13.99\nPaid with Visa-4242\nTotal: $13.99\nGet more with Google One.",
    ],
  ])("counts nothing for a mail from %s with the subject %s", (sender, subject, text) => {
    expect(read({ sender, subject, text })).toBeNull();
  });

  it("asks about an order that starts a trial, and about two products with one total", () => {
    const trial =
      "Order date: Dec 2, 2026\nGoogle AI Pro (Google One)\t$19.99/month\nTotal: $19.99/month\nYou'll be charged on Dec 12, 2026 unless you cancel.";
    expect(read({ sender: PLAY, subject: "Your Google One order", text: trial })).toMatchObject({
      problem: "unproven",
    });
    const other = "Thank you, Google One member.\nOrder date: Dec 9, 2026\nItem\nPrice\nGem Pack\t$4.99\nTotal: $4.99";
    expect(read({ sender: PLAY, subject: "Your Google Play Order Receipt", text: other })).toMatchObject({
      problem: "service",
    });
    const two = "Google AI Pro\n$19.99\nGem Pack\n$5.00\nPaid with Visa-4242\nTotal: $24.99";
    expect(read({ sender: PLAY, subject: "Your Google Play Order Receipt", text: two })).toMatchObject({
      problem: "service",
    });
  });

  it("asks when the cents of an amount stand apart", () => {
    const text = "Claude Pro\nAmount paid\t$108 25\nPaid December 9, 2026";
    expect(read({ text })).toMatchObject({ problem: "amount", amountUsd: null });
    expect(read({ text: text.replace("$108 25", "$108 1") })).toMatchObject({ problem: null, amountUsd: 108 });
  });

  it.each([
    ["We received your request. After review, we have issued a refund of $21.65 for Claude Pro to your card.", null],
    ["When you canceled Claude Pro, we issued a refund of $21.65.", null],
    ["Claude Pro refund: $21.65. We tell you when the refund has been issued.", "unproven"],
  ])("reads the refund in: %s", (text, problem) => {
    expect(read({ subject: "Your refund from Anthropic", text })).toMatchObject({ problem, amountUsd: -21.65 });
  });

  it("asks when a mail about a change also says that something was paid", () => {
    const text = "Claude Pro\nAmount paid\t$21.65";
    expect(read({ subject: "Your subscription price is changing", text })).toMatchObject({ problem: "unproven" });
    const planned = "Claude Pro\nTotal\t$21.65\nYou will be charged on January 9.";
    expect(read({ subject: "Your invoice from Anthropic", text: planned })).toMatchObject({ problem: "unproven" });
  });

  it.each([
    [
      "We received your refund request",
      "Claude Pro\nRefund amount\t$21.65\nWe will review it. If approved, the money is refunded to your card.",
    ],
    [
      "Your refund request update",
      "Claude Pro\nRefund amount: $19.99\nThis purchase is not eligible for a refund. Approved requests are refunded to the original payment method.",
    ],
    [
      "Your refund request update",
      "Claude Pro\nRefund amount: $5.00\nWe will review it. If it was refunded, we tell you.",
    ],
  ])("does not take a rule about refunds as a refund: %s", (subject, text) => {
    expect(read({ subject, text })).toBeNull();
  });

  it("keeps the regular price with an empty discount and an offer below the total", () => {
    const text = CLAUDE_PLAN.replace("Subtotal", "Discount\t$0.00\nSubtotal");
    expect(read({ text: `${text}\nSwitch to annual billing and get 17% off: $200.00 per year` })).toMatchObject({
      full: true,
      amountUsd: 108.25,
    });
  });

  it("takes the plan of a cancel from the cancel, not from an offer", () => {
    const text = "You can use it until January 9, 2027. Want to stay with us for less? Claude Pro is $20 a month.";
    expect(read({ subject: "Your Claude subscription has been canceled", text })).toMatchObject({
      kind: "cancelled",
      plan: null,
    });
  });

  it("notices a cancel with its end date, and a restart", () => {
    expect(
      read({
        subject: "Your Claude subscription has been canceled",
        text: "Your Max plan has been canceled. You can use it until January 9, 2027.",
      }),
    ).toMatchObject({ kind: "cancelled", service: "claude", nextDate: "2027-01-09" });
    expect(
      read({
        sender: "googleplay-noreply@google.com",
        subject: "Your subscription from Google One has been canceled",
        text: "Google AI Pro (Google One)\nYour subscription ends on Jan 8, 2027.",
      }),
    ).toMatchObject({ kind: "cancelled", service: "google", nextDate: "2027-01-08" });
    expect(
      read({ subject: "Your Claude plan has been reactivated", text: "Welcome back to Claude Pro." }),
    ).toMatchObject({
      kind: "resumed",
    });
    expect(
      read({ subject: "Your Claude subscription has been canceled", text: "Until January 9, 2027.", verified: false }),
    ).toBeNull();
  });

  it("reads hostile text in a short time", () => {
    const started = performance.now();
    for (const part of ["$1,", "Total ", "(", "Dec 9 – ", "tax 1.1 ", "receipt number ", "\t\n", "9", "refund $"])
      read({ text: part.repeat(Math.ceil(40_000 / part.length)) });
    expect(performance.now() - started).toBeLessThan(3_000);
  });
});
