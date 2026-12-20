import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { resolve } from "node:path";
import type { SqlDatabase, SqlStatement } from "../../src/db/sql-database";

const MIGRATION = readFileSync(
  resolve(__dirname, "../../../../terraform/d1/migrations/0116_sandbox_ledger.sql"),
  "utf8"
);

export function sqliteSandboxLedgerDb(): { db: SqlDatabase; sql: DatabaseSync } {
  const sql = new DatabaseSync(":memory:");
  sql.exec(MIGRATION);
  const db: SqlDatabase = {
    prepare(query: string): SqlStatement {
      let params: unknown[] = [];
      const statement: SqlStatement = {
        bind(...values: unknown[]) {
          params = values;
          return statement;
        },
        async first<T>() {
          return (sql.prepare(query).get(...(params as never[])) as T | undefined) ?? null;
        },
        async run<T>() {
          const info = sql.prepare(query).run(...(params as never[]));
          return { results: [] as T[], meta: { changes: Number(info.changes) } };
        },
        async all<T>() {
          return {
            results: sql.prepare(query).all(...(params as never[])) as T[],
            meta: { changes: 0 },
          };
        },
      };
      return statement;
    },
    async batch() {
      throw new Error("batch is not used by the sandbox ledger");
    },
  };
  return { db, sql };
}
