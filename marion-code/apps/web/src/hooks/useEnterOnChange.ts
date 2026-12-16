import { useLayoutEffect, useRef, type RefObject } from "react";

import { readMotionTiming } from "../lib/motionTokens";

export function useEnterOnChange(ref: RefObject<HTMLElement | null>, key: string | null): void {
  const shownKeyRef = useRef(key);
  // oxlint-disable-next-line marion-code/no-unreasoned-state-sync -- plays one fade on the element after its content changes; cancelled on the next change or unmount
  useLayoutEffect(() => {
    if (shownKeyRef.current === key) return;
    shownKeyRef.current = key;
    const element = ref.current;
    const timing = element ? readMotionTiming("--mc-dur-popup", "--mc-ease-out") : null;
    if (!element || !timing) return;
    const from = getComputedStyle(element).getPropertyValue("--mc-enter-opacity");
    const animation = element.animate([{ opacity: Number(from) }, { opacity: 1 }], timing);
    return () => animation.cancel();
  }, [key, ref]);
}
