import { afterEach, describe, expect, it } from "vitest";
import { installCardDrafts } from "./card-drafts";

const STORAGE_KEY = "marion:phone-card-drafts";

function card(id: string | null, title: string): string {
  const field = `<input type="text" aria-label="Your answer" />`;
  const bubble = `<div class="question-prompt-bubble"><h2 class="question-prompt-title">${title}</h2>${field}</div>`;
  return id === null ? bubble : `<div data-card-id="${id}">${bubble}</div>`;
}

function answer(index: number): string {
  return document.querySelectorAll<HTMLInputElement>("input")[index]?.value ?? "";
}

function waitForObserver(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

afterEach(() => {
  document.body.innerHTML = "";
  localStorage.clear();
});

describe("phone card drafts", () => {
  it("fills only the card with the same prompt id, not a later card with the same title", async () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ "prompt:agent-1:old\u0000Your answer\u00000": { value: "Plan B", savedAt: Date.now() } }),
    );
    document.body.innerHTML = `${card("prompt:agent-1:new", "Which option?")}${card(null, "Which option?")}`;
    installCardDrafts();
    await waitForObserver();
    expect(answer(0)).toBe("");
    expect(answer(1)).toBe("");

    document.body.insertAdjacentHTML("beforeend", card("prompt:agent-1:old", "Which option?"));
    await waitForObserver();
    expect(answer(2)).toBe("Plan B");
  });

  it("forgets the draft of the answered card only", async () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        "prompt:a\u0000Your answer\u00000": { value: "first", savedAt: Date.now() },
        "prompt:b\u0000Your answer\u00000": { value: "second", savedAt: Date.now() },
      }),
    );
    document.body.innerHTML = `${card("prompt:a", "Which option?")}${card("prompt:b", "Which option?")}`;
    installCardDrafts();
    await waitForObserver();
    document
      .querySelector('[data-card-id="prompt:b"] .question-prompt-bubble')
      ?.insertAdjacentHTML("beforeend", '<p class="question-prompt-summary">Answered</p>');
    await waitForObserver();
    expect(Object.keys(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}"))).toEqual([
      "prompt:a\u0000Your answer\u00000",
    ]);
  });
});
