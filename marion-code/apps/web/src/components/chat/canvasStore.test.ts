import { describe, expect, it } from "vite-plus/test";
import {
  createChatCanvasStore,
  resolveChatCanvasModel,
  type ChatCanvasMeasurements,
} from "./canvasStore";

const measurements = (width: number, height = 900): ChatCanvasMeasurements => ({
  width,
  height,
  padding: 48,
  maxChatWidth: 768,
  maxHtmlPreviewWidth: 768,
  minChatWidth: 640,
  composerHeight: 180,
  timelineGutter: 0,
  findBar: null,
});

describe("chat canvas model", () => {
  it("gives the thread details no part in where chat sits", () => {
    for (const width of [760, 900, 1200, 1600]) {
      const { layout } = resolveChatCanvasModel({
        measurements: measurements(width),
        preview: null,
      });
      expect(layout.chat.insetStart).toBe(0);
      expect(layout.chat.insetEnd).toBe(0);
      expect(layout.chat.left).toBe((width - layout.chat.width) / 2);
    }
  });

  it("keeps state identity when a measurement repeats", () => {
    const store = createChatCanvasStore();
    store.getState().setMeasurements(measurements(1400), false);
    const before = store.getState();
    store.getState().setMeasurements(measurements(1400), false);
    expect(store.getState()).toBe(before);
    store.getState().setMeasurements(measurements(900), false);
    expect(store.getState().measurements.width).toBe(900);
    expect(store.getState()).not.toBe(before);
  });
});
