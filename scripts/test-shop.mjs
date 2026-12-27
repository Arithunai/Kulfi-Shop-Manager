// A disposable shop at https://kulfi.test for the Android test build
// (npm run android -- --test). The phone reaches it through the proxy on
// port 4180: adb reverse tcp:4180 tcp:4180, then
// adb shell settings put global http_proxy localhost:4180
import { createServer as http } from "node:http";
import { createServer as https } from "node:https";
import { readFileSync } from "node:fs";
import net from "node:net";
import { sandbox } from "./sandbox.mjs";
export async function testShop({ port = 4180 } = {}) {
  const token = crypto.randomUUID().replaceAll("-", "").repeat(2),
    base = "https://kulfi.test",
    id = () => crypto.randomUUID();
  const { mf, db } = await sandbox({
    KULFI_AUTH_MODE: "standalone",
    KULFI_SETUP_TOKEN: token,
  });
  // up: normal · down: no connection · fault: the site answers with an error
  // page · lost: entries are saved but the reply never arrives
  const shop = { mode: "up", hits: [], pages: 0, mf, db };
  const web = https(
    {
      key: readFileSync("apps/mobile/test-shop.key"),
      cert: readFileSync(
        "apps/mobile/android/app/src/debug/res/raw/test_ca.pem",
      ),
    },
    async (req, res) => {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      if (shop.mode === "down") return req.socket.destroy();
      if (shop.mode === "fault") {
        res.writeHead(502, { "Content-Type": "text/html" });
        return res.end("<h1>Bad gateway</h1>");
      }
      const route = req.url.replace("/api/", "");
      if (!/^\/(api\/|health)/.test(req.url)) shop.pages++;
      else shop.hits.push(route);
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers))
        if (!["host", "connection", "content-length"].includes(k))
          headers.set(k, String(v));
      const r = await mf.dispatchFetch(base + req.url, {
        method: req.method,
        headers,
        body: req.method === "POST" ? Buffer.concat(chunks) : undefined,
      });
      if (shop.mode === "lost" && !/replica|session|health/.test(req.url))
        return req.socket.destroy();
      const out = Object.fromEntries(r.headers);
      delete out["content-encoding"];
      const cookies = r.headers.getSetCookie();
      if (cookies.length) out["set-cookie"] = cookies;
      res.writeHead(r.status, out);
      res.end(Buffer.from(await r.arrayBuffer()));
    },
  );
  await new Promise((r) => web.listen(0, "127.0.0.1", r));
  const sockets = new Set();
  const proxy = http((_, res) => res.writeHead(404).end());
  proxy.on("connect", (req, socket, head) => {
    if (shop.mode === "down" || !req.url.startsWith("kulfi.test:"))
      return socket.destroy();
    const up = net.connect(web.address().port, "127.0.0.1", () => {
      socket.write("HTTP/1.1 200 OK\r\n\r\n");
      up.write(head);
      up.pipe(socket).pipe(up);
    });
    for (const s of [up, socket]) {
      sockets.add(s);
      s.on("error", () => {});
      s.on("close", () => {
        sockets.delete(s);
        up.destroy();
        socket.destroy();
      });
    }
  });
  await new Promise((r) => proxy.listen(port, "127.0.0.1", r));
  shop.set = (mode) => {
    shop.mode = mode;
    if (mode === "down") for (const s of sockets) s.destroy();
  };
  const me = { device: id(), cookie: "" };
  shop.call = async (route, body = {}, extra = {}, who = me) => {
    const r = await mf.dispatchFetch(base + "/api/" + route, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        origin: base,
        "x-kulfi": "1",
        "x-device": who.device,
        cookie: who.cookie,
        ...extra,
      },
      body: JSON.stringify(body),
    });
    const c = r.headers.get("set-cookie");
    if (c) who.cookie = c.split(";")[0];
    const j = await r.json();
    if (!r.ok) throw Error(route + " " + r.status + " " + JSON.stringify(j));
    return j;
  };
  const { call } = shop;
  shop.day = (n) =>
    new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(
      new Date(Date.now() - n * 864e5),
    );
  shop.owner = { login: "9876543210", secret: id() };
  shop.staff = { login: "9876500002", secret: "246810" };
  await call(
    "setup",
    {
      business: "Test Kulfi",
      name: "Owner",
      mobile: shop.owner.login,
      email: "t@example.invalid",
      password: shop.owner.secret,
      locale: "en-IN",
    },
    { "x-setup-token": token },
  );
  await call("login", { role: "owner", ...shop.owner });
  // This script's own sign-in, to tell it from the phone's.
  shop.device = (
    await db.prepare("SELECT device_id FROM auth_sessions").first()
  ).device_id;
  await call("create", {
    mobile: shop.staff.login,
    name: "Kavin",
    pin: shop.staff.secret,
    basis: "daily",
    paise: 45000,
    joined: shop.day(60),
    hours: 24,
  });
  await call("expenseCategory", {
    operation_id: id(),
    category: "Ice",
    version: (await call("financeOptions")).version,
  });
  await call("supplier", { name: "Dairy", is_default: true });
  shop.products = [];
  for (const [name, shape, price] of [
    ["Malai", "stick", 2000],
    ["Mango", "stick", 2500],
    ["Pista", "pot", 6000],
  ]) {
    const { id: category_id } = await call("category", { name: "C " + name });
    const p = await call("product", {
      name,
      sku: name,
      category_id,
      reference_paise: price / 2,
      selling_paise: price,
      min_stock: 5,
      target_stock: 60,
      photo_ref: null,
      track_batch: false,
      track_expiry: false,
      regional_names: {},
      status: "active",
      shape,
    });
    shop.products.push({ id: p.id, name, price });
  }
  await call("purchase", {
    operation_id: id(),
    supplier: "Dairy",
    invoice: "1",
    purchase_date: shop.day(3),
    items: shop.products.map((p) => ({
      product_id: p.id,
      version: 1,
      qty: 90,
      unit_paise: p.price / 2,
      batch_no: null,
      expiry_date: null,
    })),
  });
  shop.issue = async (role, qty = 9, date = shop.day(0)) => {
    const o = await call("issueOptions", { date });
    return call("allocate", {
      date,
      operation_id: id(),
      staff_id: o.staff.find((s) => s.role === role).id,
      items: shop.products.map((p) => {
        const v = o.products.find((y) => y.id === p.id);
        return {
          product_id: p.id,
          version: v.version,
          ledger_version: v.ledger_version,
          qty,
        };
      }),
    });
  };
  shop.close = async () => {
    proxy.close();
    web.close();
    for (const s of sockets) s.destroy();
    await mf.dispose();
  };
  return shop;
}
if (process.argv[1]?.endsWith("test-shop.mjs")) {
  const shop = await testShop();
  console.log("Shop running. Owner:", shop.owner, "Staff:", shop.staff);
}
