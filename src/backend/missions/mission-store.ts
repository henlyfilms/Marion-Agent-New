import type { DatabaseSync } from "node:sqlite";
import { isMission, type Mission } from "@marion/contracts/ipc";
import { isDynamicRecord, isNumber, isString } from "@marion/contracts/runtime-values";
import { createMarionLogger } from "@marion/logging";
import { databaseRows, requiredStringColumn } from "../database/database-rows";

const logger = createMarionLogger("missions");

const MISSION_TURN_KINDS = ["start", "continue", "reason", "report", "answer"] as const;

export type MissionTurnKind = (typeof MISSION_TURN_KINDS)[number];

const TURN_ID_LIMIT = 5_000;

export interface MissionRuntime {
  deliveryId: string | null;
  turnKind: MissionTurnKind | null;
  turnIds: string[];
  evaluatedDeliveryId: string | null;
  progressMarks: number;
  progressAtTurnStart: number;
  planBaseline: number | null;
  usageSince: string | null;
  sequence: number;
  answer: string | null;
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
    usageSince: null,
    sequence: 0,
    answer: null,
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
    turnKind: MISSION_TURN_KINDS.find((kind) => kind === value.turnKind) ?? null,
    turnIds: Array.isArray(value.turnIds) ? value.turnIds.filter(isString).slice(-TURN_ID_LIMIT) : [],
    evaluatedDeliveryId: nullableString(value.evaluatedDeliveryId),
    progressMarks: count(value.progressMarks),
    progressAtTurnStart: count(value.progressAtTurnStart),
    planBaseline: isNumber(value.planBaseline) && Number.isFinite(value.planBaseline) ? value.planBaseline : null,
    usageSince: nullableString(value.usageSince),
    sequence: count(value.sequence),
    answer: nullableString(value.answer),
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

function missionOf(text: string): Mission | null {
  return decodeStoredJson(text, (value) => (isMission(value) ? value : null), null);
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
    const trimmed = { ...runtime, turnIds: runtime.turnIds.slice(-TURN_ID_LIMIT) };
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
