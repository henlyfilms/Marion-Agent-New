export interface HostKeyHandover {
  hostId: string;
  issuedAt: number;
  previousPublicKey: string;
  publicKey: string;
  previousSignature: string;
  signature: string;
}

export function hostKeyHandoverStatement(
  handover: Pick<HostKeyHandover, "hostId" | "issuedAt" | "previousPublicKey" | "publicKey">,
): string {
  return JSON.stringify([
    "openbot-host-key-handover-v1",
    handover.hostId,
    handover.issuedAt,
    handover.previousPublicKey,
    handover.publicKey,
  ]);
}
