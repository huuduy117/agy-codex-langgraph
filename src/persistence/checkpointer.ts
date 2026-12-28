import { MemorySaver } from "@langchain/langgraph";
import type { BaseCheckpointSaver } from "@langchain/langgraph-checkpoint";

export type CheckpointerConfig =
  | { provider: "memory" }
  | { provider: "sqlite"; connectionString: string }
  | { provider: "postgres"; connectionString: string };

export interface CustomCheckpointerDrivers {
  sqlite?: (connectionString: string) => BaseCheckpointSaver;
  postgres?: (connectionString: string) => BaseCheckpointSaver;
}

export function createCheckpointer(
  config: CheckpointerConfig,
  customDrivers: CustomCheckpointerDrivers = {}
): BaseCheckpointSaver {
  if (config.provider === "memory") {
    return new MemorySaver();
  }

  if (config.provider === "sqlite") {
    if (customDrivers.sqlite) {
      return customDrivers.sqlite(config.connectionString);
    }
    throw new Error(
      `SQLite checkpointer driver is not bundled in v1. Install "@langchain/langgraph-checkpoint-sqlite" and pass customDrivers.sqlite to createCheckpointer().`
    );
  }

  if (customDrivers.postgres) {
    return customDrivers.postgres(config.connectionString);
  }
  throw new Error(
    `PostgreSQL checkpointer driver is not bundled in v1. Install "@langchain/langgraph-checkpoint-postgres" and pass customDrivers.postgres to createCheckpointer().`
  );
}
