import { runCauseEffect } from "../../backend/effect-boundary";
import type { GitHubConnectorService } from "../github-connector-service";
import { handler, type IpcGroupHandlers } from "./define-ipc-group";
import { scopedQueryHandler } from "./scoped-handler";

export interface GitHubConnectorIpcDependencies {
  githubConnector: Pick<
    GitHubConnectorService,
    "status" | "connect" | "cancel" | "disconnect" | "repositories" | "openVerification" | "openInstall"
  >;
}

export function githubConnectorIpcHandlers({
  githubConnector,
}: GitHubConnectorIpcDependencies): Pick<IpcGroupHandlers, "githubConnector"> {
  return {
    githubConnector: {
      status: handler(() => githubConnector.status()),
      connect: handler(() => runCauseEffect(githubConnector.connect(true))),
      cancel: handler(() => githubConnector.cancel()),
      disconnect: handler(() => runCauseEffect(githubConnector.disconnect(true))),
      repositories: handler(() => runCauseEffect(githubConnector.repositories())),
      openVerification: handler(() => runCauseEffect(githubConnector.openVerification())),
      openInstall: handler(() => runCauseEffect(githubConnector.openInstall())),
      hostStatus: scopedQueryHandler(() => githubConnector.status()),
      hostConnect: scopedQueryHandler(() => runCauseEffect(githubConnector.connect(true))),
      hostCancel: scopedQueryHandler(() => githubConnector.cancel()),
      hostDisconnect: scopedQueryHandler(() => runCauseEffect(githubConnector.disconnect(true))),
      hostRepositories: scopedQueryHandler(() => runCauseEffect(githubConnector.repositories())),
      hostOpenVerification: scopedQueryHandler(() => runCauseEffect(githubConnector.openVerification())),
      hostOpenInstall: scopedQueryHandler(() => runCauseEffect(githubConnector.openInstall())),
    },
  };
}
