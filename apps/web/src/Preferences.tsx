import {
  Fragment,
  createContext,
  useContext,
  useState,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import {
  ArrowUp,
  ArrowDown,
  CalendarDays,
  LayoutGrid,
  List,
  Moon,
  Palette,
  Sun,
} from "lucide-react";
import { periods } from "../../../packages/shared/reports";
import { AskHost } from "./Ask";
import { periodLabels } from "./Period";
const charts = [
  "rep_salesTrend",
  "dash_productMix",
  "rep_profit",
  "dash_collection",
  "dash_calendar",
  "rep_fastProducts",
  "dash_slow",
  "dash_topStaff",
  "dash_wasteTrend",
  "dash_waste",
  "dash_expenses",
  "dash_stockNow",
];
// The first six are always on show, the rest are under "More analytics".
const onShow = (k: string) => charts.indexOf(k) < 6;
// A saved order keeps its place when a chart is added in an update.
export function chartOrder(saved: string[]) {
  const known = saved.filter((k) => charts.includes(k)),
    all = [...new Set([...known, ...charts])];
  return [...all.filter(onShow), ...all.filter((k) => !onShow(k))];
}
// Custom dates are picked on the dashboard itself, not as a starting choice.
const startPeriods = periods.filter((p) => p !== "custom");
// "clay" is the soft clay look from the Kulfi night clay design.
const themes = ["light", "dark", "clay"] as const;
type Theme = (typeof themes)[number];
const themeNames: Record<Theme, string> = {
  light: "theme_light",
  dark: "dark",
  clay: "theme_clay",
};
const defaults = {
  theme: "clay" as Theme,
  compact: true,
  larger: false,
  period: "month",
  order: charts,
  hidden: [] as string[],
  // Lists shown as a plain list; every other list is tiles.
  lists: [] as string[],
};
type Prefs = typeof defaults;
const Context = createContext({ prefs: defaults, save: (_p: Prefs) => {} });
export const usePreferences = () => useContext(Context);
export function Personalize({
  scope,
  children,
}: {
  scope: string;
  children: ReactNode;
}) {
  const key = "display:" + scope;
  const [prefs, set] = useState<Prefs>(() => {
    try {
      const p = JSON.parse(localStorage.getItem(key) || "null");
      if (p && Array.isArray(p.hidden) && Array.isArray(p.order)) {
        // Choices saved before Clay and tiles became the starting point have no
        // "lists": dark mode is kept, everyone else starts on the new look.
        const { dark, tiles: _, ...rest } = p;
        const current = Array.isArray(p.lists) && themes.includes(p.theme);
        return {
          ...rest,
          lists: current ? p.lists : [],
          theme: current
            ? p.theme
            : dark || p.theme === "dark"
              ? "dark"
              : defaults.theme,
          order: chartOrder(p.order),
          // A period that is no longer offered must not reset everything else.
          period: startPeriods.includes(p.period) ? p.period : defaults.period,
        };
      }
    } catch {}
    return defaults;
  });
  function save(p: Prefs) {
    localStorage.setItem(key, JSON.stringify(p));
    set(p);
  }
  return (
    <Context.Provider value={{ prefs, save }}>
      <div
        className={[
          "displayPrefs",
          { light: "", dark: "night", clay: "clay" }[prefs.theme],
          prefs.compact ? "" : "roomy",
          prefs.larger ? "larger" : "",
        ].join(" ")}
      >
        {children}
        <AskHost />
      </div>
    </Context.Provider>
  );
}
// Shows the given charts in the owner's order, without the hidden ones.
export function ChartGroup({ charts }: { charts: Record<string, ReactNode> }) {
  const { prefs } = usePreferences();
  const visible = prefs.order.filter(
    (k) => charts[k] && !prefs.hidden.includes(k),
  );
  if (!visible.length) return null;
  return (
    <div className="dashGrid">
      {visible.map((k) => (
        <Fragment key={k}>{charts[k]}</Fragment>
      ))}
    </div>
  );
}
const themeIcons = { light: Sun, dark: Moon, clay: Palette };
// Top bar: each tap goes to the next theme.
export function ThemeButton() {
  const { t } = useTranslation(),
    { prefs, save } = usePreferences();
  const Icon = themeIcons[prefs.theme],
    next = themes[(themes.indexOf(prefs.theme) + 1) % themes.length];
  const label = t("theme") + " · " + t(themeNames[prefs.theme]);
  return (
    <button
      type="button"
      className="themeButton"
      aria-label={label}
      title={label}
      onClick={() => {
        try {
          save({ ...prefs, theme: next });
        } catch {}
      }}
    >
      <Icon size={21} />
    </button>
  );
}
type View = "list" | "tile" | "calendar";
const viewIcons = { list: List, tile: LayoutGrid, calendar: CalendarDays };
// A page in calendar view is kept as "name:calendar".
const viewOf = (saved: string[], name: string): View =>
  saved.includes(name + ":calendar")
    ? "calendar"
    : saved.includes(name)
      ? "list"
      : "tile";
export const useView = (name: string) =>
  viewOf(usePreferences().prefs.lists, name);
export const useTiles = (name: string) => useView(name) === "tile";
// List or tiles (and a calendar where the page has one), remembered for each
// list on this device.
export function ViewSwitch({
  name,
  calendar = false,
}: {
  name: string;
  calendar?: boolean;
}) {
  const { t } = useTranslation(),
    { prefs, save } = usePreferences(),
    current = useView(name);
  const views: View[] = calendar
    ? ["list", "tile", "calendar"]
    : ["list", "tile"];
  return (
    <div className="viewSwitch" role="group" aria-label={t("view_as")}>
      {views.map((view) => {
        const Icon = viewIcons[view];
        return (
          <button
            type="button"
            key={view}
            aria-pressed={current === view}
            aria-label={t("view_" + view)}
            title={t("view_" + view)}
            onClick={() => {
              const lists = prefs.lists.filter(
                (x) => x !== name && x !== name + ":calendar",
              );
              if (view === "list") lists.push(name);
              if (view === "calendar") lists.push(name + ":calendar");
              try {
                save({ ...prefs, lists });
              } catch {}
            }}
          >
            <Icon size={18} />
          </button>
        );
      })}
    </div>
  );
}
// A simple list of links that can also be shown as tiles.
export function ViewList({
  name,
  children,
}: {
  name: string;
  children: ReactNode;
}) {
  const tiles = useTiles(name);
  return (
    <>
      <div className="viewBar">
        <ViewSwitch name={name} />
      </div>
      <div className={tiles ? "linkTiles" : undefined}>{children}</div>
    </>
  );
}
// Its own page: tapping a theme changes the app straight away.
export function ThemeSettings() {
  const { t } = useTranslation(),
    { prefs, save } = usePreferences();
  const [msg, show] = useState("");
  return (
    <section className="panel themePage">
      <h2>{t("theme")}</h2>
      <p>{t("localPrefs")}</p>
      <div className="themeChoices" role="radiogroup" aria-label={t("theme")}>
        {themes.map((k) => (
          <label key={k} className={"themeChoice pick-" + k}>
            <span className="themePreview" aria-hidden="true">
              <i />
              <i />
              <i />
              <b />
            </span>
            <span className="themeName">
              <input
                type="radio"
                name="theme"
                checked={prefs.theme === k}
                onChange={() => {
                  try {
                    save({ ...prefs, theme: k });
                    show("updated");
                  } catch {
                    show("failed");
                  }
                }}
              />{" "}
              {t(themeNames[k])}
            </span>
          </label>
        ))}
      </div>
      {msg && <p role="status">{t(msg)}</p>}
    </section>
  );
}
export function Preferences({
  appearance,
  combined = false,
}: {
  appearance: boolean;
  combined?: boolean;
}) {
  const { t } = useTranslation(),
    { prefs, save } = usePreferences();
  const [p, set] = useState(prefs),
    [msg, show] = useState("");
  const rows = p.order.map((k, i) => (
    <div className="prefRow" key={k}>
      <label>
        <input
          type="checkbox"
          checked={!p.hidden.includes(k)}
          onChange={(e) =>
            set({
              ...p,
              hidden: e.target.checked
                ? p.hidden.filter((x) => x !== k)
                : [...p.hidden, k],
            })
          }
        />{" "}
        {t(k)}
      </label>
      {[-1, 1].map((n) => (
        <button
          type="button"
          key={n}
          aria-label={t(n < 0 ? "moveUp" : "moveDown") + " " + t(k)}
          disabled={!p.order[i + n] || onShow(k) !== onShow(p.order[i + n])}
          onClick={() => {
            const order = p.order.slice();
            [order[i], order[i + n]] = [order[i + n], order[i]];
            set({ ...p, order });
            show("");
          }}
        >
          {n < 0 ? <ArrowUp size={18} /> : <ArrowDown size={18} />}
        </button>
      ))}
    </div>
  ));
  return (
    <form
      className="panel entry prefs"
      onChange={() => show("")}
      onSubmit={(e) => {
        e.preventDefault();
        try {
          // Theme and list views can change elsewhere while this page is open.
          save({ ...p, theme: prefs.theme, lists: prefs.lists });
          show("updated");
        } catch {
          show("failed");
        }
      }}
    >
      <h2>{t(appearance ? "appearance" : "dashboard")}</h2>
      <p>{t("localPrefs")}</p>
      {appearance && (
        <div className="displayOptions">
          {(["compact", "larger"] as const).map((k) => (
            <label key={k}>
              <input
                type="checkbox"
                checked={p[k]}
                onChange={(e) => set({ ...p, [k]: e.target.checked })}
              />{" "}
              {t(k)}
            </label>
          ))}
        </div>
      )}
      {(!appearance || combined) && (
        <>
          <label>
            {combined && t("dashboard") + " · "}
            {t("rep_period")}
            <select
              className="field"
              value={p.period}
              onChange={(e) => set({ ...p, period: e.target.value })}
            >
              {startPeriods.map((k) => (
                <option key={k} value={k}>
                  {t(periodLabels[k])}
                </option>
              ))}
            </select>
          </label>
          {combined ? (
            <details>
              <summary>
                {t("dashboard")} · {t("rep_chart")}
              </summary>
              {rows}
            </details>
          ) : (
            rows
          )}
        </>
      )}
      <button className="action">{t("save")}</button>
      {msg && <p role="status">{t(msg)}</p>}
    </form>
  );
}
