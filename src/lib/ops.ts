import "server-only";
import type { Contact } from "@prisma/client";
import { db } from "@/lib/db";
import type { SessionUser } from "@/lib/auth";
import { normalizeEmail, normalizePhone, parseDate, stageLabel } from "@/lib/contacts";
import { intakeSchema, isValidVin, type IntakeData } from "@/lib/intake";
import { cleanCode, newReferralCode } from "@/lib/referrals";
import { DOC_KINDS, DOC_TYPES, MAX_DOC_BYTES, sniffMatches, standardName } from "@/lib/documents";
import { vinPdf } from "@/lib/vin-pdf";
import { lookupVin } from "@/lib/vin";
import { addressLine, cleanState, cleanZip } from "@/lib/ezlynx-push";
import { pushDocumentsQuietly, pushQuietly, type PushResult } from "@/lib/ezlynx-sync";

/** The work behind the forms, shared with the assistant so both follow the same rules. */

export const logActivity = (contactId: string, userId: string, kind: string, text: string) =>
  db.activity.create({ data: { contactId, userId, kind, text } });

/** Finds an existing contact with the same phone or email, across all agents. */
export async function findDuplicate(phoneNorm: string | null, emailNorm: string | null, exceptId?: string) {
  const or = [phoneNorm && { phoneNorm }, emailNorm && { emailNorm }].filter(Boolean) as object[];
  if (!or.length) return null;
  return db.contact.findFirst({ where: { OR: or, NOT: exceptId ? { id: exceptId } : undefined }, include: { agent: true } });
}

export type NewContact = { fullName: string; phone?: string; email?: string; type?: string; leadSource?: string; priority?: string; agentId?: string; referralCode?: string; referralSourceId?: string; street?: string; city?: string; state?: string; zip?: string };

/**
 * Finds what a typed referral code belongs to: a client (their personal code) or a business on the Referral sources list.
 * Returns null when the code matches nothing.
 */
export async function findReferral(code: string) {
  const c = cleanCode(code);
  if (!c) return null;
  const person = await db.contact.findUnique({ where: { referralCode: c }, select: { id: true, fullName: true } });
  if (person) return { person, source: null };
  const source = await db.referralSource.findUnique({ where: { code: c }, select: { id: true, name: true } });
  return source ? { person: null, source } : null;
}

/** A new code for a business that no client and no other business already has. */
export async function newSourceCode(): Promise<string> {
  for (;;) {
    const code = newReferralCode();
    const [a, b] = await Promise.all([db.contact.findUnique({ where: { referralCode: code }, select: { id: true } }), db.referralSource.findUnique({ where: { code }, select: { id: true } })]);
    if (!a && !b) return code;
  }
}

export async function createContactCore(u: SessionUser, n: NewContact, opts: { allowNoPhoneOrEmail?: boolean } = {}): Promise<{ error: string } | { contact: Contact }> {
  const fullName = n.fullName.trim();
  const phone = (n.phone ?? "").trim();
  const email = (n.email ?? "").trim();
  if (fullName.length < 2) return { error: "Enter the person's or business's name." };
  const phoneNorm = normalizePhone(phone);
  const emailNorm = normalizeEmail(email);
  if (!phoneNorm && !emailNorm && !opts.allowNoPhoneOrEmail) return { error: "Enter a valid phone number or email so the hub can spot duplicates." };

  const dup = await findDuplicate(phoneNorm, emailNorm);
  if (dup) {
    return {
      error: dup.agentId === u.id || u.role === "ADMIN"
        ? `${dup.fullName} is already in the hub (${stageLabel(dup.stage)}, agent ${dup.agent.name}).`
        : `This person is already in the hub with ${dup.agent.name}. Message them or ask the owner before quoting.`,
    };
  }

  const street = (n.street ?? "").trim(), city = (n.city ?? "").trim();
  if (n.state?.trim() && !cleanState(n.state)) return { error: "Enter the state as two letters, for example WA." };
  if (n.zip?.trim() && !cleanZip(n.zip)) return { error: "Enter a 5 digit zip code." };
  const state = cleanState(n.state), zip = cleanZip(n.zip);

  // The code box takes a client's code or a business's code.
  const found = n.referralCode?.trim() ? await findReferral(n.referralCode) : null;
  if (n.referralCode?.trim() && !found) return { error: "No client or business in the hub has that referral code. Check it, or leave it empty." };
  const referrer = found?.person ?? null;

  const picked = n.referralSourceId ? await db.referralSource.findUnique({ where: { id: n.referralSourceId }, select: { id: true, name: true } }) : null;
  if (n.referralSourceId && !picked) return { error: "That referral source no longer exists. Pick another one." };
  if (picked && found?.source && picked.id !== found.source.id) return { error: `That code belongs to ${found.source.name}, but ${picked.name} is picked as the referral source. Choose one.` };
  const source = found?.source ?? picked;

  let agentId = u.id;
  if (u.role === "ADMIN" && n.agentId) {
    const agent = await db.user.findFirst({ where: { id: n.agentId, active: true } });
    if (!agent) return { error: "Pick an active agent." };
    agentId = agent.id;
  }
  const contact = await db.contact.create({
    data: {
      agentId, fullName, phone: phone || null, phoneNorm, email: email || null, emailNorm,
      type: n.type === "COMMERCIAL" ? "COMMERCIAL" : "PERSONAL",
      leadSource: n.leadSource || (referrer || source ? "Referral" : null),
      referralSourceId: source?.id ?? null,
      priority: ["High", "Normal", "Low"].includes(n.priority ?? "") ? n.priority : null,
      referralCode: newReferralCode(),
      street: street || null, city: city || null, state, zip, address: addressLine({ street, city, state, zip }),
      ...(referrer ? { referredById: referrer.id, referredAt: new Date() } : {}),
    },
  });
  await logActivity(contact.id, u.id, "created", referrer ? `Applicant added. Referred by ${referrer.fullName}` : "Applicant added");
  if (source) await logActivity(contact.id, u.id, "referral", `Sent by ${source.name}`);
  if (referrer) await logActivity(referrer.id, u.id, "referral", `Referred ${fullName}`);
  await pushQuietly(contact.id, u.id);
  return { contact };
}

export async function saveIntakeCore(u: SessionUser, c: Contact, raw: unknown, note = "Intake form saved"): Promise<{ error: string } | { data: IntakeData; ezlynx: PushResult | null }> {
  const parsed = intakeSchema.safeParse(raw);
  if (!parsed.success) return { error: "Some fields are too long or invalid. Check the form and try again." };
  const d = parsed.data;
  if (d.text.full_name.length < 2) return { error: "Enter the applicant's full name." };
  if (d.text.state && !cleanState(d.text.state)) return { error: "Enter the state as two letters, for example WA." };
  if (d.text.zip && !cleanZip(d.text.zip)) return { error: "Enter a 5 digit zip code." };
  d.text.state = cleanState(d.text.state) ?? "";
  const badVin = d.vehicles.find((v) => v.vin && !isValidVin(v.vin));
  if (badVin) return { error: `VIN ${badVin.vin} is not valid. A VIN has 17 characters and never uses I, O or Q.` };

  const phoneNorm = normalizePhone(d.text.phone1);
  const emailNorm = normalizeEmail(d.text.email);
  const dup = await findDuplicate(phoneNorm, emailNorm, c.id);
  if (dup) return { error: `That phone or email already belongs to ${dup.fullName} (agent ${dup.agent.name}).` };

  await db.$transaction([
    db.intake.upsert({ where: { contactId: c.id }, create: { contactId: c.id, data: d }, update: { data: d } }),
    db.contact.update({
      where: { id: c.id },
      data: {
        fullName: d.text.full_name,
        phone: d.text.phone1 || null, phoneNorm,
        email: d.text.email || null, emailNorm,
        dob: parseDate(d.text.dob),
        street: d.text.address1 || null, street2: d.text.address2 || null, city: d.text.city || null, state: d.text.state || null, zip: d.text.zip || null,
        address: addressLine({ street: d.text.address1, street2: d.text.address2, city: d.text.city, state: d.text.state, zip: d.text.zip }),
        type: d.choice.type === "Commercial" ? "COMMERCIAL" : "PERSONAL",
        leadSource: d.text.lead_source || null,
        priority: d.choice.priority || null,
      },
    }),
  ]);
  await logActivity(c.id, u.id, "intake", note);
  await saveVinDocuments(u, c.id, d);
  return { data: d, ezlynx: await pushQuietly(c.id, u.id) };
}

/** `earlier` marks a file attached in an earlier message of the same chat that is still waiting to be saved; `saved` is set once it is filed. */
export type Upload = { name: string; type: string; data: Uint8Array<ArrayBuffer>; earlier?: boolean; saved?: boolean; pendingId?: string; docId?: string };

/** Checks a file is one the hub accepts. Returns a message for the person if not. */
export function uploadProblem(f: Upload): string | null {
  if (f.data.length === 0) return "That file is empty.";
  if (f.data.length > MAX_DOC_BYTES) return "That file is over 25 MB. Compress the PDF or split it in two.";
  if (!DOC_TYPES[f.type]) return "Only PDF, JPEG, PNG, WebP and HEIC files are accepted.";
  if (!sniffMatches(f.type, f.data)) return "That file does not look like a real PDF or image. Export it again and retry.";
  return null;
}

/**
 * Saves a file to a contact's Documents under the standard name. `about` is who or what the file is about when that is
 * not the contact (a spouse's license, a vehicle); left out, the contact's own name is used.
 */
export async function saveDocumentCore(u: SessionUser, contactId: string, f: Upload, kindWanted: string, about?: string) {
  const kind = DOC_KINDS.includes(kindWanted) ? kindWanted : "Other";
  const who = about?.trim() || (await db.contact.findUnique({ where: { id: contactId }, select: { fullName: true } }))?.fullName || "";
  const filename = standardName(kind, who, f.type);
  const doc = await db.document.create({
    data: { contactId, uploadedById: u.id, kind, filename, mimeType: f.type, size: f.data.length, data: f.data },
    select: { id: true },
  });
  await logActivity(contactId, u.id, "document", `Document added: ${kind} (${filename})`);
  await pushDocumentsQuietly(contactId);
  return { id: doc.id, kind, filename };
}

/** Every vehicle with a VIN gets a one-page PDF with just that VIN, filed under Other documents. Each VIN is filed once. */
async function saveVinDocuments(u: SessionUser, contactId: string, d: IntakeData) {
  try {
    const have = (await db.document.findMany({ where: { contactId, kind: "VIN" }, select: { filename: true } })).map((x) => x.filename);
    for (const v of d.vehicles) {
      const vin = v.vin.trim().toUpperCase();
      if (!isValidVin(vin) || have.some((f) => f.includes(`(${vin.slice(-6)})`))) continue;
      // The intake form may hold the VIN alone; the national database then gives the year, make and model for the name.
      const known = v.year && v.make ? v : { ...v, ...((await lookupVin(vin)) ?? {}) };
      const car = [known.year, known.make, known.model].filter(Boolean).join(" ") || "Vehicle";
      const filename = standardName("VIN", `${car} (${vin.slice(-6)})`, "application/pdf");
      const data = await vinPdf(vin, car);
      await db.document.create({ data: { contactId, uploadedById: u.id, kind: "VIN", filename, mimeType: "application/pdf", size: data.length, data } });
      await logActivity(contactId, u.id, "document", `Document added: VIN (${filename})`);
      have.push(filename);
    }
  } catch (e) { console.error("VIN document failed", e); }
}
