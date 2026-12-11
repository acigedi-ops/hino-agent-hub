/** Words and rules for documents sent for e-signature. Kept free of server code so the page and the tests can use them. */
export const SIGN_STATUS = {
  SENT: ["Sent", "bg-amber-50 text-amber-800"],
  VIEWED: ["Opened", "bg-blue-50 text-blue-800"],
  SIGNED: ["Signed", "bg-green-50 text-green-800"],
  DECLINED: ["Declined", "bg-red-50 text-red-800"],
  CANCELLED: ["Cancelled", "bg-black/[0.06] text-muted"],
  EXPIRED: ["Expired", "bg-black/[0.06] text-muted"],
} as const;
export type SignStatus = keyof typeof SIGN_STATUS;
export const isOpen = (status: string) => status === "SENT" || status === "VIEWED";

/** How a signed PDF the agent uploads may be filed. The fee disclosure has its own button. */
export const SIGN_KINDS = ["Signed form", "Signed dec page"] as const;
export const FEE_DISCLOSURE_TITLE = "Agency fee disclosure";
export const MAX_SIGN_PDF_BYTES = 10 * 1024 * 1024;
/** The client has this long to sign before the request closes by itself. */
export const SIGN_DAYS = 14;

/** Turns SignWell's word for a document's state into the hub's. Anything still in progress gives null. */
export function finalStatus(signwellStatus: unknown): "SIGNED" | "DECLINED" | "CANCELLED" | "EXPIRED" | null {
  const s = String(signwellStatus ?? "").toLowerCase();
  if (s.includes("complet")) return "SIGNED";
  if (s.includes("declin")) return "DECLINED";
  if (s.includes("expir")) return "EXPIRED";
  if (s.includes("cancel")) return "CANCELLED";
  return null;
}

/** A title typed by the agent, made safe for an email subject and a file name. */
export const cleanTitle = (t: string) => t.replace(/[^\w.,&()' -]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);

/** The email the client receives. */
export function signEmail(o: { title: string; client: string; agent: string }) {
  const first = o.client.trim().split(/\s+/)[0] || "there";
  return {
    subject: `Rhino Insurance: please sign your ${o.title}`,
    message: `Hello ${first},\n\nPlease review and sign your ${o.title}. It takes about a minute on a phone or computer, and you do not need an account.\n\nIf you have any questions, contact your agent, ${o.agent}, before you sign.\n\nThank you,\nRhino Insurance`,
  };
}

/**
 * What an agent can place on a PDF. Each is put into the PDF as words SignWell reads (drawn in white, so they do not
 * show) and replaces with a box of the same size. Sizes are in points, as the words measure in Helvetica.
 */
export const MARKS = {
  signature: { label: "Signature", tag: "{{signature:1:y}}", size: 24, w: 170, h: 24 },
  initial: { label: "Initials", tag: "{{initial:1:y}}", size: 24, w: 125, h: 24 },
  date: { label: "Date signed", tag: "{{autofill_date_signed:1}}", size: 12, w: 133, h: 13 },
} as const;
export type MarkType = keyof typeof MARKS;
/** Where a mark sits: the page (from 1) and its top left corner as a share of the page as shown on screen. */
export type Mark = { type: MarkType; page: number; x: number; y: number };
export const MAX_MARKS = 40;
export const MAX_SIGN_PAGES = 60;

/** Reads the marks a browser sent, dropping anything that is not a real spot on the page. */
export function readMarks(raw: unknown, pages: number): Mark[] | null {
  if (!Array.isArray(raw) || raw.length > MAX_MARKS) return null;
  const out: Mark[] = [];
  for (const m of raw as Record<string, unknown>[]) {
    const type = String(m?.type) as MarkType, page = Number(m?.page), x = Number(m?.x), y = Number(m?.y);
    if (!(type in MARKS) || !Number.isInteger(page) || page < 1 || page > pages) return null;
    if (!(x >= 0 && x <= 1 && y >= 0 && y <= 1)) return null;
    out.push({ type, page, x, y });
  }
  return out;
}
