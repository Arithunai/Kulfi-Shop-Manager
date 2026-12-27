// The Android app keeps a copy of the shop's data so the owner can work
// without the internet. Owner only; password and sign-in secrets never leave.
import { z } from "zod";
import { tables } from "../../packages/shared/archive.ts";
import { appVersion } from "../../packages/shared/phone.ts";
export const replicaTables = [...tables, "developers", "user_prefs"];
export const replicaSchemas = {
  replicaStamp: z.object({}),
  replicaRows: z.object({
    table: z.enum(replicaTables),
    after: z.int().min(0).default(0),
  }),
};
const columns = {
  users:
    "id,franchise_id,created_by,created_at,updated_at,version,role,name,mobile,email,NULL auth_ref,preferred_locale,status",
  devices:
    "id,franchise_id,created_by,created_at,updated_at,version,user_id,id device_key,NULL offline_until,last_seen,revoked_at",
};
// Rows holding pictures are large, so fewer go in one answer.
const size = (table) =>
  ["products", "franchises"].includes(table) ? 40 : 1000;
export async function replicaRequest({ path, b, f, u, q, db, answer }) {
  if (path === "replicaStamp") {
    // Every business change adds an audit, sync or business row, so the newest
    // row numbers show whether anything changed without reading the data.
    const results = await db.batch([
      q(
        "SELECT owner_id,(SELECT version FROM franchises WHERE id=franchise_id) version FROM auth_installation WHERE franchise_id=?",
        f,
      ),
      ...replicaTables.map((t) => q("SELECT max(rowid) n FROM " + t)),
    ]);
    const [head, ...rest] = results.map((r) => r.results[0]);
    return answer({
      stamp: [head.version, ...rest.map((r) => r.n ?? 0)].join("."),
      owner: head.owner_id,
      app: appVersion,
    });
  }
  const own = b.table === "user_prefs";
  const { results } = await q(
    `SELECT rowid _row,${columns[b.table] || "*"} FROM ${b.table} WHERE ${b.table === "franchises" ? "id" : "franchise_id"}=? AND rowid>?${own ? " AND user_id=?" : ""} ORDER BY rowid LIMIT ?`,
    ...[f, b.after, ...(own ? [u.id] : []), size(b.table) + 1],
  ).all();
  const rows = results.slice(0, size(b.table));
  return answer({
    rows,
    next: results.length > rows.length ? rows.at(-1)._row : null,
  });
}
