import { useEffect, useRef } from "react";
import { SlidingIndicator } from "./sliding-indicator.js";

export type TabDef = { id: string; label: string; badge?: React.ReactNode };

// Tabs as the ARIA pattern has them: arrow keys, Home and End move between
// tabs and open the one they land on, and only the open tab is in the Tab
// order, so the keyboard reaches the panel in one press, not one per tab.
export function TabList({
  tabs,
  active,
  onChange,
  idPrefix,
  label,
}: {
  tabs: TabDef[];
  active: string;
  onChange: (id: string) => void;
  idPrefix: string;
  label: string;
}) {
  const refs = useRef<Record<string, HTMLButtonElement | null>>({});
  const strip = useRef<HTMLDivElement>(null);

  // On a narrow screen the strip scrolls sideways with no scrollbar, so
  // it says which ends have more tabs past them (the stylesheet fades
  // those edges), and brings the open tab into view: one opened from a
  // link or by the arrow keys can otherwise be off the edge.
  useEffect(() => {
    const el = strip.current;
    if (!el) return;
    const mark = () => {
      const start = el.scrollLeft > 1;
      const end = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
      const more = start && end ? "both" : start ? "start" : end ? "end" : null;
      if (more) el.dataset.more = more;
      else delete el.dataset.more;
    };
    mark();
    el.addEventListener("scroll", mark, { passive: true });
    const observer = new ResizeObserver(mark);
    observer.observe(el);
    return () => {
      el.removeEventListener("scroll", mark);
      observer.disconnect();
    };
  }, []);

  useEffect(() => {
    const el = strip.current;
    const tab = refs.current[active];
    if (!el || !tab || el.scrollWidth <= el.clientWidth) return;
    // Set by hand rather than scrollIntoView, which can also scroll the page.
    const left = tab.getBoundingClientRect().left - el.getBoundingClientRect().left + el.scrollLeft;
    const pad = 40;
    if (left - pad < el.scrollLeft) el.scrollLeft = Math.max(0, left - pad);
    else if (left + tab.offsetWidth + pad > el.scrollLeft + el.clientWidth)
      el.scrollLeft = left + tab.offsetWidth + pad - el.clientWidth;
  }, [active]);

  function onKeyDown(e: React.KeyboardEvent) {
    const i = tabs.findIndex((t) => t.id === active);
    const next =
      e.key === "ArrowRight" ? (i + 1) % tabs.length
      : e.key === "ArrowLeft" ? (i - 1 + tabs.length) % tabs.length
      : e.key === "Home" ? 0
      : e.key === "End" ? tabs.length - 1
      : null;
    if (next === null) return;
    e.preventDefault();
    onChange(tabs[next].id);
    refs.current[tabs[next].id]?.focus();
  }

  return (
    <div ref={strip} className="ds-tabs" role="tablist" aria-label={label} onKeyDown={onKeyDown}>
      {tabs.map((t) => (
        <button
          key={t.id}
          ref={(el) => {
            refs.current[t.id] = el;
          }}
          type="button"
          role="tab"
          id={`${idPrefix}-tab-${t.id}`}
          aria-selected={t.id === active}
          aria-controls={`${idPrefix}-panel-${t.id}`}
          tabIndex={t.id === active ? 0 : -1}
          onClick={() => onChange(t.id)}
          className="ds-tab"
        >
          {t.label}
          {t.badge}
        </button>
      ))}
      <SlidingIndicator selector='[aria-selected="true"]' axis="x" className="ds-tabs__indicator" />
    </div>
  );
}

// Every panel stays mounted and the closed ones are hidden, so a note half
// written on one tab is still there after a look at another.
export function TabPanel({
  id,
  active,
  idPrefix,
  children,
}: {
  id: string;
  active: string;
  idPrefix: string;
  children: React.ReactNode;
}) {
  return (
    <div
      role="tabpanel"
      id={`${idPrefix}-panel-${id}`}
      aria-labelledby={`${idPrefix}-tab-${id}`}
      hidden={id !== active}
      tabIndex={0}
      className="ds-tabpanel"
    >
      {children}
    </div>
  );
}
