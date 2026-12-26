
// Minimal PDF writer: one JPEG image per page, embedded with DCTDecode.

const PAGE_SIZES = {
  a4: [595.28, 841.89],
  letter: [612, 792],
};

function latin1(str) {
  const out = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) out[i] = str.charCodeAt(i) & 0xff;
  return out;
}

function pdfDate(d = new Date()) {
  const p = (n) => String(n).padStart(2, "0");
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? "+" : "-";
  const oh = p(Math.floor(Math.abs(off) / 60));
  const om = p(Math.abs(off) % 60);
  return "D:" + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds()) + sign + oh + "'" + om + "'";
}

function escapeText(s) {
  return String(s).replace(/[\\()]/g, (c) => "\\" + c).replace(/[^\x20-\x7e]/g, "");
}

/**
 * pages: [{ jpeg: Uint8Array, width, height }]  (JPEG bytes and pixel size)
 * options: { pageSize: 'a4' | 'letter' | 'fit', margin: points, title }
 * Returns a Blob.
 */
export function buildPdf(pages, options = {}) {
  const pageSize = options.pageSize || "a4";
  const margin = options.margin ?? 18;
  const chunks = [];
  let offset = 0;
  const offsets = [];

  const push = (data) => {
    const bytes = typeof data === "string" ? latin1(data) : data;
    chunks.push(bytes);
    offset += bytes.length;
  };
  const startObj = (num) => {
    offsets[num] = offset;
    push(num + " 0 obj\n");
  };

  push("%PDF-1.4\n%\xe2\xe3\xcf\xd3\n");

  // Object numbering: 1 catalog, 2 pages, then per page: page, contents, image
  const pageCount = pages.length;
  const kids = [];
  for (let i = 0; i < pageCount; i++) kids.push(3 + i * 3 + " 0 R");
  const infoNum = 3 + pageCount * 3;

  startObj(1);
  push("<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");

  startObj(2);
  push("<< /Type /Pages /Kids [" + kids.join(" ") + "] /Count " + pageCount + " >>\nendobj\n");

  pages.forEach((pg, i) => {
    const pageNum = 3 + i * 3;
    const contentNum = pageNum + 1;
    const imageNum = pageNum + 2;

    let pw, ph;
    if (pageSize === "fit") {
      // Page matches the image shape, scaled so the long side is the A4 long side.
      const long = 841.89;
      const s = long / Math.max(pg.width, pg.height);
      pw = pg.width * s;
      ph = pg.height * s;
    } else {
      const [a, b] = PAGE_SIZES[pageSize] || PAGE_SIZES.a4;
      const landscape = pg.width > pg.height;
      pw = landscape ? b : a;
      ph = landscape ? a : b;
    }
    const m = pageSize === "fit" ? 0 : margin;
    const availW = pw - 2 * m;
    const availH = ph - 2 * m;
    const scale = Math.min(availW / pg.width, availH / pg.height);
    const dw = pg.width * scale;
    const dh = pg.height * scale;
    const dx = (pw - dw) / 2;
    const dy = (ph - dh) / 2;
    const f = (v) => v.toFixed(2);

    startObj(pageNum);
    push(
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 " + f(pw) + " " + f(ph) + "] " +
        "/Resources << /XObject << /Im0 " + imageNum + " 0 R >> /ProcSet [/PDF /ImageC] >> " +
        "/Contents " + contentNum + " 0 R >>\nendobj\n"
    );

    const content = "q\n" + f(dw) + " 0 0 " + f(dh) + " " + f(dx) + " " + f(dy) + " cm\n/Im0 Do\nQ\n";
    startObj(contentNum);
    push("<< /Length " + content.length + " >>\nstream\n" + content + "endstream\nendobj\n");

    startObj(imageNum);
    push(
      "<< /Type /XObject /Subtype /Image /Width " + pg.width + " /Height " + pg.height + " " +
        "/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length " + pg.jpeg.length + " >>\nstream\n"
    );
    push(pg.jpeg);
    push("\nendstream\nendobj\n");
  });

  startObj(infoNum);
  push(
    "<< /Title (" + escapeText(options.title || "Folio document") + ") /Creator (Folio) /Producer (Folio) /CreationDate (" + pdfDate() + ") >>\nendobj\n"
  );

  const xrefOffset = offset;
  const total = infoNum + 1;
  let xref = "xref\n0 " + total + "\n0000000000 65535 f \n";
  for (let i = 1; i < total; i++) xref += String(offsets[i]).padStart(10, "0") + " 00000 n \n";
  push(xref);
  push("trailer\n<< /Size " + total + " /Root 1 0 R /Info " + infoNum + " 0 R >>\nstartxref\n" + xrefOffset + "\n%%EOF\n");

  return new Blob(chunks, { type: "application/pdf" });
}

export function canvasToJpeg(canvas, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      async (blob) => {
        if (!blob) return reject(new Error("Could not encode the page."));
        resolve(new Uint8Array(await blob.arrayBuffer()));
      },
      "image/jpeg",
      quality
    );
  });
}

