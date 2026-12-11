import { PDFDocument, StandardFonts, degrees, rgb } from "pdf-lib";
import { MARKS, type Mark } from "./esign-status";

/**
 * Writes SignWell's words into a PDF at the spots the agent picked, so the box to sign lands exactly there.
 * A spot is given as seen on screen; a page stored sideways or upside down is turned back to find the same place.
 * `ink` is only for checking by eye: left out, the words are white and do not show.
 */
export async function stampMarks(pdfBytes: Uint8Array, marks: Mark[], ink = rgb(1, 1, 1)): Promise<Uint8Array> {
  const pdf = await PDFDocument.load(pdfBytes);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const pages = pdf.getPages();
  for (const m of marks) {
    const page = pages[m.page - 1], k = MARKS[m.type];
    const box = page.getCropBox(), turn = ((page.getRotation().angle % 360) + 360) % 360;
    const sideways = turn === 90 || turn === 270;
    const shownW = sideways ? box.height : box.width, shownH = sideways ? box.width : box.height;
    // Where the words start, measured from the top left of the page as shown: the left end of the line they sit on.
    const u = Math.min(m.x * shownW, Math.max(0, shownW - k.w)), v = Math.min(m.y * shownH + k.h, shownH) - k.size * 0.2;
    const at = turn === 90 ? { x: v, y: u } : turn === 180 ? { x: box.width - u, y: v } : turn === 270 ? { x: box.width - v, y: box.height - u } : { x: u, y: box.height - v };
    page.drawText(k.tag, { x: box.x + at.x, y: box.y + at.y, size: k.size, font, color: ink, rotate: degrees(turn) });
  }
  return pdf.save();
}

/** How many pages a PDF has, or null when it cannot be opened (locked with a password, or damaged). */
export async function pdfPageCount(pdfBytes: Uint8Array): Promise<number | null> {
  try { return (await PDFDocument.load(pdfBytes)).getPageCount(); } catch { return null; }
}
