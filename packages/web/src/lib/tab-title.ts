import { useEffect } from "react";

const APP = document.title;

/**
 * Names the browser tab after the client a page is about, so two records
 * open side by side can be told apart. Their client ID, not their name: a
 * tab's title is kept in the browser's history, on a shared computer or
 * synced to somebody's own account, long after the page is closed. For the
 * same reason `page` never says what a form or note is about.
 *
 * The ID comes first because a narrow tab cuts the end off.
 */
export function useClientTab(clientId: string | null | undefined, page: string) {
  useEffect(() => {
    if (!clientId) return;
    document.title = `${clientId} · ${page}`;
    return () => {
      document.title = APP;
    };
  }, [clientId, page]);
}
