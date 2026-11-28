import { defineMessages } from "../../../message";

export const messages = defineMessages("error.mcp", {
  "error.mcp.redirectByName": "This address is not reachable by name.",
  "error.mcp.redirectNotSignIn": "This address is not part of a sign-in.",
  "error.mcp.redirectRefused": "The sign-in was refused. Go back to OpenBot and try again.",
  "error.mcp.redirectNoSignIn": "This sign-in is no longer active. Go back to OpenBot and start the sign-in again.",
  "error.mcp.redirectSignedIn": "OpenBot is signed in. You can close this window.",
  "error.mcp.redirectNotSaved": "The sign-in did not finish. Go back to OpenBot to see why.",
  "error.mcp.signInFileUnreadable": "The MCP sign-in file is unreadable.",
  "error.mcp.signInFileTooLarge": "The MCP sign-in file is too large.",
  "error.mcp.signInOnHost": "Sign-in to an MCP server works only in OpenBot on the host computer.",
  "error.mcp.relayEnded": "This sign-in ended. Start it again.",
  "error.mcp.signInLinkNotReady": "The sign-in page is not open yet. Try again in a moment.",
  "error.mcp.relayAddressInvalid":
    "This is not the address at the end of this sign-in. Copy the full address from the browser.",
});
