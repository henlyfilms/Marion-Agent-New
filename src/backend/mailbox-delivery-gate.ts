import { sourceText } from "@marion/i18n/source";

export type BlockReason = "deleting" | "moving";

export class MailboxDeliveryGate {
  readonly #blockedAgents = new Map<string, BlockReason>();
  readonly #versions = new Map<string, number>();

  block(agentId: string, reason: BlockReason = "deleting"): () => void {
    this.#blockedAgents.set(agentId, reason);
    this.#versions.set(agentId, (this.#versions.get(agentId) ?? 0) + 1);
    return () => this.#blockedAgents.delete(agentId);
  }

  prepare(agentIds: string[]): () => void {
    const versions = agentIds.map((id) => this.#versions.get(id) ?? 0);
    const validate = () => {
      if (
        agentIds.some((id, index) => this.#blockedAgents.has(id) || (this.#versions.get(id) ?? 0) !== versions[index])
      ) {
        const moving = agentIds.some((id) => this.#blockedAgents.get(id) === "moving");
        throw new Error(sourceText(moving ? "error.backend.recipientMoving" : "error.backend.recipientDeleting"));
      }
    };
    validate();
    return validate;
  }
}
