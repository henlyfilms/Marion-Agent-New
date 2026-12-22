import { CHAT_MERMAID_FONT_FAMILY, mermaidImageUrl } from "@marion/contracts/chat-preview";
import type { DocumentColorScheme } from "../../document-color-scheme";

type Mermaid = typeof import("mermaid")["default"];

let mermaid: Promise<Mermaid> | undefined;

function loadMermaid(): Promise<Mermaid> {
  mermaid ??= import("mermaid").then(
    ({ default: api }) => {
      initializeMermaid(api, "dark");
      return api;
    },
    (error: unknown) => {
      mermaid = undefined;
      throw error;
    },
  );
  return mermaid;
}

function initializeMermaid(api: Mermaid, scheme: DocumentColorScheme): void {
  api.initialize({
    startOnLoad: false,
    securityLevel: "strict",
    theme: scheme === "light" ? "neutral" : "dark",
    themeVariables: { dropShadow: "none" },
    fontFamily: CHAT_MERMAID_FONT_FAMILY,
    htmlLabels: false,
    suppressErrorRendering: true,
  });
}

export type MermaidDiagram =
  | { status: "ready"; url: string; width: number | undefined; height: number | undefined }
  | { status: "unavailable" }
  | { status: "invalid"; message: string };

const DIAGRAM_CACHE_LIMIT = 100;
const diagramCache = new Map<string, Promise<MermaidDiagram>>();
const drawnDiagrams = new WeakMap<Promise<MermaidDiagram>, MermaidDiagram>();
let diagramCount = 0;
let drawing: Promise<unknown> = Promise.resolve();

function diagramKey(source: string, scheme: DocumentColorScheme): string {
  return `${scheme}\n${source}`;
}

export function drawnMermaidDiagram(source: string, scheme: DocumentColorScheme): MermaidDiagram | undefined {
  const cached = diagramCache.get(diagramKey(source, scheme));
  return cached && drawnDiagrams.get(cached);
}

export function mermaidDiagram(source: string, scheme: DocumentColorScheme): Promise<MermaidDiagram> {
  const key = diagramKey(source, scheme);
  const cached = diagramCache.get(key);
  if (cached) return cached;
  diagramCount += 1;
  const id = `marion-mermaid-${diagramCount}`;
  const diagram = drawing.then(() => drawDiagram(id, key, source, scheme));
  drawing = diagram;
  if (diagramCache.size >= DIAGRAM_CACHE_LIMIT) {
    const oldest = diagramCache.keys().next();
    if (!oldest.done) diagramCache.delete(oldest.value);
  }
  diagramCache.set(key, diagram);
  void diagram.then((result) => drawnDiagrams.set(diagram, result));
  return diagram;
}

async function drawDiagram(
  id: string,
  key: string,
  source: string,
  scheme: DocumentColorScheme,
): Promise<MermaidDiagram> {
  let api: Mermaid;
  try {
    api = await loadMermaid();
  } catch {
    diagramCache.delete(key);
    return { status: "unavailable" };
  }
  try {
    initializeMermaid(api, scheme);
    const { svg } = await api.render(id, source);
    const url = mermaidImageUrl(svg);
    return { status: "ready", url, ...(await imageSize(url)) };
  } catch (error) {
    return { status: "invalid", message: mermaidErrorMessage(error) };
  }
}

async function imageSize(url: string): Promise<{ width: number | undefined; height: number | undefined }> {
  const image = new Image();
  image.src = url;
  try {
    await image.decode();
  } catch {
    return { width: undefined, height: undefined };
  }
  return { width: image.naturalWidth || undefined, height: image.naturalHeight || undefined };
}

function mermaidErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  return message.trim().split("\n").slice(0, 6).join("\n");
}
