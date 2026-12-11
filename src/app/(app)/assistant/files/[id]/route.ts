import { db } from "@/lib/db";
import { currentUser, viewScope } from "@/lib/auth";

/**
 * A file the person sent in one of their own assistant chats. It is read from the contact's Documents once it was saved
 * there (the usual rules on who may see that contact still apply), and from the chat's waiting list until then.
 * "?thumb=1" is the small picture under the message: it is not written to the contact's timeline as an opening.
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const u = await currentUser();
  if (!u) return new Response("Sign in first", { status: 401 });
  const { id } = await params;
  const sent = await db.assistantSent.findFirst({ where: { id, userId: u.id } });
  if (!sent) return new Response("Not found", { status: 404 });
  let file: { name: string; type: string; data: Uint8Array } | null = null;
  if (sent.documentId) {
    const d = await db.document.findFirst({ where: { id: sent.documentId, contact: viewScope(u) } });
    if (d) {
      file = { name: d.filename, type: d.mimeType, data: d.data };
      if (!new URL(req.url).searchParams.has("thumb")) await db.activity.create({ data: { contactId: d.contactId, userId: u.id, kind: "document", text: `Document opened: ${d.kind} (${d.filename})` } });
    }
  } else if (sent.uploadId) {
    const w = await db.assistantUpload.findFirst({ where: { id: sent.uploadId, userId: u.id } });
    if (w) file = { name: w.name, type: w.type, data: w.data };
  }
  if (!file) return new Response("This file is no longer kept", { status: 404 });
  return new Response(Buffer.from(file.data), {
    headers: {
      "Content-Type": file.type,
      "Content-Disposition": `inline; filename="${file.name.replace(/[^\x20-\x7e]|"/g, "")}"`,
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; object-src 'self'",
      "Cache-Control": "private, no-store",
    },
  });
}
