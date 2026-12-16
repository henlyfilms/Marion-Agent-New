import { isMission, isMissionList } from "@marion/contracts/ipc";
import { guardedDecoder } from "@marion/contracts/ipc-decoding";

export const decodeMission = guardedDecoder(isMission, "mission response");
export const decodeMissionList = guardedDecoder(isMissionList, "missions response");
