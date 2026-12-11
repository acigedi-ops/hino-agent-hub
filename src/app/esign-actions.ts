"use server";
import { revalidatePath } from "next/cache";
import { db } from "@/lib/db";
import { contactScope, requireUser, type SessionUser } from "@/lib/auth";
import { AGENCY_FEE, MAX_FEE } from "@/lib/fees";
import { SIGN_KINDS, MAX_SIGN_PDF_BYTES, cleanTitle } from "@/lib/esign-status";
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
  const pdf = new Uint8Array(await file.arrayBuffer());
  if (!sniffMatches("application/pdf", pdf)) return { error: "Only PDF files can be sent for signature." };
  const done = await sendForSignature(u, c.id, { title, kind, pdf, hasTags: false });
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
