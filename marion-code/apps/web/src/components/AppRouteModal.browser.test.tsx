import { redirect, useLocation } from "@tanstack/react-router";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../test/render";
import { useCommitOnBlur } from "../hooks/useCommitOnBlur";
import { AppRouteModal } from "./AppRouteModal";

vi.mock("./chat/GlobalVoiceInputIndicator", () => ({ GlobalVoiceInputIndicator: () => null }));

function CommitOnBlurField({ onCommit }: { onCommit: (next: string) => void }) {
  return <input aria-label="Instructions" {...useCommitOnBlur("", onCommit)} />;
}

describe("AppRouteModal", () => {
  it("commits a focused field when Esc closes it", async () => {
    const onCommit = vi.fn();
    await using _screen = await render(
      <AppRouteModal label="Settings">
        <CommitOnBlurField onCommit={onCommit} />
      </AppRouteModal>,
      { router: "/settings/general" },
    );

    await page.getByRole("textbox", { name: "Instructions" }).fill("Keep titles short");
    await userEvent.keyboard("{Escape}");

    expect(onCommit).toHaveBeenCalledWith("Keep titles short");
  });

  // regression: #42075. Navigation: Back (mod+[) leaves the Settings route without closing the dialog.
  it("commits a focused field when the route goes back", async () => {
    const onCommit = vi.fn();
    function SettingsRoute() {
      const pathname = useLocation({ select: (location) => location.pathname });
      return pathname.startsWith("/settings") ? (
        <AppRouteModal label="Settings">
          <CommitOnBlurField onCommit={onCommit} />
        </AppRouteModal>
      ) : null;
    }
    await using screen = await render(<SettingsRoute />, { router: "/" });
    // The app redirects /settings, and the router skips onBeforeNavigate after a redirect.
    screen.router!.routeTree.update({
      beforeLoad: ({ location }: { location: { pathname: string } }) => {
        if (location.pathname === "/settings") throw redirect({ to: "/settings/general" });
      },
    });
    await screen.router!.navigate({ to: "/settings" });

    await page.getByRole("textbox", { name: "Instructions" }).fill("Keep titles short");
    screen.router!.history.back();

    await expect.element(page.getByRole("dialog", { name: "Settings" })).not.toBeInTheDocument();
    expect(onCommit).toHaveBeenCalledWith("Keep titles short");
  });

  it("fades in when the route opens and lets presses through while it fades out", async () => {
    document.documentElement.style.setProperty("--mc-dur-surface-exit", "600ms");
    await using _screen = await render(
      <>
        <button type="button" style={{ position: "fixed", top: 4, left: 4 }}>
          Open thread
        </button>
        <AppRouteModal label="Settings">
          <p>Content</p>
        </AppRouteModal>
      </>,
      { router: "/settings/general" },
    );
    const popup = document.querySelector<HTMLElement>("[data-app-modal]")!;
    const entering = popup.getAnimations() as CSSTransition[];
    expect(entering.map((animation) => animation.transitionProperty).sort()).toEqual([
      "opacity",
      "translate",
    ]);
    await Promise.all(entering.map((animation) => animation.finished));
    const button = document.querySelector("button")!.getBoundingClientRect();
    const atButton = () => document.elementFromPoint(button.x + 8, button.y + 8)?.textContent;
    expect(atButton()).not.toBe("Open thread");

    await userEvent.keyboard("{Escape}");
    await vi.waitFor(() => expect(popup.hasAttribute("data-ending-style")).toBe(true));
    expect(atButton()).toBe("Open thread");
    document.documentElement.removeAttribute("style");
  });
});
