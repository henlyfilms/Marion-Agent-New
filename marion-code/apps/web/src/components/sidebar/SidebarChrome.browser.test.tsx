import { afterEach, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { SidebarProvider } from "../ui/sidebar";
import { CollapsedSidebarReturn } from "./MarionAgentReturn";
import { SidebarChromeFooter } from "./SidebarChrome";

const posted = vi.hoisted(() => [] as unknown[]);

vi.mock(import("~/lib/marionAgentHostBridge"), async (original) => ({
  ...(await original()),
  isMarionAgentEmbedded: () => true,
  postToMarionAgentHost: (message) => {
    posted.push(message);
    return true;
  },
}));

afterEach(() => {
  posted.length = 0;
});

it.each(["/", "/pull-requests", "/issues"])(
  "keeps Back to Marion Agent above the utility buttons on %s",
  async (router) => {
    await using _screen = await render(
      <SidebarProvider>
        <SidebarChromeFooter />
      </SidebarProvider>,
      { router },
    );
    const back = page.getByRole("button", { name: "Back to Marion Agent" });
    const settings = page.getByRole("button", { name: "Settings" });
    await expect.element(back).toBeVisible();
    const footer = back.element().closest('[data-sidebar="footer"]');
    expect(footer).not.toBeNull();
    expect(footer?.contains(settings.element())).toBe(true);
    expect(back.element().getBoundingClientRect().bottom).toBeLessThanOrEqual(
      settings.element().getBoundingClientRect().top,
    );
    await back.click();
    expect(posted).toEqual([{ type: "marion-code:toggle-host" }]);
  },
);

it("keeps the utility buttons in place when a utility page adds its Back button", async () => {
  const leftOfSettings = async (router: string) => {
    await using _screen = await render(
      <SidebarProvider>
        <SidebarChromeFooter />
      </SidebarProvider>,
      { router },
    );
    return page.getByRole("button", { name: "Settings" }).element().getBoundingClientRect().left;
  };
  expect(await leftOfSettings("/issues")).toBe(await leftOfSettings("/"));
});

it("offers the way back while the sidebar is collapsed", async () => {
  await using _screen = await render(
    <SidebarProvider defaultOpen={false}>
      <CollapsedSidebarReturn showSidebar />
    </SidebarProvider>,
  );
  await page.getByRole("button", { name: "Back to Marion Agent" }).click();
  expect(posted).toEqual([{ type: "marion-code:toggle-host" }]);
});
