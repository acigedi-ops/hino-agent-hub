import Link from "next/link";
import { FileLink } from "@/components/FileViewer";
import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { canChange, requireUser, viewScope } from "@/lib/auth";
import { LOST_REASONS, POLICY_LINES, daysUntil, fmtDate, fmtMoney } from "@/lib/contacts";
import { addNote, addPolicy, addTask, deleteDocument, sendToEzlynx, resendIntakeToEzlynx, reassignContact, setReferralSource, setPolicyStatus, setReferrer, setStage, uploadDocument } from "@/app/actions";
import { showCode } from "@/lib/referrals";
import { OTHER_DOC_KINDS, REQUIRED_DOCS, REQUIRED_DOC_HINTS, fmtSize, missingDocs } from "@/lib/documents";
import { ActionForm } from "@/components/ActionForm";
import { TaskRow } from "@/components/TaskRow";
import { today } from "@/lib/tasks";
import { FEE_STATUS } from "@/lib/fees";
import { StageBadge } from "@/components/StageBadge";
import { EZLYNX_FILE_TYPES, missingForEzlynx } from "@/lib/ezlynx-push";
import { ezlynxConnected, ezlynxDocsConnected } from "@/lib/ezlynx-sync";
import { ESign } from "@/components/ESign";
import { signwellConnected, signwellLive } from "@/lib/signwell";

export default async function ContactPage({ params }: { params: Promise<{ id: string }> }) {
  const u = await requireUser();
  const { id } = await params;
  const c = await db.contact.findFirst({
    where: { id, ...viewScope(u) },
    include: {
      agent: true, intake: { select: { updatedAt: true } },
      tasks: { where: { OR: [{ doneAt: null }, { doneAt: { gte: new Date(Date.now() - 30 * 864e5) } }] }, orderBy: [{ doneAt: { sort: "desc", nulls: "first" } }, { dueOn: "asc" }], take: 30, include: { assignee: { select: { name: true } }, policy: { select: { premium: true, expirationDate: true } } } },
      agencyFees: { orderBy: { createdAt: "desc" } },
      signRequests: { orderBy: { createdAt: "desc" }, take: 20, include: { sentBy: { select: { name: true } } } },
      referralSource: { select: { id: true, name: true, kind: true } },
      referredBy: { select: { id: true, fullName: true, agentId: true } },
      referrals: { select: { id: true, fullName: true, stage: true, agentId: true, referredAt: true, referralRewardedAt: true }, orderBy: { referredAt: "desc" } },
      policies: { orderBy: { expirationDate: "asc" } },
      documents: { orderBy: { createdAt: "desc" }, select: { id: true, kind: true, filename: true, size: true, createdAt: true, ezlynxSentAt: true, mimeType: true, uploadedBy: { select: { name: true } } } },
      ezlynxDocs: { orderBy: { addedAt: "desc" }, take: 50 },
      activities: { orderBy: { createdAt: "desc" }, take: 100, include: { user: true } },
    },
  });
  if (!c) notFound();
  /** Another agent's client: everything can be read, nothing can be changed. The server actions refuse as well. */
  const ro = !canChange(u, c.agentId);
  const agents = u.role === "ADMIN" ? await db.user.findMany({ where: { active: true }, orderBy: { name: "asc" } }) : [];
  const sources = await db.referralSource.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true, kind: true } });
  const isClient = c.stage === "CLIENT";
  const ezMissing = missingForEzlynx(c);
  const ezOn = ezlynxConnected(c.type);
  const ezDocs = ezlynxDocsConnected(c.type);
  const missing = missingDocs(c.documents.map((d) => d.kind));
  const others = c.documents.filter((d) => !(REQUIRED_DOCS as readonly string[]).includes(d.kind));
  const docRow = (d: (typeof c.documents)[number]) => (
    <div key={d.id} className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-2 first:border-0 first:pt-0">
      <div className="min-w-0 text-sm">
        <FileLink className="font-semibold underline" href={`/contacts/${c.id}/documents/${d.id}`} name={d.filename} type={d.mimeType}>{d.kind}</FileLink>
        <div className="truncate text-xs text-muted">{d.filename} · {fmtSize(d.size)} · {d.uploadedBy.name} · {fmtDate(d.createdAt)}{d.ezlynxSentAt ? " · Copied to EZLynx" : c.ezlynxSentAt && ezDocs && !EZLYNX_FILE_TYPES.includes(d.mimeType) ? " · Not copied: EZLynx only takes PDF, JPG and PNG" : ""}</div>
      </div>
      {u.role === "ADMIN" && (
        <ActionForm action={deleteDocument} submit="Delete" buttonClass="btn-quiet"><input type="hidden" name="documentId" value={d.id} /></ActionForm>
      )}
    </div>
  );
  /** Referrals cross agents, so only link to a contact this person is allowed to open. */
  const see = (agentId: string) => u.role === "ADMIN" || agentId === u.id;

  return (
    <div className="space-y-6" data-ro={ro ? "" : undefined}>
      {ro && <p className="rounded-md border border-gold-dark bg-gold/15 px-3 py-2 text-sm"><span className="font-semibold">View only.</span> This is {c.agent.name}&apos;s client, so you can look at the file but not change it.</p>}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2"><h1 className="h1">{c.fullName}</h1><StageBadge stage={c.stage} /></div>
          <p className="text-sm text-muted">
            {c.type === "COMMERCIAL" ? "Commercial" : "Personal"}
            {c.phone ? ` · ${c.phone}` : ""}{c.email ? ` · ${c.email}` : ""}{c.address ? ` · ${c.address}` : ""}
          </p>
          <p className="text-xs text-muted">Agent: {c.agent.name}{c.leadSource ? ` · Source: ${c.leadSource}` : ""}{c.priority ? ` · Priority: ${c.priority}` : ""}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {!ro && <Link href={`/contacts/${c.id}/intake`} className="btn-gold">{c.intake ? "Open intake form" : "Fill intake form"}</Link>}
          {c.intake && <FileLink href={`/contacts/${c.id}/intake/pdf`} name={`Intake form - ${c.fullName}.pdf`} type="application/pdf" className="btn-quiet">Intake PDF</FileLink>}
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <div className="space-y-6">
          {!ro && <section className="space-y-2">
            <h2 className="h2">Stage</h2>
            <div className="card space-y-3">
              {isClient ? (
                <p className="text-sm text-muted">This contact is a client because their policy was sold in EZLynx or is on the policy report. They become a former client automatically when the last policy ends.</p>
              ) : (
                c.stage === "LOST" ? (
                  <div className="space-y-2">
                    <p className="text-sm"><span className="font-semibold">Lost{c.lostReason ? `: ${c.lostReason}` : ""}.</span>{c.requoteDate ? ` Requote on ${fmtDate(c.requoteDate)}.` : ""}</p>
                    <ActionForm action={setStage} submit="Reopen as applicant" buttonClass="btn-quiet"><input type="hidden" name="contactId" value={c.id} /><input type="hidden" name="stage" value="APPLICANT" /></ActionForm>
                  </div>
                ) : c.stage === "FORMER" ? (
                  <p className="text-sm text-muted">This is a former client: their last policy ended. They become a client again when a new policy is on the report.</p>
                ) : (
                  <>
                    <p className="text-sm text-muted">They become a client automatically when their policy is on the new business report.</p>
                    <details>
                      <summary className="inline-flex min-h-11 cursor-pointer items-center text-sm font-semibold underline md:min-h-0">Mark as lost</summary>
                      <ActionForm action={setStage} submit="Mark as lost" className="mt-2 space-y-3" buttonClass="btn-quiet">
                        <input type="hidden" name="contactId" value={c.id} /><input type="hidden" name="stage" value="LOST" />
                        <div className="grid gap-3 sm:grid-cols-2">
                          <div><label className="label" htmlFor="lostReason">Why</label>
                            <select className="input" id="lostReason" name="lostReason" defaultValue="" required>
                              <option value="" disabled>Pick a reason</option>{LOST_REASONS.map((r) => <option key={r}>{r}</option>)}
                            </select></div>
                          <div><label className="label" htmlFor="requoteDate">Requote date (optional)</label>
                            <input className="input" id="requoteDate" name="requoteDate" type="date" /></div>
                        </div>
                      </ActionForm>
                    </details>
                  </>
                )
              )}
              <Link className="inline-block text-sm font-semibold underline" href={`/inbox/new?contact=${c.id}`}>Send a message about this {c.stage === "CLIENT" ? "client" : "applicant"}</Link>
              {u.role === "ADMIN" && (
                <ActionForm action={reassignContact} submit="Reassign" className="flex flex-wrap items-end gap-2 border-t border-line pt-3" buttonClass="btn-quiet">
                  <input type="hidden" name="contactId" value={c.id} />
                  <div><label className="label" htmlFor="agentId">Owning agent</label>
                    <select className="input" id="agentId" name="agentId" defaultValue={c.agentId}>{agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></div>
                </ActionForm>
              )}
            </div>
          </section>}

          <section className="space-y-2">
            <h2 className="h2">Policies</h2>
            <div className="card space-y-3">
              {c.policies.length === 0 && c.soldAt && <p className="text-sm"><span className="font-semibold">Sold in EZLynx on {fmtDate(c.soldAt)}{[c.soldCarrier, c.soldLine, c.soldPremium ? fmtMoney(Number(c.soldPremium)) : ""].filter(Boolean).length ? `: ${[c.soldCarrier, c.soldLine, c.soldPremium ? fmtMoney(Number(c.soldPremium)) : ""].filter(Boolean).join(", ")}` : ""}.</span> <span className="text-muted">Details pending: the policy number and dates come with the next policy report.</span></p>}
              {c.policies.length === 0 && !c.soldAt && <p className="text-sm text-muted">No policies yet. This applicant becomes a client when their policy shows up on the EZLynx new business report the owner uploads.</p>}
              {c.policies.map((p) => (
                <div key={p.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-2 last:border-0 last:pb-0">
                  <div className="text-sm">
                    <div className="font-semibold">{p.line} · {p.carrier} · {p.policyNumber}</div>
                    <div className="text-muted">{fmtMoney(Number(p.premium))} · {fmtDate(p.effectiveDate)} to {fmtDate(p.expirationDate)}
                      {p.status === "ACTIVE" ? ` · renews in ${daysUntil(p.expirationDate)} days` : ` · ${p.status.toLowerCase()}`}</div>
                  </div>
                  {u.role === "ADMIN" && <ActionForm action={setPolicyStatus} submit="Set" className="flex items-center gap-2" buttonClass="btn-quiet">
                    <input type="hidden" name="policyId" value={p.id} />
                    <select className="input" name="status" defaultValue={p.status} aria-label="Policy status">
                      <option value="ACTIVE">Active</option><option value="CANCELLED">Cancelled</option><option value="EXPIRED">Expired</option>
                    </select>
                  </ActionForm>}
                </div>
              ))}
              {u.role === "ADMIN" && <details className="border-t border-line pt-3">
                <summary className="cursor-pointer text-sm font-semibold">Add a policy by hand (owner only)</summary>
                <ActionForm action={addPolicy} submit="Add policy" className="mt-3 space-y-3">
                  <input type="hidden" name="contactId" value={c.id} />
                  <div className="grid gap-3 sm:grid-cols-3">
                    <div><label className="label" htmlFor="line">Line</label><select className="input" id="line" name="line">{POLICY_LINES.map((l) => <option key={l}>{l}</option>)}</select></div>
                    <div><label className="label" htmlFor="carrier">Carrier</label><input className="input" id="carrier" name="carrier" required /></div>
                    <div><label className="label" htmlFor="policyNumber">Policy number</label><input className="input" id="policyNumber" name="policyNumber" required /></div>
                    <div><label className="label" htmlFor="premium">Premium ($)</label><input className="input" id="premium" name="premium" inputMode="decimal" required /></div>
                    <div><label className="label" htmlFor="effectiveDate">Effective</label><input className="input" id="effectiveDate" name="effectiveDate" type="date" required /></div>
                    <div><label className="label" htmlFor="expirationDate">Expires</label><input className="input" id="expirationDate" name="expirationDate" type="date" required /></div>
                  </div>
                </ActionForm>
              </details>}
            </div>
          </section>
          {!ro && <section className="space-y-2">
            <h2 className="h2">Agency fee</h2>
            <div className="card space-y-3 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="max-w-xs text-muted">Have the client sign the fee disclosure, then create the payment link.</p>
                <div className="flex flex-wrap gap-2">
                  <a className="btn-quiet" href={`/contacts/${c.id}/fee-disclosure`} target="_blank">Print fee disclosure</a>
                  <Link className="btn-gold" href={`/fees?contact=${c.id}`}>Create fee link</Link>
                </div>
              </div>
              {c.agencyFees.map((fee) => (
                <div key={fee.id} className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-2">
                  <Link className="underline" href={`/fees?fee=${fee.id}`}>{fmtMoney(Number(fee.amount))} · {(fee.paidAt ?? fee.createdAt).toLocaleDateString("en-US", { timeZone: "America/Los_Angeles", month: "short", day: "numeric", year: "numeric" })}</Link>
                  <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${FEE_STATUS[fee.status][1]}`}>{FEE_STATUS[fee.status][0]}</span>
                </div>
              ))}
            </div>
          </section>}
          {(!ro || c.signRequests.length > 0) && <ESign contactId={c.id} email={ro ? null : c.email} requests={c.signRequests} connected={!ro && signwellConnected()} live={signwellLive()} isOwner={u.role === "ADMIN"} />}
          <section className="space-y-2">
            <h2 className="h2">Referrals</h2>
            <div className="card space-y-3 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-xs font-semibold uppercase tracking-wide text-muted">Their referral code</div>
                  <div className="select-all text-xl font-bold tracking-wider">{c.referralCode ? showCode(c.referralCode) : "None yet"}</div>
                </div>
                <p className="max-w-xs text-xs text-muted" hidden={ro}>Give this code to {c.fullName.split(" ")[0]} to share with family and friends. Enter it when you add the person they send.</p>
              </div>
              <div className="border-t border-line pt-3" hidden={ro && !c.referralSource}>
                {c.referralSource && <p className="mb-2">Sent by <Link className="font-semibold underline" href={`/sources/${c.referralSource.id}`}>{c.referralSource.name}</Link> ({c.referralSource.kind}).</p>}
                <ActionForm action={setReferralSource} submit="Save" className="flex flex-wrap items-end gap-2" buttonClass="btn-quiet">
                  <input type="hidden" name="contactId" value={c.id} />
                  <div><label className="label" htmlFor="referralSourceId">Referral source (business)</label>
                    <select className="input" id="referralSourceId" name="referralSourceId" defaultValue={c.referralSource?.id ?? ""}><option value="">None</option>{sources.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></div>
                </ActionForm>
              </div>
              {c.referredBy ? (
                <p className="border-t border-line pt-3">Referred by{" "}
                  {see(c.referredBy.agentId) ? <Link className="font-semibold underline" href={`/contacts/${c.referredBy.id}`}>{c.referredBy.fullName}</Link> : <span className="font-semibold">{c.referredBy.fullName}</span>}
                  {c.referredAt ? ` on ${fmtDate(c.referredAt)}` : ""}.</p>
              ) : (
                <ActionForm action={setReferrer} submit="Save" className="flex flex-wrap items-end gap-2 border-t border-line pt-3" buttonClass="btn-quiet">
                  <input type="hidden" name="contactId" value={c.id} />
                  <div><label className="label" htmlFor="referralCode">Referred by (client or business code)</label>
                    <input className="input max-w-48 uppercase" id="referralCode" name="referralCode" placeholder="RH- or RS-" autoComplete="off" required /></div>
                </ActionForm>
              )}
              {c.referrals.length > 0 && (
                <div className="border-t border-line pt-3">
                  <div className="mb-1 font-semibold">People {c.fullName.split(" ")[0]} referred ({c.referrals.length})</div>
                  <ul className="space-y-1">
                    {c.referrals.map((r) => (
                      <li key={r.id} className="flex flex-wrap items-center gap-2">
                        {see(r.agentId) ? <Link className="underline" href={`/contacts/${r.id}`}>{r.fullName}</Link> : <span>{r.fullName}</span>}
                        <StageBadge stage={r.stage} />
                        <span className="text-xs text-muted">{fmtDate(r.referredAt)}{r.referralRewardedAt ? ` · reward sent ${fmtDate(r.referralRewardedAt)}` : ""}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          </section>
          <section className="space-y-2">
            <h2 className="h2">Required documents{missing.length ? ` (${missing.length} missing)` : ""}</h2>
            <div className="grid gap-3 sm:grid-cols-2">
              {REQUIRED_DOCS.map((kind, i) => {
                const files = c.documents.filter((d) => d.kind === kind);
                return (
                  <div key={kind} className={`card space-y-2 ${files.length ? "" : "border-red-300"}`}>
                    <div className="flex items-start justify-between gap-2">
                      <div className="font-semibold">{kind}</div>
                      <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-semibold ${files.length ? "bg-green-50 text-green-800" : "bg-red-50 text-red-800"}`}>{files.length ? "On file" : "Missing"}</span>
                    </div>
                    <p className="text-xs text-muted">{REQUIRED_DOC_HINTS[kind]}</p>
                    {files.map((d) => docRow(d))}
                    <ActionForm action={uploadDocument} submit={files.length ? "Add another" : "Upload"} className="space-y-2 border-t border-line pt-2" buttonClass="btn-quiet">
                      <input type="hidden" name="contactId" value={c.id} /><input type="hidden" name="kind" value={kind} />
                      <input className="input" id={`req-file-${i}`} name="file" type="file" aria-label={`${kind} file`} accept="application/pdf,image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif" required />
                    </ActionForm>
                  </div>
                );
              })}
            </div>
          </section>
          <section className="space-y-2">
            <h2 className="h2">Other documents</h2>
            <div className="card space-y-3">
              {others.length === 0 && <p className="text-sm text-muted">Licenses, registrations and any other files for this person go here.</p>}
              {others.map((d) => docRow(d))}
              <ActionForm action={uploadDocument} submit="Upload" className="flex flex-wrap items-end gap-2 border-t border-line pt-3" buttonClass="btn-quiet">
                <input type="hidden" name="contactId" value={c.id} />
                <div className="w-full md:w-auto"><label className="label" htmlFor="doc-kind">Type</label>
                  <select className="input" id="doc-kind" name="kind">{OTHER_DOC_KINDS.map((k) => <option key={k}>{k}</option>)}</select></div>
                <div className="min-w-0 basis-full md:flex-1 md:basis-0"><label className="label" htmlFor="doc-file">File (photo of any size, or PDF up to 25 MB)</label>
                  <input className="input" id="doc-file" name="file" type="file" accept="application/pdf,image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif" required /></div>
              </ActionForm>
            </div>
          </section>

          {c.ezlynxDocs.length > 0 && <section className="space-y-2">
            <h2 className="h2">In EZLynx ({c.ezlynxDocs.length})</h2>
            <div className="card space-y-2 text-sm">
              <p className="text-muted">These files are kept in EZLynx. Only the name and date are shown here, so ask the office if you need a copy.</p>
              <ul className="divide-y divide-line">
                {c.ezlynxDocs.map((d) => (
                  <li key={d.id} className="flex flex-wrap items-baseline justify-between gap-x-3 py-1.5">
                    <span className="min-w-0 break-words font-semibold">{d.name}</span>
                    <span className="text-muted">{[d.policyNumber ? `Policy ${d.policyNumber}` : "", fmtDate(d.addedAt)].filter(Boolean).join(" · ")}</span>
                  </li>
                ))}
              </ul>
            </div>
          </section>}
        </div>

        <div className="space-y-6">
        {!ro && <section className="space-y-2">
          <h2 className="h2">EZLynx</h2>
          <div className="card space-y-2 text-sm">
            {c.ezlynxSentAt ? (
              <p><span className="font-semibold">Sent to EZLynx</span> on {fmtDate(c.ezlynxSentAt)}. Look for them there under the same name. Changes made here after that date are not sent again.</p>
            ) : null}
            {c.ezlynxSentAt && ezDocs ? (
              <>
                <p className="text-muted">Files uploaded here are copied to their Documents in EZLynx, in the folder Rhino Agent Portal. {c.ezlynxIntakeSentAt ? `The intake form was copied on ${fmtDate(c.ezlynxIntakeSentAt)}.` : "The intake form is copied when it is first saved."}</p>
                {c.ezlynxIntakeSentAt && <ActionForm action={resendIntakeToEzlynx} submit="Send the intake form again" buttonClass="btn-quiet"><input type="hidden" name="contactId" value={c.id} /></ActionForm>}
              </>
            ) : c.ezlynxSentAt ? (
              <p className="text-muted">Files are not copied to EZLynx yet.</p>
            ) : !ezOn ? (
              <p className="text-muted">Not sent. {c.type === "COMMERCIAL" ? "Commercial applicants are not connected to EZLynx yet." : "EZLynx is not connected yet."} {u.role === "ADMIN" ? "Add the Zapier address in Render to turn this on." : "The owner turns this on."}</p>
            ) : ezMissing.length ? (
              <p><span className="font-semibold">Not sent yet.</span> EZLynx needs the {ezMissing.join(", ")}. Add it on the <Link className="underline" href={`/contacts/${c.id}/intake`}>intake form</Link> and it goes over when you save.</p>
            ) : (
              <>
                <p><span className="font-semibold">Not sent yet.</span>{c.ezlynxError ? ` Last try failed: ${c.ezlynxError}.` : ""}</p>
                <ActionForm action={sendToEzlynx} submit="Send to EZLynx" buttonClass="btn-quiet"><input type="hidden" name="contactId" value={c.id} /></ActionForm>
              </>
            )}
          </div>
        </section>}
        {!ro && <section className="space-y-2">
          <h2 className="h2">Follow-ups</h2>
          <div className="card space-y-3">
            <ActionForm action={addTask} submit="Add follow-up" className="flex flex-wrap items-end gap-2" buttonClass="btn-quiet">
              <input type="hidden" name="contactId" value={c.id} />
              <div className="min-w-0 flex-1 basis-48"><label className="label" htmlFor="taskTitle">What to do</label>
                <input className="input" id="taskTitle" name="title" maxLength={300} placeholder="Call back with the quote" required /></div>
              <div><label className="label" htmlFor="taskDue">Due</label><input className="input" id="taskDue" name="dueOn" type="date" defaultValue={today().toISOString().slice(0, 10)} /></div>
            </ActionForm>
            {c.tasks.length > 0 && <div className="-mx-4 -mb-4 border-t border-line">{c.tasks.map((x) => <TaskRow key={x.id} t={x} today={today()} showContact={false} showAgent={u.role === "ADMIN"} />)}</div>}
          </div>
        </section>}
        <section className="space-y-2">
          <h2 className="h2">Timeline</h2>
          <div className="card space-y-3">
            <ActionForm action={addNote} submit="Add note" className="space-y-2" buttonClass="btn-quiet">
              <input type="hidden" name="contactId" value={c.id} />
              <textarea className="input" name="text" rows={2} placeholder="Call notes, what was quoted, next step..." aria-label="Note" />
            </ActionForm>
            <ul className="space-y-2">
              {c.activities.map((a) => (
                <li key={a.id} className="border-t border-line pt-2 text-sm">
                  <div className="whitespace-pre-wrap">{a.text}</div>
                  <div className="text-xs text-muted">{a.user.name} · {a.createdAt.toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: "America/Los_Angeles" })}</div>
                </li>
              ))}
            </ul>
          </div>
        </section>
        </div>
      </div>
    </div>
  );
}
