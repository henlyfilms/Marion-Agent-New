// @vitest-environment node

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ExpectedPages } from "./expected-pages";

const PAGE = "https://example.com/sign-in";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

it("opens one web page for each action of the owner on that computer, for two minutes", () => {
  const pages = new ExpectedPages();
  expect(pages.take("laptop", PAGE)).toBeNull();
  pages.expect("laptop");
  expect(pages.take("other", PAGE)).toBeNull();
  for (const address of ["http://example.com", "file:///etc/passwd", "ssh://host", "no address", null])
    expect(pages.take("laptop", address)).toBeNull();
  expect(pages.take("laptop", PAGE)).toBe(PAGE);
  expect(pages.take("laptop", PAGE)).toBeNull();
  pages.expect("laptop");
  vi.advanceTimersByTime(2 * 60_000);
  expect(pages.take("laptop", PAGE)).toBeNull();
});
