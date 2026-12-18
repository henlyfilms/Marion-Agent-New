import { defineMessages } from "../../../message";

export const messages = defineMessages("error.computerUse", {
  "error.computerUse.noAppToDrag": "This build of Marion Agent has no application to drag.",
  "error.computerUse.helpWindowChanged": "The permission help window changed before the drag started.",
  "error.computerUse.noAppToShow": "This build of Marion Agent has no application to show.",
  "error.computerUse.noDriver": "This computer has no Computer Use driver.",
  "error.computerUse.socketPathTooLong":
    "The Computer Use socket path is {length} characters, and this system allows {limit}.",
  "error.computerUse.socketDirectoryNotDirectory": "The Computer Use socket directory {path} is not a directory.",
  "error.computerUse.socketDirectoryOtherOwner": "The Computer Use socket directory {path} belongs to another user.",
  "error.computerUse.socketDirectoryShared": "The Computer Use socket directory {path} is open to other users.",
  "error.computerUse.socketNotReady": "It did not accept a connection in {seconds} seconds. {reason}",
  "error.computerUse.linuxDockerMissing": "Install Docker Desktop or Colima to use Linux computers.",
  "error.computerUse.linuxDockerDown":
    "Docker is not running, so the Linux computer cannot start. Open Docker Desktop, or run colima start in Terminal, then try again.",
  "error.computerUse.linuxImageMissing":
    "The Linux computer image is not on this Mac. The owner can build it in Settings > Linux computers.",
  "error.computerUse.linuxMemoryHigh":
    "Memory use on this Mac is high, so the Linux computer did not start. Try again when memory use is lower. The owner can also select Send anyway in the memory notice.",
  "error.computerUse.linuxStartFailed": "The Linux computer did not start. {detail}",
  "error.computerUse.linuxDisplayMissing": "Its screen did not start in time.",
  "error.computerUse.linuxCommandFailed": "The Linux computer could not do this: {detail}",
  "error.computerUse.linuxInvalidAgent": "This agent cannot have a Linux computer.",
  "error.computerUse.linuxInvalidKeys": "Use X11 key names joined by +, such as Return, ctrl+l or ctrl+shift+t.",
  "error.computerUse.linuxInvalidUrl": "Only http and https addresses open in the Linux computer browser.",
  "error.computerUse.linuxOff":
    "Your Linux computer is off. The owner can turn it on in your agent settings > Linux computer.",
  "error.computerUse.linuxUnavailable": "Linux computers are not available on this computer.",
  "error.computerUse.linuxShellDeclined": "The owner did not approve this command. Do not retry it in this turn.",
  "error.computerUse.linuxControlHidden": "Open the Linux computer view to control it.",
  "error.computerUse.linuxImageBuildFailed": "The Linux computer image did not build. {detail}",
  "error.computerUse.linuxImageSourceMissing": "This build of Marion Agent has no Linux computer image files.",
  "error.computerUse.linuxLeftoverInUse": "This disk belongs to an agent that still exists.",
  "error.computerUse.linuxLeftoverNotOwn":
    "This disk is not a disk of a deleted agent of this copy of Marion Agent. Marion Agent keeps it.",
  "error.computerUse.linuxSettingsSaveFailed": "Marion Agent could not save the Linux computer settings. Try again.",
});
