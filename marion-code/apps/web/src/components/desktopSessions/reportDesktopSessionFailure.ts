import { toastManager } from "../ui/toast";

export function reportDesktopSessionFailure(title: string, failure: unknown): void {
  toastManager.add({
    type: "error",
    title,
    description: failure instanceof Error ? failure.message : String(failure),
  });
}
