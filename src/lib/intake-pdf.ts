import { readFile } from "node:fs/promises";
import path from "node:path";
import fontkit from "@pdf-lib/fontkit";
import { PDFDocument, StandardFonts, layoutMultilineText, rgb, TextAlignment, type PDFFont, type PDFTextField } from "pdf-lib";
import { CHOICES, DRIVER_FIELDS, TEXT_FIELDS, VEHICLE_FIELDS, VIOLATION_FIELDS, type IntakeData } from "./intake";

/** Date inputs store yyyy-mm-dd. The printed form shows mm/dd/yyyy. */
export const usDate = (v: string) => v.replace(/^(\d{4})-(\d{2})-(\d{2})$/, "$2/$3/$1");

/** Letters the PDF's built-in Helvetica can print. Anything else (Cyrillic, for one) needs the wider font below. */
const PLAIN = /^[\n\x20-\x7E\xA0-\xFF–—‘’“”•…€™]*$/;
const WIDE_FONT = path.join(process.cwd(), "public/forms/DejaVuSans.ttf");
/** Notes are never printed smaller than this. Longer notes continue on a second page. */
const SMALLEST = 6.5;
const MORE = " ... (continues on page 2)";

/** Tabs and odd line breaks become spaces or plain line breaks, and anything the font has no drawing for is left out. */
function printable(v: string, font: PDFFont, multiline: boolean) {
  const known = new Set(font.getCharacterSet());
  const flat = v.replace(/\r\n?/g, "\n").replace(/[\t\v\f]/g, " ");
  return [...(multiline ? flat : flat.replace(/\n+/g, " "))].filter((ch) => ch === "\n" || known.has(ch.codePointAt(0)!)).join("").trim();
}

const box = (f: PDFTextField) => f.acroField.getWidgets()[0].getRectangle();
const builtSize = (f: PDFTextField) => Number(/([\d.]+)\s+Tf/.exec(f.acroField.getDefaultAppearance() ?? "")?.[1]) || 9;
const fits = (text: string, font: PDFFont, size: number, f: PDFTextField) => {
  const { width, height } = box(f);
  const bounds = { x: 0, y: 0, width: width - 4, height: height - 4 };
  const laid = layoutMultilineText(text, { alignment: TextAlignment.Left, fontSize: size, font, bounds });
  return laid.lines.length * laid.lineHeight <= bounds.height;
};

/** Fills the branded template and returns the PDF bytes. */
export async function fillIntakePdf(template: Uint8Array | ArrayBuffer, d: IntakeData): Promise<Uint8Array> {
  const pdf = await PDFDocument.load(template);
  const form = pdf.getForm();

  const values: [string, string][] = [];
  const text = (name: string, v: string) => { if (v) values.push([name, usDate(v)]); };
  const check = (name: string) => form.getCheckBox(name).check();

  // City, state and zip have no boxes of their own on the printed form, so they follow Address 2.
  const cityLine = [d.text.city, [d.text.state, d.text.zip].filter(Boolean).join(" ")].filter(Boolean).join(", ");
  for (const k of TEXT_FIELDS) text(k, k === "address2" ? [d.text.address2, cityLine].filter(Boolean).join(", ") : d.text[k]);
  for (const [group, options] of Object.entries(CHOICES)) {
    const picked = d.choice[group as keyof typeof CHOICES];
    const field = (options as Record<string, string>)[picked];
    if (field) check(field);
  }
  d.drivers.forEach((row, i) => {
    for (const k of DRIVER_FIELDS) text(`d${i + 1}_${k}`, row[k]);
    if (row.ddc) check(`d${i + 1}_ddc`);
    if (row.gs) check(`d${i + 1}_gs`);
  });
  d.vehicles.forEach((row, i) => {
    for (const k of VEHICLE_FIELDS) text(`v${i + 1}_${k}`, row[k]);
    if (row.liability_only === "Yes") check(`v${i + 1}_liab_yes`);
    if (row.liability_only === "No") check(`v${i + 1}_liab_no`);
  });
  d.violations.forEach((row, i) => {
    for (const k of VIOLATION_FIELDS) text(`x${i + 1}_${k}`, row[k]);
  });

  // The built-in font only knows Western letters. A name or note in another alphabet switches the whole form to a font that has them.
  let font: PDFFont;
  if (values.every(([, v]) => PLAIN.test(v.replace(/[\r\t\v\f]/g, " ")))) font = await pdf.embedFont(StandardFonts.Helvetica);
  else { pdf.registerFontkit(fontkit); font = await pdf.embedFont(await readFile(WIDE_FONT), { subset: true }); }

  let overflow = "";
  for (const [name, raw] of values) {
    const f = form.getTextField(name);
    // The template was drawn with a 100 character limit on every box. The hub's own form allows more, so the limit comes off.
    f.setMaxLength(undefined);
    const size = builtSize(f);
    let v = printable(raw, font, f.isMultiline());
    if (f.isMultiline()) {
      if (!fits(v, font, size, f)) {
        let s = size;
        while (s > SMALLEST && !fits(v, font, s, f)) s = Math.max(SMALLEST, s - 0.5);
        f.setFontSize(s);
        if (!fits(v, font, s, f)) {
          overflow = v;
          const words = v.split(/(?<=\s)/);
          let lo = 0, hi = words.length;
          while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (fits(words.slice(0, mid).join("").trimEnd() + MORE, font, s, f)) lo = mid; else hi = mid - 1; }
          v = words.slice(0, lo).join("").trimEnd() + MORE;
        }
      }
    } else if (font.widthOfTextAtSize(v, size) > box(f).width - 4) {
      f.setFontSize(0); // 0 lets the text shrink until it fits the box
    }
    f.setText(v);
  }
  form.updateFieldAppearances(font);

  if (overflow) {
    const L = 54, W = 612 - 2 * L, size = 10, gap = 14;
    const lines = layoutMultilineText(overflow, { alignment: TextAlignment.Left, fontSize: size, font, bounds: { x: L, y: 0, width: W, height: 1e6 } }).lines;
    const who = printable(d.text.full_name ?? "", font, false);
    let page = pdf.addPage([612, 792]), y = 792 - 60;
    page.drawText(`Notes and comments, continued${who ? `: ${who}` : ""}`, { x: L, y, size: 13, font, color: rgb(0.05, 0.05, 0.05) });
    y -= 26;
    for (const line of lines) {
      if (y < 54) { page = pdf.addPage([612, 792]); y = 792 - 60; }
      page.drawText(line.text, { x: L, y, size, font });
      y -= gap;
    }
  }
  return pdf.save();
}
