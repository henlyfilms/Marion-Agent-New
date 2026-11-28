export const WEBHOOK_DELIVERY_BODY_BYTES_LIMIT = 64 * 1024;

export type WebhookDeliveryStatus = 200 | 202 | 400 | 401 | 404 | 413 | 429 | 503;
