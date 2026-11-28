const MESSAGING_PLATFORMS = ["slack", "discord", "telegram", "whatsapp"] as const;
export type MessagingPlatform = (typeof MESSAGING_PLATFORMS)[number];
