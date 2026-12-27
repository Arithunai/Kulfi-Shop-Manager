// The real Android app on an emulator, against a disposable shop that is
// switched off and on: npm run android -- --test && npm run test:android
import { _android } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import assert from "node:assert/strict";
import { testShop } from "../scripts/test-shop.mjs";
const serial = process.env.ANDROID_SERIAL || "emulator-5580",
  pkg = "com.rajesh.kulfi.test",
  sdk = process.env.ANDROID_HOME || homedir() + "/Library/Android/sdk";
const adb = (...a) =>
  execFileSync(sdk + "/platform-tools/adb", ["-s", serial, ...a], {
    maxBuffer: 3e7,
  });
mkdirSync("test-results", { recursive: true });
const shot = (name) =>
  writeFileSync(
    `test-results/android-${name}.png`,
    adb("exec-out", "screencap", "-p"),
  );
const shop = await testShop();
const problems = [];
const device = (await _android.devices()).find((d) => d.serial() === serial);
assert.ok(device, "start an emulator first (" + serial + ")");
let page;
setTimeout(() => {
  shot("stuck");
  console.log("Stopped: the test took longer than 4 minutes");
  process.exit(1);
}, 240000).unref();
const text = () => page.locator("main").innerText();
const until = async (what, test, ms = 25000) => {
  for (const end = Date.now() + ms; ;) {
    if (await test()) return;
    if (Date.now() > end) throw Error("Waited too long: " + what);
    await new Promise((r) => setTimeout(r, 250));
  }
};
async function open() {
  adb("shell", "input", "keyevent", "HOME");
  await new Promise((r) => setTimeout(r, 700));
  adb("shell", "am", "force-stop", pkg);
  // Playwright notices the closed app a moment later.
  await until(
    "the app closes",
    () => !device.webViews().some((v) => v.pkg() === pkg),
  );
  adb(
    "shell",
    "am",
    "start",
    "-W",
    "-n",
    pkg + "/com.rajesh.kulfi.MainActivity",
  );
  page = await (await device.webView({ pkg })).page();
  page.setDefaultTimeout(15000);
  page.on("pageerror", (e) => problems.push(e.message));
  await page.locator("form [name=secret], main h1").first().waitFor();
}
const go = async (path) => {
  await page.evaluate((p) => (location.hash = "#owner/" + p), path);
  await page.waitForTimeout(300);
};
const press = (name) =>
  page.locator("main").getByRole("button", { name, exact: true }).click();
const signIn = async (who, role) => {
  if (role === "staff")
    await page.getByRole("button", { name: "Staff", exact: true }).click();
  await page.locator("[name=login]").fill(who.login);
  await page.locator("[name=secret]").fill(who.secret);
  await page.locator("form button").last().click();
  await page.locator(".displayPrefs main h1").waitFor();
};
const unlock = async (pin) => {
  await page.locator("[name=secret]").fill(pin);
  await page.locator("form button").last().click();
};
async function allocate(staff, qty) {
  await go("daily/new");
  await page.locator("[name=staff]").selectOption({ label: staff });
  await page.locator("[name^=qty-]").first().fill(String(qty));
  await press("Review allocation");
  await press("Confirm allocation");
  await page.waitForFunction(() => !location.hash.endsWith("/new"));
}
async function expense(amount) {
  await go("expenses/new");
  await page.getByLabel("Category", { exact: true }).selectOption("Ice");
  await page.getByLabel("Amount", { exact: true }).fill(String(amount));
  await page.locator("main form button").last().click();
  const confirm = page.locator("[role=alertdialog] button, dialog button");
  if (await confirm.count()) await confirm.last().click();
  await page.waitForFunction(() => !location.hash.endsWith("/new"));
}
const expenses = async () =>
  (await shop.call("financeList", { type: "expenses" })).rows.map(
    (r) => r.amount_paise,
  );
const step = (s) => console.log("  ✓ " + s);
try {
  try {
    adb("uninstall", pkg);
  } catch {}
  adb("install", "-r", "dist/Kulfi-test.apk");
  adb("reverse", "tcp:4180", "tcp:4180");
  adb("shell", "settings", "put", "global", "http_proxy", "localhost:4180");

  // First start with no server at all: the pages are inside the app.
  shop.set("down");
  await open();
  await page.getByText("Connect to the internet").waitFor();
  shop.set("up");
  await open();
  await signIn(shop.owner, "owner");
  await go("sync");
  await page.getByText("The shop's data is on this phone").waitFor();
  assert.equal(shop.pages, 0, "no page came from the website");
  step("opens and signs in; every page comes from the phone");

  await page.locator("[name=pin]").fill("135790");
  await page.locator("[name=repeat]").fill("135791");
  await press("Set phone PIN");
  await page.getByText("not the same").waitFor();
  await page.locator("[name=repeat]").fill("135790");
  await press("Set phone PIN");
  await page.getByText("Phone PIN saved").waitFor();
  step("phone PIN is set");

  // No connection, app killed: opened by PIN, every page works.
  shop.set("down");
  await open();
  await unlock("000000");
  await page.locator("[role=alert]").waitFor();
  shot("unlock");
  await unlock("135790");
  await page.locator(".displayPrefs main h1").waitFor();
  for (const [path, words] of [
    ["dashboard", "Available shop stock"],
    ["inventory", "Malai"],
    ["products", "Mango"],
    ["purchases", "Invoice-001"],
    ["suppliers", "Dairy"],
    ["staff", "Kavin"],
    ["reports/inventory", "Pista"],
    ["settings/profile", "Business"],
    ["inventory/restock", "Malai"],
  ]) {
    await go(path);
    await page.locator("main").getByText(words).first().waitFor();
    assert.ok(!(await page.locator("main [role=alert]").count()), path);
  }
  step("without internet: opens by PIN, all pages show the shop's data");
  await allocate("Kavin", 12);
  await page.locator("main").getByText("Kavin").first().waitFor();
  const opened = await page.evaluate(() => location.hash);
  await expense(150);
  await go("inventory");
  await until("stock on the phone goes down", async () =>
    /With staff\s*12/i.test(await text()),
  );
  await open();
  await unlock("135790");
  await page.locator(".displayPrefs main h1").waitFor();
  await go("sync");
  await page.getByText("Stock allocated").waitFor();
  await page.getByText("₹150").waitFor();
  shot("waiting");
  assert.equal((await shop.call("daily")).rows.length, 0);
  step("without internet: stock and expense entered, kept after a restart");

  // The website shows an error page: still works, nothing is lost.
  shop.set("fault");
  await press("Sync now");
  await page.waitForTimeout(1500);
  await open();
  await unlock("135790");
  await page.locator(".displayPrefs main h1").waitFor();
  await expense(75);
  assert.deepEqual(await expenses(), []);
  step("website down: the app still opens and saves");

  // Replies get lost, then the connection is back.
  shop.set("lost");
  await go("sync");
  await press("Sync now");
  await page.waitForTimeout(1500);
  if (/^#owner\/daily\/[0-9a-f-]{36}$/.test(opened))
    await page.evaluate((h) => (location.hash = h), opened);
  shop.set("up");
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await until("entries arrive", async () => (await expenses()).length === 2);
  assert.deepEqual((await expenses()).sort(), [15000, 7500]);
  const days = (await shop.call("daily")).rows;
  assert.equal(days.length, 1);
  await go("sync");
  await page.getByText("Everything is sent").waitFor();
  await until(
    "notes are gone",
    async () => !(await page.getByText("Waiting to send:").count()),
  );
  step("back online: every entry arrives exactly once");

  // The sign-in runs out while an entry waits: it is sent after signing in.
  shop.set("down");
  await expense(33);
  await shop.db
    .prepare("DELETE FROM auth_sessions WHERE device_id<>?")
    .bind(shop.device)
    .run();
  shop.set("up");
  await open();
  await page.getByText("waiting to be sent: 1").waitFor();
  await signIn(shop.owner, "owner");
  await until("the waiting entry arrives", async () =>
    (await expenses()).includes(3300),
  );
  step("sign-in ran out: the waiting entry is sent after signing in");

  // Two devices give the same person stock.
  await shop.call("allocate", {
    date: shop.day(1),
    operation_id: crypto.randomUUID(),
    staff_id: (await shop.call("issueOptions", { date: shop.day(1) })).staff[0]
      .id,
    items: await (async () => {
      const v = (await shop.call("issueOptions")).products[0];
      return [
        {
          product_id: v.id,
          version: v.version,
          ledger_version: v.ledger_version,
          qty: 1,
        },
      ];
    })(),
  });
  shop.set("down");
  await allocate("Myself (owner)", 5);
  await shop.issue("owner", 3);
  shop.set("up");
  await go("sync");
  await press("Sync now");
  await page.getByText("Not accepted", { exact: true }).waitFor();
  shot("refused");
  // Signing out now would lose the entry, and the app says so.
  await page.evaluate(() => document.querySelector(".signout").click());
  await page.getByText("deletes them from this phone").waitFor();
  await page.getByRole("button", { name: "Go back" }).click();
  await press("Remove");
  await page.locator("[role=alertdialog] button, dialog button").last().click();
  await until(
    "removed",
    async () =>
      !(await page.getByText("Not accepted", { exact: true }).count()),
  );
  step("a clash is shown to the owner and can be removed");

  // A kiosk bill without internet, shown with its items, then cancelled.
  await until("the phone has the owner's stock", async () => {
    await go("kiosk");
    return page.locator(".kioskItem:enabled").count();
  });
  const bills = async () =>
    await shop.db.prepare("SELECT count(*) n FROM sales_bills").first();
  shop.set("down");
  await page.locator(".kioskItem", { hasText: "Mango" }).click();
  await page.locator(".kioskPay").first().click();
  await page.getByText("Bill saved").waitFor();
  await page.locator(".kioskBillsButton").click();
  await page.locator(".billItems").getByText("Mango").waitFor();
  await page.waitForTimeout(1000);
  shot("bills");
  assert.equal((await bills()).n, 0);
  shop.set("up");
  await go("sync");
  await press("Sync now");
  await until("the bill arrives", async () => (await bills()).n === 1);
  await page.getByText("Everything is sent").waitFor();
  step("kiosk bill made without internet arrives once");

  // Signing out on purpose leaves nothing behind.
  await page.evaluate(() => document.querySelector(".signout").click());
  await page.locator("[name=login]").waitFor();
  assert.ok(!(await page.getByText("waiting to be sent").count()));
  const left = await page.evaluate(
    () =>
      new Promise((done) => {
        const open = indexedDB.open("kulfi-v1");
        open.onsuccess = () => {
          const all = open.result
            .transaction("cache")
            .objectStore("cache")
            .getAllKeys();
          all.onsuccess = () => done(all.result.map((k) => k[1]));
        };
      }),
  );
  assert.ok(!left.includes("phone") && !left.includes("vault"), left.join());
  step("signing out removes the shop's data from the phone");

  // Staff, as before: their PIN, their stock, no shop figures.
  await signIn(shop.staff, "staff");
  await page.getByRole("button", { name: "I received this stock" }).waitFor();
  shop.set("down");
  await open();
  await unlock(shop.staff.secret);
  await page.getByRole("button", { name: "I received this stock" }).click();
  await page.waitForTimeout(800);
  shot("staff");
  shop.set("up");
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await until(
    "receipt arrives",
    async () =>
      (await shop.call("daily")).rows.some((r) => r.status === "confirmed"),
    45000,
  );
  assert.equal(shop.pages, 0);
  step("staff receive stock without internet and it syncs");
  assert.deepEqual(problems, []);
  console.log("Android app: all checks passed");
} catch (e) {
  shot("failed");
  console.log(problems);
  console.log(
    (
      await page
        ?.locator("body")
        .innerText()
        .catch(() => "")
    )?.slice(0, 900),
  );
  throw e;
} finally {
  adb("shell", "settings", "put", "global", "http_proxy", ":0");
  await device.close();
  await shop.close();
}
process.exit(0);
