import type { Database } from "bun:sqlite";
import type { DatabaseAdapter } from "./types";

/** The enterprise build replaces this file. Runs on each open and reopen. */
export function extendAdapter(
  _db: Database,
  adapter: DatabaseAdapter
): DatabaseAdapter {
  return adapter;
}
