import { DOCUMENT_CONTENT_TYPES, DOCUMENT_MAX_BYTES } from "@nmbm/shared";
import { api, apiFile, ApiError } from "./api.js";
import type { SignedUpload } from "./types.js";

// Uploading a file to a client's record and fetching one to view
// (components/document-viewer.tsx), for the Documents section and for anything else that keeps a file there (a receipt).

type UploadStart = { documentId: string; upload: SignedUpload };

// Not through api(): this goes to storage, not to the app, and must
// carry exactly the headers the link was signed with.
export async function putFile(upload: SignedUpload, file: File) {
  const put = await fetch(upload.url, { method: upload.method, headers: upload.headers, body: file });
  if (!put.ok) throw new ApiError(put.status, "The upload didn't go through. Try again.");
}

// Some browsers report no type for an iPhone photo, which would turn
// away the most common upload there is. Only HEIC gets the fallback;
// anything else without a type is refused as before.
export function contentTypeOf(file: File) {
  if (!file.type && /\.hei[cf]$/i.test(file.name)) return "image/heic";
  return file.type;
}

// Checked here only so the worker hears it before waiting on an
// upload; the server and the signed link enforce both regardless.
export function fileProblem(file: File | null) {
  if (!file) return null;
  if (!(DOCUMENT_CONTENT_TYPES as readonly string[]).includes(contentTypeOf(file))) return "Upload a PDF or a photo (JPEG, PNG, HEIC or WebP).";
  return file.size > DOCUMENT_MAX_BYTES ? "Files can be up to 10 MB." : null;
}

/** Puts a file on the client's record, and returns the document's id. */
export async function uploadDocument(participantId: string, file: File, description: string, consentId?: string) {
  const start = await api<UploadStart>(`/api/participants/${participantId}/documents`, {
    method: "POST",
    body: JSON.stringify({
      filename: file.name,
      contentType: contentTypeOf(file),
      sizeBytes: file.size,
      description,
      ...(consentId ? { consentId } : {}),
    }),
  });
  await putFile(start.upload, file);
  await api(`/api/documents/${start.documentId}/confirm`, { method: "POST" });
  return start.documentId;
}

/**
 * The document itself, from the app's own address. Each call is an opening
 * in the audit log, so fetch once and keep it for as long as it's on screen.
 */
export function fetchDocument(id: string, signal?: AbortSignal) {
  return apiFile(`/api/documents/${id}/file`, { signal });
}
