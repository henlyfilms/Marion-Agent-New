import { defineMessages } from "../../message";

export const messages = defineMessages("agentTemplate", {
  "agentTemplate.creator": "By {name}",
  "agentTemplate.section.instructions": "Instructions",
  "agentTemplate.section.skills": "Skills",
  "agentTemplate.section.noSkills": "No skills.",
  "agentTemplate.section.routines": "Routines",
  "agentTemplate.section.noRoutines": "No routines.",
  "agentTemplate.skill.local": "Local skill (SKILL.md only)",
  "agentTemplate.skill.marketplace": "Marketplace skill, version {version}",
  "agentTemplate.routine.paused": "Paused",
  "agentTemplate.install.title": "Add {name}",
  "agentTemplate.install.nameFallback": "shared agent",
  "agentTemplate.install.description":
    "Read the instructions, skills and routines of this shared agent before you add it.",
  "agentTemplate.install.loading": "Loading agent…",
  "agentTemplate.install.pending": "Adding…",
  "agentTemplate.install.action": "Add agent",
  "agentTemplate.install.failed": "Could not add the agent.",
  "agentTemplate.install.readFailed": "Could not read the shared agent.",
  "agentTemplate.install.addedTo": "{name} added to {server}",
  "agentTemplate.install.added": "{name} added",
  "agentTemplate.install.ready": "Its instructions, skills and routines are ready.",
});
