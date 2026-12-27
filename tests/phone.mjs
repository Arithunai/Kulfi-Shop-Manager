// The Android app's offline engine beside the real server: same answers from
// the phone's copy, entries made offline arrive once and in order, and clashes
// are refused by the server without losing anything else.
import { build } from "esbuild";
import initSqlJs from "sql.js";
import { readFileSync, readdirSync, rmSync } from "node:fs";
import { pathToFileURL } from "node:url";
import path from "node:path";
import assert from "node:assert/strict";
import { reportTypes } from "../packages/shared/reports.ts";
import { sandbox } from "../scripts/sandbox.mjs";
const out = path.resolve("dist/test/phone-engine.mjs");
await build({
  entryPoints: ["apps/web/src/phone/engine.ts"],
  bundle: true,
  format: "esm",
  platform: "neutral",
  mainFields: ["module", "main"],
  outfile: out,
  logLevel: "error",
});
const { Engine, canRead, canWrite } = await import(pathToFileURL(out).href);
const sql = await initSqlJs();
const dir = "packages/database/d1/migrations/";
const schema = readdirSync(dir)
  .sort()
  .map((f) => readFileSync(dir + f, "utf8"));
const token = crypto.randomUUID().replaceAll("-", "").repeat(2);
const { db, mf } = await sandbox({
  KULFI_AUTH_MODE: "standalone",
  KULFI_SETUP_TOKEN: token,
});
const id = () => crypto.randomUUID();
const jar = {};
async function raw(route, body, device, extra = {}) {
  const res = await mf.dispatchFetch("https://kulfi.test/api/" + route, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      origin: "https://kulfi.test",
      "x-device": device,
      "x-kulfi": "1",
      cookie: jar[device] || "",
      ...extra,
    },
    body: JSON.stringify(body),
  });
  const set = res.headers.get("set-cookie");
  if (set) jar[device] = set.split(";")[0];
  return { status: res.status, body: await res.json() };
}
const phone = id(),
  computer = id();
async function call(route, body = {}, device = computer) {
  const r = await raw(route, body, device);
  assert.equal(r.status, 200, route + " " + r.status + " " + r.body.error);
  return r.body;
}
const today = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Kolkata",
}).format(new Date());
const refuses = (p, message) => assert.rejects(p, { message });
try {
  const secret = id();
  await raw(
    "setup",
    {
      business: "Test",
      name: "Owner",
      mobile: "9876543210",
      email: "test@example.invalid",
      password: secret,
      locale: "en-IN",
    },
    computer,
    { "x-setup-token": token },
  );
  const login = { role: "owner", login: "9876543210", secret };
  await call("login", login);
  const { user } = await call("login", login, phone);
  await call("create", {
    name: "Kavin",
    mobile: "9876500002",
    pin: "482913",
    basis: "monthly",
    paise: 900000,
    joined: "2026-01-01",
    hours: 12,
  });
  const { id: category_id } = await call("category", { name: "Kulfi" });
  await call("supplier", { name: "Dairy", is_default: true });
  await call("expenseCategory", {
    operation_id: id(),
    category: "Ice",
    version: (await call("financeOptions")).version,
  });
  const product = async (name, price) =>
    (
      await call("product", {
        name,
        sku: name,
        category_id,
        reference_paise: 1000,
        selling_paise: price,
        min_stock: 1,
        target_stock: 10,
        photo_ref: null,
        track_batch: false,
        track_expiry: false,
        regional_names: {},
        status: "active",
      })
    ).id;
  const malai = await product("Malai", 2000),
    mango = await product("Mango", 2500);
  const buy = (operation_id, qty, invoice, versions = [1, 1]) => ({
    operation_id,
    supplier: "QA",
    invoice,
    purchase_date: today,
    items: [malai, mango].map((product_id, i) => ({
      product_id,
      version: versions[i],
      qty,
      unit_paise: 1000,
      batch_no: null,
      expiry_date: null,
    })),
  });
  await call("purchase", buy(id(), 50, "1"));

  // ---- The phone ----
  const renamed = {};
  let network = "up",
    stored,
    sent = [];
  const deps = {
    sql,
    schema,
    account: { id: user.id, franchise: user.franchise, device: user.device },
    browser: phone,
    version: 1,
    changed() {},
    renamed: (ids) => Object.assign(renamed, ids),
    load: async () => structuredClone(stored),
    save: async (v) => {
      if (network === "full") throw Error("QuotaExceeded");
      stored = structuredClone(v);
    },
    async send(route, body) {
      if (network === "down") throw Error("offline");
      if (network === "fault")
        return { status: 503, body: { error: "service" } };
      if (!route.startsWith("replica")) sent.push(route);
      if (network === "entryFault" && !route.startsWith("replica"))
        return { status: 503, body: { error: "service" } };
      const r = await raw(route, body, phone);
      // The server saved it, but the answer never reached the phone.
      if (network === "lost" && !route.startsWith("replica"))
        throw Error("offline");
      return r;
    },
  };
  let app = new Engine(deps);
  await app.open();
  await refuses(app.local("inventory", {}), "needOnline");
  await app.sync();
  assert.equal(app.problem, "");
  assert.ok(app.ready && app.lastSync);
  assert.equal(app.updateReady, true, "an older app asks to be updated");
  assert.ok(!JSON.stringify(stored).includes("p2:"));
  const secrets = new sql.Database(Buffer.from(stored.data, "base64"));
  assert.deepEqual(
    secrets.exec("SELECT count(*) FROM users WHERE auth_ref IS NOT NULL")[0]
      .values,
    [[0]],
    "no password data on the phone",
  );
  secrets.close();

  const same = async (route, body = {}) =>
    assert.deepEqual(
      await app.local(route, body),
      await call(route, body, phone),
      route,
    );
  const compare = async () => {
    await same("inventory");
    await same("catalog");
    await same("prices", { id: malai });
    await same("suppliers");
    await same("team");
    await same("profile");
    await same("lossPresets");
    await same("financeOptions");
    await same("financeList", { type: "expenses" });
    await same("financeList", { type: "salary" });
    await same("purchases");
    await same("movements", { product_id: malai });
    await same("restock", { window: 7 });
    await same("shopLosses");
    await same("shopLossOptions");
    await same("issueOptions");
    await same("dashboardData");
    await same("dashboardAnalytics", { from: today, to: today });
    for (const type of reportTypes)
      await same("reportData", { type, from: today, to: today });
    await same("daily");
    for (const d of (await call("daily", {}, phone)).rows) {
      await same("daily", { id: d.id });
      await same("reviewDay", { id: d.id });
    }
  };
  await compare();

  // ---- A whole day without internet ----
  network = "down";
  const options = await app.local("issueOptions", {});
  const line = (p, qty) => {
    const o = options.products.find((x) => x.id === p);
    return {
      product_id: p,
      version: o.version,
      ledger_version: o.ledger_version,
      qty,
    };
  };
  const owner = options.staff.find((s) => s.role === "owner").id;
  const kavin = options.staff.find((s) => s.role !== "owner").id;
  const issue = {
    operation_id: id(),
    date: today,
    staff_id: owner,
    items: [line(malai, 10), line(mango, 5)],
  };
  const { id: day } = await app.local("allocate", issue);
  // The same tap twice is one entry.
  assert.equal((await app.local("allocate", issue)).id, day);
  assert.equal(app.waiting, 1);
  await refuses(
    app.local("allocate", { ...issue, operation_id: id() }),
    "changed",
  );
  const bill = {
    id: id(),
    session_id: day,
    method: "cash",
    billed_at: new Date().toISOString(),
    items: [{ product_id: malai, qty: 3 }],
  };
  await app.local("bill", bill);
  let mine = await app.local("daily", { id: day });
  await app.local("reportReturns", {
    id: day,
    version: mine.version,
    operation_id: id(),
    items: [
      { product_id: malai, reported_qty: 4 },
      { product_id: mango, reported_qty: 5 },
    ],
  });
  mine = await app.local("daily", { id: day });
  await app.local("closeDay", {
    id: day,
    version: mine.version,
    operation_id: id(),
    confirmed: true,
    review: {
      items: [
        { product_id: malai, usable: 4, losses: [] },
        { product_id: mango, usable: 5, losses: [] },
      ],
      cash: 12000,
      upi: 0,
      handover: 12000,
      verifiedUpi: 0,
      expense: 0,
    },
  });
  // Killed and opened again: nothing is forgotten.
  app.close();
  app = new Engine(deps);
  await app.open();
  assert.equal(app.waiting, 4);
  // A purchase, and wastage from exactly that purchase.
  await app.local("purchase", buy(id(), 20, "2"));
  const lots = await app.local("shopLossOptions", {});
  const fresh = lots.find(
    (l) => l.product_id === malai && l.lot_id && l.available === 20,
  );
  assert.ok(fresh, "lots are offered");
  await app.local("shopLoss", {
    operation_id: id(),
    product_id: malai,
    lot_id: fresh.lot_id,
    ledger_version: fresh.ledger_version,
    qty: 2,
    reason: "damaged",
  });
  await app.local("expensePost", {
    operation_id: id(),
    date: today,
    category: "Ice",
    amount: 5000,
    method: "cash",
  });
  // What needs the server is refused in words, and nothing is queued.
  await refuses(app.local("product", { name: "X" }), "needsNet");
  await refuses(app.local("create", {}), "needsNet");
  assert.equal(app.waiting, 7);
  const strip = (v) =>
    JSON.parse(
      JSON.stringify(v, (k, x) =>
        /(^|_)(id|at)$|staff_user|operation|returnEditor/.test(k)
          ? undefined
          : x,
      ),
    );
  const offline = {};
  for (const r of ["inventory", "daily", "dashboardData", "purchases"])
    offline[r] = strip(await app.local(r, {}));
  await app.sync();
  assert.equal(app.problem, "offline");
  assert.equal(app.waiting, 7);

  // ---- Server down: everything waits, nothing is refused ----
  network = "fault";
  for (let i = 0; i < 7; i++) await app.sync();
  assert.equal(app.waiting, 7);

  // ---- Answers lost on the way back: still saved only once ----
  network = "lost";
  await app.sync();
  assert.equal(app.waiting, 7);
  assert.equal((await call("daily")).rows.length, 1);
  network = "up";
  sent = [];
  await app.sync();
  assert.equal(app.problem, "");
  assert.equal(app.queue.length, 0, JSON.stringify(app.queue));
  // A page still open under the phone's number finds the same day.
  assert.notEqual(renamed[day], undefined);
  assert.equal((await app.local("daily", { id: day })).id, renamed[day]);
  assert.deepEqual(sent, [
    "allocate",
    "bill",
    "reportReturns",
    "closeDay",
    "purchase",
    "shopLoss",
    "expensePost",
  ]);
  const days = (await call("daily")).rows;
  assert.equal(days.length, 1);
  assert.equal(days[0].status, "closed");
  assert.equal(days[0].revenue, 12000);
  for (const r of Object.keys(offline))
    assert.deepEqual(offline[r], strip(await call(r)), r);
  // The wastage hit the lot from the offline purchase, not another one.
  const loss = await db
    .prepare(
      "SELECT p.invoice FROM wastage w JOIN inventory_lots l ON l.id=w.lot_id JOIN purchase_items i ON i.id=l.purchase_item_id JOIN purchases p ON p.id=i.purchase_id",
    )
    .all();
  assert.deepEqual(loss.results, [{ invoice: "2" }]);
  await compare();

  // ---- Two devices use the same stock ----
  const stock = async (device) => {
    const o = device
      ? await call("issueOptions", {}, device)
      : await app.local("issueOptions", {});
    return (p, qty) => {
      const x = o.products.find((y) => y.id === p);
      return {
        product_id: p,
        version: x.version,
        ledger_version: x.ledger_version,
        qty,
      };
    };
  };
  network = "down";
  await app.local("allocate", {
    operation_id: id(),
    date: today,
    staff_id: kavin,
    items: [(await stock())(mango, 60)],
  });
  await app.local("expensePost", {
    operation_id: id(),
    date: today,
    category: "Ice",
    amount: 700,
    method: "cash",
  });
  await call("allocate", {
    operation_id: id(),
    date: today,
    staff_id: kavin,
    items: [(await stock(computer))(mango, 65)],
  });
  network = "up";
  await app.sync();
  assert.equal(app.waiting, 0);
  assert.equal(app.queue.length, 1);
  assert.equal(app.queue[0].path, "allocate");
  assert.equal(app.queue[0].state, "rejected");
  assert.ok(app.queue[0].error);
  assert.equal(
    (await call("financeList", { type: "expenses" })).rows.filter(
      (r) => r.amount_paise === 700,
    ).length,
    1,
    "the entry after it still went through",
  );
  await compare();
  await app.retry(app.queue[0].id);
  await app.sync();
  assert.equal(app.queue[0].state, "rejected");
  await app.discard(app.queue[0].id);
  await app.sync();
  assert.equal(app.queue.length, 0);
  await compare();

  // ---- One entry the server cannot handle does not block forever ----
  network = "down";
  await app.local("expensePost", {
    operation_id: id(),
    date: today,
    category: "Ice",
    amount: 900,
    method: "cash",
  });
  network = "entryFault";
  for (let i = 0; i < 5; i++) await app.sync();
  assert.equal(app.queue[0].state, "rejected");
  network = "up";
  await app.retry(app.queue[0].id);
  await app.sync();
  assert.equal(app.queue.length, 0);

  // ---- Phone storage full: refused, and the figures stay as they were ----
  network = "full";
  const was = await app.local("financeList", { type: "expenses" });
  await refuses(
    app.local("expensePost", {
      operation_id: id(),
      date: today,
      category: "Ice",
      amount: 100,
      method: "cash",
    }),
    "failed",
  );
  assert.equal(app.waiting, 0);
  assert.deepEqual(await app.local("financeList", { type: "expenses" }), was);
  network = "up";

  // ---- Signed out by the server: entries wait for the next sign-in ----
  network = "down";
  await app.local("expensePost", {
    operation_id: id(),
    date: today,
    category: "Ice",
    amount: 1100,
    method: "cash",
  });
  network = "up";
  await call("logout", {}, phone);
  await app.sync();
  assert.equal(app.problem, "expired");
  assert.equal(app.waiting, 1);
  await call("login", login, phone);
  await app.sync();
  assert.equal(app.queue.length, 0);
  await compare();

  // ---- An unchanged shop is not downloaded again ----
  let asked = 0;
  const send = deps.send;
  deps.send = (r, b) => (asked++, send(r, b));
  await app.sync();
  assert.equal(asked, 1);
  // Every kind of change by someone else is noticed.
  const { version } = await call("lossPresets");
  await call("setTrackLosses", { on: true, version });
  await app.sync();
  await same("lossPresets");
  await same("catalog", { id: malai });

  // ---- Staff never receive the shop's copy ----
  const staffPhone = id();
  await call(
    "login",
    { role: "staff", login: "9876500002", secret: "482913" },
    staffPhone,
  );
  for (const r of ["replicaStamp", "replicaRows"])
    assert.equal(
      (await raw(r, r === "replicaRows" ? { table: "users" } : {}, staffPhone))
        .status,
      403,
    );
  assert.equal(
    (await raw("replicaRows", { table: "auth_sessions" }, phone)).status,
    400,
  );
  assert.ok(canRead("daily") && !canRead("businessBackup"));
  assert.ok(canWrite("closeDay") && !canWrite("changePass"));
  // A newer database than this app knows: the copy is kept, an update asked.
  await db.prepare("ALTER TABLE expenses ADD COLUMN later TEXT").run();
  await call("setTrackLosses", { on: false, version: version + 1 });
  await app.sync();
  assert.equal(app.problem, "appUpdate");
  assert.ok((await app.local("daily", {})).rows.length);
  app.close();
  console.log("Phone engine: all checks passed");
} finally {
  await mf.dispose();
  rmSync("dist/test", { recursive: true, force: true });
}
