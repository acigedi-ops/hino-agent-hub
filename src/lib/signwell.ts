import "server-only";
import { createHmac, timingSafeEqual } from "crypto";

/**
 * The connection to SignWell, the service that emails documents to clients and collects their signature.
 * The key lives in Render as SIGNWELL_API_KEY. Until SIGNWELL_LIVE is "1" every document is sent in SignWell's test
 * mode: free, watermarked and not legally binding.
 */
const apiKey = () => (process.env.SIGNWELL_API_KEY ?? "").trim();
const base = () => (process.env.SIGNWELL_API_URL?.trim() || "https://www.signwell.com/api/v1").replace(/\/$/, "");
const hubUrl = () => (process.env.HUB_URL ?? process.env.RENDER_EXTERNAL_URL ?? "").replace(/\/$/, "");

export const signwellConnected = () => apiKey().length >= 20;
export const signwellLive = () => process.env.SIGNWELL_LIVE === "1";

type Answer = { ok: true; json: unknown } | { ok: false; why: string };

/** What SignWell said went wrong, shortened for a person to read. */
function reason(status: number, json: unknown): string {
  const j = (json ?? {}) as Record<string, unknown>;
  const said = j.errors ?? j.error ?? j.message ?? j.meta;
  const text = typeof said === "string" ? said : said ? JSON.stringify(said) : "";
  if (status === 401 || status === 403) return "SignWell did not accept the key. Check SIGNWELL_API_KEY in Render.";
  if (status === 429) return "SignWell is busy. Wait a minute and try again.";
  return `SignWell answered ${status}${text ? `: ${text.slice(0, 200)}` : ""}`;
}

async function call(method: string, path: string, body?: unknown): Promise<Answer> {
  if (!signwellConnected()) return { ok: false, why: "E-signature is not connected yet." };
  try {
    const res = await fetch(`${base()}${path}`, {
      method, signal: AbortSignal.timeout(25000),
      headers: { "X-Api-Key": apiKey(), accept: "application/json", ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json: unknown = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
    if (!res.ok) { console.error("SignWell", method, path, res.status, text.slice(0, 500)); return { ok: false, why: reason(res.status, json) }; }
    return { ok: true, json };
  } catch (e) {
    return { ok: false, why: e instanceof Error && e.name === "TimeoutError" ? "SignWell did not answer in time. Try again." : "Could not reach SignWell. Try again." };
  }
}

export type NewSignDocument = {
  title: string; pdf: Uint8Array; fileName: string; signerName: string; signerEmail: string; subject: string; message: string;
  /** Shown as the sender's name in the email and on the signing record. */
  fromName: string; expiresInDays: number; hubRequestRef: string;
  /** True when the PDF carries SignWell text tags that say where to sign. Otherwise SignWell adds a signature page at the end. */
  hasTags: boolean;
};

/** Sends a PDF to one person to sign. Returns SignWell's id for it. */
export async function createSignDocument(d: NewSignDocument): Promise<{ id: string; testMode: boolean } | { error: string }> {
  const testMode = !signwellLive();
  const a = await call("POST", "/documents/", {
    test_mode: testMode, name: d.title, subject: d.subject, message: d.message,
    files: [{ name: d.fileName, file_base64: Buffer.from(d.pdf).toString("base64") }],
    recipients: [{ id: "1", name: d.signerName, email: d.signerEmail }],
    ...(d.hasTags ? { text_tags: true } : { with_signature_page: true }),
    reminders: true, expires_in: d.expiresInDays, allow_reassign: false, custom_requester_name: d.fromName,
    metadata: { hub_request: d.hubRequestRef },
  });
  if (!a.ok) return { error: a.why };
  const id = String((a.json as { id?: unknown } | null)?.id ?? "");
  if (!id) return { error: "SignWell did not return a document id." };
  return { id, testMode };
}

/** SignWell's current word for the document's state ("Completed", "Declined"...). */
export async function signDocumentStatus(id: string): Promise<{ status: string } | { error: string; gone?: boolean }> {
  const a = await call("GET", `/documents/${encodeURIComponent(id)}/`);
  if (!a.ok) return { error: a.why, gone: a.why.includes("answered 404") };
  return { status: String((a.json as { status?: unknown } | null)?.status ?? "") };
}

const isPdf = (b: Uint8Array) => b.length > 4 && b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46;

/** The signed PDF with SignWell's signing record as its last page. */
export async function signedPdf(id: string): Promise<Uint8Array<ArrayBuffer> | { error: string }> {
  const a = await call("GET", `/documents/${encodeURIComponent(id)}/completed_pdf/?url_only=true&audit_page=true`);
  if (!a.ok) return { error: a.why };
  const url = String((a.json as { file_url?: unknown } | null)?.file_url ?? "");
  if (!url.startsWith("https://") && !(process.env.SIGNWELL_API_URL && url.startsWith("http://"))) return { error: "SignWell did not give a link to the signed PDF." };
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(30000) });
    if (!res.ok) return { error: `The signed PDF could not be downloaded (${res.status}).` };
    const data = new Uint8Array(await res.arrayBuffer());
    if (!isPdf(data) || data.length > 40 * 1024 * 1024) return { error: "The signed file from SignWell is not a usable PDF." };
    return data;
  } catch { return { error: "The signed PDF could not be downloaded." }; }
}

export const remindSigner = async (id: string) => { const a = await call("POST", `/documents/${encodeURIComponent(id)}/remind/`); return a.ok ? null : a.why; };
/** Deleting a document at SignWell also stops the signing. */
export const cancelSignDocument = async (id: string) => { const a = await call("DELETE", `/documents/${encodeURIComponent(id)}/`); return a.ok ? null : a.why; };

// ---------- status updates from SignWell ----------

/** A word in the address SignWell calls, so nobody else can make the hub look a document up. It changes with the key. */
const hookWord = () => createHmac("sha256", apiKey()).update("rhino-hub-signwell-hook").digest("hex").slice(0, 40);
export const hookUrl = () => (hubUrl() && signwellConnected() ? `${hubUrl()}/api/signwell/webhook?k=${hookWord()}` : "");
export function hookWordIsValid(got: string) {
  if (!signwellConnected()) return false;
  const a = Buffer.from(hookWord()), b = Buffer.from(got);
  return a.length === b.length && timingSafeEqual(a, b);
}

let hookReady = "";
/** Asks SignWell, once, to tell the hub when a document is opened, signed or declined. Safe to call on every send. */
export async function ensureHook(): Promise<void> {
  const url = hookUrl();
  if (!url || hookReady === url) return;
  const list = await call("GET", "/hooks/");
  if (!list.ok) return;
  if (!JSON.stringify(list.json ?? "").includes(url)) {
    const made = await call("POST", "/hooks/", { callback_url: url });
    if (!made.ok) return;
  }
  hookReady = url;
}
