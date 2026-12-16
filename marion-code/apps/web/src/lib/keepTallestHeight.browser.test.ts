import { expect, it, vi } from "vite-plus/test";
import { keepTallestHeight } from "./keepTallestHeight";

it("keeps the tallest height until the window changes size", async () => {
  const box = document.createElement("div");
  const content = document.createElement("div");
  box.append(content);
  document.body.append(box);
  content.style.height = "420px";
  const stop = keepTallestHeight(box);
  await vi.waitFor(() => expect(box.style.minHeight).toBe("420px"));
  content.style.height = "200px";
  await new Promise(requestAnimationFrame);
  expect(box.offsetHeight).toBe(420);
  window.dispatchEvent(new Event("resize"));
  expect(box.offsetHeight).toBe(200);
  stop();
  box.remove();
});
