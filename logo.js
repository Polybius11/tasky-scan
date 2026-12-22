// Tasky lite: the company logo from Tasky Lite Options, put on every Excel file the app saves.
// (PDFs read TaskyLogo.get() and draw it themselves.)
(function () {
  const KEY = "tasky-logo";
  function get() { try { const v = JSON.parse(localStorage.getItem(KEY) || "null"); return v && v.url ? v : null; } catch (e) { return null; } }
  function set(v) { try { localStorage.setItem(KEY, JSON.stringify(v)); return true; } catch (e) { return false; } }
  function clear() { try { localStorage.removeItem(KEY); } catch (e) {} }
  // File (PNG/JPEG) -> { url, fmt, w, h }, shrunk so it stays small
  async function fromFile(f) {
    if (!/^image\/(png|jpeg)$/.test(f.type) && !/\.(png|jpe?g)$/i.test(f.name)) throw new Error("The logo has to be a PNG or JPEG image.");
    const bm = await createImageBitmap(f), k = Math.min(1, 600 / bm.width, 240 / bm.height);
    const c = document.createElement("canvas"); c.width = Math.max(1, Math.round(bm.width * k)); c.height = Math.max(1, Math.round(bm.height * k));
    const g = c.getContext("2d"), png = /png/i.test(f.type) || /\.png$/i.test(f.name);
    if (!png) { g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height); }
    g.drawImage(bm, 0, 0, c.width, c.height);
    return { url: c.toDataURL(png ? "image/png" : "image/jpeg", 0.9), fmt: png ? "PNG" : "JPEG", w: c.width, h: c.height };
  }
  function loadZip() {
    if (window.JSZip) return Promise.resolve();
    return new Promise((res, rej) => { const s = document.createElement("script"); s.src = (window.TASKY_LIB || "lib/") + "jszip.min.js"; s.onload = res; s.onerror = rej; document.head.appendChild(s); });
  }
  // Shift every row reference in a worksheet (or defined name) down by k rows, so a logo row can go on top.
  // text in "double quotes" and 'sheet names' (quoted with '' inside) is left alone: 'FL1 ECY'!$4:$4 must not become 'FL2 ECY'
  // (formulas inside the XML have their quotes written as &quot;: "FL1" there must stay "FL1" too)
  const inQuotes = (str, fn) => str.split(/("[^"]*"|&quot;(?:(?!&quot;)[\s\S])*&quot;|'(?:[^']|'')*')/).map((part, i) => i % 2 ? part : fn(part)).join("");
  const shiftRefs = (str, k) => inQuotes(str, t => t.replace(/(^|[^A-Za-z0-9_.])(\$?[A-Z]{1,3}\$?)(\d+)(?![\d(A-Za-z_])/g, (m, pre, c, n) => pre + c + (+n + k))
    .replace(/(^|[!,(\s])(\$?)(\d+):(\$?)(\d+)(?![\d(A-Za-z_])/g, (m, pre, a, r1, b, r2) => pre + a + (+r1 + k) + ":" + b + (+r2 + k))); // whole rows ($4:$4, print titles)
  const shiftSheet = (x, k, rowPt) => {
    x = x.replace(/<row r="(\d+)"/g, (m, n) => `<row r="${+n + k}"`).replace(/<c r="([A-Z]+)(\d+)"/g, (m, c, n) => `<c r="${c}${+n + k}"`);
    x = x.replace(/(<dimension ref=")([^"]+)"/, (m, a, r) => a + shiftRefs(r, k) + '"');
    x = x.replace(/<(mergeCell|autoFilter|hyperlink)\b([^>]*?) ref="([^"]+)"/g, (m, t, mid, r) => `<${t}${mid} ref="${shiftRefs(r, k)}"`);
    x = x.replace(/ sqref="([^"]+)"/g, (m, r) => ` sqref="${shiftRefs(r, k)}"`);
    x = x.replace(/<pane\b[^>]*>/, m => m.replace(/ySplit="(\d+)"/, (q, n) => `ySplit="${+n + k}"`).replace(/topLeftCell="([^"]+)"/, (q, r) => `topLeftCell="${shiftRefs(r, k)}"`));
    x = x.replace(/<(f|formula|formula1|formula2)([^>]*)>([^<]*)<\/\1>/g, (m, t, at, body) => `<${t}${at}>${shiftRefs(body, k)}</${t}>`);
    const blank = `<row r="1" ht="${rowPt}" customHeight="1"/>`;
    return /<sheetData\s*\/>/.test(x) ? x.replace(/<sheetData\s*\/>/, `<sheetData>${blank}</sheetData>`) : x.replace(/<sheetData>/, `<sheetData>${blank}`);
  };
  // Puts the logo in the top-left corner of every sheet of a finished .xlsx (a new first row is added for it).
  // Returns the same file if there's no logo or anything goes wrong.
  async function stamp(data) {
    const logo = get(); if (!logo) return data;
    try {
      await loadZip();
      const buf = data instanceof Blob ? await data.arrayBuffer() : data;
      const zip = await JSZip.loadAsync(buf);
      const ext = logo.fmt === "PNG" ? "png" : "jpeg", mime = logo.fmt === "PNG" ? "image/png" : "image/jpeg";
      zip.file("xl/media/tasky-logo." + ext, logo.url.split(",")[1], { base64: true });
      let ct = await zip.file("[Content_Types].xml").async("string");
      if (!new RegExp('Extension="' + ext + '"', "i").test(ct)) ct = ct.replace(/<Types[^>]*>/, m => m + `<Default Extension="${ext}" ContentType="${mime}"/>`);
      const H = Math.min(46, 170 * logo.h / logo.w), W = Math.round(H * logo.w / logo.h), rowPt = Math.round((H + 12) * 0.75);
      const wbf = zip.file("xl/workbook.xml");
      if (wbf) zip.file("xl/workbook.xml", (await wbf.async("string")).replace(/(<definedName\b[^>]*>)([^<]*)(<\/definedName>)/g, (m, a, body, c) => a + shiftRefs(body, 1) + c));
      const sheets = Object.keys(zip.files).filter(n => /^xl\/worksheets\/sheet\d+\.xml$/.test(n));
      let i = 0;
      for (const sn of sheets) {
        let x = await zip.file(sn).async("string");
        if (/<drawing[\s>]/.test(x)) continue;
        i++;
        x = shiftSheet(x, 1, rowPt);
        const dn = "xl/drawings/taskyLogo" + i + ".xml";
        zip.file(dn, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><xdr:oneCellAnchor><xdr:from><xdr:col>0</xdr:col><xdr:colOff>57150</xdr:colOff><xdr:row>0</xdr:row><xdr:rowOff>57150</xdr:rowOff></xdr:from><xdr:ext cx="${W * 9525}" cy="${H * 9525}"/><xdr:pic><xdr:nvPicPr><xdr:cNvPr id="2" name="Company logo" descr="Company logo"/><xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr><xdr:blipFill><a:blip xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill><xdr:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${W * 9525}" cy="${H * 9525}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr></xdr:pic><xdr:clientData/></xdr:oneCellAnchor></xdr:wsDr>`);
        zip.file("xl/drawings/_rels/taskyLogo" + i + ".xml.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/tasky-logo.${ext}"/></Relationships>`);
        ct = ct.replace("</Types>", `<Override PartName="/${dn}" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/></Types>`);
        const rn = sn.replace("worksheets/", "worksheets/_rels/") + ".rels", rel = `<Relationship Id="rIdTaskyLogo" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/taskyLogo${i}.xml"/>`;
        const old = zip.file(rn);
        zip.file(rn, old ? (await old.async("string")).replace("</Relationships>", rel + "</Relationships>") : `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rel}</Relationships>`);
        if (!/<worksheet[^>]*xmlns:r=/.test(x)) x = x.replace(/<worksheet\b/, '<worksheet xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"');
        const tag = '<drawing r:id="rIdTaskyLogo"/>', at = x.search(/<(legacyDrawing|legacyDrawingHF|picture|oleObjects|controls|webPublishItems|tableParts|extLst)\b/);
        x = at >= 0 ? x.slice(0, at) + tag + x.slice(at) : x.replace("</worksheet>", tag + "</worksheet>");
        zip.file(sn, x);
      }
      zip.file("[Content_Types].xml", ct);
      return await zip.generateAsync({ type: "blob", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", compression: "DEFLATE" });
    } catch (e) { return data; }
  }
  // PDFs: some viewers (dark mode, forced colors) turn an unpainted page black and show dark text on it, and some
  // mishandle a transparent logo. So every page gets an explicit white background, and the logo is flattened onto white.
  let FLAT = null, FLATSRC = "";
  function prepFlat() {
    const l = get(); if (!l) { FLAT = null; FLATSRC = ""; return; }
    if (FLATSRC === l.url) return; FLATSRC = l.url;
    const im = new Image();
    im.onload = () => { try {
      const c = document.createElement("canvas"); c.width = im.naturalWidth; c.height = im.naturalHeight;
      const g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height); g.drawImage(im, 0, 0);
      FLAT = { url: c.toDataURL("image/jpeg", 0.92), fmt: "JPEG", w: l.w, h: l.h };
    } catch (e) { FLAT = null; } };
    im.src = l.url;
  }
  function pdfLogo() { prepFlat(); const l = get(); return l ? (FLAT && FLATSRC === l.url ? FLAT : l) : null; }
  function whiten(doc) {
    // size read per page: a page added in the other orientation must be painted edge to edge too
    const paint = () => { const ps = doc.internal.pageSize; doc.setFillColor(255, 255, 255); doc.rect(0, 0, ps.getWidth(), ps.getHeight(), "F"); doc.setFillColor(0, 0, 0); };
    paint(); const add = doc.addPage.bind(doc);
    doc.addPage = function () { const r = add.apply(null, arguments); paint(); return r; };
    return doc;
  }
  prepFlat();
  window.TaskyLogo = { get, set, clear, fromFile, stamp, pdfLogo, whiten, refresh: prepFlat };
})();
