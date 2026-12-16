import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { SlidingHighlight } from "./sliding-highlight";

const rows = ["one", "two", "three"];

function List() {
  const [active, setActive] = useState("one");
  return (
    <div style={{ position: "relative", width: 200 }}>
      <SlidingHighlight activeKey={active} selector="[data-row][aria-current]" />
      {rows.map((row) => (
        <button
          key={row}
          type="button"
          data-row
          aria-current={row === active ? "page" : undefined}
          style={{ display: "block", width: 200, height: 40 }}
          onClick={() => setActive(row)}
        >
          {row}
        </button>
      ))}
    </div>
  );
}

const highlight = () => document.querySelector<HTMLElement>(".sliding-highlight")!;

it("marks the active row on the first paint and slides on the first change", async () => {
  await using _screen = await render(<List />);
  const mark = highlight();
  await vi.waitFor(() => expect(mark.dataset.visible).toBe("true"));
  expect(mark.dataset.slide).toBe("false");
  expect(mark.style.height).toBe("40px");
  await page.getByRole("button", { name: "three" }).click();
  expect(highlight()).toBe(mark);
  await vi.waitFor(() => expect(mark.dataset.slide).toBe("true"));
  expect(mark.style.transform).toContain("80px");
});
