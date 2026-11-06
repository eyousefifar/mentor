import { config } from "../config";
import { openDb } from "./client";
import { rebuildProjections } from "./projections";

if (import.meta.main) {
  const { sqlite } = openDb(config.dbPath);
  try {
    const { vecLoaded } = rebuildProjections(sqlite);
    console.log(
      `[db] projections rebuilt (${config.dbPath}) vec=${vecLoaded ? "loaded" : "unavailable"}`,
    );
  } finally {
    sqlite.close();
  }
}
