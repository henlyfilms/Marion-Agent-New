import {
  LANDING_PREVIEW_READY_MESSAGE,
  LANDING_PREVIEW_START_MESSAGE,
} from "@marion/contracts/landing-preview-messages";
import { prefersReducedMotion } from "@marion/ui/utils";
import type { JSX } from "@solidjs/web";
import { onCleanup, onSettled } from "solid-js";
import { App } from "../App";
import { syncColorScheme } from "../color-scheme";
import { syncLogoColor } from "../logo-color";
import { createLandingPreviewOptions } from "./landing-fixtures";
import { createMockMarion, type MockMarionControls, type MockMarionOptions } from "./mock-marion";

const LANDING_PREVIEW_READY_RETRY_MS = 250;

interface MarionPlaygroundDependencies {
  createMock: (options?: MockMarionOptions) => MockMarionControls;
  loadLandingController?: () => Promise<typeof import("./landing-demo")>;
  renderApp: () => JSX.Element;
}

export interface MarionPlaygroundProps {
  dependencies?: MarionPlaygroundDependencies;
  options?: MockMarionOptions | undefined;
  variant?: "default" | "landing";
  theme?: "dark" | "light";
}

export function MarionPlayground(props: MarionPlaygroundProps) {
  const landingPreview = props.variant === "landing";
  const dependencies = props.dependencies ?? {
    createMock: createMockMarion,
    renderApp: () => <App landingPreview={landingPreview} />,
  };
  const previousApi = window.marion;
  const landingOptions = landingPreview ? createLandingPreviewOptions(new Date()) : undefined;
  const mock = dependencies.createMock(landingOptions ?? props.options);
  window.marion = mock.api;
  let landingController: { activate: () => void; dispose: () => void } | null = null;
  let controllerLoading: Promise<void> | null = null;
  let disposed = false;

  function activateLandingController(): void {
    if (!landingPreview || disposed) return;
    if (controllerLoading) return;
    controllerLoading = (dependencies.loadLandingController?.() ?? import("./landing-demo")).then((module) => {
      if (disposed) return;
      landingController = module.createLandingDemoController(mock, {
        agents: landingOptions?.agents ?? [],
        reducedMotion: prefersReducedMotion(),
      });
      landingController.activate();
    });
    void controllerLoading;
  }

  onSettled(() => syncLogoColor());

  onSettled(() => {
    if (!landingPreview) return;
    const scheme = syncColorScheme(() => props.theme ?? "dark");
    return () => scheme.stop();
  });

  onSettled(() => {
    if (!landingPreview || window.parent === window) return;
    const parent = window.parent;
    const origin = window.location.origin;
    let firstPaintFrame: number | undefined;
    let stablePaintFrame: number | undefined;
    let readyTimer: ReturnType<typeof setInterval> | undefined;
    let started = false;
    const reportReady = () => {
      parent.postMessage({ type: LANDING_PREVIEW_READY_MESSAGE }, origin);
    };
    const handleMessage = (event: MessageEvent) => {
      if (event.origin !== origin || event.source !== parent) return;
      if (event.data?.type !== LANDING_PREVIEW_START_MESSAGE) return;
      if (started) return;
      started = true;
      if (readyTimer) clearInterval(readyTimer);
      activateLandingController();
    };
    window.addEventListener("message", handleMessage);
    firstPaintFrame = window.requestAnimationFrame(() => {
      stablePaintFrame = window.requestAnimationFrame(() => {
        reportReady();
        readyTimer = setInterval(reportReady, LANDING_PREVIEW_READY_RETRY_MS);
      });
    });
    return () => {
      if (firstPaintFrame !== undefined) window.cancelAnimationFrame(firstPaintFrame);
      if (stablePaintFrame !== undefined) window.cancelAnimationFrame(stablePaintFrame);
      if (readyTimer) clearInterval(readyTimer);
      window.removeEventListener("message", handleMessage);
    };
  });

  onCleanup(() => {
    disposed = true;
    landingController?.dispose();
    mock.dispose();
    if (window.marion === mock.api) window.marion = previousApi;
  });

  return dependencies.renderApp();
}
