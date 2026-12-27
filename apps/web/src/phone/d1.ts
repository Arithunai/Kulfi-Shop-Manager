// Cloudflare D1's interface on top of SQLite running inside the app, so the
// server's own code can run on the phone unchanged.
import type { Database, SqlValue } from "sql.js";
type Row = Record<string, SqlValue>;
type Result = { results: Row[]; success: true; meta: { changes: number } };
class Statement {
  constructor(
    readonly db: Database,
    readonly sql: string,
    readonly args: unknown[] = [],
  ) {}
  bind(...args: unknown[]) {
    if (args.includes(undefined)) throw Error("D1_TYPE_ERROR: undefined");
    return new Statement(this.db, this.sql, args);
  }
  execute(): Result {
    const statement = this.db.prepare(this.sql);
    try {
      statement.bind(
        this.args.map((a) =>
          typeof a === "boolean" ? Number(a) : (a as SqlValue),
        ),
      );
      const results: Row[] = [];
      while (statement.step()) results.push(statement.getAsObject() as Row);
      return {
        results,
        success: true,
        meta: { changes: this.db.getRowsModified() },
      };
    } catch (e) {
      throw Error("D1_ERROR: " + (e instanceof Error ? e.message : String(e)));
    } finally {
      statement.free();
    }
  }
  async all() {
    return this.execute();
  }
  async run() {
    return this.execute();
  }
  async first(column?: string) {
    const row = this.execute().results[0];
    return row === undefined ? null : column ? row[column] : row;
  }
}
export const d1 = (db: Database) => ({
  prepare: (sql: string) => new Statement(db, sql),
  // One step from start to finish: nothing else can run in between.
  async batch(statements: Statement[]) {
    db.run("BEGIN");
    try {
      const results = statements.map((s) => s.execute());
      db.run("COMMIT");
      return results;
    } catch (e) {
      try {
        db.run("ROLLBACK");
      } catch {
        /* SQLite already rolled back. */
      }
      throw e;
    }
  },
});
