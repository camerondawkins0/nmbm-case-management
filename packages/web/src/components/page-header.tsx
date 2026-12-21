// The top of every page: the title, the page's own buttons on the title's
// line, and one line on what the page is for or whose it is. One component
// so the title, the line under it and the start of the work sit at the same
// place whichever page you open, with or without buttons.
export function PageHeader({
  title,
  intro,
  actions,
  children,
}: {
  title: React.ReactNode;
  /** What the page is for, or the particulars of what it shows. */
  intro?: React.ReactNode;
  /** Status, then buttons. */
  actions?: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <header className="ds-page-header">
      <div className="ds-page-header__row">
        <h1 className="ds-display">{title}</h1>
        {actions && <div className="ds-page-header__actions">{actions}</div>}
      </div>
      {intro && <div className="ds-page-intro">{intro}</div>}
      {children}
    </header>
  );
}
