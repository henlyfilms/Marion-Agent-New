import type { AgentAvatarShape } from "@marion/contracts/agent-berry-avatar";
import type { AppTextKey } from "@marion/i18n";

export const BERRY_SHAPE_LABEL_KEYS = {
  marionberry: "agentSettings.avatar.berryShape.marionberry",
  blueberry: "agentSettings.avatar.berryShape.blueberry",
  funkyberry: "agentSettings.avatar.berryShape.funkyberry",
  strawberry: "agentSettings.avatar.berryShape.strawberry",
  raspberry: "agentSettings.avatar.berryShape.raspberry",
  cherry: "agentSettings.avatar.berryShape.cherry",
  grapes: "agentSettings.avatar.berryShape.grapes",
  apple: "agentSettings.avatar.berryShape.apple",
  pear: "agentSettings.avatar.berryShape.pear",
  peach: "agentSettings.avatar.berryShape.peach",
  lemon: "agentSettings.avatar.berryShape.lemon",
  banana: "agentSettings.avatar.berryShape.banana",
  pineapple: "agentSettings.avatar.berryShape.pineapple",
  watermelon: "agentSettings.avatar.berryShape.watermelon",
  avocado: "agentSettings.avatar.berryShape.avocado",
  heart: "agentSettings.avatar.berryShape.heart",
  star: "agentSettings.avatar.berryShape.star",
  cloud: "agentSettings.avatar.berryShape.cloud",
  ghost: "agentSettings.avatar.berryShape.ghost",
  gem: "agentSettings.avatar.berryShape.gem",
  ufo: "agentSettings.avatar.berryShape.ufo",
  cactus: "agentSettings.avatar.berryShape.cactus",
} as const satisfies Record<AgentAvatarShape, AppTextKey>;
