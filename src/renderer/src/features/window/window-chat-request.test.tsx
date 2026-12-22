import { cleanup, render, waitFor } from "@solidjs/testing-library";
import { flush } from "solid-js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { StoryAppProviders } from "../../../stories/conversation-story-support";
import { createMockMarion } from "../../../stories/mock-marion";
import { useWindowPage } from "./window-page-context";

let mock: ReturnType<typeof createMockMarion>;

beforeEach(() => {
  mock = createMockMarion();
  vi.stubGlobal("marion", mock.api);
  vi.stubGlobal("matchMedia", (query: string) => Object.assign(new EventTarget(), { matches: false, media: query }));
});

afterEach(() => {
  cleanup();
  mock.dispose();
  vi.unstubAllGlobals();
});

it("gives each request for the chat to the narrow window only once", async () => {
  const page: { current?: ReturnType<typeof useWindowPage> } = {};
  const Reader = () => {
    page.current = useWindowPage();
    return null;
  };
  render(() => (
    <StoryAppProviders>
      <Reader />
    </StoryAppProviders>
  ));
  await waitFor(() => expect(page.current).toBeDefined());
  expect(page.current?.takeChatRequest()).toBe(false);
  page.current?.requestChat();
  flush();
  expect(page.current?.takeChatRequest()).toBe(true);
  expect(page.current?.takeChatRequest()).toBe(false);
});
