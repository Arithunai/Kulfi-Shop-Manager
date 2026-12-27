// Daily operations as a month: each day shows its sales and a dot per seller,
// and the chosen day's records are listed underneath.
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { inr } from "../../../packages/shared";
import { businessToday } from "../../../packages/shared/finance";
import { ViewSwitch } from "./Preferences";
import { RecordLink } from "./Records";

export type CalendarRow = {
  id: string;
  name: string;
  business_date: string;
  status: string;
  issued?: number | null;
  sold?: number | null;
  revenue?: number | null;
};
const utc = (day: string) => new Date(day + "T00:00:00Z");
const move = (month: string, by: number) => {
  const d = utc(month + "-01");
  d.setUTCMonth(d.getUTCMonth() + by);
  return d.toISOString().slice(0, 7);
};
// Kept while the app is open, so coming back from a record shows the same day.
let seen: { month: string; day: string } | undefined;

export function DayCalendar({ rows }: { rows: CalendarRow[] }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language,
    today = businessToday();
  const byDay = new Map<string, CalendarRow[]>();
  for (const r of rows)
    byDay.set(r.business_date, [...(byDay.get(r.business_date) ?? []), r]);
  // The newest day with records in a month; today when it is this month.
  const start = (month: string) =>
    month === today.slice(0, 7) && byDay.has(today)
      ? today
      : ([...byDay.keys()]
          .filter((d) => d.startsWith(month))
          .sort()
          .pop() ?? "");
  const [{ month, day }, set] = useState(
    () => seen ?? { month: today.slice(0, 7), day: start(today.slice(0, 7)) },
  );
  const go = (next: { month: string; day: string }) => {
    seen = next;
    set(next);
  };
  const open = (m: string) => go({ month: m, day: start(m) });
  const months = [...byDay.keys()].map((d) => d.slice(0, 7)).sort();
  const first = months[0] ?? month,
    last = [today.slice(0, 7), ...months].sort().pop()!;
  const count =
    Number(utc(move(month, 1) + "-01")) - Number(utc(month + "-01"));
  const days = Array.from(
    { length: Math.round(count / 864e5) },
    (_, i) => month + "-" + String(i + 1).padStart(2, "0"),
  );
  const offset = (utc(days[0]).getUTCDay() + 6) % 7; // Monday first
  const text = (d: string, o: Intl.DateTimeFormatOptions) =>
    utc(d).toLocaleDateString(lang, { timeZone: "UTC", ...o });
  const full = (d: string) =>
    text(d, { weekday: "short", day: "numeric", month: "short" });
  const revenue = (list: CalendarRow[]) =>
    list.reduce((n, r) => n + (r.revenue ?? 0), 0) / 100;
  const inMonth = rows.filter((r) => r.business_date.startsWith(month)),
    chosen = byDay.get(day) ?? [];
  return (
    <div className="dayCalendar">
      <div className="viewBar">
        <div className="calMonth">
          <button
            type="button"
            aria-label={t("cal_prev")}
            title={t("cal_prev")}
            disabled={month <= first}
            onClick={() => open(move(month, -1))}
          >
            <ChevronLeft size={20} />
          </button>
          <h2 aria-live="polite">
            {text(days[0], { month: "long", year: "numeric" })}
          </h2>
          <button
            type="button"
            aria-label={t("cal_next")}
            title={t("cal_next")}
            disabled={month >= last}
            onClick={() => open(move(month, 1))}
          >
            <ChevronRight size={20} />
          </button>
        </div>
        <ViewSwitch name="daily" calendar />
      </div>
      <p className="calTotals">
        {t("rep_records")} <strong>{inMonth.length}</strong> · {t("rep_sold")}{" "}
        <strong>{inMonth.reduce((n, r) => n + (r.sold ?? 0), 0)}</strong> ·{" "}
        {t("rep_revenue")} <strong>{inr(lang, revenue(inMonth))}</strong>
      </p>
      <div className="calGrid">
        {days.slice(0, 7).map((_, i) => (
          <span key={i} className="calHead" aria-hidden="true">
            {/* 1 January 2024 was a Monday. */}
            <span>{text("2024-01-0" + (i + 1), { weekday: "short" })}</span>
            {/* Phones: Indian-language names only fit in their short form. */}
            <span>
              {text("2024-01-0" + (i + 1), {
                weekday: lang.startsWith("en") ? "short" : "narrow",
              })}
            </span>
          </span>
        ))}
        {days.map((d, i) => {
          const list = byDay.get(d) ?? [],
            closed = list.every((r) => r.status === "closed"),
            sum = revenue(list),
            money = inr(lang, Math.round(sum));
          return (
            <button
              type="button"
              key={d}
              className={
                "calDay" +
                (list.length ? (closed ? " closed" : " open") : "") +
                (d === today ? " today" : "")
              }
              style={i ? undefined : { gridColumn: offset + 1 }}
              aria-pressed={d === day}
              aria-current={d === today ? "date" : undefined}
              disabled={d > today && !list.length}
              aria-label={[
                full(d),
                ...(list.length
                  ? [
                      sum > 0 ? inr(lang, sum) : "",
                      t(closed ? "day_closed" : "dash_notClosed"),
                    ].filter(Boolean)
                  : []),
              ].join(" · ")}
              onClick={() => go({ month, day: d })}
            >
              <b>{Number(d.slice(8))}</b>
              {sum > 0 && (
                <span className="calMoney">
                  <span>{money}</span>
                  {/* Phones: short form once the amount is five digits. */}
                  <span>
                    {sum >= 10000 ? "₹" + (sum / 1000).toFixed(1) + "k" : money}
                  </span>
                </span>
              )}
              <span className="calDots">
                {list.slice(0, 4).map((r) => (
                  <i
                    key={r.id}
                    className={r.status === "closed" ? "closed" : ""}
                  />
                ))}
              </span>
            </button>
          );
        })}
      </div>
      <p className="calKey">
        <i className="closed" /> {t("day_closed")}
        <i /> {t("dash_notClosed")}
      </p>
      {day && (
        <section className="calChosen">
          <h3>{full(day)}</h3>
          {chosen.length ? (
            <div className="linkTiles">
              {chosen.map((r) => (
                <RecordLink key={r.id} to={"daily/" + r.id}>
                  <strong>{r.name}</strong>
                  <small
                    className={
                      "recordState " + (r.status === "closed" ? "good" : "warn")
                    }
                  >
                    {t("day_" + r.status)}
                  </small>
                  <small>
                    {t("issuedQty")} {r.issued ?? 0}
                    {r.sold != null && " · " + t("rep_sold") + " " + r.sold}
                  </small>
                  {r.revenue != null && (
                    <strong>{inr(lang, r.revenue / 100)}</strong>
                  )}
                </RecordLink>
              ))}
            </div>
          ) : (
            <p>{t("cal_none")}</p>
          )}
        </section>
      )}
    </div>
  );
}
