import "server-only";
import { readFile } from "fs/promises";
import path from "path";
import { db } from "@/lib/db";
import type { SessionUser } from "@/lib/auth";
import { normalizeEmail } from "@/lib/contacts";
import { REQUIRED_DOCS, standardName } from "@/lib/documents";
import { feeDisclosurePdf } from "@/lib/fee-disclosure";
import { logActivity } from "@/lib/ops";
import { pushDocumentsQuietly } from "@/lib/ezlynx-sync";
import { today } from "@/lib/tasks";
import { FEE_DISCLOSURE_TITLE, SIGN_DAYS, finalStatus, isOpen, signEmail } from "@/lib/esign-status";
import { cancelSignDocument, createSignDocument, ensureHook, remindSigner, signDocumentStatus, signedPdf } from "@/lib/signwell";

/** Sending documents to clients to sign by email, and filing the signed copy when it comes back. */

type Sendable = { title: string; kind: string; pdf: Uint8Array; hasTags: boolean };

export async function sendForSignature(u: SessionUser, contactId: string, d: Sendable): Promise<{ error: string } | { ok: string }> {
  const c = await db.contact.findUnique({ where: { id: contactId }, select: { id: true, fullName: true, email: true, agent: { select: { name: true } } } });
  if (!c) return { error: "Client not found." };
  const email = normalizeEmail(c.email);
  if (!email) return { error: "This client has no email address. Add it on the intake form, then send again." };
  // A second tap, or two agents at once, must not email the client the same document twice.
  const same = await db.signRequest.findFirst({ where: { contactId: c.id, title: d.title, status: { in: ["SENT", "VIEWED"] } }, select: { id: true } });
  if (same) return { error: `"${d.title}" is already out for signature. Cancel it below before sending it again.` };

  const mail = signEmail({ title: d.title, client: c.fullName, agent: c.agent.name });
  const made = await createSignDocument({
    title: d.title, pdf: d.pdf, fileName: `${d.title}.pdf`, signerName: c.fullName, signerEmail: email, ...mail,
    fromName: `${u.name}, Rhino Insurance`, expiresInDays: SIGN_DAYS, hubRequestRef: c.id, hasTags: d.hasTags,
  });
  if ("error" in made) return made;
  await db.signRequest.create({ data: { contactId: c.id, sentById: u.id, title: d.title, kind: d.kind, signerName: c.fullName, signerEmail: email, externalId: made.id, testMode: made.testMode } });
  await logActivity(c.id, u.id, "esign", `Sent for signature: ${d.title} to ${email}${made.testMode ? " (test mode)" : ""}`);
  await ensureHook().catch((e) => console.error("SignWell hook setup failed", e));
  return { ok: `Sent to ${email}. ${made.testMode ? "This was a test: it is not legally binding." : "The signed copy will be filed here when they sign."}` };
}

/** The fee disclosure with the client's name and the fee filled in, and a place for them to sign. */
export async function sendFeeDisclosure(u: SessionUser, contactId: string, amount: number) {
  const c = await db.contact.findUnique({ where: { id: contactId }, select: { fullName: true, agent: { select: { name: true } } } });
  if (!c) return { error: "Client not found." };
  const logo = await readFile(path.join(process.cwd(), "public/brand/rhino-logo-cropped.png")).catch(() => undefined);
  const date = today().toLocaleDateString("en-US", { timeZone: "UTC", month: "2-digit", day: "2-digit", year: "numeric" });
  const pdf = await feeDisclosurePdf({ client: c.fullName, agent: c.agent.name, date, amount, logo, esign: true });
  return sendForSignature(u, contactId, { title: FEE_DISCLOSURE_TITLE, kind: REQUIRED_DOCS[3], pdf, hasTags: true });
}

const followUp = (r: { id: string; contactId: string }, assigneeId: string, title: string) =>
  db.task.upsert({ where: { autoKey: `esign:${r.id}` }, update: {}, create: { kind: "manual", title, dueOn: today(), assigneeId, contactId: r.contactId, autoKey: `esign:${r.id}` } });

/**
 * Asks SignWell where a document stands and brings the hub up to date. When it is signed, the signed PDF is filed in the
 * client's Documents once. Returns the contact to refresh, or null when nothing changed.
 */
export async function refreshSignRequest(where: { id: string } | { externalId: string }): Promise<string | null> {
  const r = await db.signRequest.findUnique({ where, include: { contact: { select: { fullName: true, agentId: true } } } });
  if (!r || !isOpen(r.status)) return null;
  const now = await signDocumentStatus(r.externalId);
  if ("error" in now) {
    if (!now.gone) return null;
    await db.signRequest.updateMany({ where: { id: r.id, status: { in: ["SENT", "VIEWED"] } }, data: { status: "CANCELLED", closedAt: new Date() } });
    return r.contactId;
  }
  const final = finalStatus(now.status);
  if (!final) return null;

  if (final !== "SIGNED") {
    const closed = await db.signRequest.updateMany({ where: { id: r.id, status: { in: ["SENT", "VIEWED"] } }, data: { status: final, closedAt: new Date() } });
    if (!closed.count) return null;
    const word = final === "DECLINED" ? "declined to sign" : final === "EXPIRED" ? "did not sign in time" : "no longer needs to sign";
    await logActivity(r.contactId, r.sentById, "esign", `${r.signerName} ${word}: ${r.title}`);
    if (final !== "CANCELLED") await followUp(r, r.contact.agentId, `${r.signerName} ${word} the ${r.title}. Call them.`);
    return r.contactId;
  }

  // The file is fetched before anything is marked, so a failed download is simply tried again on the next look.
  const pdf = await signedPdf(r.externalId);
  if ("error" in pdf) { console.error("Signed PDF not filed yet", r.id, pdf.error); return null; }
  // A test signature is not a real one, so it must not tick the client's required documents.
  const kind = r.testMode ? "Other" : r.kind;
  const about = kind === r.kind && (REQUIRED_DOCS as readonly string[]).includes(kind) ? r.contact.fullName : `${r.testMode ? "TEST " : ""}${r.title} - ${r.contact.fullName}`;
  const filename = standardName(kind, about, "application/pdf");
  const filed = await db.$transaction(async (tx) => {
    const claimed = await tx.signRequest.updateMany({ where: { id: r.id, status: { in: ["SENT", "VIEWED"] } }, data: { status: "SIGNED", signedAt: new Date() } });
    if (!claimed.count) return false;
    const doc = await tx.document.create({ data: { contactId: r.contactId, uploadedById: r.sentById, kind, filename, mimeType: "application/pdf", size: pdf.length, data: pdf }, select: { id: true } });
    await tx.signRequest.update({ where: { id: r.id }, data: { documentId: doc.id } });
    return true;
  });
  if (!filed) return null;
  await logActivity(r.contactId, r.sentById, "esign", `${r.signerName} signed: ${r.title}. Signed copy filed (${filename})`);
  await followUp(r, r.contact.agentId, `${r.signerName} signed the ${r.title}. The signed copy is in their file.`);
  await pushDocumentsQuietly(r.contactId);
  return r.contactId;
}

/** The client opened the email's link. */
export async function markViewed(externalId: string): Promise<string | null> {
  const r = await db.signRequest.findUnique({ where: { externalId }, select: { id: true, contactId: true } });
  if (!r) return null;
  const n = await db.signRequest.updateMany({ where: { id: r.id, status: "SENT" }, data: { status: "VIEWED", viewedAt: new Date() } });
  return n.count ? r.contactId : null;
}

export async function remindSignRequest(u: SessionUser, id: string): Promise<{ error: string } | { ok: string }> {
  const r = await db.signRequest.findUnique({ where: { id } });
  if (!r || !isOpen(r.status)) return { error: "That document is no longer waiting for a signature." };
  if (r.remindedAt && Date.now() - r.remindedAt.getTime() < 20 * 36e5) return { error: "A reminder already went out in the last day." };
  const why = await remindSigner(r.externalId);
  if (why) return { error: why };
  await db.signRequest.update({ where: { id: r.id }, data: { remindedAt: new Date() } });
  await logActivity(r.contactId, u.id, "esign", `Reminder sent to sign: ${r.title}`);
  return { ok: `Reminder sent to ${r.signerEmail}.` };
}

export async function cancelSignRequest(u: SessionUser, id: string): Promise<{ error: string } | { ok: string }> {
  const r = await db.signRequest.findUnique({ where: { id } });
  if (!r || !isOpen(r.status)) return { error: "That document is no longer waiting for a signature." };
  // They may have signed a moment ago. Then the signed copy is kept and nothing is cancelled.
  if (await refreshSignRequest({ id })) return { error: "This document just changed. Look at its status below." };
  const why = await cancelSignDocument(r.externalId);
  if (why) return { error: why };
  const n = await db.signRequest.updateMany({ where: { id: r.id, status: { in: ["SENT", "VIEWED"] } }, data: { status: "CANCELLED", closedAt: new Date() } });
  if (n.count) await logActivity(r.contactId, u.id, "esign", `Signature request cancelled: ${r.title}`);
  return { ok: "Cancelled. The client's link no longer works." };
}
