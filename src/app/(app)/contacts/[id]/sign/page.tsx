import Link from "next/link";
import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { contactScope, requireUser } from "@/lib/auth";
import { normalizeEmail } from "@/lib/contacts";
import { signwellConnected, signwellLive } from "@/lib/signwell";
import { SignPlacer } from "@/components/SignPlacer";

/** Upload a PDF, click where the client signs, and send it to their email. */
export default async function SignPage({ params }: { params: Promise<{ id: string }> }) {
  const u = await requireUser();
  const { id } = await params;
  const c = await db.contact.findFirst({ where: { id, ...contactScope(u) }, select: { id: true, fullName: true, email: true } });
  if (!c) notFound();
  const email = normalizeEmail(c.email);
  return (
    <div className="space-y-4">
      <div>
        <Link className="text-sm underline" href={`/contacts/${c.id}`}>Back to {c.fullName}</Link>
        <h1 className="h1">Send a PDF to sign</h1>
        <p className="text-sm text-muted">{email ? `It goes to ${c.fullName} at ${c.email}.` : ""}</p>
      </div>
      {!signwellConnected() ? <p className="card text-sm text-muted">E-signature is not connected yet. {u.role === "ADMIN" ? "Add the SignWell key in Render as SIGNWELL_API_KEY to turn this on." : "The owner turns this on."}</p>
        : !email ? <p className="card text-sm text-muted">Add this client&apos;s email address on the intake form first.</p>
        : <SignPlacer contactId={c.id} live={signwellLive()} />}
    </div>
  );
}
