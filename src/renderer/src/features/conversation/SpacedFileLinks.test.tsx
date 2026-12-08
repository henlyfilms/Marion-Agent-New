import { attachmentMimeTypeForName } from "@marion/contracts/attachment-files";
import { filePreviewKindForFile } from "@marion/contracts/ipc";
import FilePreviewPanel from "@marion/ui/features/conversation/FilePreviewPanel";
import { MarkdownMessageText } from "@marion/ui/features/conversation/MarkdownMessageText";
import { fireEvent, render, screen } from "@solidjs/testing-library";
import { describe, expect, it, vi } from "vitest";

const SQL_PATH =
  "/Users/henly/Desktop/CLAUDE CODE/projects/hub/Marion Life/mcp-fix/supabase/migrations/202612081200_life_remote_control.sql";

function renderMessage(body: string) {
  const onOpenWorkspaceFile = vi.fn();
  const onOpenLink = vi.fn();
  const view = render(() => (
    <MarkdownMessageText
      body={body}
      agents={[]}
      onSelectAgent={vi.fn()}
      onOpenLink={onOpenLink}
      onOpenSharedFile={vi.fn()}
      onOpenWorkspaceFile={onOpenWorkspaceFile}
    />
  ));
  return { ...view, onOpenWorkspaceFile, onOpenLink };
}

function fileButtons(container: HTMLElement) {
  return [...container.querySelectorAll<HTMLButtonElement>("button.message-file-reference")];
}

describe("local file links with unencoded spaces", () => {
  it("opens a .sql link whose path has spaces", () => {
    const { container, onOpenWorkspaceFile } = renderMessage(
      `Migration: [202612081200_life_remote_control.sql](${SQL_PATH}) is ready.`,
    );
    const [button] = fileButtons(container);
    expect(button).toBeDefined();
    expect(button?.textContent).toContain("202612081200_life_remote_control.sql");
    expect(container.textContent).not.toContain("](");
    if (button) fireEvent.click(button);
    expect(onOpenWorkspaceFile).toHaveBeenCalledWith(SQL_PATH);
  });

  it("keeps multiple and repeated spaces in the path", () => {
    const path = "/Users/me/My  Docs/Some Folder/notes  v2.sql";
    const { container, onOpenWorkspaceFile } = renderMessage(`See [notes](${path}) and [other](/tmp/a b/c d.txt).`);
    const buttons = fileButtons(container);
    expect(buttons).toHaveLength(2);
    if (buttons[0]) fireEvent.click(buttons[0]);
    if (buttons[1]) fireEvent.click(buttons[1]);
    expect(onOpenWorkspaceFile).toHaveBeenNthCalledWith(1, path);
    expect(onOpenWorkspaceFile).toHaveBeenNthCalledWith(2, "/tmp/a b/c d.txt");
  });

  it("opens file:// links with spaces", () => {
    const { container, onOpenWorkspaceFile } = renderMessage(`[query](file:///Users/me/Work Files/query one.sql)`);
    const [button] = fileButtons(container);
    if (button) fireEvent.click(button);
    expect(onOpenWorkspaceFile).toHaveBeenCalledWith("/Users/me/Work Files/query one.sql");
  });

  it("still opens angle-bracket and percent-encoded links", () => {
    const { container, onOpenWorkspaceFile } = renderMessage(
      "[a](</Users/me/My Docs/a.sql>) and [b](file:///Users/me/My%20Docs/b.sql)",
    );
    const buttons = fileButtons(container);
    expect(buttons).toHaveLength(2);
    if (buttons[0]) fireEvent.click(buttons[0]);
    expect(onOpenWorkspaceFile).toHaveBeenCalledWith("/Users/me/My Docs/a.sql");
  });

  it("leaves web links as web links", () => {
    const { container } = renderMessage("[docs](https://example.com/a%20b) and [file](/tmp/x y.sql)");
    expect(screen.getByRole("link", { name: "docs" }).getAttribute("href")).toBe("https://example.com/a%20b");
    expect(fileButtons(container)).toHaveLength(1);
  });

  it("does not turn images with spaced paths into file links", () => {
    const { container } = renderMessage("![chart](/tmp/My Charts/chart one.png)");
    expect(fileButtons(container)).toHaveLength(0);
  });

  it("does not rewrite links inside inline code", () => {
    const { container } = renderMessage("Write `[x](/tmp/a b/c.sql)` literally.");
    expect(fileButtons(container)).toHaveLength(0);
    expect(container.querySelector("code")?.textContent).toBe("[x](/tmp/a b/c.sql)");
  });

  it("does not rewrite links inside fenced code blocks", () => {
    const { container } = renderMessage(["```md", "[x](/tmp/a b/c.sql)", "```"].join("\n"));
    expect(fileButtons(container)).toHaveLength(0);
    expect(container.textContent).toContain("[x](/tmp/a b/c.sql)");
  });
});

describe(".sql side panel preview", () => {
  it("previews .sql files as readable text", () => {
    expect(attachmentMimeTypeForName("migration.sql")).toBe("text/plain");
    expect(filePreviewKindForFile("migration.sql", attachmentMimeTypeForName("migration.sql"))).toBe("text");
  });
});

function renderTextTab(name: string, text: string) {
  return render(() => (
    <div>
      <p data-testid="chat">Chat message outside the file</p>
      <FilePreviewPanel
        readWidth={() => 480}
        onResizeEnd={vi.fn()}
        onResetWidth={vi.fn()}
        readWrapLines={() => false}
        onWrapLinesChange={vi.fn()}
        preview={{
          name,
          size: text.length,
          mimeType: attachmentMimeTypeForName(name),
          previewKind: filePreviewKindForFile(name, attachmentMimeTypeForName(name)),
          bytes: new TextEncoder().encode(text),
        }}
        agents={[]}
        maxWidth={() => 900}
        onWidthChange={vi.fn()}
        onOpenLink={vi.fn()}
        onOpenSharedFile={vi.fn()}
        onOpenExternally={vi.fn()}
        onClose={vi.fn()}
      />
    </div>
  ));
}

describe("side panel text file Select All, Copy and Paste", () => {
  const sql = "select *\nfrom life_remote_control;\n";

  function page(container: HTMLElement) {
    const content = container.querySelector<HTMLElement>(".file-preview-content");
    if (!content) throw new Error("file page missing");
    return content;
  }

  it("shows .sql text in a selectable, focusable page", async () => {
    const { container } = renderTextTab("migration.sql", sql);
    expect(await screen.findByText(/life_remote_control/u)).toBeTruthy();
    const content = page(container);
    expect(content.tabIndex).toBe(-1);
    expect(content.textContent).toBe(sql);
  });

  for (const modifier of [{ metaKey: true }, { ctrlKey: true }]) {
    it(`selects only the file page on ${modifier.metaKey ? "Cmd" : "Ctrl"}+A`, async () => {
      const { container } = renderTextTab("migration.sql", sql);
      await screen.findByText(/life_remote_control/u);
      const content = page(container);
      const pre = content.querySelector("pre");
      if (!pre) throw new Error("text missing");
      content.focus();
      const event = new KeyboardEvent("keydown", { key: "a", bubbles: true, cancelable: true, ...modifier });
      const outside = vi.fn();
      window.addEventListener("keydown", outside);
      pre.dispatchEvent(event);
      window.removeEventListener("keydown", outside);
      expect(event.defaultPrevented).toBe(true);
      expect(outside).not.toHaveBeenCalled();
      const selected = document.getSelection()?.toString() ?? "";
      expect(selected).toBe(sql);
      expect(selected).not.toContain("Chat message outside the file");
      expect(selected).not.toContain("migration.sql");
    });
  }

  it("narrows a window-wide Select All from the menu to the file page", async () => {
    const { container } = renderTextTab("migration.sql", sql);
    await screen.findByText(/life_remote_control/u);
    const content = page(container);
    content.focus();
    const selection = document.getSelection();
    selection?.selectAllChildren(document.body);
    document.dispatchEvent(new Event("selectionchange"));
    expect(selection?.toString()).toBe(sql);
  });

  it("leaves Copy and Paste shortcuts to the native handlers", async () => {
    const { container } = renderTextTab("migration.sql", sql);
    await screen.findByText(/life_remote_control/u);
    const pre = page(container).querySelector("pre");
    if (!pre) throw new Error("text missing");
    for (const key of ["c", "v", "x"]) {
      const event = new KeyboardEvent("keydown", { key, metaKey: true, bubbles: true, cancelable: true });
      pre.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
    }
  });

  it("keeps native Select All and Paste inside editable fields in the page", async () => {
    const { container } = renderTextTab("migration.sql", sql);
    await screen.findByText(/life_remote_control/u);
    const field = document.createElement("textarea");
    page(container).append(field);
    field.focus();
    const selectAll = new KeyboardEvent("keydown", { key: "a", metaKey: true, bubbles: true, cancelable: true });
    field.dispatchEvent(selectAll);
    expect(selectAll.defaultPrevented).toBe(false);
    const paste = new Event("paste", { bubbles: true, cancelable: true });
    field.dispatchEvent(paste);
    expect(paste.defaultPrevented).toBe(false);
  });
});
