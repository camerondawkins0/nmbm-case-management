import type { ReactNode } from "react";
import { Link } from "react-router-dom";

// Where a page sits, for the pages that sit under another: a note under
// its client's record, a cohort under Programs. The side navigation says
// which area you're in; this says how you got this deep, and is the way
// back up a level without the browser's Back, which after a shared link
// or a reload goes somewhere else. Top-level pages don't carry one: the
// navigation already names them, and a single crumb says nothing.
export type Crumb = { label: ReactNode; to?: string };

export function Breadcrumbs({ trail }: { trail: Crumb[] }) {
  return (
    <nav aria-label="Breadcrumb" className="ds-crumbs">
      <ol>
        {trail.map((crumb, i) => {
          const last = i === trail.length - 1;
          return (
            <li key={i}>
              {!last && crumb.to ? (
                <Link to={crumb.to}>{crumb.label}</Link>
              ) : (
                <span aria-current={last ? "page" : undefined}>{crumb.label}</span>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
