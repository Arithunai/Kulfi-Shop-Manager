import { sandbox } from "../scripts/sandbox.mjs";
import {
  exportBackup,
  openBackup,
  restoreBusinessCopy,
  restoreToEmptyDatabase,
} from "../scripts/recovery.mjs";
import assert from "node:assert/strict";
import { backupFormat, pack, tables } from "../packages/shared/archive.ts";
const source = await sandbox(),
  target = await sandbox(),
  yearly = await sandbox();
try {
  const f = crypto.randomUUID(),
    u = crypto.randomUUID(),
    pass = "local rehearsal only passphrase";
  await source.db.batch([
    source.db
      .prepare(
        "INSERT INTO franchises(id,name,default_locale,timezone,status) VALUES(?,?,'en-IN','Asia/Kolkata','active')",
      )
      .bind(f, "Recovery fixture"),
    source.db
      .prepare(
        "INSERT INTO users(id,franchise_id,role,name,email,status) VALUES(?,?,'owner',?,?,'active')",
      )
      .bind(u, f, "Test owner", "recovery@example.invalid"),
    source.db
      .prepare(
        "INSERT INTO auth_installation(id,franchise_id,owner_id,principal_hash) VALUES(1,?,?,?)",
      )
      .bind(f, u, "test-only"),
  ]);
  const blob = await exportBackup(source.db, pass);
  assert(!blob.includes(Buffer.from("Recovery fixture")));
  assert.throws(() => openBackup(blob, "incorrect passphrase"));
  assert.equal(await restoreToEmptyDatabase(target.db, blob, pass), 3);
  assert.equal(
    (
      await target.db
        .prepare("SELECT name FROM franchises WHERE id=?")
        .bind(f)
        .first()
    ).name,
    "Recovery fixture",
  );
  assert.equal(
    (await target.db.prepare("SELECT count(*) n FROM auth_sessions").first()).n,
    0,
  );
  assert.equal(
    (await target.db.prepare("PRAGMA foreign_key_check").all()).results.length,
    0,
  );
  await assert.rejects(
    () => restoreToEmptyDatabase(target.db, blob, pass),
    /empty/,
  );
  console.log(
    "PASS encrypted backup, wrong key, isolated restore, integrity and nonempty guard",
  );

  // A shop's full year: far more records than one statement can take.
  const id = () => crypto.randomUUID(),
    base = { franchise_id: f, created_by: u },
    year = Object.fromEntries(tables.map((t) => [t, []]));
  const staff = [1, 2].map((n) => {
    const user = id(),
      profile = id();
    year.users.push({
      ...base,
      id: user,
      role: "staff",
      name: "Seller " + n,
      mobile: "987650000" + n,
      status: "active",
    });
    year.staff_profiles.push({
      ...base,
      id: profile,
      user_id: user,
      salary_type: "daily",
      salary_paise: 45000,
      joining_date: "2026-01-01",
    });
    return profile;
  });
  const category = id();
  year.categories.push({
    ...base,
    id: category,
    name: "Stick",
    status: "active",
  });
  const products = Array.from({ length: 8 }, (_, n) => {
    year.products.push({
      ...base,
      id: id(),
      category_id: category,
      name: "Flavour " + n,
      regional_names: JSON.stringify({ "ta-IN": "குல்ஃபி " + n }),
      reference_paise: 1000,
      selling_paise: 2000,
      min_stock: 5,
      target_stock: 60,
      safety_stock: 0,
      photo_ref: "data:image/jpeg;base64," + "A".repeat(180000),
      track_batch: 0,
      track_expiry: 0,
      status: "active",
    });
    return year.products.at(-1).id;
  });
  for (let day = 0; day < 365; day++) {
    const date = new Date(Date.UTC(2026, 0, 1 + day))
        .toISOString()
        .slice(0, 10),
      at = date + "T12:00:00.000Z";
    for (const staff_id of staff) {
      const session = id();
      year.daily_sessions.push({
        ...base,
        id: session,
        staff_id,
        business_date: date,
        status: "closed",
        closed_by: u,
        closed_at: at,
      });
      year.audit_logs.push({
        ...base,
        id: id(),
        entity: "daily_sessions",
        entity_id: session,
        action: "close",
        after_json: JSON.stringify({ note: 'He said "5 % off"\n' + date }),
        reason: "It's closed, நாள்",
      });
      for (const product_id of products)
        for (const kind of ["issue", "sale", "return"])
          year.stock_ledger.push({
            ...base,
            id: id(),
            product_id,
            session_id: session,
            business_date: date,
            kind,
            qty: kind === "issue" ? 20 : 10,
            unit_micro: 9007199254740991,
            source_id: session,
            operation_id: id(),
          });
      for (let n = 0; n < 15; n++) {
        const bill = id();
        year.sales_bills.push({
          ...base,
          id: bill,
          session_id: session,
          method: n % 2 ? "cash" : "upi",
          total_paise: 4000,
          billed_at: at,
        });
        for (const k of [n % 8, (n + 3) % 8])
          year.sales_bill_lines.push({
            franchise_id: f,
            bill_id: bill,
            product_id: products[k],
            qty: 1,
            unit_paise: 2000,
          });
      }
    }
  }
  // Written straight into the tables; the app's own rules are not under test.
  const triggers = (
    await source.db
      .prepare("SELECT name,sql FROM sqlite_master WHERE type='trigger'")
      .all()
  ).results;
  const fill = [source.db.prepare("PRAGMA defer_foreign_keys=ON")];
  for (const t of triggers)
    fill.push(source.db.prepare(`DROP TRIGGER "${t.name}"`));
  for (const [table, rows] of Object.entries(year))
    for (let i = 0; i < rows.length; i += table === "products" ? 4 : 1000) {
      const cols = Object.keys(rows[0]);
      fill.push(
        source.db
          .prepare(
            `INSERT INTO ${table}(${cols}) SELECT ${cols.map((c) => `value->>'${c}'`)} FROM json_each(?)`,
          )
          .bind(
            JSON.stringify(
              rows.slice(i, i + (table === "products" ? 4 : 1000)),
            ),
          ),
      );
    }
  for (const t of triggers) fill.push(source.db.prepare(t.sql));
  await source.db.batch(fill);
  const read = async (db) =>
    Object.fromEntries(
      (
        await db.batch(
          tables.map((t) => db.prepare(`SELECT * FROM ${t} ORDER BY rowid`)),
        )
      ).map((r, i) => [tables[i], r.results]),
    );
  const all = await read(source.db),
    total = Object.values(all).reduce((n, rows) => n + rows.length, 0);
  assert.ok(total > 50000, String(total));
  const copy = (data) =>
    pack(
      {
        format: backupFormat,
        at: new Date().toISOString(),
        franchise: f,
        tables: data,
      },
      pass,
    );
  // One damaged record near the end: nothing at all is restored.
  const damaged = {
    ...all,
    sales_bill_lines: all.sales_bill_lines.with(-1, {
      ...all.sales_bill_lines.at(-1),
      bill_id: id(),
    }),
  };
  await assert.rejects(
    async () => restoreBusinessCopy(yearly.db, await copy(damaged), pass, f),
    /FOREIGN KEY/i,
  );
  assert.equal(
    (await yearly.db.prepare("SELECT count(*) n FROM franchises").first()).n,
    0,
  );
  const started = Date.now();
  assert.equal(
    await restoreBusinessCopy(yearly.db, await copy(all), pass, f),
    total,
  );
  const seconds = (Date.now() - started) / 1000;
  const back = await read(yearly.db);
  for (const t of tables) assert.deepEqual(back[t], all[t], t);
  assert.equal(
    (
      await yearly.db
        .prepare("SELECT count(*) n FROM sqlite_master WHERE type='trigger'")
        .first()
    ).n,
    triggers.length,
  );
  console.log(
    `PASS a full year: ${total} records restored in ${seconds.toFixed(1)} s, every one the same; a damaged backup restores nothing`,
  );
} finally {
  await source.mf.dispose();
  await target.mf.dispose();
  await yearly.mf.dispose();
}
