import { defineMessages } from "../../../message";

export const messages = defineMessages("error.connector", {
  "error.connector.marionLifeKeyEmpty": "Paste a Marion Life key.",
  "error.connector.marionLifeKeyInvalid": "This is not a valid Marion Life key. Copy the key again from Marion Life.",
  "error.connector.marionLifeKeyMissing": "Add a Marion Life key first.",
  "error.connector.marionLifeSaveFailed": "Marion Agent could not save the Marion Life settings. Try again.",
  "error.connector.marionLifeHeartbeatUnavailable": "Marion Life cannot receive heartbeats yet.",
  "error.connector.composioUrlInvalid": "Enter the https address of your Composio MCP server (composio.dev).",
  "error.connector.composioSaveFailed": "Marion Agent could not add Composio. Try again.",
  "error.connector.webhookRelayUrlInvalid":
    "Enter the https:// address of your webhook relay. Use http:// only for localhost.",
  "error.connector.webhookRelayTokenInvalid":
    "Enter the relay token: 16 to 512 characters with no spaces. It is the RELAY_TOKEN of the relay.",
  "error.connector.webhookRelaySaveFailed": "Marion Agent could not save the webhook relay. Try again.",
  "error.connector.githubUnavailable": "This build of Marion Agent has no GitHub App.",
  "error.connector.githubDenied": "The GitHub sign-in was refused.",
  "error.connector.githubCodeExpired": "The GitHub code expired. Connect GitHub again.",
  "error.connector.githubDeviceFlowDisabled": "The GitHub App does not allow device sign-in.",
  "error.connector.githubClientUnknown": "GitHub does not know the Client ID of this GitHub App.",
  "error.connector.githubUnexpected": "GitHub sent an unexpected answer: {detail}",
  "error.connector.githubUnreachable": "Marion Agent cannot reach GitHub: {detail}",
  "error.connector.githubOffline":
    "Marion Agent cannot reach GitHub. Check the internet connection and the DNS settings of the computer or server that runs Marion Agent, then try again.",
  "error.connector.githubExpired": "The GitHub connection expired. Connect GitHub again.",
  "error.connector.githubFileUnreadable": "The GitHub connection file is unreadable.",
  "error.connector.githubFileTooLarge": "The GitHub connection file is too large.",
  "error.connector.linkDenied": "The Link sign-in was refused.",
  "error.connector.linkCodeExpired": "The Link sign-in expired. Connect Link again.",
  "error.connector.linkUnexpected": "Link sent an unexpected answer: {detail}",
  "error.connector.linkUnreachable": "Marion Agent cannot reach Link: {detail}",
  "error.connector.linkExpired": "The Link connection expired. Connect Link again.",
  "error.connector.linkNotConnected": "Link is not connected. Connect it in Server settings > Vault > Cards.",
  "error.connector.linkNoCard": "The Link account has no card. Add a card in Link.",
  "error.connector.linkFileUnreadable": "The Link connection file is unreadable.",
  "error.connector.linkFileTooLarge": "The Link connection file is too large.",
  "error.connector.onePasswordCliMissing":
    "Marion Agent cannot find the 1Password CLI. Install it and turn on its integration in the 1Password app, or use a service account token.",
  "error.connector.onePasswordCliInstallFailed":
    "Marion Agent could not install the 1Password CLI. Check the connection to the internet, then try again.",
  "error.connector.onePasswordCliSignedOut":
    "The 1Password CLI is not signed in. Turn on its integration in the 1Password app, then connect again.",
  "error.connector.onePasswordAppUnreachable":
    "Marion Agent cannot reach the 1Password app. Open 1Password and unlock it. In Settings > Developer, make sure that “Integrate with 1Password CLI” is on. Then try again.",
  "error.connector.onePasswordCliFailed": "The 1Password CLI failed: {detail}",
  "error.connector.onePasswordCliForbidden":
    "Your 1Password account does not let you create the shared vault or a service account. Ask an owner or administrator of the account for this permission, or ask them for a service account token and click “Use token”.",
  "error.connector.onePasswordUnexpected": "1Password sent an unexpected answer: {detail}",
  "error.connector.onePasswordTokenRejected": "1Password did not accept the service account token.",
  "error.connector.onePasswordUnreachable":
    "Marion Agent cannot reach 1Password. Check the internet connection, then try again.",
  "error.connector.onePasswordRateLimited": "1Password received too many requests. Wait a few minutes, then try again.",
  "error.connector.onePasswordNoVault":
    "The service account cannot read a vault. Give it access to a vault, then try again.",
  "error.connector.onePasswordReadFailed":
    "Marion Agent cannot read your logins in 1Password. Disconnect 1Password, then connect it again.",
  "error.connector.onePasswordFileUnreadable": "The 1Password connection file is unreadable.",
  "error.connector.onePasswordFileTooLarge": "The 1Password connection file is too large.",
  "error.connector.bitwardenFailed":
    "Could not read Bitwarden. Install the bw CLI, sign in, unlock it, and create one folder named Shared with Marion Agent. Connect with a new session key.",
  "error.connector.bitwardenCliMissing":
    "Marion Agent cannot find the Bitwarden CLI. Install bw, make sure that it works in a new terminal, then connect again.",
  "error.connector.bitwardenFolderMissing":
    "Bitwarden must have exactly one folder named Shared with Marion Agent. Create it or remove the extra one, then connect again.",
  "error.connector.bitwardenHostInput":
    "Enter an HTTPS server address, the API key client_id and client_secret, and the master password.",
  "error.connector.bitwardenHostFailed":
    "Could not open Bitwarden on this server. Check the server address, the API key and the master password, and make sure that one folder is named Shared with Marion Agent. Then connect again.",
  "error.connector.bitwardenHostSignInFailed":
    "Could not sign in to Bitwarden on this server. Check the server address and the API key, then connect again.",
  "error.connector.bitwardenHostUnlockFailed":
    "Could not unlock Bitwarden on this server. Check the master password, then connect again.",
  "error.connector.bitwardenCliInstallFailed":
    "Could not install the Bitwarden CLI on this server. Check its network connection, then connect again.",
  "error.connector.bitwardenCliCannotStart":
    "The Bitwarden CLI did not start on this server. Connect again. If it still does not start, choose Help > Report a problem.",
  "error.connector.bitwardenFileUnreadable": "The Bitwarden connection file is unreadable.",
  "error.connector.passwordManagerUnknown": "Marion Agent does not know this password manager.",
  "error.connector.passwordManagerMethod": "This password manager cannot connect this way.",
  "error.connector.passwordManagerNoSignIn": "No sign-in page is open. Connect again.",
  "error.connector.protonPassFailed": "Could not connect Proton Pass. Connect again.",
  "error.connector.protonPassCliInstallFailed":
    "Could not install the Proton Pass CLI. Check the network connection, then connect again.",
  "error.connector.protonPassPlan":
    "Your Proton plan does not allow the Proton Pass CLI. Change the plan, then connect again.",
  "error.connector.protonPassPlanMissing":
    "Your Proton plan does not include the Proton Pass CLI. It needs a Proton plan that includes Pass Plus. Change the plan, then connect again.",
  "error.connector.protonPassExpired": "The Proton Pass access ended. Connect again.",
  "error.connector.protonPassKeyInvalid": "Enter a Proton Pass access key that starts with pst_.",
  "error.connector.protonPassExtraPassword": "The extra password is not correct. Enter it again.",
  "error.connector.protonPassExtraPasswordNotAsked": "Proton Pass did not ask for an extra password.",
  "error.connector.protonPassFileUnreadable": "The Proton Pass connection file is unreadable.",
  "error.connector.protonPassSignInTimeout": "The Proton sign-in took too long. Connect again.",
  "error.connector.protonPassSetupFailed":
    "Could not make the vault Shared with Marion Agent or its access key in Proton Pass. Connect again.",
  "error.connector.computerHostInvalid": "This name of a computer is not valid. Select a computer from the list.",
  "error.connector.onlyThisComputer":
    "This works only on this Mac, not for the bots on another computer. Go back to this Mac, or move the bot here first.",
  "error.connector.computerUnknown": "This computer is not in the list now. Add it again.",
  "error.connector.computerOffline": "{name} is not reachable. Check that it is on and has a connection.",
  "error.connector.computerHostKey":
    "This Mac does not know {name}, or {name} is not the same computer as before. Connect to it once in the Terminal app and confirm it, then try again.",
  "error.connector.computerSignInRefused":
    "{name} did not let this Mac sign in. Set up the sign-in with an SSH key again, then try again.",
  "error.connector.computerTimeout": "{name} did not answer in time. Check that it is awake, then try again.",
  "error.connector.computerHasBots":
    "Bots still live on this computer. Move them to this Mac first. If the computer is away, open each bot and start it from the copy on this Mac. Then remove the computer.",
  "error.connector.macStepClosed": "This request is no longer open.",
  "error.connector.macStepChanged": "The other computer changed this request after it was shown. It cannot run.",
  "error.connector.macStepNotSaved":
    "Marion Agent could not save your answer on this Mac. Nothing was started. Try again.",
  "error.connector.computerNotSupported":
    "Bots can run on Linux computers, also on Windows with WSL. This computer has a different system.",
  "error.connector.computerInstallFailed":
    "Marion Agent could not start on {name}. The bots there are safe. Try again.",
  "error.connector.phoneAccessFailed": "Marion Agent could not change phone access. Try again.",
  "error.connector.phoneAccessPortBusy":
    "Another app uses the phone access port. Quit that app, then turn phone access on again.",
  "error.connector.phoneTailscaleMissing": "Install Tailscale on this Mac, then try again.",
  "error.connector.phoneTailscaleOffline": "Connect Tailscale on this Mac, then try again.",
  "error.connector.phoneTailscaleLinkFailed": "Tailscale could not share Marion Agent. Open Tailscale and try again.",
  "error.connector.phonePageTitle": "Marion Agent",
  "error.connector.phonePageUnpaired": "Pair this iPhone with your Mac first.",
  "error.connector.phonePageWhere":
    "On your Mac, open Marion Agent, then Settings > Phone. Type the 8-digit code that you see there.",
  "error.connector.phonePageWhereComputer":
    "On your Mac, open Marion Agent, then Settings > Computers, and press Show code. Type the 8-digit code that you see there.",
  "error.connector.phonePageStandalone":
    "The Home Screen app keeps its own sign-in. Type the code one time to pair it.",
  "error.connector.phonePageRefused":
    "This code is not correct or it expired. Look at the code on your Mac and try again.",
  "error.connector.phonePageLocked": "Too many wrong codes. Wait 10 minutes, then try again.",
  "error.connector.phonePageLinkLabel": "Code from your Mac",
  "error.connector.phonePageLinkHint": "You can also paste the full pairing link.",
  "error.connector.phonePagePair": "Pair",
  "error.connector.phonePageAgain": "Pair again",
  "error.connector.phonePageOpening": "Pairing this iPhone…",
  "error.connector.phoneRequestFailed": "Marion Agent could not answer this request. Try again.",
  "error.connector.phoneMarionCodeOff": "Marion Code is off for the iPhone. Turn it on in Settings > Phone on the Mac.",
  "error.connector.phoneMarionCodeNoAddress":
    "Open Marion Agent from its Tailscale address on the iPhone to use Marion Code.",
  "error.connector.phoneMarionCodeRefused": "This action works only on the Mac.",
  "error.connector.phoneAlertSettingsFailed": "Marion Agent could not save the alert settings. Try again.",
  "error.connector.phoneAlertSettingsInvalid": "Check the alert settings. A field is not valid.",
  "error.connector.phoneAlertNtfyUrl": "Enter an https address for the ntfy server.",
  "error.connector.phoneAlertNtfyTopic": "Enter a topic with only letters, numbers, - and _.",
  "error.connector.phoneAlertRecipient": "Enter a phone number or email for iMessage.",
  "error.connector.phoneAlertNoDevices":
    "No iPhone gets push alerts yet. Open Marion Agent on the iPhone and tap Allow notifications.",
  "error.connector.phoneAlertNotSetUp": "This alert channel is not set up yet.",
  "error.connector.phoneAlertKindOff": "Alerts of this kind are off.",
  "error.connector.phoneAlertChannelOff": "This alert channel is off.",
  "error.connector.phoneAlertPushOnly": "Push reached your iPhone, so iMessage was not sent.",
  "error.connector.phoneAlertRejected": "The service refused the alert (code {status}).",
  "error.connector.phoneAlertUnreachable": "Marion Agent could not reach the service. Check the network.",
  "error.connector.phoneAlertMessagesFailed": "Messages could not send the iMessage. Open Messages and sign in.",
  "error.connector.phoneAlertPushKeyFailed": "Marion Agent could not make the push key. Try again.",
  "error.connector.phoneAlertSubscription": "This iPhone sent push details that Marion Agent cannot use.",
  "error.connector.phoneAlertTestTitle": "Test alert from Marion Agent",
  "error.connector.phoneAlertTestBody": "Alerts work. Tap to open Marion Agent.",
  "error.connector.phoneAlertGenericBody": "Open Marion Agent to see it.",
  "error.connector.phoneAlertKind.actionCard": "A card needs your answer",
  "error.connector.phoneAlertKind.approval": "An approval is waiting",
  "error.connector.phoneAlertKind.blocked": "Work is blocked and needs you",
  "error.connector.phoneAlertKind.done": "Work is done",
  "error.connector.gmailAddressInvalid": "This is not a full Gmail address. Type it like name@gmail.com.",
  "error.connector.gmailPasswordInvalid":
    "An app password has 16 letters. Copy it again from App passwords in your Google Account. Your normal Google password does not work here.",
  "error.connector.gmailRefused":
    "Google refused the sign-in. Check the address, then make a new app password in your Google Account and try again.",
  "error.connector.gmailUnreachable":
    "Marion Agent could not reach Gmail. Check your internet connection and try again.",
  "error.connector.gmailSlow": "Gmail did not answer in time. Try again in a few minutes.",
  "error.connector.gmailMailUnreadable": "Gmail did not give this mail. Open it in Gmail.",
  "error.connector.gmailPasswordUnreadable":
    "Marion Agent cannot read the saved app password on this computer. Add this Gmail account again with an app password.",
  "error.connector.gmailAccountLimit":
    "You can connect up to {limit} Gmail accounts. Disconnect one first, then try again.",
  "error.connector.gmailSaveFailed": "Marion Agent could not save the Gmail connection on this computer. Try again.",
  "error.connector.gmailAccountGone": "This Gmail account is not connected now. Connect it again in Marketplace.",
  "error.connector.gmailQueryInvalid": "The Gmail search is empty. Type what to search for.",
});
