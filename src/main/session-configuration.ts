import { readFile, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import { CHAT_VISUAL_PAGE_LIMIT, isChatVisualMimeType } from "@marion/contracts/chat-visual";
import { LOCAL_SERVER_ID } from "@marion/contracts/ipc";
import { app, session } from "electron";
import type { AgentService } from "../backend/agent-service";
import { runCauseEffect } from "../backend/effect-boundary";
import type { MailboxStore } from "../backend/mailbox-store";
import { applicationContentType } from "./application-content-type";
import { type AttachmentPreviews, needsConvertedPreview } from "./attachment-previews";
import {
  attachmentCorsHeaders,
  attachmentDocumentHeaders,
  chatVisualResponse,
  staticChatVisualOptions,
} from "./chat-visual-protocol";
import { inlineContentDisposition } from "./content-disposition";
import { allowCodeFrame, buildContentSecurityPolicy } from "./content-security-policy";
import { filePreviewPages } from "./file-preview-pages";
import { fileResponse } from "./file-response";
import { embeddedMarionCodeOrigin } from "./marion-code/marion-code-origin";
import { canCheckRendererPermission, canRequestRendererPermission } from "./renderer-permissions";
import type { TeamStore } from "./team-store";
import { developmentRendererUrl, isTrustedRendererUrl } from "./trusted-renderer";

export function configureContentSecurityPolicy(marionCodePorts: readonly number[]): void {
  const policy = buildContentSecurityPolicy(app.isPackaged, marionCodePorts, developmentRendererUrl());

  session.defaultSession.webRequest.onBeforeRequest({ urls: ["http://127.0.0.1/*"] }, (details, callback) => {
    const frame = details.resourceType === "subFrame" && isTrustedRendererUrl(details.webContents?.getURL());
    callback({ cancel: frame && !allowCodeFrame(details.url, marionCodePorts, embeddedMarionCodeOrigin()) });
  });

  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    if (details.resourceType !== "mainFrame" || !isTrustedRendererUrl(details.url)) {
      callback(details.responseHeaders === undefined ? {} : { responseHeaders: details.responseHeaders });
      return;
    }
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        "Content-Security-Policy": [policy],
      },
    });
  });
}

export function configureRendererPermissions(): void {
  session.defaultSession.setPermissionCheckHandler((webContents, permission, requestingOrigin, details) =>
    canCheckRendererPermission(permission, requestingOrigin, details, undefined, {
      topLevelUrl: webContents?.getURL(),
      marionCodeOrigin: embeddedMarionCodeOrigin(),
    }),
  );
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
    const mediaTypes = ("mediaTypes" in details ? details.mediaTypes : undefined) ?? [];
    callback(
      canRequestRendererPermission(
        permission,
        {
          requestingUrl: details.requestingUrl,
          isMainFrame: details.isMainFrame,
          mediaTypes,
        },
        undefined,
        { topLevelUrl: webContents.getURL(), marionCodeOrigin: embeddedMarionCodeOrigin() },
      ),
    );
  });
}

export interface AttachmentProtocolDependencies {
  mailbox: MailboxStore;
  agents: AgentService;
  attachmentPreviews: AttachmentPreviews;
  otherComputers: (url: string, headers: Readonly<Record<string, string>>) => Promise<Response | null>;
}

function asksForPreview(url: URL): boolean {
  return url.searchParams.get("preview") === "1";
}

export function configureAttachmentProtocol({
  mailbox,
  agents,
  attachmentPreviews,
  otherComputers,
}: AttachmentProtocolDependencies): void {
  const elsewhere = async (request: Request): Promise<Response> => {
    const range = request.headers.get("Range");
    const found = await otherComputers(request.url, range === null ? {} : { Range: range }).catch(() => null);
    if (found === null) return new Response("Not found", { status: 404 });
    for (const [name, value] of Object.entries(attachmentCorsHeaders(request.headers.get("Origin"))))
      found.headers.set(name, value);
    return found;
  };
  session.defaultSession.protocol.handle("marion-attachment", async (request) => {
    try {
      const url = new URL(request.url);
      const id = url.pathname.split("/").filter(Boolean).at(-1);
      const attachment = id ? await runCauseEffect(mailbox.resolveAttachment(id)) : null;
      if (!id || !attachment) return await elsewhere(request);
      const copy =
        needsConvertedPreview(attachment.mimeType) || (asksForPreview(url) && attachment.mimeType.startsWith("image/"))
          ? await runCauseEffect(attachmentPreviews.file(id, { path: attachment.path, mimeType: attachment.mimeType }))
          : null;
      const shown = copy ?? attachment;
      return await runCauseEffect(
        fileResponse(
          shown.path,
          {
            "Content-Type": shown.mimeType,
            "Cache-Control": "no-store",
            ...attachmentCorsHeaders(request.headers.get("Origin")),
            ...attachmentDocumentHeaders(shown.mimeType),
            "X-Content-Type-Options": "nosniff",
            "Content-Disposition": inlineContentDisposition(attachment.name),
          },
          request.headers.get("Range"),
        ),
      );
    } catch {
      return new Response("Not found", { status: 404 });
    }
  });
  session.defaultSession.protocol.handle("marion-visual", async (request) => {
    try {
      const url = new URL(request.url);
      if (url.hostname === "preview") {
        const page = await filePreviewPages.response(request);
        return page.status === 404 ? await elsewhere(request) : page;
      }
      const id = url.hostname === "file" ? url.pathname.split("/").filter(Boolean).at(-1) : undefined;
      const attachment = id ? await runCauseEffect(mailbox.resolveAttachment(id)) : null;
      if (!attachment) return await elsewhere(request);
      if (!isChatVisualMimeType(attachment.mimeType)) return new Response("Not found", { status: 404 });
      if ((await stat(attachment.path)).size > CHAT_VISUAL_PAGE_LIMIT)
        return new Response("Not found", { status: 404 });
      return chatVisualResponse(await readFile(attachment.path), {}, staticChatVisualOptions(url));
    } catch {
      return new Response("Not found", { status: 404 });
    }
  });
  session.defaultSession.protocol.handle("marion-avatar", async (request) => {
    try {
      const url = new URL(request.url);
      if (url.hostname !== "agent" && url.hostname !== "channel") return new Response("Not found", { status: 404 });
      const id = decodeURIComponent(url.pathname.split("/").filter(Boolean)[0] ?? "");
      const avatar = !id ? null : url.hostname === "agent" ? agents.resolveAvatar(id) : agents.resolveChannelImage(id);
      if (!avatar || avatar.version !== url.searchParams.get("v")) {
        return await elsewhere(request);
      }
      return await runCauseEffect(
        fileResponse(avatar.path, {
          "Content-Type": avatar.mimeType,
          "Cache-Control": "private, max-age=31536000, immutable",
          "X-Content-Type-Options": "nosniff",
        }),
      );
    } catch {
      return new Response("Not found", { status: 404 });
    }
  });
}

export interface ServerLogoProtocolDependencies {
  teamStore: TeamStore;
}

export function configureServerLogoProtocols({ teamStore }: ServerLogoProtocolDependencies): void {
  session.defaultSession.protocol.handle("marion-server-logo", async (request) => {
    try {
      const url = new URL(request.url);
      const logo = teamStore.resolveLogo();
      if (url.hostname !== LOCAL_SERVER_ID || !logo || logo.version !== url.searchParams.get("v")) {
        return new Response("Not found", { status: 404 });
      }
      return await runCauseEffect(
        fileResponse(logo.path, {
          "Content-Type": logo.mimeType,
          "Cache-Control": "private, max-age=31536000, immutable",
          "X-Content-Type-Options": "nosniff",
        }),
      );
    } catch {
      return new Response("Not found", { status: 404 });
    }
  });
}

export function configureApplicationProtocol(): void {
  const rendererRoot = resolve(__dirname, "../renderer");
  session.defaultSession.protocol.handle("marion-app", async (request) => {
    try {
      const url = new URL(request.url);
      if (url.host !== "app") return new Response("Not found", { status: 404 });
      const pathname = decodeURIComponent(url.pathname === "/" ? "/index.html" : url.pathname);
      const filePath = resolve(rendererRoot, `.${pathname}`);
      const candidate = relative(rendererRoot, filePath);
      if (candidate.startsWith("..") || isAbsolute(candidate)) {
        return new Response("Not found", { status: 404 });
      }
      return new Response(await readFile(filePath), {
        headers: {
          "Content-Type": applicationContentType(filePath),
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        },
      });
    } catch {
      return new Response("Not found", { status: 404 });
    }
  });
}
