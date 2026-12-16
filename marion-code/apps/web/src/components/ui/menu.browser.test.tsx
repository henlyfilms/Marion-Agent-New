import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "./menu";

it("fades out when Escape closes it", async () => {
  await using _screen = await render(
    <Menu>
      <MenuTrigger>Sort</MenuTrigger>
      <MenuPopup>
        <MenuItem>Newest</MenuItem>
      </MenuPopup>
    </Menu>,
  );
  await page.getByRole("button", { name: "Sort" }).click();
  await expect.element(page.getByRole("menuitem", { name: "Newest" })).toBeVisible();
  const popup = document.querySelector<HTMLElement>('[data-slot="menu-popup"]')!;
  await userEvent.keyboard("{Escape}");
  await vi.waitFor(() => expect(popup.hasAttribute("data-ending-style")).toBe(true));
  expect(Number.parseFloat(getComputedStyle(popup).transitionDuration)).toBeGreaterThan(0);
  await vi.waitFor(() => expect(popup.isConnected).toBe(false));
});
