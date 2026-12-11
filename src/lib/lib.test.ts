import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PDFDocument } from "pdf-lib";
import { normalizePhone, normalizeEmail, stageFromPolicies, parseDate, daysUntil } from "./contacts";
import { sniffMatches } from "./documents";
import { sortClients, type ClientRow } from "./clients";
import { fillIntakePdf, usDate } from "./intake-pdf";
import { emptyIntake, parseIntake, isValidVin, TEXT_FIELDS, CHOICES, DRIVER_FIELDS, VEHICLE_FIELDS, VIOLATION_FIELDS, ROWS } from "./intake";

test("phone numbers match regardless of formatting", () => {
  assert.equal(normalizePhone("(206) 555-0100"), "2065550100");
  assert.equal(normalizePhone("+1 206 555 0100"), "2065550100");
  assert.equal(normalizePhone("12"), null);
  assert.equal(normalizeEmail(" A@B.com "), "a@b.com");
  assert.equal(normalizeEmail("nope"), null);
});

test("client status follows policies", () => {
  assert.equal(stageFromPolicies("QUOTED", 1, 1), "CLIENT");
  assert.equal(stageFromPolicies("CLIENT", 0, 2), "FORMER");
  assert.equal(stageFromPolicies("FORMER", 1, 3), "CLIENT");
  assert.equal(stageFromPolicies("APPLICANT", 0, 0), "APPLICANT");
});

test("dates", () => {
  assert.equal(parseDate("2026-13-40"), null);
  assert.equal(parseDate("2026-12-01")?.toISOString(), "2026-12-01T00:00:00.000Z");
  assert.equal(daysUntil(new Date("2026-12-11T00:00:00Z"), new Date(2026, 11, 1)), 10);
});

test("VIN validation", () => {
  assert.equal(isValidVin("1HGCM82633A004352"), true);
  assert.equal(isValidVin("1HGCM82633A00435"), false);
  assert.equal(isValidVin("1HGCM82633A00435O"), false);
});

test("stored intake tolerates partial data", () => {
  const d = parseIntake({ text: { full_name: "Test Person" }, drivers: [{ name: "A" }] });
  assert.equal(d.text.full_name, "Test Person");
  assert.equal(d.drivers.length, ROWS);
  assert.equal(d.drivers[0].name, "A");
  assert.equal(parseIntake(null).text.full_name, "");
});

test("every form field exists in the PDF template and fills", async () => {
  const tpl = readFileSync("public/forms/rhino-intake-template.pdf");
  const names = new Set((await PDFDocument.load(tpl)).getForm().getFields().map((f) => f.getName()));
  const expected: string[] = [...TEXT_FIELDS, ...Object.values(CHOICES).flatMap((o) => Object.values(o))];
  for (let i = 1; i <= ROWS; i++) {
    expected.push(...DRIVER_FIELDS.map((k) => `d${i}_${k}`), `d${i}_ddc`, `d${i}_gs`);
    expected.push(...VEHICLE_FIELDS.map((k) => `v${i}_${k}`), `v${i}_liab_yes`, `v${i}_liab_no`);
    expected.push(...VIOLATION_FIELDS.map((k) => `x${i}_${k}`));
  }
  for (const n of expected) assert.ok(names.has(n), `template is missing field ${n}`);
  assert.equal(names.size, expected.length);

  const d = emptyIntake();
  d.text.full_name = "Sample Applicant";
  d.choice.type = "Commercial";
  d.text.dob = "1990-02-03";
  d.drivers[1].gs = true;
  d.vehicles[0].vin = "1HGCM82633A004352";
  d.vehicles[0].liability_only = "No";
  const out = await PDFDocument.load(await fillIntakePdf(tpl, d));
  const f = out.getForm();
  assert.equal(f.getTextField("full_name").getText(), "Sample Applicant");
  assert.equal(f.getTextField("dob").getText(), "02/03/1990");
  assert.equal(usDate("11/12/2026"), "11/12/2026");
  assert.equal(f.getCheckBox("type_commercial").isChecked(), true);
  assert.equal(f.getCheckBox("type_personal").isChecked(), false);
  assert.equal(f.getCheckBox("d2_gs").isChecked(), true);
  assert.equal(f.getCheckBox("v1_liab_no").isChecked(), true);
  assert.equal(f.getTextField("v1_vin").getText(), "1HGCM82633A004352");
});

test("clients sort by name, premium and dates with missing dates last", () => {
  const row = (name: string, premium: number, renewal: string | null): ClientRow => ({
    id: name, name, type: "PERSONAL", stage: "CLIENT", phone: "", agent: "A", carriers: "", premium, policies: 1,
    effective: null, renewal: renewal ? new Date(renewal) : null,
  });
  const rows = () => [row("beta", 300, "2027-03-01"), row("Alpha", 100, null), row("Gamma", 200, "2026-12-01")];
  const names = (r: ClientRow[]) => r.map((x) => x.name).join(",");
  assert.equal(names(sortClients(rows(), "name", "asc")), "Alpha,beta,Gamma");
  assert.equal(names(sortClients(rows(), "premium", "desc")), "beta,Gamma,Alpha");
  assert.equal(names(sortClients(rows(), "renewal", "asc")), "Gamma,beta,Alpha");
  assert.equal(names(sortClients(rows(), "renewal", "desc")), "beta,Gamma,Alpha");
});

test("uploads are checked against their real file type", () => {
  const bytes = (t: string) => new TextEncoder().encode(t);
  assert.equal(sniffMatches("application/pdf", bytes("%PDF-1.7 ...")), true);
  assert.equal(sniffMatches("application/pdf", bytes("<html>")), false);
  assert.equal(sniffMatches("image/png", new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d])), true);
  assert.equal(sniffMatches("image/jpeg", bytes("%PDF-")), false);
  assert.equal(sniffMatches("text/html", bytes("<html>")), false);
});

test("EZLynx report rows are read from CSV", async () => {
  const { parseReport, nameKey, parseUsDate } = await import("./ezlynx");
  assert.equal(nameKey("SMITH, John A."), nameKey("john smith"));
  assert.equal(parseUsDate("3/9/2026")?.toISOString().slice(0, 10), "2026-03-09");
  assert.equal(parseUsDate("13/40/2026"), null);
  const csv = [
    "New Business Report,,,,,,",
    'Insured Name,Policy #,Carrier,Written Premium,Eff Date,Term,Producer',
    '"Doe, Jane",PA-100,Progressive,"$1,840.50",11/01/2026,6 months,Sam Agent',
    "No Policy,,Geico,500,11/02/2026,12,Sam Agent",
  ].join("\r\n");
  const r = parseReport(csv);
  assert.deepEqual(r.missing, []);
  assert.equal(r.rows.length, 2);
  assert.equal(r.rows[0].premium, 1840.5);
  assert.equal(r.rows[0].expiration?.toISOString().slice(0, 10), "2027-05-01");
  assert.equal(r.rows[0].expirationAssumed, true);
  assert.deepEqual(r.rows[1].problems, ["no policy number"]);
  assert.deepEqual(parseReport("a,b\n1,2").missing, ["Policy number"]);
  // Carrier report layout: no carrier or expiration column, product codes, a term suffix on the policy number.
  const carrierRows = [
    ["Policy", "Named Insured", "Product", "DIV", "Processed", "Effective", "Premium + Fees", "Producer", "Additional Products"],
    ["1234567890 - 00", "Sample Person", "PPA", "SV", "11/3/2026", "11/5/2026", "$1,250.40", "Agency Owner", "No"],
  ];
  assert.equal(parseReport(carrierRows).missing.length, 1);
  const c = parseReport(carrierRows, { carrier: "National General", termMonths: 6 }).rows[0];
  assert.deepEqual([c.policyNumber, c.carrier, c.lob, c.premium, c.expiration?.toISOString().slice(0, 10)], ["1234567890", "National General", "Personal auto", 1250.4, "2027-05-05"]);
  // Activity report layout: cancellations listed before the new business they cancel, term dates, two-digit years.
  const activity = [
    "Insured Name,Street,City,Mailing State,Zip,Phone 1,Policy Number,Product,Producer,Transaction,Processed,Effective,Policy Term Start Date,Policy Term End Date,Premium",
    '"Doe, Sam",1 Test St,Tacoma,WA,98000,O: (253) 555-0100,0099-0,Commercial Auto,,Final cancel,10/05/26,09/30/26,09/26/26,09/26/27,',
    '"Doe, Sam",1 Test St,Tacoma,WA,98000,O: (253) 555-0100,0099,Commercial Auto,,Cancel sent,10/01/26,10/04/26,09/26/26,09/26/27,',
    '"Doe, Sam",1 Test St,Tacoma,WA,98000,O: (253) 555-0100,0099,Commercial Auto,,New business,09/28/26,09/26/26,09/26/26,09/26/27,$8657.00',
  ].join("\n");
  const a = parseReport(activity, { carrier: "Progressive" }).rows;
  assert.deepEqual(a.map((x) => x.transaction), ["new", "cancel_notice", "cancel"]);
  assert.deepEqual(a.map((x) => x.policyNumber), ["0099", "0099", "0099"]);
  assert.deepEqual(a.map((x) => x.problems.length), [0, 0, 0]);
  assert.deepEqual([a[0].address, a[0].expiration?.toISOString().slice(0, 10), a[0].expirationAssumed], ["1 Test St, Tacoma, WA 98000", "2027-09-26", false]);
  assert.equal(a[0].phone, "O: (253) 555-0100");
});

test("referral codes are read however they are typed", async () => {
  const { cleanCode, newReferralCode, showCode } = await import("./referrals");
  const code = newReferralCode();
  assert.match(code, /^[A-HJKMNP-Z2-9]{7}$/);
  assert.equal(cleanCode(showCode(code).toLowerCase()), code);
  assert.equal(cleanCode(` rh ${code} `), code);
  assert.equal(cleanCode(code), code);
  assert.equal(cleanCode("RHABCDE"), "RHABCDE");
  assert.equal(cleanCode(`rs-${code.toLowerCase()}`), code, "a business code is read the same way");
  assert.equal(cleanCode("abc"), null);
});

test("agent document status follows the newest upload and the license date", async () => {
  const { docState } = await import("./agent-docs");
  const now = new Date("2026-11-12T12:00:00Z");
  const d = (kind: string, status: "PENDING" | "APPROVED" | "REJECTED", created: string, expires?: string) =>
    ({ kind, status, createdAt: new Date(created), expiresOn: expires ? new Date(expires) : null });
  assert.equal(docState([], "W-9", now), "missing");
  assert.equal(docState([d("W-9", "REJECTED", "2026-11-01"), d("W-9", "PENDING", "2026-11-02")], "W-9", now), "pending");
  assert.equal(docState([d("W-9", "APPROVED", "2026-11-01"), d("W-9", "REJECTED", "2026-11-02")], "W-9", now), "rejected");
  assert.equal(docState([d("Producer license", "APPROVED", "2026-01-01", "2027-06-30")], "Producer license", now), "approved");
  assert.equal(docState([d("Producer license", "APPROVED", "2026-01-01", "2026-12-15")], "Producer license", now), "expiring");
  assert.equal(docState([d("Producer license", "APPROVED", "2026-01-01", "2026-10-31")], "Producer license", now), "expired");
});

test("EZLynx payload waits for a full address and maps the intake", async () => {
  const { buildEzlynxPayload, splitName, addressLine } = await import("./ezlynx-push");
  const base = { id: "c1", fullName: "Sample Test Person", type: "PERSONAL" as const, phone: "2065550100", email: "s@example.com", dob: new Date("1990-02-03T00:00:00Z"), street: null, street2: null, city: null, state: null, zip: null, leadSource: "Walk-in", createdAt: new Date("2026-11-17T23:01:00Z") };
  const agent = { name: "Agent A", ezlynxUsername: "agenta" };
  assert.deepEqual(buildEzlynxPayload(base, null, agent, ""), { missing: ["street address", "city", "state", "zip"] });
  assert.deepEqual(buildEzlynxPayload({ ...base, fullName: "Cher", street: "1 Test St", city: "Tacoma", state: "Washington", zip: "984" }, null, agent, ""), { missing: ["first and last name", "state", "zip"] });
  assert.deepEqual(splitName("Person, Sample"), { first: "Sample", last: "Person" });
  assert.equal(addressLine({ street: "1 Test St", city: "Tacoma", state: "WA", zip: "98402" }), "1 Test St, Tacoma, WA 98402");

  const d = emptyIntake();
  Object.assign(d.text, { spouse_name: "Other Person", spouse_dob: "1991-04-05", current_carrier: "Carrier X", expiration_date: "2027-01-15", dl_number: "SECRETDL123", gender: "F", spouse_gender: "male" });
  Object.assign(d.drivers[0], { name: "Sample Test Person", relationship: "Self", marital: "Domestic partner", dl: "SECRETDL123", occupation: "Driver" });
  Object.assign(d.vehicles[0], { year: "2020", make: "Make", model: "Model", vin: "1HGCM82633A004352" });
  const r = buildEzlynxPayload({ ...base, street: "1 Test St", city: "Tacoma", state: "wa", zip: "98402" }, d, agent, "https://hub.example/");
  assert.ok("payload" in r);
  const p = r.payload;
  assert.deepEqual([p.first_name, p.last_name, p.state, p.date_of_birth, p.marital_status, p.assigned_username], ["Sample Test", "Person", "WA", "1990-02-03", "Domestic Partner", "agenta"]);
  assert.deepEqual([p.co_applicant_first_name, p.co_applicant_last_name, p.co_applicant_relationship, p.x_date, p.prior_carrier, p.line_of_business], ["Other", "Person", "Spouse", "2027-01-15", "Carrier X", "AUTOP"]);
  assert.deepEqual([p.gender, p.co_applicant_gender], ["Female", "Male"]);
  assert.equal(p.hub_link, "https://hub.example/contacts/c1");
  assert.match(p.notes, /^Agent: Agent A\. Created in the Rhino Agent Portal on Nov 17, 2026, 3:01\sPM PST\./);
  assert.match(p.notes, /occupation Driver/);
  assert.match(p.notes, /2020 Make Model, VIN 1HGCM82633A004352/);
  assert.ok(!JSON.stringify(p).includes("SECRETDL123"), "license numbers are never sent");

  const biz = buildEzlynxPayload({ ...base, type: "COMMERCIAL", street: "1 Test St", city: "Tacoma", state: "WA", zip: "98402" }, null, { name: "A", ezlynxUsername: null }, "");
  assert.ok("payload" in biz);
  assert.deepEqual([biz.payload.business_name, biz.payload.line_of_business, biz.payload.assigned_username], ["Sample Test Person", "AUTOB", ""]);
});

test("city, state and zip print after Address 2 on the PDF", async () => {
  const d = emptyIntake();
  Object.assign(d.text, { full_name: "Sample Applicant", address1: "1 Test St", address2: "Apt 2", city: "Tacoma", state: "WA", zip: "98402" });
  const out = await PDFDocument.load(await fillIntakePdf(readFileSync("public/forms/rhino-intake-template.pdf"), d));
  assert.equal(out.getForm().getTextField("address2").getText(), "Apt 2, Tacoma, WA 98402");
});

test("a sold EZLynx opportunity is read, anything else is ignored", async () => {
  const { readSold } = await import("./sold");
  const base = { opportunity_id: "77", first_name: "Sample", last_name: "Buyer", cell_phone: "206-555-0199", email: "Buyer@Example.com", lob: "AUTOP", carrier: "", premium: "0" };
  assert.equal(readSold({ ...base, status: "New", sales_status: "Submitted" }), null);
  assert.equal(readSold({ ...base, status: "Open", sales_status: "Not Sold" }), null);
  assert.deepEqual(readSold({ ...base, status: "Open", sales_status: "Quoted,Sold", lob: "HOME,AUTOP", carrier: ",Sample Carrier", premium: "0,1200.50" }),
    { ref: "77", name: "Sample Buyer", phones: ["2065550199"], emails: ["buyer@example.com"], carrier: "Sample Carrier", line: "Personal Auto", premium: 1200.5 });
  assert.equal(readSold({ ...base, status: "Won", sales_status: "", premium: "900" })?.premium, 900);
  assert.equal(readSold({ status: "Sold" }), null);
  // The shape EZLynx itself gives Zapier.
  const raw = { opportunityId: 88, status: "New", name: "Sample Buyer", primaryContact: { firstName: "Sample", lastName: "Buyer", cellPhone: "206-555-0199", email: "" }, lobs: [{ lobCode: "AUTOP", salesStatus: "Submitted", finalizedPremium: 0, finalizedMasterCompany: "" }] };
  assert.equal(readSold(raw), null);
  assert.deepEqual(readSold({ ...raw, lobs: [{ lobCode: "AUTOP", salesStatus: "Sold", finalizedPremium: 1884.57, finalizedMasterCompany: "Sample Carrier" }] }),
    { ref: "88", name: "Sample Buyer", phones: ["2065550199"], emails: [], carrier: "Sample Carrier", line: "Personal Auto", premium: 1884.57 });
  assert.equal(readSold({ opportunityId: 89, status: "Sold", "primaryContact__firstName": "Sample", "primaryContact__lastName": "Buyer", "lobs[]finalizedPremium": "700" })?.premium, 700);
});

test("a new EZLynx document is read, folders and the hub's own uploads are skipped", async () => {
  const { readEzDoc } = await import("./ezlynx-docs");
  const base = { ApplicantId: 1, FirstName: "Sample", LastName: "Buyer", DocumentId: 55, DocumentType: "Document", DocumentName: "Dec page.pdf", DateCreated: "11/17/2026 4:49:32 PM", PolicyNumber: "P-1", FolderPath: "" };
  const d = readEzDoc(base);
  assert.equal(d?.ref, "55"); assert.equal(d?.person, "Sample Buyer"); assert.equal(d?.policyNumber, "P-1");
  assert.equal(d?.addedAt.toISOString().slice(0, 10), "2026-11-17");
  assert.equal(readEzDoc({ ...base, DocumentType: "Folder" }), null);
  assert.equal(readEzDoc({ ...base, FolderPath: "Rhino Agent Portal" }), null);
  assert.equal(readEzDoc({ ...base, DocumentId: "" }), null);
});

test("the intake PDF takes long text and other alphabets", async () => {
  const tpl = readFileSync("public/forms/rhino-intake-template.pdf");
  const sentence = "Client wants quotes with and without cargo for a second truck. ";

  // More than 100 characters used to stop the PDF from being made at all.
  const a = emptyIntake();
  a.text.notes = sentence.repeat(4).trim();
  a.text.full_name = "Maria Guadalupe Fernandez de la Cruz Rodriguez Hernandez Lopez Garcia Martinez Sanchez Ramirez Torres Flores";
  const one = await PDFDocument.load(await fillIntakePdf(tpl, a));
  assert.equal(one.getPageCount(), 1);
  assert.equal(one.getForm().getTextField("notes").getText(), a.text.notes);
  assert.equal(one.getForm().getTextField("full_name").getText(), a.text.full_name);

  // Notes too long for the box continue on a second page.
  const b = emptyIntake();
  b.text.notes = sentence.repeat(31).trim();
  const two = await PDFDocument.load(await fillIntakePdf(tpl, b));
  assert.equal(two.getPageCount(), 2);
  assert.match(two.getForm().getTextField("notes").getText() ?? "", /\(continues on page 2\)$/);

  // Cyrillic names and notes print, and a symbol no font has is left out.
  const c = emptyIntake();
  c.text.full_name = "Сергій Каплун";
  c.text.notes = "Дві машини 👍\tтак";
  c.drivers[0].name = "Сергій Каплун";
  const cyr = await PDFDocument.load(await fillIntakePdf(tpl, c));
  assert.equal(cyr.getForm().getTextField("full_name").getText(), "Сергій Каплун");
  assert.equal(cyr.getForm().getTextField("notes").getText(), "Дві машини  так");
});

test("e-signature: SignWell's words become the hub's statuses", async () => {
  const { finalStatus, isOpen, cleanTitle, signEmail } = await import("./esign-status");
  assert.equal(finalStatus("Completed"), "SIGNED");
  assert.equal(finalStatus("Declined"), "DECLINED");
  assert.equal(finalStatus("expired"), "EXPIRED");
  assert.equal(finalStatus("Canceled"), "CANCELLED");
  assert.equal(finalStatus("Sent"), null);
  assert.equal(finalStatus(undefined), null);
  assert.equal(isOpen("VIEWED"), true);
  assert.equal(isOpen("SIGNED"), false);
  assert.equal(cleanTitle("  UM <b>rejection</b>\nform  "), "UM b rejection b form");
  assert.match(signEmail({ title: "Agency fee disclosure", client: "Maria Lopez", agent: "Sam Agent" }).message, /^Hello Maria,[\s\S]*Sam Agent/);
});

test("e-signature: the emailed fee disclosure is one page and differs from the printed one", async () => {
  const { feeDisclosurePdf } = await import("./fee-disclosure");
  const o = { client: "Maria Lopez", agent: "Sam Agent", date: "12/10/2026", amount: 55 };
  const [print, esign] = await Promise.all([feeDisclosurePdf(o), feeDisclosurePdf({ ...o, esign: true })]);
  assert.equal((await PDFDocument.load(esign)).getPageCount(), 1);
  assert.notEqual(print.length, esign.length);
});

test("e-signature: signing spots land where the agent clicked, on upright and sideways pages", async () => {
  const { readMarks, MARKS } = await import("./esign-status");
  const { stampMarks, pdfPageCount } = await import("./esign-stamp");
  const { degrees } = await import("pdf-lib");
  assert.equal(readMarks([{ type: "signature", page: 3, x: 0.5, y: 0.5 }], 2), null);
  assert.equal(readMarks([{ type: "stamp", page: 1, x: 0.5, y: 0.5 }], 2), null);
  assert.equal(readMarks([{ type: "date", page: 1, x: 1.2, y: 0.5 }], 2), null);
  assert.equal(readMarks("nope", 2), null);
  const marks = readMarks([{ type: "signature", page: 1, x: 0.25, y: 0.5, extra: 1 }, { type: "signature", page: 2, x: 0.25, y: 0.5 }], 2)!;
  assert.deepEqual(marks[0], { type: "signature", page: 1, x: 0.25, y: 0.5 });

  const src = await PDFDocument.create();
  src.addPage([612, 792]); src.addPage([612, 792]).setRotation(degrees(90));
  const out = await stampMarks(await src.save(), marks);
  assert.equal(await pdfPageCount(out), 2);
  assert.equal(await pdfPageCount(new Uint8Array([1, 2, 3])), null);
  // The words are read back with the same reader the browser uses, and their place on the shown page is compared.
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const doc = await pdfjs.getDocument({ data: out, useSystemFonts: false, verbosity: 0 }).promise;
  for (const n of [1, 2]) {
    const page = await doc.getPage(n), view = page.getViewport({ scale: 1 });
    const item = (await page.getTextContent()).items.find((i) => "str" in i && i.str === MARKS.signature.tag) as { transform: number[] } | undefined;
    assert.ok(item, `page ${n} carries the signature words`);
    const [x, y] = view.convertToViewportPoint(item.transform[4], item.transform[5]);
    assert.ok(Math.abs(x / view.width - 0.25) < 0.01, `page ${n} left edge`);
    // The line the words sit on is just above the bottom of the box.
    const bottom = 0.5 + MARKS.signature.h / view.height;
    assert.ok(y / view.height < bottom && y / view.height > bottom - 0.02, `page ${n} height`);
  }
});
