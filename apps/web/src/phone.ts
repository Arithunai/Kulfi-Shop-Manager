// Work without the internet, in the Android app only: the owner's data lives
// on the phone (phone/engine.ts). In the website isPhone is false and the
// engine is left out of the build.
import { useSyncExternalStore } from "react";
import type { Engine } from "./phone/engine";
import type { Account } from "./access";
import { db } from "./offline";
import { appVersion } from "../../../packages/shared/phone";

export const isPhone = import.meta.env.VITE_PHONE === "1";
export type Answer = { status: number; body: Record<string, unknown> };
type Send = (path: string, body: unknown) => Promise<Answer>;
type Rules = Pick<typeof import("./phone/engine"), "canRead" | "canWrite">;
const WAITING = "phone-waiting";
let engine: Engine | undefined,
  rules: Rules | undefined,
  scope = "",
  timer: ReturnType<typeof setInterval> | undefined,
  soon: ReturnType<typeof setTimeout> | undefined,
  downUntil = 0,
  count = 0;
const listeners = new Set<() => void>();
const notify = () => {
  count++;
  if (engine)
    void db.preferences
      .put({ key: WAITING, value: String(engine.waiting) })
      .catch(() => {});
  listeners.forEach((l) => l());
};
export const phone = () => engine;
/** The shop's data is on this phone, so owner pages work without internet. */
export const phoneReady = () => !!engine?.ready;
export function usePhone() {
  useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => count,
  );
  return engine;
}
export const waitingBefore = async () =>
  isPhone ? Number((await db.preferences.get(WAITING))?.value ?? 0) : 0;
export function syncPhone() {
  downUntil = 0;
  return engine?.sync() ?? Promise.resolve();
}
const wake = () => {
  if (document.visibilityState === "visible" && navigator.onLine)
    void syncPhone();
};

export async function startPhone(user: Account, own: string, send: Send) {
  if (!isPhone || user.role !== "owner") return;
  if (engine && scope === own) return wake();
  stopPhone();
  const [core, sqljs, wasm, browser] = await Promise.all([
    import("./phone/engine"),
    import("sql.js"),
    import("sql.js/dist/sql-wasm-browser.wasm?url"),
    db.preferences.get("browser-id"),
  ]);
  const schema = import.meta.glob(
    "../../../packages/database/d1/migrations/*.sql",
    { query: "?raw", import: "default", eager: true },
  ) as Record<string, string>;
  const next = new core.Engine({
    sql: await sqljs.default({ locateFile: () => wasm.default }),
    schema: Object.keys(schema)
      .sort()
      .map((k) => schema[k]),
    account: { id: user.id, franchise: user.franchise, device: user.device },
    browser: browser!.value,
    version: appVersion,
    send,
    load: () => db.read(own, "phone"),
    save: (value) => db.write(own, "phone", value),
    changed: notify,
    // An open page of a record made offline moves to its new address.
    renamed(ids) {
      let hash = location.hash;
      for (const [from, to] of Object.entries(ids))
        hash = hash.replace(from, to);
      if (hash !== location.hash) location.replace(hash);
    },
  });
  await next.open();
  engine = next;
  rules = core;
  scope = own;
  timer = setInterval(wake, 60000);
  window.addEventListener("online", wake);
  document.addEventListener("visibilitychange", wake);
  notify();
  wake();
}
export function stopPhone() {
  clearInterval(timer);
  clearTimeout(soon);
  window.removeEventListener("online", wake);
  document.removeEventListener("visibilitychange", wake);
  engine?.close();
  engine = undefined;
  scope = "";
  listeners.forEach((l) => l());
}
/** After signing out on purpose, nothing of the shop stays on the phone. */
export async function wipePhone(own: string) {
  stopPhone();
  await db.remove(own, "phone");
  await db.remove(own, "kioskDays");
  await db.preferences.delete(WAITING);
}

const kioskOnly = ["bill", "voidBill", "daily"];
/** Server first; the phone's own copy when the server cannot be reached. */
export async function phoneRequest(
  path: string,
  body: Record<string, unknown>,
  send: Send,
): Promise<{ local: unknown } | { remote: Answer }> {
  const e = engine,
    writes = !!rules?.canWrite(path);
  if (!e?.ready || !(writes || rules?.canRead(path)))
    return { remote: await send(path, body) };
  const local = async () => {
    // The server refuses these while the kiosk is locked; so does the phone.
    if (localStorage.getItem("kulfi-kiosk") && !kioskOnly.includes(path))
      throw Error("kioskLocked");
    return { local: await e.local(path, body) };
  };
  // Entries still waiting come first, so nothing overtakes them.
  if (e.waiting) {
    if (Date.now() > downUntil && navigator.onLine) void e.sync();
    return local();
  }
  if (!navigator.onLine || Date.now() < downUntil) return local();
  let answer: Answer;
  try {
    answer = await send(path, e.current(body));
  } catch (error) {
    if ((error as Error).message !== "offline") throw error;
    downUntil = Date.now() + 20000;
    return local();
  }
  if (answer.status >= 500) return local();
  if (writes && answer.status === 200) {
    clearTimeout(soon);
    soon = setTimeout(wake, 1500);
  }
  return { remote: answer };
}
