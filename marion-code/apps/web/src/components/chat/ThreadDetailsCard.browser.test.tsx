import { StrictMode } from "react";
import { EnvironmentId, ThreadId, type ScopedThreadRef } from "@marion-code/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { act, render } from "../../../test/render";
import { useRightPanelStore } from "../../rightPanelStore";
import { PopoverCreateHandle } from "../ui/popover";
import { createChatCanvasStore } from "./canvasStore";
import { ChatCanvas } from "./ChatCanvas";
import { ChatCanvasContext } from "./ChatCanvasContext";
import { resolveChatCanvasLayout } from "./chatCanvasLayout";
import { ThreadDetailsCard } from "./ThreadDetailsCard";

vi.mock(import("~/state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: () => ({ data: null, error: null }) as never,
}));
const threadB: ScopedThreadRef = {
  environmentId: EnvironmentId.make("environment"),
  threadId: ThreadId.make("thread-b"),
};
const container = { width: 1200, height: 800 };

function setup() {
  useRightPanelStore.setState({ threadPanelOpenByThreadKey: {} });
  const anchor = document.createElement("div");
  document.body.append(anchor);
  return {
    anchor: { current: anchor },
    handle: PopoverCreateHandle(),
    [Symbol.dispose]: () => anchor.remove(),
  };
}

function Card({
  threadRef,
  fixture,
  rows = 1,
  automationRows = 0,
  serverOverflowRows = 0,
  issueListRows = 0,
}: {
  threadRef: ScopedThreadRef;
  fixture: ReturnType<typeof setup>;
  /** Rows of 100px shown at full density. Compact always takes 50px. */
  rows?: number;
  /** Rows of 100px in an automations list shown at full density. */
  automationRows?: number;
  /** Rows of 100px that expanded server lists add, which density ignores. */
  serverOverflowRows?: number;
  /** Rows of 100px that expanded linked issues add, which density ignores. */
  issueListRows?: number;
}) {
  return (
    // The web root renders in StrictMode, which re-runs ref callbacks on every mount.
    <StrictMode>
      <ChatCanvasContext
        value={{
          container,
          layout: resolveChatCanvasLayout({ container, preview: null }),
          previewKey: null,
          detailsCardTopInset: 0,
        }}
      >
        <ThreadDetailsCard
          threadRef={threadRef}
          anchor={fixture.anchor}
          handle={fixture.handle}
          contentKey={String(rows)}
        >
          {(density) => (
            <>
              <p style={{ height: density === "full" ? rows * 100 : 50 }}>
                Details for {threadRef.threadId}
              </p>
              <button type="button" aria-roledescription="sortable" aria-pressed="false">
                Grip
              </button>
              {density === "full" && automationRows > 0 ? (
                <section data-thread-automations-panel style={{ height: automationRows * 100 }} />
              ) : null}
              {density === "full" && serverOverflowRows > 0 ? (
                <div
                  data-thread-details-server-overflow
                  style={{ height: serverOverflowRows * 100 }}
                />
              ) : null}
              {issueListRows > 0 ? (
                <div data-thread-details-issue-list style={{ height: issueListRows * 100 }} />
              ) : null}
            </>
          )}
        </ThreadDetailsCard>
      </ChatCanvasContext>
    </StrictMode>
  );
}

it("reopens after a normal close", async () => {
  using fixture = setup();
  await using _screen = await render(<Card threadRef={threadB} fixture={fixture} />);
  const setOpen = (open: boolean) =>
    act(() => useRightPanelStore.getState().setThreadPanelOpen(threadB, open));
  await setOpen(true);
  await expect.element(page.getByText("Details for thread-b")).toBeVisible();
  await setOpen(false);
  await expect.element(page.getByText("Details for thread-b")).not.toBeInTheDocument();
  await setOpen(true);
  await expect.element(page.getByText("Details for thread-b")).toBeVisible();
});

it.each([700, 1000, 1500])("opens over a %spx wide chat without moving it", async (width) => {
  using fixture = setup();
  const store = createChatCanvasStore();
  await using _screen = await render(
    <div style={{ width, height: 700, display: "flex" }}>
      <ChatCanvas store={store} rightPanelOpen={false} preview={null} composerOverlayElement={null}>
        <div
          data-testid="lane"
          style={{
            marginInlineStart: "var(--chat-lane-inset-start)",
            marginInlineEnd: "var(--chat-lane-inset-end)",
            height: 400,
          }}
        />
        <ThreadDetailsCard
          threadRef={threadB}
          anchor={fixture.anchor}
          handle={fixture.handle}
          contentKey="one"
        >
          {() => <button type="button">Details row</button>}
        </ThreadDetailsCard>
      </ChatCanvas>
    </div>,
  );
  const lane = () => {
    const { x, y, width, height } = page.getByTestId("lane").element().getBoundingClientRect();
    return { x, y, width, height };
  };
  const before = lane();
  await act(() => useRightPanelStore.getState().setThreadPanelOpen(threadB, true));
  await expect.element(page.getByRole("button", { name: "Details row" })).toBeVisible();
  expect(lane()).toEqual(before);
});

it("stays open while the sidebar toggles and closes on Escape and on a press outside", async () => {
  using fixture = setup();
  await using _screen = await render(
    <>
      <div data-sidebar-control>
        <button type="button">Toggle sidebar</button>
      </div>
      <button type="button">Chat</button>
      <Card threadRef={threadB} fixture={fixture} />
    </>,
  );
  const details = page.getByText("Details for thread-b");
  const open = () => act(() => useRightPanelStore.getState().setThreadPanelOpen(threadB, true));
  await open();
  await expect.element(details).toBeVisible();
  await page.getByRole("button", { name: "Toggle sidebar" }).click();
  await new Promise((resolve) => setTimeout(resolve, 400));
  await expect.element(details).toBeVisible();
  await page.getByRole("button", { name: "Chat", exact: true }).click();
  await expect.element(details).not.toBeInTheDocument();
  await open();
  await expect.element(details).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(details).not.toBeInTheDocument();
});
