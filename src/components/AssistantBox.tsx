"use client";
import { shrinkPhoto } from "@/lib/shrink";
import { FileViewer, type ViewFile, canView } from "@/components/FileViewer";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type DragEvent, Fragment, useEffect, useRef, useState } from "react";

/** A file shown under a message: "thumb" is the address of its small picture, "gone" means the hub no longer keeps it. */
type ShownFile = ViewFile & { thumb?: string; gone?: boolean };
type Turn = { role: "user" | "assistant"; text: string; files?: ShownFile[]; error?: boolean };
type SavedTurn = { role: "user" | "assistant"; text: string; files?: { id: string; name: string; type: string; gone: boolean }[] };

/** One sent or waiting file: a small picture for a photo, a labelled chip for a PDF. Tapping it opens the viewer over the chat. */
function FileChip({ file, open, remove }: { file: ShownFile; open: (f: ViewFile) => void; remove?: () => void }) {
  const [broken, setBroken] = useState(false);
  const gone = file.gone || broken;
  const photo = file.type.startsWith("image/") && canView(file.type) && !gone;
  const label = gone ? `${file.name} (no longer kept)` : file.name;
  return (
    <span className="relative inline-flex max-w-full">
      <button
        type="button" disabled={gone || !canView(file.type)} onClick={() => open(file)} title={gone ? "This file is no longer kept in the chat" : `Look at ${file.name}`}
        className={photo ? "block overflow-hidden rounded-md border border-line bg-white" : "inline-flex min-h-10 max-w-full items-center gap-2 rounded-md border border-line bg-white px-2.5 py-1.5 text-left text-xs font-medium text-ink enabled:hover:bg-paper disabled:text-muted"}
      >
        {photo
          // eslint-disable-next-line @next/next/no-img-element
          ? <img src={file.thumb ?? file.url} alt={file.name} loading="lazy" className="h-16 w-16 object-cover" onError={() => setBroken(true)} />
          : <>{file.type === "application/pdf" && <span className="rounded bg-ink px-1 py-0.5 text-[10px] font-bold text-white">PDF</span>}<span className="min-w-0 truncate">{label}</span></>}
      </button>
      {remove && <button type="button" onClick={remove} aria-label={`Remove ${file.name}`} className="absolute -right-2 -top-2 flex h-6 w-6 items-center justify-center rounded-full border border-line bg-white text-sm font-bold leading-none text-ink shadow hover:bg-paper">×</button>}
    </span>
  );
}

const ACCEPT = "application/pdf,image/jpeg,image/png,image/webp";
/** What the picker offers. iPhone HEIC pictures are let in because they are turned into JPG before they are sent. */
const PICK = `${ACCEPT},image/heic,image/heif,.heic,.heif`;
const MAX_PDF = 20 * 1024 * 1024;

/** The part of the browser's built-in speech recognition this box uses. Safari and Chrome ship it under a webkit prefix. */
type Recognizer = {
  lang: string; continuous: boolean; interimResults: boolean;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void; stop(): void; abort(): void;
};
type RecognizerCtor = new () => Recognizer;
const recognizerCtor = () => {
  const w = window as unknown as { SpeechRecognition?: RecognizerCtor; webkitSpeechRecognition?: RecognizerCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
};
const VOICE_ERRORS: Record<string, string> = {
  "not-allowed": "The microphone is blocked. Allow it for this site in your browser settings, then tap Speak again.",
  "service-not-allowed": "Voice typing is turned off on this phone. On iPhone, turn on Dictation in Settings, General, Keyboard.",
  "audio-capture": "No microphone was found.",
  network: "Voice needs an internet connection. Try again.",
  "no-speech": "I did not hear anything. Tap Speak and try again.",
};

/** Renders the small amount of formatting the assistant uses: links, bold and line breaks. Everything else stays plain text. */
function Rich({ text }: { text: string }) {
  const parts = text.split(/(\[[^\]\n]+\]\((?:\/|https:\/\/)[^)\s]*\)|\*\*[^*\n]+\*\*)/g);
  return (
    <>
      {parts.map((p, i) => {
        const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(p);
        if (link) {
          return link[2].startsWith("/")
            ? <Link key={i} href={link[2]} className="font-semibold underline">{link[1]}</Link>
            : <a key={i} href={link[2]} target="_blank" rel="noreferrer" className="underline">{link[1]}</a>;
        }
        if (/^\*\*.+\*\*$/.test(p)) return <strong key={i}>{p.slice(2, -2)}</strong>;
        return <Fragment key={i}>{p}</Fragment>;
      })}
    </>
  );
}

/**
 * The assistant chat. "home" is the card on the Home page; "page" fills the AI Assistant page and can open on a saved chat.
 * Every exchange is saved by the hub, so a chat started on Home shows up in the AI Assistant page's list.
 */
export function AssistantBox({
  enabled, firstName, variant = "home", chatId: openChatId = null, initialTurns = [],
}: {
  enabled: boolean; firstName: string; variant?: "home" | "page"; chatId?: string | null; initialTurns?: SavedTurn[];
}) {
  const router = useRouter();
  const page = variant === "page";
  const [chatId, setChatId] = useState<string | null>(openChatId);
  const [turns, setTurns] = useState<Turn[]>(() => initialTurns.map((t) => ({
    role: t.role,
    // The files are shown under the message, so the line that only lists their names is left out.
    text: t.files?.length ? t.text.replace(/\n\(Attached: [^\n]*\)$/, "") : t.text,
    files: t.files?.map((f) => ({ name: f.name, type: f.type, url: `/assistant/files/${f.id}`, thumb: `/assistant/files/${f.id}?thumb=1`, gone: f.gone })),
  })));
  const [viewing, setViewing] = useState<ViewFile | null>(null);
  /** Files picked in this browser are shown straight from the device. Their addresses are given back when the chat closes. */
  const local = useRef(new Map<File, string>());
  const localUrl = (f: File) => { let url = local.current.get(f); if (!url) { url = URL.createObjectURL(f); local.current.set(f, url); } return url; };
  useEffect(() => { const made = local.current; return () => { made.forEach((url) => URL.revokeObjectURL(url)); made.clear(); }; }, []);
  const shown = (f: File): ShownFile => ({ name: f.name, type: f.type, url: localUrl(f) });
  const [text, setText] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [pasteNote, setPasteNote] = useState("");
  const [busy, setBusy] = useState(false);
  const log = useRef<HTMLDivElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [preparing, setPreparing] = useState(false);
  /** Takes picked or pasted files: photos are shrunk to JPG first, anything the assistant cannot take is named. */
  async function addFiles(got: File[], pasted: boolean) {
    setPreparing(true);
    try {
      const ready: File[] = [];
      let refused = false;
      for (const raw of got) {
        const f = await shrinkPhoto(raw);
        const heic = /^image\/hei[cf]/i.test(f.type) || /\.hei[cf]$/i.test(f.name);
        if (!(ACCEPT.split(",").includes(f.type) || heic) || (f.type === "application/pdf" && f.size > MAX_PDF)) { refused = true; continue; }
        ready.push(f);
      }
      setPasteNote(refused ? "Only photos and PDFs (up to 20 MB) can be attached here." : "");
      if (ready.length) setFiles((old) => [...old, ...ready.map((f, i) => (pasted && (/^image\.\w+$/i.test(f.name) || !f.name) ? new File([f], `Pasted ${old.length + i + 1}.${f.type.split("/")[1].replace("jpeg", "jpg")}`, { type: f.type }) : f))].slice(0, 6));
    } finally { setPreparing(false); }
  }
  /** True while a file from the computer is being dragged over the chat, so the box can show where to let go. */
  const [dropping, setDropping] = useState(false);
  // Enter and leave fire for every element the pointer crosses, so they are counted instead of trusted one by one.
  const dragDepth = useRef(0);
  const hasFiles = (e: DragEvent<HTMLElement>) => [...e.dataTransfer.types].includes("Files");
  const drag = {
    onDragEnter: (e: DragEvent<HTMLElement>) => { if (!hasFiles(e)) return; e.preventDefault(); dragDepth.current += 1; setDropping(true); },
    onDragOver: (e: DragEvent<HTMLElement>) => { if (!hasFiles(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = "copy"; },
    onDragLeave: (e: DragEvent<HTMLElement>) => { if (!hasFiles(e)) return; dragDepth.current = Math.max(0, dragDepth.current - 1); if (!dragDepth.current) setDropping(false); },
    // Without this the browser types the file's name into the box, or opens the file in place of the hub.
    onDrop: (e: DragEvent<HTMLElement>) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepth.current = 0; setDropping(false);
      const got = [...e.dataTransfer.files];
      if (got.length) addFiles(got, false);
    },
  };
  const [canSpeak, setCanSpeak] = useState(false);
  const [listening, setListening] = useState(false);
  const [voiceNote, setVoiceNote] = useState("");
  const recognizer = useRef<Recognizer | null>(null);

  // Checked after mount so the server and the browser render the same first page.
  useEffect(() => {
    setCanSpeak(Boolean(recognizerCtor()));
    return () => recognizer.current?.abort();
  }, []);

  /** Starts or stops listening. Spoken words go into the message box after whatever is already typed; nothing is sent until the agent taps Send. */
  function toggleVoice() {
    if (listening) { recognizer.current?.stop(); return; }
    const Ctor = recognizerCtor();
    if (!Ctor) return;
    const before = text.trim();
    const rec = new Ctor();
    rec.lang = navigator.language || "en-US";
    // One phrase per tap: continuous mode repeats words on some Android phones.
    rec.continuous = false;
    rec.interimResults = true;
    rec.onresult = (e) => {
      const said = Array.from(e.results, (r) => r[0].transcript).join(" ").replace(/\s+/g, " ").trim();
      setText([before, said].filter(Boolean).join(" "));
    };
    rec.onerror = (e) => { if (e.error !== "aborted") setVoiceNote(VOICE_ERRORS[e.error] ?? "Voice did not work this time. Try again or type your message."); };
    rec.onend = () => { setListening(false); recognizer.current = null; };
    recognizer.current = rec;
    setVoiceNote("");
    try { rec.start(); setListening(true); } catch { setVoiceNote("Voice did not start. Try again or type your message."); }
  }

  useEffect(() => { log.current?.scrollTo({ top: log.current.scrollHeight }); }, [turns, busy]);

  async function send(message = text) {
    const msg = message.trim();
    if (busy || preparing || (!msg && !files.length)) return;
    recognizer.current?.abort();
    const body = new FormData();
    body.set("text", msg);
    if (chatId) body.set("chatId", chatId);
    files.forEach((f) => body.append("files", f));
    setTurns((t) => [...t, { role: "user", text: msg || "Please handle the attached files.", files: files.map(shown) }]);
    setText(""); setFiles([]); setBusy(true);
    if (picker.current) picker.current.value = "";
    try {
      const res = await fetch("/assistant", { method: "POST", body });
      const data = (await res.json().catch(() => ({}))) as { reply?: string; error?: string; chatId?: string };
      if (data.reply) {
        setTurns((t) => [...t, { role: "assistant", text: data.reply! }]);
        if (data.chatId) setChatId(data.chatId);
        // On the page, a brand new chat moves to its own address so it can be reopened and shows in the list.
        if (page && data.chatId && data.chatId !== chatId) router.replace(`/ai-assistant/${data.chatId}`);
        else router.refresh();
      }
      else setTurns((t) => [...t, { role: "assistant", text: data.error ?? "Something went wrong. Try again.", error: true }]);
    } catch {
      setTurns((t) => [...t, { role: "assistant", text: "The hub could not be reached. Check your connection and try again.", error: true }]);
    } finally { setBusy(false); }
  }

  const bubble = "max-w-[85%] whitespace-pre-wrap break-words rounded-lg px-3 py-2 text-base md:text-sm";
  return (
    <section className={`${page ? "flex h-full min-h-0 flex-col gap-3" : "card space-y-3"} relative`} aria-label="Assistant" {...drag}>
      {dropping && (
        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-lg border-2 border-dashed border-gold bg-white/85" role="status">
          <p className="text-base font-semibold">Drop photos or PDFs here to attach them</p>
        </div>
      )}
      {!page && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="h2">Ask the assistant</h2>
          <div className="flex items-center gap-2">
            {!enabled && <span className="rounded-full bg-amber-50 px-2 py-0.5 text-xs font-semibold text-amber-800">Not connected yet</span>}
            <Link href={chatId ? `/ai-assistant/${chatId}` : "/ai-assistant"} className="btn-quiet">Open</Link>
          </div>
        </div>
      )}
      {turns.length === 0 ? (
        page ? (
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-4 text-center">
            <p className="text-2xl font-bold">Hi {firstName}. How can I help?</p>
            <p className="max-w-md text-sm text-muted">Ask about your clients and applicants, add a new applicant, or attach a driver&apos;s license or registration and I will fill the intake form.</p>
            {!enabled && <span className="rounded-full bg-amber-50 px-2 py-0.5 text-xs font-semibold text-amber-800">Not connected yet</span>}
          </div>
        ) : (
          <p className="text-base text-muted md:text-sm">
            Hi {firstName}. Ask about your clients and applicants, add a new applicant, or attach a driver&apos;s license or registration and I will fill the intake form and file it under the right person.
          </p>
        )
      ) : (
        <div ref={log} className={`overflow-y-auto pr-1 ${page ? "min-h-0 flex-1" : "max-h-[70vh] md:max-h-[42rem]"}`} aria-live="polite">
          <div className={page ? "mx-auto max-w-3xl space-y-4 py-2" : "space-y-3"}>
            {turns.map((t, i) => (
              <div key={i} className={t.role === "user" ? "flex flex-col items-end gap-1.5" : "flex justify-start"}>
                <div className={`${bubble} ${t.role === "user" ? "bg-ink text-white" : t.error ? "bg-red-50 text-red-800" : "bg-paper"}`}>
                  {t.role === "assistant" && !t.error ? <Rich text={t.text} /> : t.text}
                </div>
                {t.files && t.files.length > 0 && (
                  <div className="flex max-w-[85%] flex-wrap justify-end gap-2" aria-label="Files sent with this message">
                    {t.files.map((f, n) => <FileChip key={n} file={f} open={setViewing} />)}
                  </div>
                )}
              </div>
            ))}
            {busy && <p className="text-sm text-muted">Working on it...</p>}
          </div>
        </div>
      )}
      <form className={page ? "mx-auto w-full max-w-3xl space-y-2" : "space-y-2"} onSubmit={(e) => { e.preventDefault(); send(); }}>
        <textarea
          className="input" rows={page ? 2 : 5} value={text} onChange={(e) => setText(e.target.value)} aria-label="Message to the assistant"
          placeholder="Ask a question, or attach, paste or drag in a license or registration..."
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } }}
          onPaste={(e) => {
            // A copied photo or PDF is attached; copied text is left to paste as usual.
            // Some apps put a picture of the text on the clipboard next to the text itself (a phone number from Contacts,
            // a line from Notes or Word). When there is text, the text wins and nothing is attached.
            if (e.clipboardData.getData("text/plain").trim()) return;
            const got = [...e.clipboardData.files].filter((f) => f.type === "application/pdf" || f.type.startsWith("image/") || /\.(hei[cf]|pdf)$/i.test(f.name));
            if (!got.length) return;
            e.preventDefault();
            addFiles(got, true);
          }}
        />
        {files.length > 0 && (
          <div className="flex flex-wrap items-center gap-3 pt-1" aria-label="Files ready to send">
            {files.map((f, n) => <FileChip key={localUrl(f)} file={shown(f)} open={setViewing} remove={() => setFiles((old) => old.filter((_, k) => k !== n))} />)}
            <span className="text-xs text-muted">Tap a file to look at it before you send.</span>
          </div>
        )}
        {pasteNote && <p className="text-xs text-red-700" role="status">{pasteNote}</p>}
        {listening && <p className="text-xs font-semibold text-red-700" role="status">Listening... speak now, then check the text before you send.</p>}
        {voiceNote && !listening && <p className="text-xs text-red-700" role="status">{voiceNote}</p>}
        <div className="flex flex-wrap items-center gap-2">
          <button className="btn-gold" disabled={busy || preparing || (!text.trim() && !files.length)}>{busy ? "Working..." : preparing ? "Preparing photo..." : "Send"}</button>
          {canSpeak && (
            <button type="button" className={listening ? "btn-quiet ring-2 ring-red-500" : "btn-quiet"} onClick={toggleVoice} disabled={busy} aria-pressed={listening}>
              {listening ? "Stop listening" : "Speak"}
            </button>
          )}
          <input ref={picker} id="assistant-files" type="file" multiple accept={PICK} className="sr-only" onChange={(e) => { const got = [...(e.target.files ?? [])]; e.target.value = ""; setFiles([]); addFiles(got, false); }} />
          <label htmlFor="assistant-files" className="btn-quiet cursor-pointer">Attach<span className={page ? "hidden md:inline" : undefined}>&nbsp;license or registration</span></label>
          {!page && turns.length > 0 && <button type="button" className="btn-quiet" onClick={() => { setTurns([]); setChatId(null); }} disabled={busy}>New chat</button>}
          <span className={page ? "hidden text-xs text-muted md:inline" : "text-xs text-muted"}>Photos of any size, PDFs up to 20 MB. Always review what the assistant fills in.</span>
        </div>
      </form>
      {viewing && <FileViewer file={viewing} onClose={() => setViewing(null)} />}
    </section>
  );
}
