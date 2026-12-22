import { useEffect, useRef } from "react";
import { NavIcon } from "./nav-icons.js";

// A native modal dialog, as the note review uses: focus stays inside it,
// Escape closes it, the page behind can't be clicked. Mounted to open,
// unmounted to close.
export function Dialog({
  title,
  description,
  onClose,
  children,
  labelId,
  viewer = false,
}: {
  title: React.ReactNode;
  description?: React.ReactNode;
  onClose: () => void;
  children: React.ReactNode;
  labelId: string;
  /** As big as the window allows, for reading a document. */
  viewer?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      className={viewer ? "ds-dialog ds-dialog--viewer" : "ds-dialog"}
      aria-labelledby={labelId}
      onClose={onClose}
      onClick={(e) => {
        if (e.target === ref.current) ref.current?.close();
      }}
    >
      <div className="ds-dialog__box">
        <div className="ds-dialog__head">
          <div className="min-w-0">
            <h2 id={labelId} className="ds-section-heading">
              {title}
            </h2>
            {description && <p className="mt-1 text-xs text-ds-muted">{description}</p>}
          </div>
          <button type="button" className="ds-side__button" onClick={() => ref.current?.close()}>
            <NavIcon name="close" />
            <span className="nmbm-sr">Close</span>
          </button>
        </div>
        <div className="ds-dialog__body mt-3">{children}</div>
      </div>
    </dialog>
  );
}
