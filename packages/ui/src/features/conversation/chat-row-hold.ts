const STATIC_LIST_CLASS = "virtual-chat-list-static";
const SMALLEST_SHIFT_PX = 0.05;

interface HeldRow {
  row: Element;
  top: number;
  scrollTop: number;
}

export interface ChatRowHold {
  remember: (scroll: HTMLElement, list: HTMLElement | undefined, followsLatest: boolean) => void;
  restore: (scroll: HTMLElement) => void;
}

export function moveRowBack(scroll: Element, row: Element, shift: number): void {
  if (Math.abs(shift) < SMALLEST_SHIFT_PX) return;
  const top = row.getBoundingClientRect().top - shift;
  const left = () => row.getBoundingClientRect().top - top;
  scroll.scrollTop += shift;
  const list = row.parentElement;
  const rest = left();
  if (!list || Math.abs(rest) < SMALLEST_SHIFT_PX || Math.abs(rest) >= 1) return;
  const padding = Number.parseFloat(list.style.paddingTop) || 0;
  list.style.paddingTop = `${(padding - rest + 1) % 1}px`;
  scroll.scrollTop += left();
}

function isStatic(list: Element | null): boolean {
  return list?.classList.contains(STATIC_LIST_CLASS) === true;
}

function firstRowInView(list: HTMLElement, viewTop: number): Element | undefined {
  const rows = list.children;
  let low = 0;
  let high = rows.length - 1;
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((rows[middle]?.getBoundingClientRect().top ?? 0) >= viewTop) high = middle;
    else low = middle + 1;
  }
  return rows[low];
}

export function createChatRowHold(): ChatRowHold {
  let held: HeldRow | undefined;
  const hold = (scroll: HTMLElement, row: Element) => {
    const top = row.getBoundingClientRect().top - scroll.getBoundingClientRect().top;
    held = { row, top, scrollTop: scroll.scrollTop };
  };
  return {
    remember: (scroll, list, followsLatest) => {
      held = undefined;
      if (!list || !isStatic(list)) return;
      const viewTop = scroll.getBoundingClientRect().top;
      const row = followsLatest ? (list.lastElementChild ?? undefined) : firstRowInView(list, viewTop);
      if (row) hold(scroll, row);
    },
    restore: (scroll) => {
      if (!held?.row.isConnected || !isStatic(held.row.parentElement)) {
        held = undefined;
        return;
      }
      const top = held.row.getBoundingClientRect().top - scroll.getBoundingClientRect().top;
      const furthest = scroll.scrollHeight - scroll.clientHeight;
      const clamped = held.scrollTop > furthest && scroll.scrollTop >= furthest - 1;
      const moved = top - held.top + (clamped ? 0 : scroll.scrollTop - held.scrollTop);
      moveRowBack(scroll, held.row, moved);
      hold(scroll, held.row);
    },
  };
}
