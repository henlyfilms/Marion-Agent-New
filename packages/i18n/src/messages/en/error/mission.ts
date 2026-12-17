import { defineMessages } from "../../../message";

export const messages = defineMessages("error.mission", {
  "error.mission.notFound": "This mission no longer exists.",
  "error.mission.agentMissing": "This bot no longer exists.",
  "error.mission.deadlinePast": "Set a deadline in the future.",
  "error.mission.deadlineFar": "Set a deadline within 7 days.",
  "error.mission.ended": "This mission has ended. You cannot change it.",
  "error.mission.cannotStart": "Only a draft can start. Resume a paused or blocked mission.",
  "error.mission.cannotPause": "Only a running or blocked mission can pause.",
  "error.mission.cannotResume": "Only a paused or blocked mission can resume.",
  "error.mission.cannotAnswer": "Only a blocked mission takes an answer.",
  "error.mission.cannotDelete": "Stop the mission before you delete it.",
  "error.mission.alreadyActive": "This bot already has an active mission. Stop it first.",
  "error.mission.sendFailed": "Could not give the bot its next mission turn: {detail}",
  "error.mission.saveFailed": "Could not save the mission. Try again.",
  "error.mission.invalid": "The mission details are not valid. Check them and try again.",
  "error.mission.turnFailed": "The bot could not finish its mission turn: {detail}",
  "error.mission.turnLost": "The turn stopped before it ended.",
  "error.mission.noProgress": "The mission made no progress in 3 turns, and the bot gave no reason.",
});
