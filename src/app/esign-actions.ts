"use server";
import { revalidatePath } from "next/cache";
import { db } from "@/lib/db";
import { contactScope, requireUser, type SessionUser } from "@/lib/auth";
import { AGENCY_FEE, MAX_FEE } from "@/lib/fees";
import { SIGN_KINDS, MAX_SIGN_PDF_BYTES, MAX_SIGN_PAGES, cleanTitle, readMarks } from "@/lib/esign-status";
import { pdfPageCount, stampMarks } from "@/lib/esign-stamp";
import { cancelSignRequest, refreshSignRequest, remindSignRequest, sendFeeDisclosure, sendForSignature } from "@/lib/esign";
import { sniffMatches } from "@/lib/documents";
import type { FormState } from "@/components/ActionForm";

const s = (f: FormData, k: string) => String(f.get(k) ?? "").trim();

/** Only the client's own agent, or the owner, may send their documents or change a request. */
async function owned(u: SessionUser, contactId: string) {
  return db.contact.findFirst({ where: { id: contactId, ...contactScope(u) }, select: { id: true } });
}
async function ownedRequest(u: SessionUser, id: string) {
  return db.signRequest.findFirst({ where: { id, contact: contactScope(u) }, select: { id: true, contactId: true } });
}

export async function sendFeeDisclosureForSignature(_: FormState, f: FormData): Promise<FormState> {
  const u = await requireUser();
  const c = await owned(u, s(f, "contactId"));
  if (!c) return { error: "Client not found." };
  const asked = s(f, "amount") ? Number(s(f, "amount")) : AGENCY_FEE;
  if (!Number.isFinite(asked) || asked <= 0 || asked > MAX_FEE) return { error: `Enter a fee between $1 and $${MAX_FEE}.` };
  const done = await sendFeeDisclosure(u, c.id, Math.round(asked * 100) / 100);
  revalidatePath(`/contacts/${c.id}`);
  return done;
}

/**
 * Sends a PDF the agent picked. `marks` holds the spots they clicked for the signature, initials and date. With no
 * spots, SignWell adds a signature page after the last page.
 */
export async function sendPdfForSignature(_: FormState, f: FormData): Promise<FormState> {
  const u = await requireUser();
  const c = await owned(u, s(f, "contactId"));
  if (!c) return { error: "Client not found." };
  const title = cleanTitle(s(f, "title"));
  if (title.length < 3) return { error: "Give the document a short name the client will recognize." };
  const kind = (SIGN_KINDS as readonly string[]).includes(s(f, "kind")) ? s(f, "kind") : SIGN_KINDS[0];
  const file = f.get("file");
  if (!(file instanceof File) || file.size === 0) return { error: "Choose a PDF first." };
  if (file.size > MAX_SIGN_PDF_BYTES) return { error: "That PDF is over 10 MB. Compress it or split it in two." };
  let pdf: Uint8Array = new Uint8Array(await file.arrayBuffer());
  if (!sniffMatches("application/pdf", pdf)) return { error: "Only PDF files can be sent for signature." };
  const pages = await pdfPageCount(pdf);
  if (!pages) return { error: "This PDF is locked or damaged. Open it, print it to a new PDF, and send that one." };
  if (pages > MAX_SIGN_PAGES) return { error: `That PDF has ${pages} pages. The most that can be sent is ${MAX_SIGN_PAGES}.` };
  let raw: unknown = [];
  try { raw = JSON.parse(s(f, "marks") || "[]"); } catch { return { error: "The signing spots could not be read. Place them again." }; }
  const marks = readMarks(raw, pages);
  if (!marks) return { error: "The signing spots could not be read. Place them again." };
  if (marks.length && !marks.some((m) => m.type === "signature")) return { error: "Place at least one signature." };
  if (marks.length) {
    try { pdf = await stampMarks(pdf, marks); } catch (e) { console.error("Could not place signing spots", e); return { error: "The signing spots could not be put on this PDF. Print it to a new PDF and try again." }; }
  }
  const done = await sendForSignature(u, c.id, { title, kind, pdf, hasTags: marks.length > 0 });
  revalidatePath(`/contacts/${c.id}`);
  return done;
}

export async function remindSignature(_: FormState, f: FormData): Promise<FormState> {
  const u = await requireUser();
  const r = await ownedRequest(u, s(f, "requestId"));
  if (!r) return { error: "Not found." };
  const done = await remindSignRequest(u, r.id);
  revalidatePath(`/contacts/${r.contactId}`);
  return done;
}

export async function cancelSignature(_: FormState, f: FormData): Promise<FormState> {
  const u = await requireUser();
  const r = await ownedRequest(u, s(f, "requestId"));
  if (!r) return { error: "Not found." };
  const done = await cancelSignRequest(u, r.id);
  revalidatePath(`/contacts/${r.contactId}`);
  return done;
}

/** Looks the document up at SignWell now, for when the automatic update has not arrived. */
export async function checkSignature(_: FormState, f: FormData): Promise<FormState> {
  const u = await requireUser();
  const r = await ownedRequest(u, s(f, "requestId"));
  if (!r) return { error: "Not found." };
  const changed = await refreshSignRequest({ id: r.id });
  revalidatePath(`/contacts/${r.contactId}`);
  return { ok: changed ? "Updated." : "No change yet." };
}
