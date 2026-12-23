import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import { SettingsPageFrame } from "./SettingsPageFrame";

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

function openDialog() {
  const dialog = document.createElement("div");
  dialog.className = "ui-dialog-content";
  dialog.setAttribute("role", "dialog");
  dialog.dataset.expanded = "";
  document.body.append(dialog);
  return dialog;
}

it("keeps Settings open when Escape comes before the focus moves into a new dialog", () => {
  const onEscape = vi.fn();
  render(() => (
    <SettingsPageFrame heading={<h1>Settings</h1>} onMounts={() => {}} onEscape={onEscape} onClose={() => {}} />
  ));
  const close = screen.getByRole("button", { name: "Close" });
  const dialog = openDialog();
  fireEvent.keyDown(close, { key: "Escape" });
  expect(onEscape).not.toHaveBeenCalled();
  delete dialog.dataset.expanded;
  fireEvent.keyDown(close, { key: "Escape" });
  expect(onEscape).toHaveBeenCalledOnce();
});
