// Copies the PDF reader (pdf.js) that the hub's file viewer loads in the browser into public/pdfjs.
// It runs after every install, so the copy always matches the installed version and is never committed.
import { cpSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const from = join(root, "node_modules", "pdfjs-dist");
const to = join(root, "public", "pdfjs");
rmSync(to, { recursive: true, force: true });
mkdirSync(to, { recursive: true });
// The "legacy" build also runs on iPhones and computers a few years old.
for (const f of ["pdf.min.mjs", "pdf.worker.min.mjs"]) cpSync(join(from, "legacy", "build", f), join(to, f));
for (const d of ["cmaps", "standard_fonts", "wasm", "iccs"]) cpSync(join(from, d), join(to, d), { recursive: true });
