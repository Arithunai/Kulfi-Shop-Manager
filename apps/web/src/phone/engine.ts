// The owner's shop on the phone: a copy of the data, the server's own rules
// (apps/worker) running on it, and a queue of entries waiting to be sent.
import type { Database, SqlJsStatic, SqlValue } from "sql.js";
import { handle } from "../../../worker/auth.mjs";
import { tables } from "../../../../packages/shared/archive";
import { d1 } from "./d1";

export type Entry = {
  id: string;
  path: string;
  body: Record<string, unknown>;
  at: number;
  state: "waiting" | "rejected";
  /** The number this entry's record got on the phone. */
  local?: string;
  error?: string;
  tries?: number;
};
export type Saved = {
  data: string;
  stamp: string;
  owner: string;
  lastSync: number;
  queue: Entry[];
  /** Numbers given on the phone and what the server called them; `moved`
   *  until the copy here uses the server's numbers, then `ids`. */
  moved?: Record<string, string>;
  ids?: Record<string, string>;
};
export type Account = { id: string; franchise: string; device: string };
type Answer = { status: number; body: Record<string, unknown> };
export type Deps = {
  sql: SqlJsStatic;
  schema: string[];
  account: Account;
  browser: string;
  /** Rejects when the server cannot be reached. */
  send(path: string, body: unknown): Promise<Answer>;
  load(): Promise<Saved | undefined>;
  save(value: Saved): Promise<void>;
  changed(): void;
  /** Records got their server numbers; open pages should follow. */
  renamed?(ids: Record<string, string>): void;
  version: number;
};
const all = [...tables, "developers", "user_prefs"];
const reads = new Set(
  "catalog prices issueOptions daily financeOptions financeList financeDetail salaryPreview dashboardAnalytics dashboardData reportData restock profile shopLossOptions shopLossDetail shopLosses purchaseDetails purchases movements inventory suppliers supplierDetail team lossPresets reviewDay developers".split(
    " ",
  ),
);
// Entries the server accepts once however often they are sent.
const writes = new Set(
  "allocate addIssue reportReturns saveReview closeDay reopenDay purchase salaryPost expensePost financeReverse expenseCategory shopLoss voidShopLoss restockSettings restockCoverage restockSafety bill voidBill".split(
    " ",
  ),
);
export const canRead = (path: string) => reads.has(path);
export const canWrite = (path: string) => writes.has(path);

const ident = (s: string) => '"' + s.replaceAll('"', '""') + '"';
const hex = async (s: string) =>
  Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)),
    ),
    (n) => n.toString(16).padStart(2, "0"),
  ).join("");
function toText(bytes: Uint8Array) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 32768)
    s += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return btoa(s);
}
const toBytes = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export class Engine {
  private db?: Database;
  private saved?: Saved;
  private syncing?: Promise<void>;
  private turn: Promise<unknown> = Promise.resolve();
  /** Why the last sync stopped: "", "offline", "expired", "update"... */
  problem = "";
  updateReady = false;
  constructor(private deps: Deps) {}

  get ready() {
    return !!this.db;
  }
  get queue(): readonly Entry[] {
    return this.saved?.queue ?? [];
  }
  get waiting() {
    return this.queue.filter((e) => e.state === "waiting").length;
  }
  get lastSync() {
    return this.saved?.lastSync ?? 0;
  }
  get busy() {
    return !!this.syncing;
  }

  async open() {
    this.saved = await this.deps.load();
    if (this.saved?.data) this.attach(toBytes(this.saved.data));
  }
  private closed = false;
  /** Nothing is saved after this, even by a sync still under way. */
  close() {
    this.closed = true;
    this.db?.close();
    this.db = undefined;
  }
  private attach(bytes: Uint8Array) {
    this.db?.close();
    this.db = new this.deps.sql.Database(bytes);
    this.db.run("PRAGMA foreign_keys=ON");
  }
  // One at a time: an entry and a finished sync never overwrite each other.
  private exclusive<T>(work: () => Promise<T>): Promise<T> {
    const next = this.turn.then(work, work);
    this.turn = next.catch(() => {});
    return next;
  }
  private async persist(change: Partial<Saved>, data?: Uint8Array) {
    const value = { ...this.saved!, ...change };
    if (data) value.data = toText(data);
    if (this.closed) throw Error("offline");
    await this.deps.save(value);
    this.saved = value;
  }

  /** Answers from the phone's own copy, with the same rules as the server. */
  async local(path: string, body: Record<string, unknown>): Promise<unknown> {
    if (!this.db) throw Error("needOnline");
    if (reads.has(path))
      return this.exclusive(() =>
        this.run(path, swapIds(body, this.saved?.ids)),
      );
    if (!writes.has(path)) throw Error("needsNet");
    const result = await this.exclusive(async () => {
      body = swapIds(body, this.saved?.ids);
      const before = this.db!.export();
      this.db!.run("PRAGMA foreign_keys=ON");
      const answer = (await this.run(path, body)) as { id?: string };
      const id = String(body.operation_id ?? path + ":" + body.id);
      try {
        const queue = this.queue.some((e) => e.id === id)
          ? this.saved!.queue
          : [
              ...this.saved!.queue,
              {
                id,
                path,
                body,
                at: Date.now(),
                state: "waiting" as const,
                ...(typeof answer.id === "string" ? { local: answer.id } : {}),
              },
            ];
        // No stamp: the copy now differs from any state of the server.
        await this.persist({ queue, stamp: "" }, this.db!.export());
        this.db!.run("PRAGMA foreign_keys=ON");
      } catch {
        // Not stored safely: undo it and say so, never pretend it was saved.
        this.attach(before);
        throw Error("failed");
      }
      return answer;
    });
    this.deps.changed();
    return result;
  }
  private async run(path: string, body: unknown): Promise<unknown> {
    const { account, browser } = this.deps;
    const headers: Record<string, string> = {
      origin: "https://phone",
      "content-type": "application/json",
      "x-kulfi": "1",
      "x-device": browser,
      cookie: "__Host-kulfi=" + (await hex(account.device)),
    };
    const response = await handle(
      {
        url: "https://phone/api/" + path,
        method: "POST",
        headers: { get: (k: string) => headers[k.toLowerCase()] ?? null },
        text: async () => JSON.stringify(body),
      },
      { KULFI_AUTH_MODE: "standalone", DB: d1(this.db!) },
    );
    const result = await response.json();
    if (!response.ok) throw Error(result.error || "service");
    return result;
  }

  /** The same request with the server's numbers for records made here. */
  current<T>(body: T): T {
    return swapIds(body, { ...this.saved?.ids, ...this.saved?.moved });
  }

  /** Sends what is waiting, then fetches the shop's latest data. */
  sync(): Promise<void> {
    return (this.syncing ??= this.work().finally(() => {
      this.syncing = undefined;
      this.deps.changed();
    }));
  }
  private async work() {
    try {
      this.problem = "";
      for (;;) {
        await this.push();
        if (await this.pull()) return;
      }
    } catch (e) {
      this.problem = e instanceof Error ? e.message : "service";
    }
  }
  private async push() {
    for (;;) {
      const entry = this.queue.find((e) => e.state === "waiting");
      if (!entry) return;
      this.deps.changed();
      const { status, body } = await this.deps.send(
        entry.path,
        this.current(entry.body),
      );
      if (status === 200) {
        const moved: Record<string, string> = { ...this.saved!.moved };
        if (entry.local && typeof body.id === "string")
          moved[entry.local] = body.id;
        if (entry.path === "purchase" && this.queue.length > 1)
          await this.matchLots(entry, moved);
        await this.exclusive(() =>
          this.persist({
            queue: this.queue.filter((e) => e.id !== entry.id),
            moved,
            stamp: "",
          }),
        );
        continue;
      }
      if ([401, 423, 429].includes(status))
        throw Error(String(body.error || "expired"));
      // During an outage everything waits. Only when the server answers other
      // questions is a fault this entry's own; it cannot block the rest forever.
      if (status >= 500) await this.stamp();
      const tries = (entry.tries ?? 0) + 1;
      const refused = status < 500 || tries >= 5;
      await this.exclusive(() =>
        this.persist({
          queue: this.queue.map((e) =>
            e.id === entry.id
              ? {
                  ...e,
                  tries,
                  ...(refused
                    ? {
                        state: "rejected" as const,
                        error: String(body.error || "service"),
                      }
                    : {}),
                }
              : e,
          ),
        }),
      );
      if (!refused) throw Error("service");
    }
  }
  // Stock from a purchase entered offline has other numbers on the server;
  // later entries (such as wastage) that point to it must follow.
  private async matchLots(entry: Entry, moved: Record<string, string>) {
    const lots = (db: Database) =>
      db
        .exec(
          "SELECT l.id FROM purchases p JOIN purchase_items i ON i.franchise_id=p.franchise_id AND i.purchase_id=p.id JOIN inventory_lots l ON l.franchise_id=i.franchise_id AND l.purchase_item_id=i.id WHERE p.operation_id=? ORDER BY l.rowid",
          [String(entry.body.operation_id)],
        )[0]
        ?.values.map((r) => String(r[0])) ?? [];
    const mine = lots(this.db!);
    const later = JSON.stringify(
      this.queue.filter((e) => e.id !== entry.id).map((e) => e.body),
    );
    if (!mine.some((id) => later.includes(id))) return;
    const copy = await this.download();
    try {
      const theirs = lots(copy.db);
      if (theirs.length === mine.length)
        mine.forEach((id, i) => (moved[id] = theirs[i]));
    } finally {
      copy.db.close();
    }
  }
  private async ask(path: string, body: object = {}) {
    const answer = await this.deps.send(path, body);
    if (answer.status !== 200)
      throw Error(String(answer.body.error || "service"));
    return answer.body;
  }
  private async stamp() {
    const r = await this.ask("replicaStamp");
    this.updateReady = Number(r.app) > this.deps.version;
    return { stamp: String(r.stamp), owner: String(r.owner) };
  }
  /** False when an entry was made meanwhile, so everything must run again. */
  private async pull() {
    const now = await this.stamp();
    if (this.db && this.saved?.stamp === now.stamp)
      return this.exclusive(async () => {
        if (this.waiting) return false;
        this.saved = { ...this.saved!, lastSync: Date.now() };
        return true;
      });
    const copy = await this.download();
    return this.exclusive(async () => {
      if (this.waiting) {
        copy.db.close();
        return false;
      }
      const moved = this.saved?.moved ?? {};
      const ids = Object.fromEntries(
        Object.entries({ ...this.saved?.ids, ...moved }).slice(-300),
      );
      const bytes = copy.db.export();
      copy.db.close();
      await this.persist(
        {
          stamp: copy.stamp,
          owner: copy.owner,
          lastSync: Date.now(),
          queue: this.saved?.queue ?? [],
          moved: {},
          ids,
        },
        bytes,
      );
      this.attach(bytes);
      if (Object.keys(moved).length) this.deps.renamed?.(moved);
      return true;
    });
  }
  private async download() {
    for (let attempt = 0; attempt < 4; attempt++) {
      const start = await this.stamp();
      const data = new Map<string, Record<string, SqlValue>[]>();
      const todo = [...all];
      await Promise.all(
        Array.from({ length: 4 }, async () => {
          for (let table = todo.shift(); table; table = todo.shift()) {
            const rows: Record<string, SqlValue>[] = [];
            let after: number | null = 0;
            while (after !== null) {
              const page = await this.ask("replicaRows", { table, after });
              rows.push(...(page.rows as Record<string, SqlValue>[]));
              after = page.next as number | null;
            }
            data.set(table, rows);
          }
        }),
      );
      // Someone saved something while it was being read: read it again.
      if ((await this.stamp()).stamp !== start.stamp) continue;
      return { ...start, db: await this.build(data, start.owner) };
    }
    throw Error("service");
  }
  private async build(
    data: Map<string, Record<string, SqlValue>[]>,
    owner: string,
  ) {
    const { account, browser } = this.deps;
    const db = new this.deps.sql.Database();
    try {
      for (const file of this.deps.schema)
        for (const sql of file.split("--> statement-breakpoint")) db.run(sql);
      const triggers =
        db.exec("SELECT name,sql FROM sqlite_master WHERE type='trigger'")[0]
          ?.values ?? [];
      db.run("BEGIN");
      for (const [name] of triggers)
        db.run("DROP TRIGGER " + ident(String(name)));
      for (const [table, rows] of data) {
        const info = db.exec(`PRAGMA table_xinfo(${ident(table)})`)[0].values;
        const known = new Set(info.map((c) => String(c[1])));
        // hidden 2 and 3 are worked out by SQLite itself.
        const plain = info
          .filter((c) => Number(c[6]) === 0)
          .map((c) => String(c[1]));
        if (!rows.length) continue;
        // The server has something this app version does not know about.
        if (Object.keys(rows[0]).some((k) => k !== "_row" && !known.has(k)))
          throw Error("appUpdate");
        const columns = plain.filter((c) => c in rows[0]);
        const insert = db.prepare(
          `INSERT INTO ${ident(table)}(rowid,${columns.map(ident).join(",")}) VALUES(?${",?".repeat(columns.length)})`,
        );
        try {
          for (const row of rows)
            insert.run([row._row, ...columns.map((c) => row[c])]);
        } finally {
          insert.free();
        }
      }
      // This phone's own sign-in, valid only inside this copy.
      const principal = await hex("standalone");
      db.run("UPDATE devices SET device_key=? WHERE id=?", [
        await hex(account.franchise + ":" + account.id + ":" + browser),
        account.device,
      ]);
      db.run("INSERT INTO auth_installation VALUES(1,?,?,?)", [
        account.franchise,
        owner,
        principal,
      ]);
      db.run(
        "INSERT INTO auth_sessions(token_hash,principal_hash,franchise_id,user_id,device_id,expires) VALUES(?,?,?,?,?,?)",
        [
          await hex(await hex(account.device)),
          principal,
          account.franchise,
          account.id,
          account.device,
          Number.MAX_SAFE_INTEGER,
        ],
      );
      for (const [, sql] of triggers) db.run(String(sql));
      db.run("COMMIT");
      if (db.exec("PRAGMA foreign_key_check").length) throw Error("service");
      return db;
    } catch (e) {
      db.close();
      throw e;
    }
  }
  /** Forget an entry the server refused, or one not wanted any more. */
  async discard(id: string) {
    await this.exclusive(() =>
      // The figures still include it until a fresh copy arrives.
      this.persist({
        queue: this.queue.filter((e) => e.id !== id),
        stamp: "",
      }),
    );
    this.deps.changed();
  }
  async retry(id: string) {
    await this.exclusive(() =>
      this.persist({
        queue: this.queue.map((e) =>
          e.id === id
            ? { ...e, state: "waiting" as const, error: undefined, tries: 0 }
            : e,
        ),
      }),
    );
    this.deps.changed();
  }
}
function swapIds<T>(body: T, ids: Record<string, string> = {}): T {
  const text = JSON.stringify(body);
  let next = text;
  for (const [from, to] of Object.entries(ids))
    if (next.includes(from)) next = next.replaceAll(from, to);
  return next === text ? body : JSON.parse(next);
}
