function isEditableTarget(target: EventTarget | null): boolean {
  if (target instanceof HTMLTextAreaElement) return !target.readOnly && !target.disabled;
  if (target instanceof HTMLInputElement) return !target.readOnly && !target.disabled;
  return target instanceof HTMLElement && target.isContentEditable;
}

export function isSelectAllShortcut(event: KeyboardEvent): boolean {
  return (
    (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && (event.key === "a" || event.key === "A")
  );
}

export function selectContentsOf(element: Element): void {
  const selection = element.ownerDocument.getSelection();
  if (!selection) return;
  const range = element.ownerDocument.createRange();
  range.selectNodeContents(element);
  selection.removeAllRanges();
  selection.addRange(range);
}

/**
 * Keeps Select All inside one read-only page, such as an opened file in the side panel.
 * Cmd/Ctrl+A selects only the page; a Select All that the Edit menu or the context menu
 * sends to the whole window is narrowed to the page while focus is inside it.
 * Editable fields inside the page keep their own native Select All, Copy and Paste.
 */
export function installScopedSelectAll(element: HTMLElement): () => void {
  const doc = element.ownerDocument;
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.defaultPrevented || !isSelectAllShortcut(event) || isEditableTarget(event.target)) return;
    event.preventDefault();
    event.stopPropagation();
    selectContentsOf(element);
  };
  const onSelectionChange = () => {
    const active = doc.activeElement;
    if (!active || !element.contains(active) || isEditableTarget(active)) return;
    const selection = doc.getSelection();
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return;
    const { anchorNode, focusNode } = selection;
    if (!anchorNode || !focusNode || element.contains(anchorNode) || element.contains(focusNode)) return;
    if (!selection.getRangeAt(0).intersectsNode(element)) return;
    selectContentsOf(element);
  };
  element.addEventListener("keydown", onKeyDown);
  doc.addEventListener("selectionchange", onSelectionChange);
  return () => {
    element.removeEventListener("keydown", onKeyDown);
    doc.removeEventListener("selectionchange", onSelectionChange);
  };
}
