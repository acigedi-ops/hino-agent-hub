import Link from "next/link";
import { ActionForm } from "@/components/ActionForm";
import { FileLink } from "@/components/FileViewer";
import { cancelSignature, checkSignature, remindSignature, sendFeeDisclosureForSignature } from "@/app/esign-actions";
import { SIGN_STATUS, isOpen, type SignStatus } from "@/lib/esign-status";
import { AGENCY_FEE, MAX_FEE } from "@/lib/fees";

type Row = { id: string; title: string; status: string; signerEmail: string; testMode: boolean; createdAt: Date; viewedAt: Date | null; signedAt: Date | null; closedAt: Date | null; documentId: string | null; sentBy: { name: string } };
const when = (d: Date) => d.toLocaleString("en-US", { timeZone: "America/Los_Angeles", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/** The "Sign by email" box on a client's page: send a document for signature and follow each one sent. */
export function ESign({ contactId, email, requests, connected, live, isOwner }: { contactId: string; email: string | null; requests: Row[]; connected: boolean; live: boolean; isOwner: boolean }) {
  return (
    <section className="space-y-2">
      <h2 className="h2">Sign by email</h2>
      <div className="card space-y-3 text-sm">
        {!connected ? (
          <p className="text-muted">E-signature is not connected yet. {isOwner ? "Add the SignWell key in Render as SIGNWELL_API_KEY to turn this on." : "The owner turns this on."}</p>
        ) : !email ? (
          <p className="text-muted">Add this client&apos;s email address on the intake form to send them documents to sign.</p>
        ) : (
          <>
            {!live && <p className="rounded-md border border-gold-dark bg-gold/15 px-3 py-2"><span className="font-semibold">Test mode.</span> Documents sent now are free practice runs and are not legally binding. {isOwner ? "Set SIGNWELL_LIVE to 1 in Render when you are ready for real signatures." : "The owner switches on real signatures."}</p>}
            <p className="text-muted">The client gets an email at {email}, signs on their phone or computer, and the signed copy is filed in their documents.</p>
            <ActionForm action={sendFeeDisclosureForSignature} submit="Send fee disclosure to sign" className="flex flex-wrap items-end gap-2" buttonClass="btn-gold">
              <input type="hidden" name="contactId" value={contactId} />
              <div><label className="label" htmlFor="esign-amount">Agency fee ($)</label>
                <input className="input w-28" id="esign-amount" name="amount" type="number" min={1} max={MAX_FEE} step="0.01" defaultValue={AGENCY_FEE} required /></div>
            </ActionForm>
            <div className="space-y-1 border-t border-line pt-3">
              <Link className="btn-quiet" href={`/contacts/${contactId}/sign`}>Send another PDF to sign</Link>
              <p className="text-xs text-muted">Upload any PDF and click where the client signs. Carrier applications still get signed in the carrier&apos;s own system.</p>
            </div>
          </>
        )}
        {requests.map((r) => {
          const [label, color] = SIGN_STATUS[r.status as SignStatus] ?? [r.status, ""];
          const last = r.signedAt ? `Signed ${when(r.signedAt)}` : r.closedAt ? `${label} ${when(r.closedAt)}` : r.viewedAt ? `Opened ${when(r.viewedAt)}` : "";
          return (
            <div key={r.id} className="space-y-2 border-t border-line pt-2" data-sign-request={r.status}>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="font-semibold">{r.title}{r.testMode ? " (test)" : ""}</div>
                  <div className="text-xs text-muted">Sent {when(r.createdAt)} to {r.signerEmail} by {r.sentBy.name}{last ? ` · ${last}` : ""}</div>
                </div>
                <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-semibold ${color}`}>{label}</span>
              </div>
              {r.documentId && <FileLink className="underline" href={`/contacts/${contactId}/documents/${r.documentId}`} name={`${r.title}.pdf`} type="application/pdf">Open the signed copy</FileLink>}
              {connected && isOpen(r.status) && (
                <div className="flex flex-wrap gap-2">
                  <ActionForm action={checkSignature} submit="Check status" buttonClass="btn-quiet"><input type="hidden" name="requestId" value={r.id} /></ActionForm>
                  <ActionForm action={remindSignature} submit="Send reminder" buttonClass="btn-quiet"><input type="hidden" name="requestId" value={r.id} /></ActionForm>
                  <ActionForm action={cancelSignature} submit="Cancel" buttonClass="btn-quiet"><input type="hidden" name="requestId" value={r.id} /></ActionForm>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
