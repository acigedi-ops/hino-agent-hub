import { db } from "@/lib/db";
import { viewScope, currentUser } from "@/lib/auth";
import { intakePdf } from "@/lib/ezlynx-sync";

export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const u = await currentUser();
  if (!u) return new Response("Sign in first", { status: 401 });
  const { id } = await params;
  const c = await db.contact.findFirst({ where: { id, ...viewScope(u) }, include: { intake: true } });
  if (!c?.intake) return new Response("Not found", { status: 404 });

  let made: Awaited<ReturnType<typeof intakePdf>>;
  try { made = await intakePdf(c); } catch (e) {
    // Never a blank page: say what happened and where to go.
    console.error("Intake PDF failed", c.id, e);
    return new Response("The intake PDF could not be made. The intake form itself is saved. Please tell the office.", { status: 500, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  }
  const { bytes, filename } = made;
  await db.activity.create({ data: { contactId: c.id, userId: u.id, kind: "pdf", text: "Intake PDF opened" } });
  return new Response(Buffer.from(bytes), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `inline; filename="${filename.replace(/[^\x20-\x7E]/g, "_")}"`,
      "Cache-Control": "private, no-store",
    },
  });
}
