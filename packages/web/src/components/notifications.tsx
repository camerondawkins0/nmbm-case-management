import { useEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import type { NotificationFeed, NotificationItem } from "@nmbm/shared";
import { formatWhen } from "./dates.js";
import { NavIcon } from "./nav-icons.js";

const POPUP_MS = 10_000;

/** The bell: in the side navigation, and in the bar at the top on a phone. */
export function BellButton({
  unread,
  open,
  onToggle,
  panelId,
  compact = false,
  title,
}: {
  unread: number;
  open: boolean;
  onToggle: () => void;
  panelId: string;
  compact?: boolean;
  title?: string;
}) {
  return (
    <button
      type="button"
      data-bell
      aria-expanded={open}
      aria-controls={panelId}
      aria-label={unread > 0 ? `Notifications, ${unread} unread` : "Notifications"}
      title={title}
      onClick={onToggle}
      className={compact ? "ds-side__button ds-bell" : "ds-side__link ds-bell"}
    >
      <span className="ds-bell__icon">
        <NavIcon name="bell" />
        {unread > 0 && <span className="ds-bell__dot" aria-hidden="true" />}
      </span>
      {!compact && <span className="ds-side__text">Notifications</span>}
      {!compact && unread > 0 && (
        <span className="ds-bell__count" aria-hidden="true">
          {unread > 99 ? "99+" : unread}
        </span>
      )}
    </button>
  );
}

// One panel for both bells. A disclosure like the account panel: it closes
// on Escape, a click or focus outside, and when the page changes.
export function NotificationsPanel({
  id,
  open,
  onClose,
  feed,
  markRead,
}: {
  id: string;
  open: boolean;
  onClose: () => void;
  feed: NotificationFeed;
  markRead: (ids?: string[]) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const { pathname, search } = useLocation();
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => close.current(), [pathname, search]);

  useEffect(() => {
    if (!open) return;
    root.current?.focus();
    const outside = (e: Event) => {
      const target = e.target as Element;
      if (!root.current?.contains(target) && !target.closest?.("[data-bell]")) close.current();
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      close.current();
      // Whichever bell is on screen: the other is hidden at this width.
      [...document.querySelectorAll<HTMLElement>("[data-bell]")].find((b) => b.offsetParent !== null)?.focus();
    };
    document.addEventListener("mousedown", outside);
    document.addEventListener("focusin", outside);
    document.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("mousedown", outside);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("keydown", escape, true);
    };
  }, [open]);

  return (
    <div ref={root} id={id} hidden={!open} tabIndex={-1} role="region" aria-label="Notifications" className="ds-notices print:hidden">
      <div className="ds-notices__head">
        <h2 className="ds-section-heading">Notifications</h2>
        {feed.unread > 0 && (
          <button type="button" onClick={() => markRead()} className="nmbm-btn nmbm-btn--quiet nmbm-btn--sm">
            Mark all as read
          </button>
        )}
      </div>
      {feed.items.length === 0 ? (
        <p className="ds-notices__empty">Nothing needs you right now. New ones show up here as they happen.</p>
      ) : (
        <ul className="ds-notices__list">
          {feed.items.map((item) => (
            <li key={item.id}>
              <Link
                to={item.href}
                onClick={() => {
                  if (!item.read) markRead([item.id]);
                  onClose();
                }}
                className={`ds-notice${item.read ? "" : " is-unread"}`}
              >
                <span className="ds-notice__title">
                  {!item.read && <span className="nmbm-sr">Unread: </span>}
                  {item.title}
                </span>
                {item.detail && <span className="ds-notice__detail">{item.detail}</span>}
                <time className="ds-notice__when ds-num" dateTime={item.createdAt}>
                  {formatWhen(item.createdAt)}
                </time>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// Word of what just arrived, in the corner, for a few seconds. It never
// takes focus, so it can't interrupt somebody typing, and it waits while
// the pointer or the keyboard is on it. The bell keeps what it said.
export function NotificationPopup({
  items,
  onClose,
  onOpenAll,
  markRead,
}: {
  items: NotificationItem[];
  onClose: () => void;
  onOpenAll: () => void;
  markRead: (ids?: string[]) => void;
}) {
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (items.length === 0 || held) return;
    const timer = window.setTimeout(onClose, POPUP_MS);
    return () => window.clearTimeout(timer);
  }, [items, held, onClose]);
  // Gone means nothing is holding it, whatever the pointer last did.
  useEffect(() => {
    if (items.length === 0) setHeld(false);
  }, [items]);

  const [first] = items;
  return (
    // Always on the page: a screen reader only announces a change inside a
    // live region that was already there.
    <div role="status" className="ds-popup-region print:hidden">
      {first && (
        <div
          className="ds-popup"
          onMouseEnter={() => setHeld(true)}
          onMouseLeave={() => setHeld(false)}
          onFocus={() => setHeld(true)}
          onBlur={() => setHeld(false)}
        >
          <NavIcon name="bell" />
          <div className="ds-popup__body">
            {items.length === 1 ? (
              <Link
                to={first.href}
                onClick={() => {
                  markRead([first.id]);
                  onClose();
                }}
                className="ds-popup__link"
              >
                <span className="ds-notice__title">{first.title}</span>
                {first.detail && <span className="ds-notice__detail">{first.detail}</span>}
              </Link>
            ) : (
              <button
                type="button"
                data-bell
                onClick={() => {
                  onClose();
                  onOpenAll();
                }}
                className="ds-popup__link"
              >
                <span className="ds-notice__title">{items.length} new notifications</span>
                <span className="ds-notice__detail">Open the list</span>
              </button>
            )}
          </div>
          <button type="button" onClick={onClose} className="ds-side__button" aria-label="Dismiss">
            <NavIcon name="close" />
          </button>
        </div>
      )}
    </div>
  );
}
