import { useEffect, useRef, useState } from "react";
import { ApiError, type FetchedFile } from "../lib/api.js";
import { fetchDocument } from "../lib/documents.js";
import type { Pdf, PdfPage } from "../lib/pdf.js";
import { Dialog } from "./dialog.js";

const ZOOMS = [1, 1.5, 2, 3];
// A page at 100% stays a comfortable reading width on a wide screen.
const PAGE_WIDTH = 860;
// The padding around the pages (--space-3, both sides).
const MARGIN = 24;
// iPhones refuse to draw a canvas with more pixels than this.
const MAX_PIXELS = 16_000_000;

type Size = { width: number; height: number };

// A client's document, read without leaving the record. The file comes from
// the app itself, so no address of where it's kept is ever on screen.
export function DocumentViewer({ id, title, onClose }: { id: string; title: string; onClose: () => void }) {
  const [file, setFile] = useState<FetchedFile | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [pageCount, setPageCount] = useState<number | null>(null);
  const [zoom, setZoom] = useState(0);
  const stage = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState<Size | null>(null);

  useEffect(() => {
    const stop = new AbortController();
    fetchDocument(id, stop.signal).then(setFile, (e) => {
      if (!stop.signal.aborted) setProblem(e instanceof ApiError ? e.message : "Could not open the document. Try again.");
    });
    return () => stop.abort();
  }, [id]);

  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const watcher = new ResizeObserver(() => setRoom({ width: el.clientWidth - MARGIN, height: el.clientHeight - MARGIN }));
    watcher.observe(el);
    return () => watcher.disconnect();
  }, [problem]);

  function download() {
    if (!file) return;
    const url = URL.createObjectURL(file.blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = file.filename;
    a.click();
    URL.revokeObjectURL(url);
  }

  const shown = file && room && { file, room, zoom: ZOOMS[zoom], onProblem: setProblem };
  return (
    <Dialog viewer title={title} description={file && file.filename !== title ? file.filename : undefined} labelId="document-viewer-title" onClose={onClose}>
      <div className="ds-viewer__bar">
        <div className="ds-viewer__zoom">
          <button
            type="button"
            className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm"
            aria-label="Zoom out"
            disabled={!file || !!problem || zoom === 0}
            onClick={() => setZoom((z) => z - 1)}
          >
            −
          </button>
          <span className="ds-num ds-viewer__level text-xs" aria-live="polite">
            {ZOOMS[zoom] * 100}%
          </span>
          <button
            type="button"
            className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm"
            aria-label="Zoom in"
            disabled={!file || !!problem || zoom === ZOOMS.length - 1}
            onClick={() => setZoom((z) => z + 1)}
          >
            +
          </button>
          {pageCount !== null && (
            <span className="text-xs text-ds-muted">{pageCount === 1 ? "1 page" : `${pageCount} pages`}</span>
          )}
        </div>
        <button type="button" className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm" disabled={!file} onClick={download}>
          Download
        </button>
      </div>
      {problem ? (
        <p role="alert" className="nmbm-alert nmbm-alert--alert mt-3">
          {problem}
        </p>
      ) : (
        // Focusable, so the arrow keys scroll it.
        <div ref={stage} className="ds-viewer__stage" tabIndex={0} role="region" aria-label="Document">
          {!shown ? (
            <p className="p-3 text-sm text-ds-muted">Opening…</p>
          ) : shown.file.blob.type === "application/pdf" ? (
            <PdfPages {...shown} title={title} onPages={setPageCount} />
          ) : (
            <Photo {...shown} title={title} />
          )}
        </div>
      )}
    </Dialog>
  );
}

type Showing = { file: FetchedFile; title: string; room: Size; zoom: number; onProblem: (message: string) => void };

function Photo({ file, title, room, zoom, onProblem }: Showing) {
  const [url, setUrl] = useState<string | null>(null);
  const [natural, setNatural] = useState<Size | null>(null);
  useEffect(() => {
    const made = URL.createObjectURL(file.blob);
    setUrl(made);
    return () => URL.revokeObjectURL(made);
  }, [file]);
  if (!url) return null;
  // The whole photo at 100%, never blown up past its own size.
  const scale = natural ? Math.min(1, room.width / natural.width, room.height / natural.height) * zoom : 0;
  return (
    <div className="ds-viewer__pages">
      <img
        src={url}
        alt={title}
        className="max-w-none"
        style={natural ? { width: natural.width * scale, height: natural.height * scale } : { visibility: "hidden", width: 1 }}
        onLoad={(e) => setNatural({ width: e.currentTarget.naturalWidth, height: e.currentTarget.naturalHeight })}
        onError={() =>
          onProblem(
            /hei[cf]/.test(file.blob.type)
              ? "This is an iPhone photo (HEIC), which this browser can't show. Download it, or open it here in Safari."
              : "This photo can't be shown. The file may be damaged. You can still download it.",
          )
        }
      />
    </div>
  );
}

function PdfPages({ file, title, room, zoom, onProblem, onPages }: Showing & { onPages: (count: number) => void }) {
  const [pages, setPages] = useState<PdfPage[] | null>(null);

  useEffect(() => {
    let stopped = false;
    let close: (() => void) | undefined;
    (async () => {
      const [reader, data] = await Promise.all([import("../lib/pdf.js"), file.blob.arrayBuffer()]);
      if (stopped) return;
      const task = reader.openPdf(data);
      close = () => void task.destroy();
      try {
        const pdf: Pdf = await task.promise;
        const all = await Promise.all(Array.from({ length: pdf.numPages }, (_, i) => pdf.getPage(i + 1)));
        if (stopped) return;
        setPages(all);
        onPages(all.length);
      } catch (e) {
        if (stopped) return;
        onProblem(
          reader.isPasswordError(e)
            ? "This PDF is locked with a password. Download it to open it with the password."
            : "This PDF can't be shown. The file may be damaged. You can still download it.",
        );
      }
    })().catch(() => {
      // The reader itself didn't load: offline, or a page left open
      // through an update.
      if (!stopped) onProblem("The document viewer didn't load. Reload the page and try again.");
    });
    return () => {
      stopped = true;
      close?.();
    };
  }, [file, onPages, onProblem]);

  if (!pages) return <p className="p-3 text-sm text-ds-muted">Opening…</p>;
  const width = Math.min(room.width, PAGE_WIDTH) * zoom;
  return (
    <div className="ds-viewer__pages">
      {pages.map((page, i) => (
        <PageCanvas key={page.pageNumber} page={page} width={width} label={`${title}, page ${i + 1} of ${pages.length}`} />
      ))}
    </div>
  );
}

// One page, drawn while it's near the window and let go after: a long scan
// drawn all at once is more memory than a phone allows.
function PageCanvas({ page, width, label }: { page: PdfPage; width: number; label: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const natural = page.getViewport({ scale: 1 });
  const height = (width * natural.height) / natural.width;

  useEffect(() => {
    const watcher = new IntersectionObserver(([entry]) => setNear(entry.isIntersecting), {
      root: box.current!.closest(".ds-viewer__stage"),
      rootMargin: "100%",
    });
    watcher.observe(box.current!);
    return () => watcher.disconnect();
  }, []);

  useEffect(() => {
    const holder = box.current!;
    if (!near) return;
    const wanted = (width / natural.width) * (window.devicePixelRatio || 1);
    const most = Math.sqrt(MAX_PIXELS / (natural.width * natural.height));
    const viewport = page.getViewport({ scale: Math.min(wanted, most) });
    const canvas = document.createElement("canvas");
    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);
    const drawing = page.render({ canvas, viewport });
    // Swapped in once it's drawn, so zooming doesn't flash blank.
    drawing.promise.then(
      () => holder.replaceChildren(canvas),
      () => {
        // Canceled by a zoom or by scrolling on, or a page that can't be
        // drawn, which stays blank among the ones that can.
      },
    );
    return () => drawing.cancel();
  }, [near, page, width, natural.width, natural.height]);

  useEffect(() => {
    if (!near) box.current!.replaceChildren();
  }, [near]);

  return <div ref={box} className="ds-viewer__page" role="img" aria-label={label} style={{ width, height }} />;
}
