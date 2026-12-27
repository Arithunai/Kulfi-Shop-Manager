// Android app, owner: what is waiting to be sent, what the shop refused, and
// the PIN that opens the app without internet.
import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  CloudOff,
  CloudUpload,
  Download,
  KeyRound,
  RefreshCw,
  TriangleAlert,
} from "lucide-react";
import { Button, Input } from "../../../packages/ui";
import { inr } from "../../../packages/shared";
import { ownerPin, setOwnerPin, type Account } from "./access";
import { ask } from "./Ask";
import { Loader } from "./Loader";
import { PageActions } from "./PageActions";
import { phoneReady, syncPhone, usePhone } from "./phone";
import type { Entry } from "./phone/engine";

const usePin = (user: Account) => {
  const [set, change] = useState<boolean>();
  useEffect(() => {
    let live = true;
    void ownerPin(user).then((v) => live && change(v));
    return () => {
      live = false;
    };
  }, [user]);
  return [set, change] as const;
};
/** Short notes above every page. */
export function PhoneNotes({ user }: { user: Account }) {
  const { t } = useTranslation(),
    engine = usePhone(),
    [pin] = usePin(user);
  if (!engine) return null;
  const refused = engine.queue.length - engine.waiting;
  const note = (key: string, icon: ReactNode, count = 0) => (
    <a className="notice phoneNote" href="#owner/sync" key={key}>
      {icon}
      <span>{t(key, { count })}</span>
    </a>
  );
  const update = engine.updateReady || engine.problem === "appUpdate";
  return (
    <>
      {!engine.ready &&
        note(
          engine.busy ? "phone_loading" : "phone_offlineNote",
          <Download size={18} />,
        )}
      {engine.ready &&
        engine.problem === "offline" &&
        note("phone_offlineNote", <CloudOff size={18} />)}
      {refused > 0 && note("phone_bad", <TriangleAlert size={18} />, refused)}
      {engine.waiting > 0 &&
        note("phone_notes", <CloudUpload size={18} />, engine.waiting)}
      {update && note("phone_update", <Download size={18} />)}
      {pin === false && note("phone_pinNeed", <KeyRound size={18} />)}
    </>
  );
}

export function PhoneSync({
  user,
  status,
}: {
  user: Account;
  status: ReactNode;
}) {
  const { t, i18n } = useTranslation(),
    engine = usePhone(),
    lang = i18n.language;
  const time = (ms: number) =>
    new Date(ms).toLocaleString(lang, {
      timeZone: "Asia/Kolkata",
      dateStyle: "medium",
      timeStyle: "short",
    });
  const list = (state: Entry["state"]) =>
    (engine?.queue ?? [])
      .filter((e) => e.state === state)
      .map((e) => (
        <li key={e.id}>
          <div>
            <strong>{t("phone_op_" + e.path)}</strong>
            <small>{[...details(e, lang), time(e.at)].join(" · ")}</small>
            {e.error && <small role="alert">{t(e.error)}</small>}
          </div>
          {state === "rejected" && (
            <div className="phoneEntryActions">
              <button
                type="button"
                onClick={async () => {
                  await engine!.retry(e.id);
                  void syncPhone();
                }}
              >
                {t("phone_retry")}
              </button>
              <button
                type="button"
                onClick={async () => {
                  if (!(await ask(t("phone_removeAsk"), t("remove")))) return;
                  await engine!.discard(e.id);
                  void syncPhone();
                }}
              >
                {t("remove")}
              </button>
            </div>
          )}
        </li>
      ));
  const waiting = list("waiting"),
    rejected = list("rejected"),
    problem = engine?.problem;
  return (
    <div className="phoneSync">
      <PageActions>
        <Button
          disabled={!engine || engine.busy}
          onClick={() => void syncPhone()}
        >
          <RefreshCw size={16} />
          {engine?.busy ? <Loader small /> : t("phone_now")}
        </Button>
      </PageActions>
      <section className="panel">
        <h2>{t("phone_title")}</h2>
        <p>{t(phoneReady() ? "phone_ready" : "phone_loading")}</p>
        <dl>
          <div>
            <dt>{t("api")}</dt>
            <dd>{status}</dd>
          </div>
          <div>
            <dt>{t("last")}</dt>
            <dd>{engine?.lastSync ? time(engine.lastSync) : t("never")}</dd>
          </div>
        </dl>
        {problem && problem !== "offline" && <p role="alert">{t(problem)}</p>}
        {engine?.updateReady && <p role="status">{t("phone_update")}</p>}
      </section>
      {rejected.length > 0 && (
        <section className="panel">
          <h2>{t("phone_rejected")}</h2>
          <p>{t("phone_rejectedHint")}</p>
          <ul className="phoneEntries">{rejected}</ul>
        </section>
      )}
      <section className="panel">
        <h2>{t("phone_waiting")}</h2>
        {waiting.length ? (
          <ul className="phoneEntries">{waiting}</ul>
        ) : (
          <p>{t("phone_none")}</p>
        )}
      </section>
      <Pin user={user} />
    </div>
  );
}
// The facts that tell one entry from another: date, amount, quantity, note.
function details(e: Entry, lang: string): string[] {
  const b = e.body as {
    date?: string;
    purchase_date?: string;
    category?: string;
    invoice?: string | null;
    amount?: number;
    qty?: number;
    items?: { qty?: number; unit_paise?: number }[];
    review?: { cash: number; upi: number };
  };
  const money = (paise: number) => inr(lang, paise / 100);
  const day = b.date ?? b.purchase_date;
  const total = b.items?.reduce(
    (n, i) => n + (i.qty ?? 0) * (i.unit_paise ?? 0),
    0,
  );
  const pieces = b.items?.reduce((n, i) => n + (i.qty ?? 0), 0) ?? b.qty;
  return [
    day &&
      new Date(day + "T00:00:00Z").toLocaleDateString(lang, {
        timeZone: "UTC",
        day: "numeric",
        month: "short",
      }),
    b.category,
    b.invoice,
    pieces && "× " + pieces.toLocaleString(lang),
    total && money(total),
    b.amount && money(b.amount),
    b.review && money(b.review.cash + b.review.upi),
  ].filter((x): x is string => !!x);
}
function Pin({ user }: { user: Account }) {
  const { t } = useTranslation(),
    [set, change] = usePin(user),
    [message, show] = useState(""),
    [busy, wait] = useState(false);
  if (set === undefined) return null;
  return (
    <form
      className="panel entry"
      noValidate
      onSubmit={async (e) => {
        e.preventDefault();
        const form = e.currentTarget,
          d = new FormData(form),
          pin = String(d.get("pin"));
        if (!/^\d{6}$/.test(pin)) return show("phone_pinShape");
        if (pin !== d.get("repeat")) return show("phone_pinMatch");
        wait(true);
        show("");
        try {
          await setOwnerPin(user, pin);
          form.reset();
          change(true);
          show("phone_pinSaved");
        } catch {
          show("failed");
        } finally {
          wait(false);
        }
      }}
    >
      <h2>
        <KeyRound size={18} /> {t("phone_pin")}
      </h2>
      {set && <p>{t("phone_pinDone")}</p>}
      <p>{t("phone_pinHint")}</p>
      {["pin", "repeat"].map((name) => (
        <label key={name}>
          {t(name === "pin" ? "pin" : "phone_pinRepeat")}
          <Input
            name={name}
            type="password"
            inputMode="numeric"
            autoComplete="off"
            maxLength={6}
          />
        </label>
      ))}
      {message && (
        <p role={message === "phone_pinSaved" ? "status" : "alert"}>
          {t(message)}
        </p>
      )}
      <Button disabled={busy}>
        {t(set ? "phone_pinChange" : "phone_pinNew")}
      </Button>
    </form>
  );
}
