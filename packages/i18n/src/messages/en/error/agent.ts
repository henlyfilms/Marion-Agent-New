import { defineMessages } from "../../../message";

export const messages = defineMessages("error.agent", {
  "error.agent.coderWakeTitle": "Builder request paused",
  "error.agent.coderRunStoppedBeforeStart": "The Builder run was stopped before it started.",
  "error.agent.coderWakeStopped":
    "The Builder wake ended before launch. Ask your agent to resume request {requestId} if you still want this work.",
  "error.agent.coderWakeProviderUnavailable":
    "The Builder provider is unavailable. Check its connection and ask your agent to resume request {requestId}.",
  "error.agent.coderRestarted":
    "Marion Agent restarted before the Builder confirmed its result. Check for a running process and reconcile its changes before continuing.",
  "error.agent.coderProviderMissing":
    "{label} cannot run: the {command} command is not installed. Install it in Settings > Providers, then ask again.",
  "error.agent.coderOllamaUnreachable":
    "Ollama Builders need the Ollama server, and it does not answer at {address}. Start Ollama, then ask again.",
  "error.agent.coderStalled":
    "The Builder run made no progress for {minutes} minutes. Marion Agent stopped it and freed the folder. Open the thread in Marion Code to see where it stopped.",
  "error.agent.coderServerRestarted":
    "Marion Code restarted while the Builder worked, and the run could not continue. The changes that the Builder made are still in the folder.",
  "error.agent.coderConnectionLost":
    "Marion Agent had no connection to Marion Code for {minutes} minutes, so it stopped following the Builder run. Open the thread in Marion Code to see where it stopped.",
  "error.agent.coderThreadLost": "Marion Agent cannot follow the Builder run in Marion Code. {detail}",
  "error.agent.coderSettleFailed":
    "The Builder run ended, but Marion Agent could not record its result. Open the thread in Marion Code to read the answer.",
  "error.agent.coderMarionCodeUnavailable": "Marion Code did not start, so the Builder cannot run. {detail}",
  "error.agent.coderFollowRunMissing":
    "Run {runId} has no separate copy in {folder} that {label} can continue. Leave out follow_run_id to start without it.",
  "error.agent.coderWorktreeNeedsGit":
    "A separate copy needs a git repository with one commit or more. {folder} is not one.",
  "error.agent.coderThreadContinued":
    "The owner continued this Builder thread in Marion Code. This is the result of that run.",
  "error.agent.outsideChatTool":
    "This chat came from a messaging app. Here you can read only this chat. Other tools, memories, chats and channels are not available.",
  "error.agent.outsideChatProvider":
    "{provider} cannot be limited to the tools of a messaging app chat. Marion Agent did not start this message. Choose a Codex, Claude or Ollama agent for this messaging app.",
  "error.agent.outsideChatCodexSignIn":
    "Codex cannot answer a messaging app chat: Marion Agent did not find the Codex sign-in file (auth.json and auth.lock) for this account. Sign in to Codex with a file sign-in, then try again.",
  "error.agent.outsideChatApproval":
    "This chat came from a messaging app. Marion Agent refuses commands, file changes and other permissions here.",
  "error.agent.historyUnavailable":
    "History is unavailable for this request. Read recent history again, or use channel_history for channel work.",
  "error.agent.historyArgumentsInvalid":
    "Incorrect history arguments: {detail} Correct the arguments and try again. marion.tool_describe gives the schema.",
  "error.agent.toolRequestInvalid":
    "Invalid tool discovery arguments. Use the declared schema and an original qualified tool name.",
  "error.agent.toolCallArgumentsNotObject":
    "The tool did not run. In tool_call, arguments must be a JSON object, not text. Send the call again with arguments as an object.",
  "error.agent.toolCallDiscoveryTool":
    "The tool did not run. tool_call cannot run marion.tool_search or marion.tool_describe. Call them directly, with the same arguments.",
  "error.agent.toolCallEnvelopeKeys":
    "The tool did not run. tool_call takes only name and arguments. Put the arguments of the tool in arguments, as an object, and send the call again.",
  "error.agent.toolCallMissingName":
    "The tool did not run. The tool_call has no name. Put the qualified name that tool_search gives in name, such as marion.history_read, and send the call again.",
  "error.agent.toolCallUnknownTool":
    "The tool did not run. tool_call found no tool with this name. Use the exact qualified name that tool_search gives, such as marion_browser.snapshot.",
  "error.agent.toolCallUnknownToolSuggest":
    "The tool did not run. tool_call found no tool with this name. The qualified name is possibly {name}. If it is, send the call again with that name.",
  "error.agent.toolCallNullValue":
    "The tool did not run. {name} needs an object or a list at {paths}, but each of these list items arrived as null. Send the call again and give each of these items as a string that holds its JSON.",
  "error.agent.toolDescribeUnknownNames":
    "tool_describe found no Marion Agent tool named {names}. It describes only the Marion Agent and browser tools that marion.tool_search lists, not MCP tools.",
  "error.agent.toolDescribeDiscoveryNames":
    "Call {names} directly. tool_describe does not describe the discovery tools.",
  "error.agent.routineScheduleArgumentsInvalid":
    "The routine schedule is invalid: {detail} Correct the schedule and try again. marion.tool_describe gives the schema.",
  "error.agent.approvalWhileDeleting": "Cannot grant approval while the agent is being deleted.",
  "error.agent.duplicateCleanupFailed": "Agent duplication failed and the incomplete copy could not be removed.",
  "error.agent.commitEffectsFailed": "The transaction committed, but its saved effects failed.",
  "error.agent.searchQueryRequired": "A search query is required.",
  "error.agent.messageTooLong": "Message is too long.",
  "error.agent.messageOrAttachmentRequired": "A message or attachment is required.",
  "error.agent.promptAnswersTooLong": "Prompt answers are too long.",
  "error.agent.gone": "This agent no longer exists.",
  "error.agent.instructionsTooLarge": "The instructions file is too large to open here. Shorten it in a text editor.",
  "error.agent.instructionsOutside":
    "The instructions file links to a place outside the agent's workspace, so Marion Agent does not open it.",
  "error.agent.instructionsReadFailed": "Could not read the instructions file.",
  "error.agent.instructionsSaveFailed": "Could not save the instructions file.",
  "error.agent.profileGenerationBusy": "Profile generation is busy. Try again shortly.",
  "error.agent.instructionsChanged":
    "The agent changed the instructions file. Your last change was not saved. Make it again.",
  "error.agent.initialMessageRequired": "Initial message is required.",
  "error.agent.initialMessageTooLong": "Initial message is too long.",
  "error.agent.setupCleanupFailed": "Agent setup failed and the incomplete agent could not be removed.",
  "error.agent.modelUnavailable": "The selected agent model is unavailable.",
  "error.agent.modelProviderNotConnected":
    'The selected agent model "{model}" is unavailable: {provider} is not connected.',
  "error.agent.modelProviderSignInRequired":
    'The selected agent model "{model}" is unavailable: {provider} needs sign-in. Sign in to {provider}, then try again.',
  "error.agent.modelProviderNotInstalled":
    'The selected agent model "{model}" is unavailable: {provider} is not installed.',
  "error.agent.modelProviderOutdated": 'The selected agent model "{model}" is unavailable: {provider} needs an update.',
  "error.agent.modelListEmpty":
    'The selected agent model "{model}" is unavailable: {provider} listed no models. Last error: {detail}',
  "error.agent.modelListEmptyNoError":
    'The selected agent model "{model}" is unavailable: {provider} listed no models.',
  "error.agent.modelNotInProviderList":
    'The selected agent model "{model}" is unavailable: {provider} does not list it.',
  "error.agent.modelVariantNotListed":
    'The selected agent model "{model}" is unavailable: {provider} does not list it. Use one of these values that {provider} lists for this model: {models}.',
  "error.agent.modelProviderMismatch": "The selected model does not belong to that provider.",
  "error.agent.modelNotListed": 'Model "{model}" is not available. Available models: {models}.',
  "error.agent.providerNotListed":
    "No {provider} model is available now. Call list_models to see the available models.",
  "error.agent.creatorModelNotListed":
    'Your model "{model}" is not in the model list now, so the new agent cannot start on it. Try again in a few seconds, or set provider and model to a model that list_models shows.',
  "error.agent.reasoningEffortUnsupported":
    'Model "{model}" does not support reasoning effort "{effort}". Supported efforts: {efforts}.',
  "error.agent.reasoningEffortNotConfigurable":
    'Model "{model}" has no reasoning effort setting, so you cannot change its effort.',
  "error.agent.noStartingModelInSettings":
    "{provider} has no model available, and no other signed-in provider has one. Sign in to a provider, or change the default provider in Server settings → Providers.",
  "error.agent.noStartingModel":
    "{provider} has no model available, and no other signed-in provider has one. Sign in to a provider, or change the default provider in Providers & permissions.",
  "error.agent.waitBeforeProviderChange": "Wait for the active turn and queue to finish before changing provider.",
  "error.agent.waitForTasksBeforeProviderChange":
    "Tasks of this agent are running. Wait for them to finish, or stop them, before changing provider.",
  "error.agent.waitBeforeClearContext": "Wait for the active turn and queue to finish before starting a new chat.",
  "error.agent.waitBeforeCompactContext": "Wait for the active turn and queue to finish before compacting the context.",
  "error.agent.waitBeforeDeleteHistory": "Wait for the active turn and queue to finish before deleting the history.",
  "error.agent.compactContextUnavailable": "This agent cannot compact its context now.",
  "error.agent.moveBusy": "{name} is still working. Move it when it is done.",
  "error.agent.moveBuilder": "A Builder of {name} is still working. Move it when the Builder is done.",
  "error.agent.movedAway": "This bot lives on another computer now. Open it there to send a message.",
  "error.agent.moveChanged": "{name} changed during the move. Nothing was moved. Try again.",
  "error.agent.moveRunning": "{name} is already moving to another computer.",
  "error.agent.moveLost": "This move was stopped. The bot stays where it was.",
  "error.agent.moveVersions":
    "The two computers have different versions of Marion Agent. The other computer is updated first. Try again in a few minutes.",
  "error.agent.moveSpace": "There is not enough free space for this bot. Nothing was moved.",
  "error.agent.moveDamaged": "A file did not arrive complete: {file}. Nothing was moved. Try again.",
  "error.agent.moveOffline": "{name} is not reachable. Nothing was moved.",
  "error.agent.moveArrived": "This bot already arrived on the other computer.",
  "error.agent.moveThroughMac": "A bot moves between this Mac and another computer. Move it to this Mac first.",
  "error.agent.moveSourceOffline": "Nothing was moved, because the computer of this bot is not reachable.",
  "error.agent.restoreOnline": "This bot is on {name}, and {name} is reachable. Move it instead.",
  "error.agent.moveExists": "{name} already lives on this computer.",
  "error.agent.unknown": "Unknown agent: {id}",
  "error.agent.onlyUserWidensSettings":
    "Only the user can give an agent Full access or turn Computer Use on. Ask the user to change it in the agent's settings.",
  "error.agent.queuedMessageCreateFailed": "Unable to create queued message.",
  "error.agent.messageUnavailable": "The message is no longer available.",
  "error.agent.hostLimit": "A host can have up to {limit} agents.",
  "error.agent.changedWhileDuplicating": "The agent changed while it was being duplicated. Try again.",
  "error.agent.duplicatedAgentGone": "The duplicated agent no longer exists.",
  "error.agent.stateCorrupt": "Agent state is corrupt or from a newer Marion Agent version; refusing to overwrite it.",
  "error.agent.duplicateIds": "Agent state contains duplicate agent ids; refusing to overwrite it.",
  "error.agent.copyNameFailed": "Marion Agent could not create a unique agent copy name.",
  "error.agent.endpointRemoved": "The endpoint this agent used was removed. Choose another model for it.",
  "error.agent.turnStalled":
    "{provider} stopped responding, so Marion Agent ended this turn. Send the message again, or choose another model.",
  "error.agent.promptCancelled": "{provider} cancelled this message before it started. Send the message again.",
  "error.agent.toolLoopStopped":
    "{provider} repeated a failed step many times, so Marion Agent stopped this turn. Send the message again, or choose another model.",
  "error.agent.answerCutOff":
    "The agent stopped before it finished its answer, so the answer is not complete. Send the message again.",
  "error.agent.restartedDuringApproval":
    "Marion Agent stopped while this turn waited for the owner's approval. The action did not run. Send the request again to continue.",
  "error.agent.compactionConnectionLost":
    "The connection stopped while the agent compacted its context, so the task stopped. Check your internet connection, then send a message to continue.",
  "error.agent.compactionConnectionLostAddress":
    "The connection stopped while the agent compacted its context, so the task stopped. Check your internet connection. Also make sure that {variable} under Variables in the {provider} settings is the API address of your model service, which often ends in /v1. Then send a message.",
  "error.agent.compactionLoopStopped":
    "{provider} compacted the context again and again, and each time it stayed too full to continue, so Marion Agent stopped this turn. Turn off the MCP servers or computer use that this agent does not need, then send a message. If you or the agent changed when {provider} compacts, undo that change.",
  "error.agent.selectedGone": "The selected agent no longer exists.",
  "error.agent.profileEndpointsChanged": "The custom endpoints changed while this was generating. Try again.",
  "error.agent.profileInvalid": "The provider returned an invalid profile. Try revising your prompt.",
  "error.agent.profileSectionUnavailable":
    "The generated section is unavailable. Try again or choose a section manually.",
  "error.agent.profileTimedOut": "Profile generation timed out. Try again.",
  "error.agent.profileDisconnected": "The provider disconnected while generating the profile.",
  "error.agent.profileToolUse": "The provider attempted to use a tool. Try revising your prompt.",
  "error.agent.profileFailed": "The provider could not generate a profile. Try again.",
  "error.agent.profileTooLarge": "The generated profile is too large. Try a shorter prompt.",
  "error.agent.profileNotStarted": "The provider could not start profile generation.",
  "error.agent.deletionBusy": "Agent deletion is already in progress.",
  "error.agent.stopBeforeDelete": "Stop the agent and cancel its queued messages before deleting it.",
  "error.agent.deleteIncomplete": "The agent data could not be removed completely. Retry deleting the agent.",
  "error.agent.deleteFolderInUse":
    "Work of another agent still uses this agent's folder. Delete this agent again when that work ends, or after you restart Marion Agent.",
  "error.agent.deleteFolderLocked":
    "Another program still uses this agent's folder, for example a program that the agent started. Close that program or restart the computer that this agent runs on, then delete the agent again.",
  "error.agent.deleteWhenFolderFree":
    "Work of another agent still uses this agent's folder. Marion Agent deletes this agent when that work ends.",
  "error.agent.duplicationBusy": "This agent is already being duplicated.",
  "error.agent.waitBeforeDuplicate": "Wait for the agent to finish and clear its queue before duplicating it.",
  "error.agent.saveOtherAgent": "This save belongs to another agent.",
  "error.agent.savedGone": "The saved agent no longer exists.",
  "error.agent.storedProfileUnreadable":
    'A stored agent profile has an unreadable "{field}" value; update the data before starting Marion Agent.',
  "error.agent.storedProfileUnreadableId":
    'Stored agent profile {id} has an unreadable "{field}" value; update the data before starting Marion Agent.',
  "error.agent.queueEditRejected": "Queue edit rejected: {reason}",
  "error.agent.sideQuestionBusy": "Too many side questions are running. Try again shortly.",
  "error.agent.sideQuestionUnsupported":
    "{provider} cannot answer a side question because its tools cannot be turned off.",
  "error.agent.sideQuestionFailed": "The agent could not answer the side question. Try again.",
  "error.agent.webSearchSignIn": "Web search needs a Codex sign-in with a ChatGPT account.",
  "error.agent.webSearchBusy": "Too many searches and side questions are running. Try again shortly.",
  "error.agent.councilBusy": "A council is already running. Wait for it to finish, then try again.",
  "error.agent.councilNoAnswer": "It did not finish an answer.",
  "error.agent.councilNobodyAnswered": "No council member could answer. Check your providers in Settings.",
  "error.agent.webSearchFailed": "The web search did not finish. Try again.",
  "error.agent.defaultModelUnavailable":
    "The default model {model} is not available now. Sign in to its provider, or choose a model for this agent.",
  "error.agent.quotaFallbackExhausted":
    "Each provider in your quota fallback chain reached its usage limit: {providers}. The agent continues after a reset.",
  "error.agent.backupModelsAtLimit":
    "No backup model can take over now: each one reached its usage limit or failed a short time ago. Models of one account can share one limit. To continue now, add a backup model from another provider or another account, or wait for the reset.",
  "error.agent.localScriptsOff": "This agent does not allow local scripts.",
  "error.agent.localScriptsRateLimited":
    "Local scripts sent this agent {limit} message or routine requests in the last hour. Try again later.",
  "error.agent.automationOff": "This agent does not allow local scripts to run its routines.",
  "error.agent.automationPayloadTooLong": "The payload is longer than {limit} characters.",
  "error.agent.automationRateLimited":
    "Local scripts ran this agent's routines {limit} times in the last hour. Try again later.",
  "error.agent.workspaceOnlyMacOnly":
    "Workspace only is available for this provider on macOS only. Choose Full access in the agent settings.",
  "error.agent.lowMemory":
    "This server is low on memory. Your message waits in the queue and starts when memory is free. A larger plan gives the server more memory.",
  "error.agent.lowMemoryServer":
    "This server is low on memory. Your message waits in the queue and starts when memory is free.",
  "error.agent.workspaceOnlyToolMissing":
    "Workspace only needs {tool}, which Marion Agent did not find. Install it, or choose Full access in the agent settings.",
  "error.agent.codexSandboxUnavailable":
    "Workspace only needs the Codex sandbox, which Codex cannot start on this computer, so the agent's commands fail. Choose Ask first or Full access in the agent settings.",
  "error.agent.claudeSandboxUnavailable":
    "Workspace only needs the Claude sandbox, which Claude cannot start on this computer: {reason}. Choose Full access or another provider in the agent settings.",
  "error.agent.claudeNoSandbox":
    "Claude cannot use a sandbox on this computer, so Workspace only does not work for it. Choose Full access or another provider in the agent settings.",
  "error.agent.claudeSandboxBlocked":
    "Workspace only needs the Claude sandbox, which Claude cannot start on this computer, so the agent's commands fail. Choose Full access or another provider in the agent settings.",
  "error.agent.screenCaptureOff":
    "Screen capture is off for this agent. The user can turn on Computer Use in the agent settings.",
  "error.agent.screenCaptureUnavailable": "Screen capture is not available on this computer.",
  "error.agent.screenCaptureDeclined": "The user did not allow this screen capture. Nothing was captured.",
  "error.agent.mcpServerDeclined": "The user did not allow this MCP server change. Nothing changed.",
  "error.agent.mcpToolDeclined": "The user did not allow this MCP tool call. The tool did not run.",
  "error.agent.mcpServerNotSaved": "The MCP server did not answer, so it was not saved. {error}",
  "error.agent.mcpServerKeysMove":
    "The MCP server {name} holds keys for its current server. Ask the user to change its address, command, arguments or transport in Marketplace, Apps, {name}.",
  "error.agent.mcpServerHeadersNeedHttp":
    "The MCP server {name} runs a local command, so it takes no headers. Ask the user to enter its keys in Marketplace, Apps, {name}.",
  "error.agent.mcpServerHeadersNeedPerson":
    "Only the user of this Marion Agent, in a chat with you, can give the keys of the MCP server {name}. Ask the user to enter them in Marketplace, Apps, {name}.",
  "error.agent.mcpServerBuiltIn":
    "{name} is part of Marion Agent, so the MCP tools cannot test, turn on or off, or remove it. The user controls it on the computer that runs Marion Agent: the GitHub connection in Marketplace, Apps, GitHub, and Computer Use in Settings, Computer Use.",
  "error.agent.mcpServerUnknown": "No MCP server is named {name}. Call list_mcp_servers for the names.",
  "error.agent.screenCaptureWindowMissing":
    "That window is not open now. Call list_capture_sources to get the current window ids.",
  "error.agent.screenCaptureDisplayMissing":
    "That display is not connected now. Call list_capture_sources to get the current display ids.",
  "error.agent.screenCaptureRegionOutside":
    "The region is not inside one display. Use desktop points inside the bounds of one display from list_capture_sources.",
  "error.agent.screenCapturePermissionMissing":
    "Marion Agent does not have the Screen Recording permission. Ask the user to open System Settings > Privacy & Security > Screen & System Audio Recording, turn on Marion Agent, then quit and open Marion Agent again.",
  "error.agent.screenCaptureListPermission":
    "Marion Agent does not have the Screen Recording permission yet, so it cannot list the windows. To capture a display, call capture_screen with target screen. The user approves the capture first, and then macOS can ask the user for the permission.",
  "error.agent.screenCaptureEmptyWindows":
    "Windows gave an empty image. Ask the user to unlock the computer and close protected content. A policy of the organization can also stop screen capture.",
  "error.agent.screenCaptureFailed": "The screen capture failed. Try again.",
  "error.agent.cloudFolderNotTrusted":
    "Claude Code does not trust {folder} yet. Open Terminal, run claude in that folder once, and accept the trust prompt. Then ask again.",
  "error.agent.cloudCliMissing":
    "Marion Agent cannot find Claude Code on this Mac. Install it with `curl -fsSL https://claude.ai/install.sh | bash`, then ask again.",
  "error.agent.cloudCliUnsupported":
    "This version of Claude Code has no --cloud option. Run `claude update` in Terminal, then ask again.",
  "error.agent.cloudCliHelpFailed":
    "Claude Code did not respond to the cloud check. Run `claude --version` in Terminal to check that it starts, then ask again.",
  "error.agent.cloudRepoRequired": "Give the exact GitHub repository as owner/name to start a Builder in the cloud.",
  "error.agent.cloudRepoOriginMissing": "Select a clone with a GitHub origin for {repo}, or leave the folder out.",
  "error.agent.cloudRepoMismatch":
    "The clone's GitHub origin does not match {repo}. Leave the folder out to use a fresh GitHub checkout.",
  "error.agent.cloudRepoUnreachable":
    "Marion Agent cannot reach {repo} on GitHub with your GitHub sign-in. Check the name, or connect GitHub in Settings > Connections.",
  "error.agent.cloudCheckoutFailed":
    "Marion Agent cannot prepare a checkout of {repo} on this Mac. Check free disk space.",
  "error.agent.cloudSignedOut":
    "Claude Code on this Mac is signed out. Run `claude auth login` in Terminal once, then ask again.",
  "error.agent.cloudAccountUnsupported":
    "Claude Code on this Mac uses {provider}. Cloud sessions need a claude.ai account: run `claude auth login` in Terminal.",
  "error.agent.cloudAuthUnverified":
    "Claude Code did not report its sign-in. Run `claude auth status` in Terminal; if it says signed out, run `claude auth login`.",
  "error.agent.cloudAutoModeUnavailable":
    "Claude Code cannot read its Auto mode settings. Run `claude auto-mode config` in Terminal to see the problem.",
  "error.agent.cloudChangedAfterApproval":
    "The Claude Code install or the repository changed after you approved. Ask again to approve the new setup.",
  "error.agent.claudeCliNotStarted":
    "Marion Agent found {program} but could not start it ({detail}). This is a PATH or install problem, not a sign-in problem. Run `{program} --version` in Terminal; if it works there, reinstall it with `curl -fsSL https://claude.ai/install.sh | bash`.",
  "error.agent.claudeSessionUnavailable":
    "The earlier Claude Code session for this folder is not available to the account that is signed in now. Marion Agent starts a new session on the next run. Ask again.",
  "error.agent.claudePolicyBlocked":
    "Your Claude account or organization does not allow this ({detail}). Signing in again does not fix it. Ask the account admin to allow it.",
  "error.agent.claudeSignInNeeded":
    "Claude Code on this Mac needs a new sign-in ({detail}). Run `claude auth login` in Terminal once, then ask again.",
  "error.agent.cloudSettingsUnverified":
    "This version of Claude Code cannot start in Auto mode with a set model and effort. Run `claude update` in Terminal.",
});
