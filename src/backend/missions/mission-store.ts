import type { DatabaseSync } from "node:sqlite";
import {
  isMission,
  isMissionMessageKind,
  MISSION_LIMITS,
  type Mission,
  type MissionMessageKind,
} from "@marion/contracts/ipc";
import { isDynamicRecord, isNumber, isString } from "@marion/contracts/runtime-values";
import { createMarionLogger } from "@marion/logging";
import { databaseRows, requiredStringColumn } from "../database/database-rows";

const logger = createMarionLogger("missions");

export type MissionTurnKind = MissionMessageKind;

const TURN_ID_LIMIT = 5_000;

interface MissionMessageRecord {
  deliveryId: string;
  kind: MissionTurnKind;
}

function isMissionMessageRecord(value: unknown): value is MissionMessageRecord {
  return isDynamicRecord(value) && isString(value.deliveryId) && isMissionMessageKind(value.kind);
}

export interface MissionRuntime {
  deliveryId: string | null;
  turnKind: MissionTurnKind | null;
  turnIds: string[];
  evaluatedDeliveryId: string | null;
  progressMarks: number;
  progressAtTurnStart: number;
  planBaseline: number | null;
  planSource: string | null;
  usageSince: string | null;
  sequence: number;
  sendAttempts: number;
  answer: string | null;
  retryKind: MissionTurnKind | null;
  failedTurns: number;
  failedReports: number;
  turnQueuedAt: string | null;
  withdrawnDeliveryId: string | null;
  stoppedDeliveryId: string | null;
  messages: MissionMessageRecord[];
}

export interface StoredMission {
  mission: Mission;
  runtime: MissionRuntime;
}

export function emptyMissionRuntime(): MissionRuntime {
  return {
    deliveryId: null,
    turnKind: null,
    turnIds: [],
    evaluatedDeliveryId: null,
    progressMarks: 0,
    progressAtTurnStart: 0,
    planBaseline: null,
    planSource: null,
    usageSince: null,
    sequence: 0,
    sendAttempts: 0,
    answer: null,
    retryKind: null,
    failedTurns: 0,
    failedReports: 0,
    turnQueuedAt: null,
    withdrawnDeliveryId: null,
    stoppedDeliveryId: null,
    messages: [],
  };
}

function nullableString(value: unknown): string | null {
  return isString(value) ? value : null;
}

function count(value: unknown): number {
  return isNumber(value) && Number.isInteger(value) && value >= 0 ? value : 0;
}

function decodeRuntime(value: unknown): MissionRuntime {
  const runtime = emptyMissionRuntime();
  if (!isDynamicRecord(value)) return runtime;
  return {
    deliveryId: nullableString(value.deliveryId),
    turnKind: isMissionMessageKind(value.turnKind) ? value.turnKind : null,
    turnIds: Array.isArray(value.turnIds) ? value.turnIds.filter(isString).slice(-TURN_ID_LIMIT) : [],
    evaluatedDeliveryId: nullableString(value.evaluatedDeliveryId),
    progressMarks: count(value.progressMarks),
    progressAtTurnStart: count(value.progressAtTurnStart),
    planBaseline: isNumber(value.planBaseline) && Number.isFinite(value.planBaseline) ? value.planBaseline : null,
    planSource: nullableString(value.planSource),
    usageSince: nullableString(value.usageSince),
    sequence: count(value.sequence),
    sendAttempts: count(value.sendAttempts),
    answer: nullableString(value.answer),
    retryKind: isMissionMessageKind(value.retryKind) ? value.retryKind : null,
    failedTurns: count(value.failedTurns),
    failedReports: count(value.failedReports),
    turnQueuedAt: nullableString(value.turnQueuedAt),
    withdrawnDeliveryId: nullableString(value.withdrawnDeliveryId),
    stoppedDeliveryId: nullableString(value.stoppedDeliveryId),
    messages: Array.isArray(value.messages) ? value.messages.filter(isMissionMessageRecord).slice(-TURN_ID_LIMIT) : [],
  };
}

function decodeStoredJson<T>(text: string, decode: (value: unknown) => T, fallback: T): T {
  try {
    return decode(JSON.parse(text));
  } catch (error) {
    logger.warn("A stored mission field is not valid JSON.", { error });
    return fallback;
  }
}

function storedMission(value: unknown): Mission | null {
  const mission =
    isDynamicRecord(value) && isString(value.blockedReason)
      ? { ...value, blockedReason: value.blockedReason.slice(0, MISSION_LIMITS.reason) }
      : value;
  return isMission(mission) ? mission : null;
}

function missionOf(text: string): Mission | null {
  return decodeStoredJson(text, storedMission, null);
}

function runtimeOf(text: string): MissionRuntime {
  return decodeStoredJson(text, decodeRuntime, emptyMissionRuntime());
}

export interface MissionStoreOptions {
  database: { readonly connection: DatabaseSync };
}

export class MissionStore {
  readonly #options: MissionStoreOptions;

  constructor(options: MissionStoreOptions) {
    this.#options = options;
  }

  list(agentId?: string): StoredMission[] {
    const db = this.#options.database.connection;
    const rows =
      agentId === undefined
        ? db.prepare("SELECT * FROM agent_missions ORDER BY created_at, mission_id").all()
        : db.prepare("SELECT * FROM agent_missions WHERE agent_id = ? ORDER BY created_at, mission_id").all(agentId);
    return databaseRows(rows).flatMap((row) => {
      const missionId = requiredStringColumn(row, "mission_id");
      const mission = missionOf(requiredStringColumn(row, "mission_json"));
      if (mission?.id !== missionId) {
        logger.warn("A stored mission has an unknown shape. It stays unchanged and is not shown.", { missionId });
        return [];
      }
      return [{ mission, runtime: runtimeOf(requiredStringColumn(row, "runtime_json")) }];
    });
  }

  get(missionId: string): StoredMission | null {
    const rows = databaseRows(
      this.#options.database.connection.prepare("SELECT * FROM agent_missions WHERE mission_id = ?").all(missionId),
    );
    const row = rows[0];
    if (!row) return null;
    const mission = missionOf(requiredStringColumn(row, "mission_json"));
    if (mission?.id !== missionId) {
      logger.warn("A stored mission has an unknown shape.", { missionId });
      return null;
    }
    return { mission, runtime: runtimeOf(requiredStringColumn(row, "runtime_json")) };
  }

  save(stored: StoredMission): void {
    const { mission, runtime } = stored;
    const trimmed = {
      ...runtime,
      turnIds: runtime.turnIds.slice(-TURN_ID_LIMIT),
      messages: runtime.messages.slice(-TURN_ID_LIMIT),
    };
    this.#options.database.connection
      .prepare(
        `INSERT INTO agent_missions (mission_id, agent_id, state, mission_json, runtime_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(mission_id) DO UPDATE SET agent_id = excluded.agent_id, state = excluded.state,
           mission_json = excluded.mission_json, runtime_json = excluded.runtime_json, updated_at = excluded.updated_at`,
      )
      .run(
        mission.id,
        mission.agentId,
        mission.state,
        JSON.stringify(mission),
        JSON.stringify(trimmed),
        mission.createdAt,
        mission.updatedAt,
      );
  }

  remove(missionId: string): void {
    this.#options.database.connection.prepare("DELETE FROM agent_missions WHERE mission_id = ?").run(missionId);
  }
}
