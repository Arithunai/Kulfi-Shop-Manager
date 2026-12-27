// Operator-only helpers. Never import into the Worker or expose as an API.
import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  scryptSync,
  createHash,
} from "node:crypto";
import { model } from "../packages/database/d1/model.mjs";
import { suppliersFromPurchases, unpack } from "../packages/shared/archive.ts";
// The model describes the original tables; later migrations added these.
const later = [
  "sales_bills",
  "sales_bill_lines",
  "staff_incentives",
  "incentive_awards",
  "suppliers",
  "developers",
  "developer_invites",
  "user_prefs",
];
const tables = [...Object.keys(model), ...later, "auth_installation"];
const ident = (s) => {
  if (!/^[a-z_][a-z_0-9]*$/i.test(s)) throw Error("identifier");
  return '"' + s + '"';
};
const schemaSql =
  "SELECT type,name,tbl_name,sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY type,name";
const query = (db, sql) => db.prepare(sql);
const rows = async (stmt) => (await stmt.all()).results;
const digest = (v) =>
  createHash("sha256").update(JSON.stringify(v)).digest("hex");
function key(pass, salt) {
  if (typeof pass !== "string" || pass.length < 16)
    throw Error("Use a recovery passphrase of at least 16 characters");
  return scryptSync(pass, salt, 32);
}
export async function exportBackup(db, pass) {
  // A single D1 batch reads a consistent snapshot.
  const result = await db.batch([
    query(db, schemaSql),
    ...tables.map((t) => query(db, "SELECT * FROM " + ident(t))),
  ]);
  const snapshot = {
    format: 1,
    schema: digest(result[0].results),
    tables: Object.fromEntries(
      tables.map((t, i) => [t, result[i + 1].results]),
    ),
  };
  const salt = randomBytes(16),
    iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(pass, salt), iv);
  const ciphertext = Buffer.concat([
    cipher.update(JSON.stringify(snapshot), "utf8"),
    cipher.final(),
  ]);
  return Buffer.concat([
    Buffer.from("KULFI1"),
    salt,
    iv,
    cipher.getAuthTag(),
    ciphertext,
  ]);
}
export function openBackup(blob, pass) {
  if (blob.length < 51 || blob.subarray(0, 6).toString() !== "KULFI1")
    throw Error("Invalid backup");
  const salt = blob.subarray(6, 22),
    iv = blob.subarray(22, 34),
    tag = blob.subarray(34, 50);
  const cipher = createDecipheriv("aes-256-gcm", key(pass, salt), iv);
  cipher.setAuthTag(tag);
  const snap = JSON.parse(
    Buffer.concat([
      cipher.update(blob.subarray(50)),
      cipher.final(),
    ]).toString(),
  );
  // Files made before suppliers were included.
  if (snap.tables?.purchases)
    snap.tables.suppliers ??= suppliersFromPurchases(snap.tables.purchases);
  if (
    snap.format !== 1 ||
    !snap.tables ||
    Object.keys(snap.tables).sort().join() !== [...tables].sort().join()
  )
    throw Error("Invalid snapshot");
  return snap;
}
export async function restoreToEmptyDatabase(db, blob, pass) {
  const snap = openBackup(blob, pass);
  const schema = await rows(query(db, schemaSql));
  if (digest(schema) !== snap.schema) throw Error("Schema mismatch");
  return restoreRows(db, schema, snap);
}
// Business exports intentionally exclude login credentials and installation secrets.
export async function restoreBusinessCopy(db, file, pass, franchise) {
  const snapshot = await unpack(file, pass, franchise);
  const schema = await rows(query(db, schemaSql));
  return restoreRows(db, schema, {
    tables: {
      ...snapshot.tables,
      developers: [],
      developer_invites: [],
      user_prefs: [],
      auth_installation: [],
    },
  });
}
// Many rows go in one statement, so a shop of any size is restored in a single
// batch: all of it or nothing. D1 takes values of up to 2 MB.
function* parts(rows, limit = 500_000) {
  let part = [],
    size = 0;
  for (const row of rows) {
    const bytes = Buffer.byteLength(row) + 1;
    if (part.length && size + bytes > limit) {
      yield "[" + part.join() + "]";
      part = [];
      size = 0;
    }
    part.push(row);
    size += bytes;
  }
  if (part.length) yield "[" + part.join() + "]";
}
async function restoreRows(db, schema, snap) {
  const existing = await db.batch(
    [...tables, "auth_sessions", "auth_limits"].map((t) =>
      query(db, "SELECT count(*) n FROM " + ident(t)),
    ),
  );
  if (existing.some((r) => r.results[0].n !== 0))
    throw Error("Restore requires an empty migrated database");
  const columns = {},
    allColumns = {};
  for (const t of tables) {
    const info = await rows(query(db, "PRAGMA table_info(" + ident(t) + ")"));
    columns[t] = info.map((c) => c.name);
    allColumns[t] = (
      await rows(query(db, "PRAGMA table_xinfo(" + ident(t) + ")"))
    ).map((c) => c.name);
  }
  const triggers = schema.filter((s) => s.type === "trigger");
  const statements = [
    query(db, "PRAGMA defer_foreign_keys=ON"),
    ...triggers.map((t) => query(db, "DROP TRIGGER " + ident(t.name))),
  ];
  let count = 0;
  for (const t of tables) {
    if (!Array.isArray(snap.tables[t])) throw Error("Invalid rows");
    const cols = columns[t],
      expected = [...allColumns[t]].sort().join();
    for (const row of snap.tables[t])
      if (!row || Object.keys(row).sort().join() !== expected)
        throw Error("Invalid columns");
    count += snap.tables[t].length;
    for (const part of parts(
      snap.tables[t].map((row) => JSON.stringify(cols.map((c) => row[c]))),
    ))
      statements.push(
        db
          .prepare(
            "INSERT INTO " +
              ident(t) +
              " (" +
              cols.map(ident).join(",") +
              ") SELECT " +
              cols.map((_, i) => `value->>'$[${i}]'`).join(",") +
              " FROM json_each(?) ORDER BY key",
          )
          .bind(part),
      );
  }
  statements.push(
    ...triggers.map((t) => query(db, t.sql)),
    query(db, "PRAGMA foreign_key_check"),
  );
  const result = await db.batch(statements);
  if (result.at(-1).results.length) throw Error("Foreign key check failed");
  return count;
}
