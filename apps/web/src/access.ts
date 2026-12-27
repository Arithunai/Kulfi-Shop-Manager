import { db } from "./offline";
import { isPhone, phoneRequest, type Answer } from "./phone";
import type { Locale } from "../../../packages/shared/index";
export type Account = {
  id: string;
  name: string;
  role: "staff" | "owner";
  locale: Locale;
  franchise: string;
  device: string;
  until: string | null;
  defaultLocale?: Locale;
  developer?: boolean;
  kiosk?: boolean;
  prefs?: {
    reportPeriod?: { preset: string; range?: [string, string] };
  };
};
type Vault = {
  key: CryptoKey;
  nonce: Uint8Array<ArrayBuffer>;
  salt: Uint8Array<ArrayBuffer>;
  cipher: ArrayBuffer;
  attempts: number;
  last: number;
  /** Android app: whose PIN this is and when the server last knew them. */
  owner?: string;
  seen?: number;
};
// The owner may open the app without internet this long after going online.
const ownerDays = 7 * 864e5;
const scope = "access-v1";
const entry = (key: string): [string, string] => [scope, key];
const enc = new TextEncoder();
export async function deviceId() {
  return db.transaction("rw", db.preferences, async () => {
    const key = "browser-id";
    const existing = await db.preferences.get(key);
    if (existing) return existing.value;
    const value = crypto.randomUUID();
    await db.preferences.put({ key, value });
    return value;
  });
}
async function pinKey(
  key: CryptoKey,
  pin: string,
  salt: Uint8Array<ArrayBuffer>,
) {
  const material = await crypto.subtle.sign("HMAC", key, enc.encode(pin));
  const k = await crypto.subtle.importKey("raw", material, "PBKDF2", false, [
    "deriveKey",
  ]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt, iterations: 600000, hash: "SHA-256" },
    k,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}
export async function clearVault(keepOwner = false) {
  if (keepOwner && isPhone && (await vault())?.owner) return;
  await db.cache.delete(entry("vault"));
}
const vault = async () =>
  (await db.cache.get(entry("vault")))?.value as Vault | undefined;
/** The server just recognised the owner: their PIN keeps working. */
export async function ownerSeen(user: Account, signedIn = false) {
  const v = await vault();
  if (!isPhone || !v?.owner || v.owner !== user.id) return;
  await db.cache.put({
    scope,
    key: "vault",
    value: {
      ...v,
      seen: Date.now(),
      last: Date.now(),
      ...(signedIn ? { attempts: 0 } : {}),
    },
  });
}
export async function ownerPin(user: Account) {
  return isPhone && (await vault())?.owner === user.id;
}
export async function ownerLease() {
  const v = await vault();
  return isPhone && !!v?.owner && Date.now() - (v.seen ?? 0) < ownerDays;
}
export async function enroll(user: Account, pin: string) {
  if (isPhone && user.role === "owner" && (await ownerPin(user)))
    return ownerSeen(user, true);
  await clearVault();
  if (user.role !== "staff" || !user.until) return;
  await seal(user, pin);
}
export async function setOwnerPin(user: Account, pin: string) {
  if (!isPhone || user.role !== "owner" || !/^\d{6}$/.test(pin))
    throw Error("invalid");
  await seal(user, pin, { owner: user.id, seen: Date.now() });
}
async function seal(user: Account, pin: string, extra: Partial<Vault> = {}) {
  const key = await crypto.subtle.generateKey(
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const salt = crypto.getRandomValues(new Uint8Array(16)),
    nonce = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt(
    {
      name: "AES-GCM",
      iv: nonce,
      additionalData: enc.encode(await deviceId()),
    },
    await pinKey(key, pin, salt),
    enc.encode(JSON.stringify(user)),
  );
  const value: Vault = {
    key,
    salt,
    nonce,
    cipher,
    last: Date.now(),
    attempts: 0,
    ...extra,
  };
  await db.cache.put({ scope, key: "vault", value });
}
export async function hasVault() {
  return !!(await db.cache.get(entry("vault")));
}
export async function unlock(pin: string): Promise<Account> {
  const v = await db.transaction("rw", db.cache, async () => {
    const row = await db.cache.get(entry("vault"));
    if (!row) throw Error("needOnline");
    const data = row.value as Vault;
    if (data.attempts >= 5 || Date.now() + 30000 < data.last)
      throw Error("needOnline");
    data.attempts++;
    data.last = Date.now();
    await db.cache.put({ ...row, value: data });
    return data;
  });
  let user: Account;
  try {
    const data = await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: v.nonce,
        additionalData: enc.encode(await deviceId()),
      },
      await pinKey(v.key, pin, v.salt),
      v.cipher,
    );
    user = JSON.parse(new TextDecoder().decode(data));
  } catch {
    throw Error(v.attempts >= 5 ? "needOnline" : "badLogin");
  }
  if (
    user.role === "owner"
      ? v.owner !== user.id || !(await ownerLease())
      : !user.until || !(Date.parse(user.until) > Date.now())
  )
    throw Error("needOnline");
  await db.transaction("rw", db.cache, async () => {
    const current = (await db.cache.get(entry("vault")))?.value as
      Vault | undefined;
    if (
      !current ||
      String(current.nonce) !== String(v.nonce) ||
      current.attempts !== v.attempts
    )
      throw Error("needOnline");
    await db.cache.put({ scope, key: "vault", value: { ...v, attempts: 0 } });
  });
  return user;
}
let requests = 0;
export async function api<T = Record<string, never>>(
  path: string,
  body: object = {},
): Promise<T> {
  const timer = setTimeout(() => {
    if (typeof document !== "undefined")
      document.body.classList.add("loadingKulfi");
  }, 180);
  requests++;
  try {
    return await requestApi<T>(path, body);
  } finally {
    clearTimeout(timer);
    if (!--requests && typeof document !== "undefined")
      document.body.classList.remove("loadingKulfi");
  }
}
async function requestApi<T = Record<string, never>>(
  path: string,
  body: object = {},
): Promise<T> {
  let answer: Answer;
  if (isPhone) {
    const r = await phoneRequest(path, body as Record<string, unknown>, send);
    if ("local" in r) return r.local as T;
    answer = r.remote;
    // A website that is down must not lock the app out.
    if (path === "session" && answer.status >= 500) throw Error("offline");
  } else answer = await send(path, body);
  if (answer.status !== 200)
    throw Error((answer.body.error as string) || "service");
  return answer.body as T;
}
/** One request to the server; "offline" when it cannot be reached. */
export async function send(path: string, body: unknown): Promise<Answer> {
  const device = await deviceId().catch(() => {
    throw Error("failed");
  });
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "X-Kulfi": "1",
    "X-Device": device,
  };
  // Standalone deployments open first-run setup only via ?setup=<token>.
  const setupToken =
    path === "setup" && typeof location !== "undefined"
      ? new URLSearchParams(location.search).get("setup")
      : null;
  if (setupToken) headers["X-Setup-Token"] = setupToken;
  let r: Response;
  try {
    r = await fetch("/api/" + path, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(12000),
    });
  } catch {
    throw Error("offline");
  }
  // A hosted 401 may have an empty or HTML response body.
  if (r.status === 401 && path === "session") throw Error("expired");
  if (r.status === 401 && path === "login") throw Error("badLogin");
  const result = await r.json().catch(() => {
    // An error page instead of an answer: the app works on by itself.
    throw Error(isPhone ? "offline" : "service");
  });
  return { status: r.ok ? 200 : r.status, body: result };
}
