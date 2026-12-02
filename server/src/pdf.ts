import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";

// Standard PDF fonts only cover basic Latin, so normalize everything else.
function clean(s: string): string {
  return s
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, "-")
    .replace(/[•●]/g, "-")
    .replace(/…/g, "...")
    .replace(/\s*[·|]\s*/g, "  |  ")
    .replace(/ /g, " ")
    .normalize("NFKD")
    .replace(/[^\x20-\x7E]/g, "");
}

function stripMd(s: string): string {
  return clean(s.replace(/\*\*|__|`/g, "").replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1 ($2)"));
}

interface Ctx {
  doc: PDFDocument;
  page: PDFPage;
  y: number;
  regular: PDFFont;
  bold: PDFFont;
}

const MARGIN = 50; // left/right
const MARGIN_Y = 40; // top/bottom: a little tighter so a full one-page resume fits
const WIDTH = 612; // US Letter
const HEIGHT = 792;

function newPage(ctx: Ctx) {
  ctx.page = ctx.doc.addPage([WIDTH, HEIGHT]);
  ctx.y = HEIGHT - MARGIN_Y;
}

function write(ctx: Ctx, text: string, opts: { size: number; bold?: boolean; indent?: number; gapAfter?: number; center?: boolean }) {
  const font = opts.bold ? ctx.bold : ctx.regular;
  const indent = opts.indent ?? 0;
  const maxW = WIDTH - MARGIN * 2 - indent;
  const lineH = opts.size * 1.3;
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = "";
  for (const w of words) {
    const test = line ? `${line} ${w}` : w;
    if (font.widthOfTextAtSize(test, opts.size) > maxW && line) {
      lines.push(line);
      line = w;
    } else line = test;
  }
  if (line) lines.push(line);
  for (const l of lines) {
    if (ctx.y - lineH < MARGIN_Y) newPage(ctx);
    const x = opts.center
      ? (WIDTH - font.widthOfTextAtSize(l, opts.size)) / 2
      : MARGIN + indent;
    ctx.page.drawText(l, { x, y: ctx.y - opts.size, size: opts.size, font, color: rgb(0.1, 0.1, 0.1) });
    ctx.y -= lineH;
  }
  ctx.y -= opts.gapAfter ?? 0;
}

/** Render simple markdown (#, ##, ###, - bullets, paragraphs) to an ATS-friendly PDF. */
export async function markdownToPdf(md: string, centerHeader = true, bodySize = 10): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const ctx: Ctx = {
    doc,
    page: doc.addPage([WIDTH, HEIGHT]),
    y: HEIGHT - MARGIN_Y,
    regular: await doc.embedFont(StandardFonts.Helvetica),
    bold: await doc.embedFont(StandardFonts.HelveticaBold),
  };
  let first = centerHeader;
  let wrote = false;
  for (const raw of md.split("\n")) {
    const line = raw.trimEnd();
    if (!line.trim()) {
      ctx.y -= 4;
      if (wrote) first = false; // the centered header ends at the first blank line
      continue;
    }
    wrote = true;
    if (line.startsWith("# ")) {
      write(ctx, stripMd(line.slice(2)), { size: 18, bold: true, center: first, gapAfter: 2 });
    } else if (line.startsWith("## ")) {
      ctx.y -= 6;
      write(ctx, stripMd(line.slice(3)).toUpperCase(), { size: 11, bold: true, gapAfter: 1 });
      ctx.page.drawLine({
        start: { x: MARGIN, y: ctx.y },
        end: { x: WIDTH - MARGIN, y: ctx.y },
        thickness: 0.5,
        color: rgb(0.5, 0.5, 0.5),
      });
      ctx.y -= 4;
    } else if (line.startsWith("### ")) {
      write(ctx, stripMd(line.slice(4)), { size: 10.5, bold: true, gapAfter: 1 });
    } else if (/^\s*[-*] /.test(line)) {
      const text = stripMd(line.replace(/^\s*[-*] /, ""));
      if (ctx.y - 13 < MARGIN_Y) newPage(ctx);
      ctx.page.drawText("-", { x: MARGIN + 4, y: ctx.y - 10, size: 10, font: ctx.regular });
      write(ctx, text, { size: bodySize, indent: 14 });
    } else {
      // Lines before the first "## " section (contact info) are centered under the name.
      write(ctx, stripMd(line), { size: bodySize, center: first });
    }
    first = first && !line.startsWith("## ");
  }
  return doc.save();
}

/** Cover letter: name + contact header, date, then the letter's paragraphs and sign-off as written. */
export async function textToPdf(text: string, header?: { name?: string; contact?: string }): Promise<Uint8Array> {
  const date = new Date().toLocaleDateString("en-US", {
    year: "numeric",
    month: "long",
    day: "numeric",
    timeZone: process.env.TZ_DISPLAY ?? "America/Chicago",
  });
  const head = header?.name ? `# ${header.name}\n${header.contact ?? ""}\n\n` : "";
  // Keep the model's paragraphs and line breaks (e.g. "Warm regards,\nName"); drop stray markdown markers.
  const body = text
    .replace(/\r/g, "")
    .split("\n")
    .map((l) => l.replace(/^#+\s*/, "").replace(/^\*\*(.+)\*\*$/, "$1"))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/\n\n/g, "\n\n\n");
  return markdownToPdf(`${head}${date}\n\n\n${body}`, Boolean(head), 11);
}
