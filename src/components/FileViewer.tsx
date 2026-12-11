"use client";
import pdfjsPackage from "pdfjs-dist/package.json";
import { type MouseEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

/** A photo or PDF the viewer can show: its name, its type ("image/jpeg", "application/pdf") and where to read it. */
export type ViewFile = { name: string; type: string; url: string };

export const canView = (type: string) => type === "application/pdf" || (type.startsWith("image/") && !/hei[cf]/i.test(type));

/** The few parts of pdf.js the viewer uses. The library itself is loaded from /pdfjs only when a PDF is opened. */
export type Viewport = { width: number; height: number };
export type PdfPage = { getViewport(o: { scale: number }): Viewport; render(o: { canvas: HTMLCanvasElement; viewport: Viewport }): { promise: Promise<void>; cancel(): void } };
export type PdfDoc = { numPages: number; getPage(n: number): Promise<PdfPage> };
export type PdfLib = { GlobalWorkerOptions: { workerSrc: string }; getDocument(o: Record<string, unknown>): { promise: Promise<PdfDoc>; destroy(): Promise<void> } };

export const PDFJS = "/pdfjs";
const stamp = `?v=${pdfjsPackage.version}`;
let pdfLib: Promise<PdfLib> | null = null;
export function loadPdfLib() {
  pdfLib ??= (import(/* webpackIgnore: true */ `${PDFJS}/pdf.min.mjs${stamp}`) as Promise<PdfLib>).then((lib) => {
    lib.GlobalWorkerOptions.workerSrc = `${PDFJS}/pdf.worker.min.mjs${stamp}`;
    return lib;
  });
  pdfLib.catch(() => { pdfLib = null; });
  return pdfLib;
}

const ZOOMS = [1, 1.5, 2, 3];
const GONE = "This file is no longer kept in the chat. If it was saved to a client, open it from that client's Documents.";

/** One page of a PDF. It is drawn when it comes near the screen and cleared when it is far away, so long files stay light on a phone. */
function Page({ doc, n, shape, zoom }: { doc: PdfDoc; n: number; shape: number; zoom: number }) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [near, setNear] = useState(n <= 2);
  useEffect(() => {
    const el = box.current;
    if (!el || typeof IntersectionObserver === "undefined") { setNear(true); return; }
    // Measured against the viewer's own scrolling area, with a margin so a page is ready before it is reached.
    const io = new IntersectionObserver((e) => setNear(e[e.length - 1].isIntersecting), { root: el.closest("[data-scroll]"), rootMargin: "1200px 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  useEffect(() => {
    const el = box.current, c = canvas.current;
    if (!near || !el || !c) return;
    let task: ReturnType<PdfPage["render"]> | null = null, stopped = false;
    (async () => {
      const page = await doc.getPage(n);
      if (stopped) return;
      const base = page.getViewport({ scale: 1 });
      // Sharp on a phone screen, but never so large that the phone refuses to draw it.
      let scale = (el.clientWidth / base.width) * Math.min(window.devicePixelRatio || 1, 2);
      scale = Math.min(scale, Math.sqrt(12_000_000 / (base.width * base.height)));
      const viewport = page.getViewport({ scale });
      c.width = Math.floor(viewport.width); c.height = Math.floor(viewport.height);
      task = page.render({ canvas: c, viewport });
      await task.promise;
    })().catch(() => { /* a cancelled or unreadable page stays blank */ });
    return () => { stopped = true; task?.cancel(); c.width = 0; c.height = 0; };
  }, [doc, n, near, zoom]);
  return (
    <div ref={box} className="mx-auto mb-3 bg-white shadow" style={{ width: `${zoom * 100}%`, maxWidth: `${zoom * 56}rem`, aspectRatio: String(shape) }} data-page={n}>
      <canvas ref={canvas} className="block h-full w-full" />
    </div>
  );
}

function Pdf({ url, zoom, say, bytes }: { url: string; zoom: number; say: (problem: string) => void; bytes: (data: Blob) => void }) {
  const [doc, setDoc] = useState<PdfDoc | null>(null);
  const [shapes, setShapes] = useState<number[]>([]);
  useEffect(() => {
    let stopped = false, loading: ReturnType<PdfLib["getDocument"]> | null = null;
    (async () => {
      const res = await fetch(url);
      if (res.status === 404) { say(GONE); return; }
      if (!res.ok) throw new Error(String(res.status));
      const data = await res.arrayBuffer();
      bytes(new Blob([data], { type: "application/pdf" }));
      const lib = await loadPdfLib();
      if (stopped) return;
      loading = lib.getDocument({
        data: new Uint8Array(data.slice(0)),
        cMapUrl: `${PDFJS}/cmaps/`, standardFontDataUrl: `${PDFJS}/standard_fonts/`, wasmUrl: `${PDFJS}/wasm/`, iccUrl: `${PDFJS}/iccs/`,
      });
      const d = await loading.promise;
      if (stopped) return;
      // Every page is given the first page's shape until it is drawn, so the scroll bar does not jump.
      const first = (await d.getPage(1)).getViewport({ scale: 1 });
      if (stopped) return;
      setShapes(Array.from({ length: d.numPages }, () => first.width / first.height));
      setDoc(d);
    })().catch((e: { name?: string }) => {
      if (!stopped) say(e?.name === "PasswordException" ? "This PDF is locked with a password, so it cannot be shown here. Download it and open it with the password." : "This PDF could not be shown here. Download it to open it.");
    });
    // Ending the loading task also frees the opened PDF and its background worker.
    return () => { stopped = true; loading?.destroy().catch(() => {}); };
    // The address alone decides what is loaded.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url]);
  if (!doc) return <p className="py-10 text-center text-sm text-white" role="status">Opening the PDF...</p>;
  return <>{shapes.map((s, i) => <Page key={i} doc={doc} n={i + 1} shape={s} zoom={zoom} />)}<p className="pb-2 text-center text-xs text-white/70">{doc.numPages === 1 ? "1 page" : `${doc.numPages} pages`}</p></>;
}

/**
 * Shows a photo or PDF on top of the page the person is on, full screen on a phone, so nothing opens in a new tab.
 * PDFs are drawn page by page by the hub itself, because an iPhone shows only the first page of a PDF placed inside a page.
 */
export function FileViewer({ file, onClose }: { file: ViewFile; onClose: () => void }) {
  const [zoom, setZoom] = useState(1);
  const [problem, setProblem] = useState("");
  const [saved, setSaved] = useState<string | null>(null);
  const close = useRef<HTMLButtonElement>(null);
  const pdf = file.type === "application/pdf";

  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", key);
    const before = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    close.current?.focus();
    return () => { document.removeEventListener("keydown", key); document.body.style.overflow = before; };
  }, [onClose]);
  // A PDF is downloaded from the copy already read for the screen, so it is not fetched twice.
  useEffect(() => () => { if (saved) URL.revokeObjectURL(saved); }, [saved]);

  /** A photo's width when it fits the screen, so zooming grows it from the size the person was looking at. */
  const photo = useRef<HTMLImageElement>(null);
  const fit = useRef(0);
  const zoomTo = (pick: (z: number) => number) => { if (zoom === 1 && photo.current) fit.current = photo.current.clientWidth; setZoom(pick); };
  const step = (by: number) => zoomTo((z) => ZOOMS[Math.min(ZOOMS.length - 1, Math.max(0, ZOOMS.indexOf(z) + by))]);
  const bar = "inline-flex min-h-10 min-w-10 items-center justify-center rounded-md border border-white/30 px-3 text-sm font-semibold text-white hover:bg-white/10 disabled:opacity-40";
  const outside = (e: MouseEvent) => { if (e.target === e.currentTarget) onClose(); };
  let body: ReactNode;
  if (problem) body = <p className="mx-auto max-w-md px-4 py-10 text-center text-sm text-white" role="alert">{problem}</p>;
  else if (pdf) body = <Pdf url={file.url} zoom={zoom} say={setProblem} bytes={(b) => setSaved(URL.createObjectURL(b))} />;
  else body = (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      ref={photo} src={file.url} alt={file.name} onError={() => setProblem(GONE)} onClick={() => zoomTo((z) => (z === 1 ? 2 : 1))}
      className={zoom === 1 ? "m-auto max-h-full max-w-full cursor-zoom-in object-contain" : "m-auto max-w-none shrink-0 cursor-zoom-out"}
      style={zoom === 1 ? undefined : { width: fit.current * zoom }}
    />
  );

  return createPortal(
    <div className="fixed inset-0 z-50 flex flex-col bg-ink/95" role="dialog" aria-modal="true" aria-label={file.name}>
      <div className="flex items-center gap-2 border-b border-white/15 bg-ink px-3 py-2" style={{ paddingTop: "max(0.5rem, env(safe-area-inset-top))" }}>
        <p className="min-w-0 flex-1 truncate text-sm font-semibold text-white">{file.name}</p>
        {!problem && <>
          <button type="button" className={bar} onClick={() => step(-1)} disabled={zoom === ZOOMS[0]} aria-label="Zoom out">−</button>
          <button type="button" className={bar} onClick={() => step(1)} disabled={zoom === ZOOMS[ZOOMS.length - 1]} aria-label="Zoom in">+</button>
        </>}
        <a className={bar} href={saved ?? file.url} download={file.name}>Download</a>
        <button ref={close} type="button" className={`${bar} bg-white/10`} onClick={onClose}>Close</button>
      </div>
      <div className={`min-h-0 flex-1 overflow-auto p-2 md:p-4 ${pdf || problem ? "" : "flex"}`} data-scroll onClick={outside} style={{ paddingBottom: "max(0.5rem, env(safe-area-inset-bottom))" }}>
        {body}
      </div>
    </div>,
    document.body,
  );
}

/**
 * A link to a file that opens the viewer in place. A file the viewer cannot show, or a click with Ctrl or Cmd held,
 * goes to the address as any link would.
 */
export function FileLink({ href, name, type, className, children }: { href: string; name: string; type: string; className?: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <a
        href={href} target="_blank" className={className}
        onClick={(e) => { if (!canView(type) || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return; e.preventDefault(); setOpen(true); }}
      >{children}</a>
      {open && <FileViewer file={{ name, type, url: href }} onClose={() => setOpen(false)} />}
    </>
  );
}
