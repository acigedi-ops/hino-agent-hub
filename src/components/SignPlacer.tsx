"use client";
import Link from "next/link";
import { type PointerEvent as RPointerEvent, useEffect, useRef, useState, useTransition } from "react";
import { PDFJS, loadPdfLib, type PdfDoc, type PdfLib } from "@/components/FileViewer";
import { sendPdfForSignature } from "@/app/esign-actions";
import { MARKS, MAX_MARKS, MAX_SIGN_PAGES, MAX_SIGN_PDF_BYTES, SIGN_KINDS, type Mark, type MarkType } from "@/lib/esign-status";

type Placed = Mark & { id: number };
/** A page's size in points as it is shown (after any turn stored in the PDF). */
type Size = { w: number; h: number };

const COLORS: Record<MarkType, string> = { signature: "border-amber-600 bg-amber-300/60", initial: "border-blue-600 bg-blue-300/60", date: "border-green-700 bg-green-300/60" };
const clamp = (v: number, hi: number) => Math.min(Math.max(v, 0), Math.max(hi, 0));

function PageView({ doc, n, size, marks, onAdd, onMove, onRemove }: {
  doc: PdfDoc; n: number; size: Size; marks: Placed[];
  onAdd: (x: number, y: number) => void; onMove: (id: number, x: number, y: number) => void; onRemove: (id: number) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ id: number; dx: number; dy: number; moved: boolean } | null>(null);
  useEffect(() => {
    const el = box.current, c = canvas.current;
    if (!el || !c) return;
    let task: { promise: Promise<void>; cancel(): void } | null = null, stopped = false;
    (async () => {
      const page = await doc.getPage(n);
      if (stopped) return;
      const base = page.getViewport({ scale: 1 });
      let scale = (el.clientWidth / base.width) * Math.min(window.devicePixelRatio || 1, 2);
      scale = Math.min(scale, Math.sqrt(8_000_000 / (base.width * base.height)));
      const viewport = page.getViewport({ scale });
      c.width = Math.floor(viewport.width); c.height = Math.floor(viewport.height);
      task = page.render({ canvas: c, viewport });
      await task.promise;
    })().catch(() => { /* a page that cannot be drawn stays blank */ });
    return () => { stopped = true; task?.cancel(); };
  }, [doc, n]);

  /** Where a pointer is on the page, as a share of its width and height. */
  const spot = (e: { clientX: number; clientY: number }) => { const r = box.current!.getBoundingClientRect(); return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height }; };
  const down = (e: RPointerEvent, m: Placed) => {
    e.stopPropagation(); (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    const p = spot(e); drag.current = { id: m.id, dx: p.x - m.x, dy: p.y - m.y, moved: false };
  };
  const move = (e: RPointerEvent, m: Placed) => {
    const d = drag.current; if (!d || d.id !== m.id) return;
    const p = spot(e), k = MARKS[m.type]; d.moved = true;
    onMove(m.id, clamp(p.x - d.dx, 1 - k.w / size.w), clamp(p.y - d.dy, 1 - k.h / size.h));
  };
  return (
    <div
      ref={box} data-sign-page={n} className="relative mx-auto mb-4 w-full max-w-3xl cursor-crosshair touch-pan-y select-none bg-white shadow ring-1 ring-line"
      style={{ aspectRatio: `${size.w} / ${size.h}` }}
      onClick={(e) => { const p = spot(e); onAdd(p.x, p.y); }}
    >
      <canvas ref={canvas} className="block h-full w-full" />
      {marks.map((m) => {
        const k = MARKS[m.type];
        return (
          <div
            key={m.id} data-mark={m.type} title="Drag to move" onClick={(e) => e.stopPropagation()}
            onPointerDown={(e) => down(e, m)} onPointerMove={(e) => move(e, m)} onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}
            className={`absolute flex cursor-move touch-none items-center overflow-visible rounded-sm border-2 ${COLORS[m.type]}`}
            style={{ left: `${m.x * 100}%`, top: `${m.y * 100}%`, width: `${(k.w / size.w) * 100}%`, height: `${(k.h / size.h) * 100}%` }}
          >
            <span className="pointer-events-none truncate px-1 text-[10px] font-bold leading-none text-ink">{k.label}</span>
            <button
              type="button" aria-label={`Remove ${k.label}`} onPointerDown={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); onRemove(m.id); }}
              className="absolute -right-3 -top-3 flex h-6 w-6 items-center justify-center rounded-full bg-ink text-sm font-bold leading-none text-white"
            >×</button>
          </div>
        );
      })}
      <span className="pointer-events-none absolute bottom-1 right-2 text-[10px] text-muted">Page {n}</span>
    </div>
  );
}

/** Pick a PDF, click where the client signs, initials and dates, then send it. */
export function SignPlacer({ contactId, live }: { contactId: string; live: boolean }) {
  const [file, setFile] = useState<File | null>(null);
  const [doc, setDoc] = useState<PdfDoc | null>(null);
  const [sizes, setSizes] = useState<Size[]>([]);
  const [tool, setTool] = useState<MarkType>("signature");
  const [marks, setMarks] = useState<Placed[]>([]);
  const [title, setTitle] = useState("");
  const [kind, setKind] = useState<string>(SIGN_KINDS[0]);
  const [problem, setProblem] = useState("");
  const [done, setDone] = useState("");
  const [sending, startSending] = useTransition();
  const nextId = useRef(1);

  useEffect(() => {
    setDoc(null); setSizes([]); setMarks([]); setProblem("");
    if (!file) return;
    if (file.size > MAX_SIGN_PDF_BYTES) { setProblem("That PDF is over 10 MB. Compress it or split it in two."); return; }
    let stopped = false, loading: ReturnType<PdfLib["getDocument"]> | null = null;
    (async () => {
      const [data, lib] = await Promise.all([file.arrayBuffer(), loadPdfLib()]);
      if (stopped) return;
      loading = lib.getDocument({ data: new Uint8Array(data), cMapUrl: `${PDFJS}/cmaps/`, standardFontDataUrl: `${PDFJS}/standard_fonts/`, wasmUrl: `${PDFJS}/wasm/`, iccUrl: `${PDFJS}/iccs/` });
      const d = await loading.promise;
      if (stopped) return;
      if (d.numPages > MAX_SIGN_PAGES) { setProblem(`That PDF has ${d.numPages} pages. The most that can be sent is ${MAX_SIGN_PAGES}.`); return; }
      const all: Size[] = [];
      for (let n = 1; n <= d.numPages; n++) { const v = (await d.getPage(n)).getViewport({ scale: 1 }); all.push({ w: v.width, h: v.height }); }
      if (stopped) return;
      setSizes(all); setDoc(d);
    })().catch((e: { name?: string }) => { if (!stopped) setProblem(e?.name === "PasswordException" ? "This PDF is locked with a password. Open it, print it to a new PDF, and choose that one." : "This PDF could not be opened. Try another copy of it."); });
    return () => { stopped = true; loading?.destroy().catch(() => {}); };
  }, [file]);

  const add = (page: number, x: number, y: number) => {
    if (marks.length >= MAX_MARKS) return;
    const k = MARKS[tool], s = sizes[page - 1];
    // The box is centered on the click, and kept on the page.
    setMarks((all) => [...all, { id: nextId.current++, type: tool, page, x: clamp(x - k.w / s.w / 2, 1 - k.w / s.w), y: clamp(y - k.h / s.h / 2, 1 - k.h / s.h) }]);
  };
  const signatures = marks.filter((m) => m.type === "signature").length;
  const send = () => {
    if (!file) return;
    setProblem("");
    if (title.trim().length < 3) { setProblem("Give the document a short name the client will recognize."); return; }
    if (marks.length && !signatures) { setProblem("Place at least one signature, or remove the other boxes."); return; }
    const data = new FormData();
    data.set("contactId", contactId); data.set("title", title); data.set("kind", kind); data.set("file", file);
    data.set("marks", JSON.stringify(marks.map(({ type, page, x, y }) => ({ type, page, x, y }))));
    startSending(async () => {
      const r = await sendPdfForSignature({}, data);
      if (r.error) setProblem(r.error); else setDone(r.ok ?? "Sent.");
    });
  };

  if (done) return (
    <div className="card space-y-3 text-sm">
      <p role="status" className="rounded-md bg-green-50 px-3 py-2 text-green-800">{done}</p>
      <div className="flex flex-wrap gap-2">
        <Link className="btn-gold" href={`/contacts/${contactId}`}>Back to the client</Link>
        <button type="button" className="btn-quiet" onClick={() => { setDone(""); setFile(null); setTitle(""); }}>Send another PDF</button>
      </div>
    </div>
  );

  return (
    <div className="space-y-4">
      {!live && <p className="rounded-md border border-gold-dark bg-gold/15 px-3 py-2 text-sm"><span className="font-semibold">Test mode.</span> Documents sent now are free practice runs and are not legally binding.</p>}
      <div className="card grid gap-3 text-sm sm:grid-cols-3">
        <div><label className="label" htmlFor="sp-file">1. PDF (up to 10 MB)</label>
          <input className="input" id="sp-file" type="file" accept="application/pdf" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></div>
        <div><label className="label" htmlFor="sp-title">Document name the client will see</label>
          <input className="input" id="sp-title" maxLength={80} placeholder="Uninsured motorist rejection form" value={title} onChange={(e) => setTitle(e.target.value)} /></div>
        <div><label className="label" htmlFor="sp-kind">File the signed copy as</label>
          <select className="input" id="sp-kind" value={kind} onChange={(e) => setKind(e.target.value)}>{SIGN_KINDS.map((k) => <option key={k}>{k}</option>)}</select></div>
      </div>
      {file && !doc && !problem && <p className="text-sm text-muted" role="status">Opening the PDF...</p>}
      {doc && (
        <>
          <div className="sticky top-0 z-10 -mx-1 space-y-2 rounded-md border border-line bg-paper/95 p-2 text-sm backdrop-blur md:top-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold">2. Pick a box, then click the page where it goes:</span>
              {(Object.keys(MARKS) as MarkType[]).map((t) => (
                <button key={t} type="button" aria-pressed={tool === t} onClick={() => setTool(t)} className={tool === t ? "btn" : "btn-quiet"}>{MARKS[t].label}</button>
              ))}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-muted" data-mark-count={marks.length}>
                {marks.length === 0 ? "Nothing placed yet. Drag a box to move it, or press × to remove it." : `${signatures} signature${signatures === 1 ? "" : "s"}, ${marks.length - signatures} other box${marks.length - signatures === 1 ? "" : "es"} placed.`}
              </span>
              <button type="button" className="btn-gold" disabled={sending} onClick={send}>{sending ? "Sending..." : marks.length ? "3. Send to sign" : "Send with a signature page at the end"}</button>
            </div>
            {problem && <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-red-800">{problem}</p>}
          </div>
          <div>
            {sizes.map((s, i) => (
              <PageView
                key={i} doc={doc} n={i + 1} size={s} marks={marks.filter((m) => m.page === i + 1)}
                onAdd={(x, y) => add(i + 1, x, y)}
                onMove={(id, x, y) => setMarks((all) => all.map((m) => (m.id === id ? { ...m, x, y } : m)))}
                onRemove={(id) => setMarks((all) => all.filter((m) => m.id !== id))}
              />
            ))}
          </div>
        </>
      )}
      {!doc && problem && <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-800">{problem}</p>}
    </div>
  );
}
