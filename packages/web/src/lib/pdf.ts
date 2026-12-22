/// <reference types="vite/client" />
import { getDocument, GlobalWorkerOptions, PasswordException, version } from "pdfjs-dist/legacy/build/pdf.mjs";
import workerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";

// PDF.js, the reader Firefox uses, drawing pages onto the app's own page.
// Not the browser's reader in a frame: Android has none, iPhones show a
// frame's first page only, and the app refuses to be framed at all.
//
// Imported only when a PDF is opened (it's bigger than the rest of the app
// put together). The legacy build, for phones a few years old.
GlobalWorkerOptions.workerSrc = workerUrl;

// Fonts and decoders a file may call for, put there by vite.config.ts.
const files = `/assets/pdfjs-${version}`;

export type Pdf = Awaited<ReturnType<typeof openPdf>["promise"]>;
export type PdfPage = Awaited<ReturnType<Pdf["getPage"]>>;

export function openPdf(data: ArrayBuffer) {
  return getDocument({
    data,
    cMapUrl: `${files}/cmaps/`,
    standardFontDataUrl: `${files}/standard_fonts/`,
    wasmUrl: `${files}/wasm/`,
    // The content security policy doesn't allow WebAssembly. The plain
    // JavaScript decoders do the same work, for the compression office
    // scanners use (JBIG2, JPEG 2000).
    useWasm: false,
  });
}

export function isPasswordError(e: unknown) {
  return e instanceof PasswordException;
}
