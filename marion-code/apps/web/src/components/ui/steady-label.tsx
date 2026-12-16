import type { ReactNode } from "react";

import { cn } from "~/lib/utils";

export function SteadyLabel({
  busy,
  idleLabel,
  busyLabel,
}: {
  busy: boolean;
  idleLabel: ReactNode;
  busyLabel: ReactNode;
}) {
  return (
    <span className="inline-grid justify-items-start *:col-start-1 *:row-start-1">
      <span className={cn(busy && "invisible")}>{idleLabel}</span>
      <span className={cn(!busy && "invisible")}>{busyLabel}</span>
    </span>
  );
}
