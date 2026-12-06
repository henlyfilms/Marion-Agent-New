import type { LinuxComputerFrame } from "@marion/contracts/ipc";

const SCREEN_WIDTH = 1280;
const SCREEN_HEIGHT = 800;

export function mockLinuxComputerFrame(agentId: string, capturedAt: number): LinuxComputerFrame {
  const tick = Math.floor(capturedAt / 1000);
  const progress = 120 + ((tick * 37) % 560);
  const lines = Array.from({ length: 1 + (tick % 9) }, (_, index) => {
    const width = 160 + ((index * 97 + tick * 13) % 360);
    return `<rect x="96" y="${236 + index * 30}" width="${width}" height="12" rx="6" fill="#7dd3a8"/>`;
  }).join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${SCREEN_WIDTH}" height="${SCREEN_HEIGHT}" viewBox="0 0 ${SCREEN_WIDTH} ${SCREEN_HEIGHT}"><rect width="100%" height="100%" fill="#1d2a44"/><rect y="768" width="100%" height="32" fill="#0f172a"/><rect x="64" y="96" width="700" height="520" rx="10" fill="#0b0f19"/><rect x="64" y="96" width="700" height="36" rx="10" fill="#273449"/><circle cx="88" cy="114" r="6" fill="#f87171"/><circle cx="108" cy="114" r="6" fill="#fbbf24"/><circle cx="128" cy="114" r="6" fill="#34d399"/>${lines}<rect x="820" y="160" width="400" height="300" rx="10" fill="#f8fafc"/><rect x="852" y="200" width="${Math.min(336, progress / 2)}" height="16" rx="8" fill="#2f6fed"/><rect x="852" y="240" width="300" height="12" rx="6" fill="#cbd5e1"/><rect x="852" y="268" width="240" height="12" rx="6" fill="#cbd5e1"/></svg>`;
  return {
    agentId,
    imageUrl: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`,
    width: SCREEN_WIDTH,
    height: SCREEN_HEIGHT,
    capturedAt,
  };
}
