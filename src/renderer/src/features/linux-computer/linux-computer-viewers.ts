interface LinuxComputerViewer {
  shown: () => boolean;
}

const viewersByAgent = new Map<string, LinuxComputerViewer[]>();

export function elementIsShown(element: HTMLElement | undefined): boolean {
  if (!element?.isConnected || document.visibilityState !== "visible") return false;
  if (
    typeof element.checkVisibility === "function" &&
    !element.checkVisibility({ visibilityProperty: true, opacityProperty: true })
  )
    return false;
  const rect = element.getBoundingClientRect();
  const left = Math.max(rect.left, 0);
  const top = Math.max(rect.top, 0);
  const right = Math.min(rect.right, window.innerWidth);
  const bottom = Math.min(rect.bottom, window.innerHeight);
  if (right <= left || bottom <= top) return false;
  const inset = Math.min(8, (right - left) / 4, (bottom - top) / 4);
  const xs = [left + inset, (left + right) / 2, right - inset];
  const ys = [top + inset, (top + bottom) / 2, bottom - inset];
  return xs.some((x) =>
    ys.some((y) => {
      const hit = document.elementFromPoint(x, y);
      return hit !== null && element.contains(hit);
    }),
  );
}

export function registerLinuxComputerViewer(agentId: string, shown: () => boolean) {
  const viewer: LinuxComputerViewer = { shown };
  viewersByAgent.set(agentId, [...(viewersByAgent.get(agentId) ?? []), viewer]);
  return {
    polls: () => viewersByAgent.get(agentId)?.find((candidate) => candidate.shown()) === viewer,
    dispose: () => {
      const rest = (viewersByAgent.get(agentId) ?? []).filter((candidate) => candidate !== viewer);
      if (rest.length > 0) viewersByAgent.set(agentId, rest);
      else viewersByAgent.delete(agentId);
    },
  };
}
