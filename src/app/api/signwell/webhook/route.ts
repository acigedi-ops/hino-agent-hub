import { revalidatePath } from "next/cache";
import { markViewed, refreshSignRequest } from "@/lib/esign";
import { hookWordIsValid } from "@/lib/signwell";

/**
 * SignWell calls this when a client opens, signs or declines a document. The address carries a secret word, and the
 * message itself is only a nudge: the hub then asks SignWell directly where the document stands, so a made-up
 * message cannot mark anything signed.
 */
export async function POST(req: Request) {
  if (!hookWordIsValid(new URL(req.url).searchParams.get("k") ?? "")) return new Response("Not found", { status: 404 });
  let body: { event?: { type?: unknown }; data?: { object?: { id?: unknown } } };
  try { body = await req.json(); } catch { return Response.json({ result: "unreadable" }, { status: 400 }); }
  const id = String(body?.data?.object?.id ?? ""), type = String(body?.event?.type ?? "");
  if (!id || id.length > 100) return Response.json({ result: "skipped" });
  const contactId = type === "document_viewed" ? await markViewed(id) : await refreshSignRequest({ externalId: id });
  if (contactId) revalidatePath(`/contacts/${contactId}`);
  return Response.json({ result: contactId ? "updated" : "unchanged" });
}
