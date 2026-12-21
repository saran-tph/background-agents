import type { SqlStorage } from "../session/sql-storage.js";
import {
  JUDGE_SESSION_DAY_LIMIT,
  JUDGE_SESSION_HOUR_LIMIT,
  type JudgeBudget,
  type JudgeBudgetDecision,
} from "./intent-judge.js";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

export class SqlJudgeBudget implements JudgeBudget {
  constructor(private readonly sql: SqlStorage) {
    sql.exec("CREATE TABLE IF NOT EXISTS pit_judge_calls (called_at INTEGER NOT NULL)");
  }

  admit(nowMs: number): JudgeBudgetDecision {
    this.sql.exec("DELETE FROM pit_judge_calls WHERE called_at <= ?", nowMs - 2 * DAY_MS);
    const counts = this.sql
      .exec(
        "SELECT COALESCE(SUM(called_at > ?), 0) AS hour, COUNT(*) AS day FROM pit_judge_calls WHERE called_at > ?",
        nowMs - HOUR_MS,
        nowMs - DAY_MS
      )
      .one() as { hour: number; day: number };
    if (counts.hour >= JUDGE_SESSION_HOUR_LIMIT) return "session_hour_limit";
    if (counts.day >= JUDGE_SESSION_DAY_LIMIT) return "session_day_limit";
    this.sql.exec("INSERT INTO pit_judge_calls (called_at) VALUES (?)", nowMs);
    return "ok";
  }
}
