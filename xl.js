// Tasky lite: styled Excel writer shared by every tool (colors, banner, tab colors, grouped sections, frozen headers).
// Used by Tasky lite, Tasky Hub, Tasky Scan and Tasky AIR (assemble.py copies this file; edit only tools/xl.js).
(function () {
// ----- raw DEFLATE (RFC 1951), synchronous, so build() can still hand back a Blob at once (every caller uses it that way).
// LZ77 over a 32 KB window (hash chains, greedy matches) + one dynamic Huffman table per block. XML parts shrink ~10-20x.
const LBASE = [3,4,5,6,7,8,9,10,11,13,15,17,19,23,27,31,35,43,51,59,67,83,99,115,131,163,195,227,258], LEXT = [0,0,0,0,0,0,0,0,1,1,1,1,2,2,2,2,3,3,3,3,4,4,4,4,5,5,5,5,0];
const DBASE = [1,2,3,4,5,7,9,13,17,25,33,49,65,97,129,193,257,385,513,769,1025,1537,2049,3073,4097,6145,8193,12289,16385,24577], DEXT = [0,0,0,0,1,1,2,2,3,3,4,4,5,5,6,6,7,7,8,8,9,9,10,10,11,11,12,12,13,13];
const CLORD = [16,17,18,0,8,7,9,6,10,5,11,4,12,3,13,2,14,1,15];
const LCODE = new Uint16Array(259); for (let c = 0; c < 29; c++) for (let l = LBASE[c]; l < (c < 28 ? LBASE[c + 1] : 259); l++) LCODE[l] = c;
const dcode = d => { let c = 0; while (c < 29 && DBASE[c + 1] <= d) c++; return c; };
// code lengths (at most max bits) for the given symbol counts; too-deep trees are flattened by halving the counts
function hlens(freq, max) {
  let f = Array.from(freq);
  for (;;) {
    const L = new Uint8Array(f.length), leaves = [];
    f.forEach((w, s) => { if (w) leaves.push({ w, s }); });
    leaves.sort((a, b) => a.w - b.w || a.s - b.s);
    if (leaves.length === 1) { L[leaves[0].s] = 1; return L; }
    const q = []; let i = 0, j = 0;
    const take = () => (j >= q.length || (i < leaves.length && leaves[i].w <= q[j].w)) ? leaves[i++] : q[j++];
    while (leaves.length - i + q.length - j > 1) { const a = take(), b = take(); q.push({ w: a.w + b.w, a, b }); }
    let deep = 0; const walk = (n, d) => { if (n.a) { walk(n.a, d + 1); walk(n.b, d + 1); } else { L[n.s] = d; if (d > deep) deep = d; } };
    walk(q[q.length - 1], 0);
    if (deep <= max) return L;
    f = f.map(w => w ? (w >> 1) | 1 : 0);
  }
}
// canonical codes, bit-reversed (DEFLATE writes Huffman codes from the top bit, everything else from the bottom)
function hcodes(L) {
  const cnt = new Uint16Array(16), next = new Uint16Array(16), C = new Uint16Array(L.length);
  L.forEach(l => { if (l) cnt[l]++; });
  for (let b = 1, code = 0; b < 16; b++) { code = (code + cnt[b - 1]) << 1; next[b] = code; }
  L.forEach((l, s) => { if (!l) return; let c = next[l]++, r = 0; for (let k = 0; k < l; k++) { r = (r << 1) | (c & 1); c >>= 1; } C[s] = r; });
  return C;
}
function deflateRaw(d) {
  const n = d.length; let out = new Uint8Array(Math.max(1024, (n >> 2) + 64)), op = 0, bb = 0, bc = 0;
  const put = (v, k) => { bb |= v << bc; bc += k; while (bc >= 8) { if (op >= out.length) { const t = new Uint8Array(out.length * 2); t.set(out); out = t; } out[op++] = bb & 255; bb >>>= 8; bc -= 8; } };
  const WM = 32767, HM = 32767, head = new Int32Array(32768).fill(-1), prev = new Int32Array(32768);
  const hash = i => ((d[i] << 10) ^ (d[i + 1] << 5) ^ d[i + 2]) & HM;
  const ins = i => { if (i + 2 < n) { const h = hash(i); prev[i & WM] = head[h]; head[h] = i; } };
  const BLK = 49152, SL = new Uint16Array(BLK), SD = new Uint16Array(BLK);
  let i = 0;
  do {
    let ns = 0;
    while (i < n && ns < BLK) {
      let best = 0, bd = 0;
      if (i + 2 < n) {
        const h = hash(i); let c = head[h], chain = 96; prev[i & WM] = c; head[h] = i;
        const lim = Math.min(258, n - i);
        while (c >= 0 && i - c < 32768 && chain--) {
          if (d[c + best] === d[i + best] && d[c] === d[i]) { let k = 1; while (k < lim && d[c + k] === d[i + k]) k++; if (k > best) { best = k; bd = i - c; if (k >= lim || k >= 128) break; } }
          c = prev[c & WM];
        }
      }
      if (best >= 3) { SL[ns] = 256 + best; SD[ns++] = bd; for (let k = 1; k < best; k++) ins(i + k); i += best; }
      else { SL[ns] = d[i]; SD[ns++] = 0; i++; }
    }
    // the block's tables
    const lf = new Uint32Array(286), df = new Uint32Array(30);
    for (let s = 0; s < ns; s++) { if (SD[s]) { lf[257 + LCODE[SL[s] - 256]]++; df[dcode(SD[s])]++; } else lf[SL[s]]++; }
    lf[256] = 1;
    // at least two codes in each table: complete trees every inflater accepts
    if (lf.reduce((a, w) => a + (w ? 1 : 0), 0) < 2) lf[lf[0] ? 1 : 0] = 1;
    for (let k = 0; df.reduce((a, w) => a + (w ? 1 : 0), 0) < 2; k++) if (!df[k]) df[k] = 1;
    const ll = hlens(lf, 15), dl = hlens(df, 15), lc = hcodes(ll), dc = hcodes(dl);
    let hl = 286; while (hl > 257 && !ll[hl - 1]) hl--;
    let hd = 30; while (hd > 1 && !dl[hd - 1]) hd--;
    const all = Array.from(ll.subarray(0, hl)).concat(Array.from(dl.subarray(0, hd))), rle = []; // [symbol, extra value, extra bits]
    for (let k = 0; k < all.length;) {
      const v = all[k]; let r = 1; while (k + r < all.length && all[k + r] === v) r++; k += r;
      if (!v) { while (r >= 11) { const t = Math.min(r, 138); rle.push([18, t - 11, 7]); r -= t; } if (r >= 3) { rle.push([17, r - 3, 3]); r = 0; } while (r-- > 0) rle.push([0, 0, 0]); }
      else { rle.push([v, 0, 0]); r--; while (r >= 3) { const t = Math.min(r, 6); rle.push([16, t - 3, 2]); r -= t; } while (r-- > 0) rle.push([v, 0, 0]); }
    }
    const cf = new Uint32Array(19); rle.forEach(e => cf[e[0]]++);
    for (let k = 0; cf.reduce((a, w) => a + (w ? 1 : 0), 0) < 2; k++) if (!cf[k]) cf[k] = 1;
    const cl = hlens(cf, 7), cc = hcodes(cl);
    let hc = 19; while (hc > 4 && !cl[CLORD[hc - 1]]) hc--;
    put(i >= n ? 1 : 0, 1); put(2, 2); put(hl - 257, 5); put(hd - 1, 5); put(hc - 4, 4);
    for (let k = 0; k < hc; k++) put(cl[CLORD[k]], 3);
    rle.forEach(([s, x, b]) => { put(cc[s], cl[s]); if (b) put(x, b); });
    for (let s = 0; s < ns; s++) {
      const v = SL[s], dd = SD[s];
      if (!dd) { put(lc[v], ll[v]); continue; }
      const len = v - 256, c = LCODE[len], q = dcode(dd);
      put(lc[257 + c], ll[257 + c]); if (LEXT[c]) put(len - LBASE[c], LEXT[c]);
      put(dc[q], dl[q]); if (DEXT[q]) put(dd - DBASE[q], DEXT[q]);
    }
    put(lc[256], ll[256]);
  } while (i < n);
  if (bc) put(0, 8 - bc);
  return out.subarray(0, op);
}
// build(sheets, meta?) -> Blob.  meta: { title, creator ("Tasky lite" / "Tasky Hub" / "Tasky Scan" / "Tasky AIR"; else TaskyXl.creator,
// else "Tasky"), subject, store (true: no compression) }.  sheet.print: { titles: header row number (or [first, last]) repeated on
// every printed page, footer: Excel header/footer codes ("&L…&RPage &P of &N") or true for the default footer, header: same codes }
const XLFOOT = "&L&A&RPage &P of &N";
function build(sheets, meta){
  meta = meta || {};
  const enc=new TextEncoder();
  const xesc=s=>String(s==null?'':s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g,'');
  const col=n=>{let s='';n++;while(n){const m=(n-1)%26;s=String.fromCharCode(65+m)+s;n=(n-m-1)/26;}return s;};
  const fonts=['<font><sz val="11"/><name val="Arial"/></font>'], fills=['<fill><patternFill patternType="none"/></fill>','<fill><patternFill patternType="gray125"/></fill>'];
  const borders=['<border><left/><right/><top/><bottom/><diagonal/></border>','<border><left style="thin"><color rgb="FFD0D5E2"/></left><right style="thin"><color rgb="FFD0D5E2"/></right><top style="thin"><color rgb="FFD0D5E2"/></top><bottom style="thin"><color rgb="FFD0D5E2"/></bottom><diagonal/></border>'];
  const xfs=['<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'], memo={};
  const idx=(arr,x)=>{let i=arr.indexOf(x);if(i<0){arr.push(x);i=arr.length-1;}return i;};
  // style: {b,i,sz,c(color hex),bg(fill hex),h(left|center|right),w(wrap),bd(border),v(top|center),ind(indent level, left-aligned cells)}
  const S=o=>{o=o||{};const k=JSON.stringify(o);if(memo[k]!=null)return memo[k];
    const f=idx(fonts,`<font>${o.b?'<b/>':''}${o.i?'<i/>':''}<sz val="${o.sz||11}"/><color rgb="FF${o.c||'1C2752'}"/><name val="Arial"/></font>`);
    const l=o.bg?idx(fills,`<fill><patternFill patternType="solid"><fgColor rgb="FF${o.bg}"/><bgColor indexed="64"/></patternFill></fill>`):0;
    const b=o.bd?1:0;
    const x=`<xf numFmtId="0" fontId="${f}" fillId="${l}" borderId="${b}" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="${o.h||'left'}" vertical="${o.v||'center'}"${o.w?' wrapText="1"':''}${o.ind?` indent="${o.ind}"`:''}/></xf>`;
    xfs.push(x);return memo[k]=xfs.length-1;};
  const sheetXml=sh=>{
    const rows=sh.rows,merges=(sh.merges||[]).slice(); // a copy: building the same sheets twice must not repeat the merges
    let x='<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">';
    // row outline (Excel's + / - and 1 2 3 buttons): row.lvl 1-7 groups a row under the row above it with a lower level
    // (summary rows on top); row.hid hides it, row.fold marks a summary row whose group starts folded
    const olv=Math.min(7,rows.reduce((m,r)=>Math.max(m,(r&&r.lvl)||0),0));
    x+=`<sheetPr>${sh.tab?`<tabColor rgb="FF${sh.tab}"/>`:''}${olv?'<outlinePr summaryBelow="0"/>':''}<pageSetUpPr fitToPage="1"/></sheetPr>`;
    x+=`<sheetViews><sheetView workbookViewId="0" showGridLines="0"${sh.first?' tabSelected="1"':''}>${sh.freeze?`<pane ySplit="${sh.freeze}" topLeftCell="A${sh.freeze+1}" activePane="bottomLeft" state="frozen"/>`:''}</sheetView></sheetViews><sheetFormatPr defaultRowHeight="18"${olv?` outlineLevelRow="${olv}"`:''}/>`;
    x+='<cols>'+sh.widths.map((w,i)=>`<col min="${i+1}" max="${i+1}" width="${w}" customWidth="1"/>`).join('')+'</cols><sheetData>';
    rows.forEach((row,ri)=>{const cells=row.cells||[];
      let ht=row.h; if(!ht){let lines=1;cells.forEach((c,ci)=>{if(!c||c.v==null||c.v==='')return;const w=(c.span?sh.widths.slice(ci,ci+c.span).reduce((a,b)=>a+b,0):sh.widths[ci]||10)*1.05;const sz=(c.o&&c.o.sz)||11;const per=Math.max(4,Math.floor(w*11/sz));let n=0;String(c.v).split('\n').forEach(p=>{n+=Math.max(1,Math.ceil(p.length/per));});if(c.o&&c.o.w)lines=Math.max(lines,n);});ht=Math.max(20,lines*15+6);}
      x+=`<row r="${ri+1}" ht="${ht}" customHeight="1"${row.hid?' hidden="1"':''}${row.lvl?` outlineLevel="${Math.min(7,row.lvl)}"`:''}${row.fold?' collapsed="1"':''}>`;
      cells.forEach((c,ci)=>{ if(!c)return; const ref=col(ci)+(ri+1), st=S(c.o);
        if(c.f)x+=`<c r="${ref}" s="${st}"${c.str?' t="str"':''}><f>${xesc(c.f)}</f></c>`;
        else if(typeof c.v==='number'&&isFinite(c.v))x+=`<c r="${ref}" s="${st}"><v>${c.v}</v></c>`;
        else if(c.v==null||c.v==='')x+=`<c r="${ref}" s="${st}"/>`;
        else x+=`<c r="${ref}" s="${st}" t="inlineStr"><is><t xml:space="preserve">${xesc(String(c.v).slice(0,32767))}</t></is></c>`; // Excel's limit per cell: longer text makes it "repair" the file
        if(c.span>1){for(let k=1;k<c.span;k++)x+=`<c r="${col(ci+k)}${ri+1}" s="${st}"/>`; merges.push(`${ref}:${col(ci+c.span-1)}${ri+1}`);}
      });
      x+='</row>';});
    x+='</sheetData>';
    if(sh.filter)x+=`<autoFilter ref="${sh.filter}"/>`;
    if(merges.length)x+=`<mergeCells count="${merges.length}">${merges.map(m=>`<mergeCell ref="${m}"/>`).join('')}</mergeCells>`;
    (sh.cf||[]).forEach((c,i)=>{x+=c.replace('{P}',i+1);});
    if(sh.dv)x+=`<dataValidations count="1"><dataValidation type="list" allowBlank="1" showErrorMessage="1" sqref="${sh.dv}"><formula1>"☐,☑"</formula1></dataValidation></dataValidations>`;
    x+='<pageMargins left="0.4" right="0.4" top="0.6" bottom="0.6" header="0.3" footer="0.3"/><pageSetup orientation="landscape" fitToWidth="1" fitToHeight="0"/>';
    const pr=sh.print||{},hh=hfFit(pr.header),ff=hfFit(pr.footer); // headerFooter goes right after pageSetup (OOXML order)
    if(hh||ff)x+=`<headerFooter>${hh?`<oddHeader>${xesc(hh)}</oddHeader>`:''}${ff?`<oddFooter>${xesc(ff)}</oddFooter>`:''}</headerFooter>`;
    return x+'</worksheet>';};
  // Excel header/footer text: true = the default footer; at most 255 characters (Excel won't open longer), cut from the longest section
  function hfFit(s){ if(!s)return ''; s=s===true?XLFOOT:String(s).replace(/[\r\n\u0000-\u001F]+/g,' '); if(s.length<=255)return s;
    const parts=[];let cur='',k=0;
    while(k<s.length){ if(s[k]==='&'&&k+1<s.length){ if(/[LCR]/.test(s[k+1])){parts.push(cur);cur='&'+s[k+1];} else cur+=s[k]+s[k+1]; k+=2; } else cur+=s[k++]; }
    parts.push(cur);
    for(let guard=0;parts.join('').length>255&&guard<20;guard++){ let m=0;parts.forEach((p,j)=>{if(p.length>parts[m].length)m=j;});
      const over=parts.join('').length-255;let c=parts[m].slice(0,Math.max(2,parts[m].length-over-1));while(((c.match(/&+$/)||[''])[0].length)%2)c=c.slice(0,-1);parts[m]=c+'\u2026'; }
    s=parts.join('');return s.length>255?s.slice(0,255).replace(/(^|[^&])(&&)*&$/,'$1$2'):s; }
  // Excel sheet names: 1-31 chars, none of \/?*[]: , no leading/trailing apostrophe, not "History", unique ignoring case (else Excel calls the file corrupt)
  const seenN=new Set(),names=sheets.map((s,i)=>{let n=String(s.name||'').replace(/[\\\/?*\[\]:\u0000-\u001F]/g,' ').replace(/^[\s']+|[\s']+$/g,'').slice(0,31).replace(/[\s']+$/,'')||'Sheet'+(i+1);
    if(/^history$/i.test(n))n+='_';let k=2;const b=n;while(seenN.has(n.toLowerCase())){const t=' ('+(k++)+')';n=b.slice(0,31-t.length).replace(/[\s']+$/,'')+t;}seenN.add(n.toLowerCase());return n;});
  sheets.forEach((s,i)=>{s.first=i===0;});
  const sx=sheets.map(sheetXml);
  const styles=`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="${fonts.length}">${fonts.join('')}</fonts><fills count="${fills.length}">${fills.join('')}</fills><borders count="${borders.length}">${borders.join('')}</borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${xfs.length}">${xfs.join('')}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles><dxfs count="3"><dxf><font><strike/><color rgb="FF8A93A8"/></font><fill><patternFill patternType="solid"><bgColor rgb="FFE3F2E8"/></patternFill></fill></dxf><dxf><fill><patternFill patternType="solid"><bgColor rgb="FFFBE3E1"/></patternFill></fill></dxf><dxf><fill><patternFill patternType="solid"><bgColor rgb="FFE3F2E8"/></patternFill></fill></dxf></dxfs></styleSheet>`;
  // print titles (rows repeated on every printed page): one _xlnm.Print_Titles name per sheet, the sheet name always quoted
  const pt=sheets.map((s,i)=>{const t=s.print&&s.print.titles,a=Array.isArray(t)?t[0]:t,b=Array.isArray(t)?t[1]:t;
    return a>0&&b>=a&&b<=1048576&&a===Math.floor(a)&&b===Math.floor(b)?`<definedName name="_xlnm.Print_Titles" localSheetId="${i}">${xesc("'"+names[i].replace(/'/g,"''")+"'!$"+a+":$"+b)}</definedName>`:'';}).join('');
  // document properties (File > Info in Excel): title, app that made it, date
  const now=new Date(),iso=now.toISOString().replace(/\.\d+Z$/,'Z'),creator=String(meta.creator||api.creator||'Tasky').slice(0,255);
  const f0=sheets[0]&&sheets[0].rows&&sheets[0].rows[0]&&(sheets[0].rows[0].cells||[]).find(c=>c&&typeof c.v==='string'&&c.v.trim());
  const title=String(meta.title||(f0&&f0.v)||names[0]||'').replace(/\s+/g,' ').trim().slice(0,255);
  const core='<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">'
    +(title?`<dc:title>${xesc(title)}</dc:title>`:'')+(meta.subject?`<dc:subject>${xesc(String(meta.subject).slice(0,255))}</dc:subject>`:'')+`<dc:creator>${xesc(creator)}</dc:creator><cp:lastModifiedBy>${xesc(creator)}</cp:lastModifiedBy><dcterms:created xsi:type="dcterms:W3CDTF">${iso}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${iso}</dcterms:modified></cp:coreProperties>`;
  const files=[['[Content_Types].xml','<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>'+sheets.map((s,i)=>`<Override PartName="/xl/worksheets/sheet${i+1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')+'</Types>'],
    ['_rels/.rels','<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>'],
    ['docProps/core.xml',core],
    ['xl/workbook.xml','<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>'+names.map((n,i)=>`<sheet name="${xesc(n)}" sheetId="${i+1}" r:id="rId${i+1}"/>`).join('')+'</sheets>'+(pt?`<definedNames>${pt}</definedNames>`:'')+'<calcPr fullCalcOnLoad="1"/></workbook>'],
    ['xl/_rels/workbook.xml.rels','<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'+sheets.map((s,i)=>`<Relationship Id="rId${i+1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i+1}.xml"/>`).join('')+`<Relationship Id="rId${sheets.length+1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`],
    ['xl/styles.xml',styles]];
  sx.forEach((x,i)=>files.push([`xl/worksheets/sheet${i+1}.xml`,x]));
  const T=(()=>{let c,t=[];for(let n=0;n<256;n++){c=n;for(let k=0;k<8;k++)c=c&1?0xEDB88320^(c>>>1):c>>>1;t[n]=c>>>0;}return t;})();
  const crc32=b=>{let c=0xFFFFFFFF;for(let i=0;i<b.length;i++)c=T[(c^b[i])&0xFF]^(c>>>8);return (c^0xFFFFFFFF)>>>0;};
  const u16=n=>[n&255,(n>>8)&255],u32=n=>[n&255,(n>>8)&255,(n>>16)&255,(n>>24)&255];
  const dt=((now.getHours()<<11)|(now.getMinutes()<<5)|(now.getSeconds()>>1))&0xFFFF,dd=((Math.max(0,now.getFullYear()-1980)<<9)|((now.getMonth()+1)<<5)|now.getDate())&0xFFFF;
  let chunks=[],cent=[],off=0;
  files.forEach(([name,content])=>{const nameB=enc.encode(name),data=enc.encode(content),crc=crc32(data);
    let z=meta.store?null:deflateRaw(data);if(z&&z.length>=data.length)z=null;const m=z?8:0,body=z||data;
    const loc=[].concat(u32(0x04034b50),u16(20),u16(0x0800),u16(m),u16(dt),u16(dd),u32(crc),u32(body.length),u32(data.length),u16(nameB.length),u16(0));
    chunks.push(new Uint8Array(loc),nameB,body);cent.push({nameB,crc,m,clen:body.length,len:data.length,off});off+=loc.length+nameB.length+body.length;});
  const cstart=off;let centChunks=[],centTotal=0;
  cent.forEach(c=>{const h=[].concat(u32(0x02014b50),u16(20),u16(20),u16(0x0800),u16(c.m),u16(dt),u16(dd),u32(c.crc),u32(c.clen),u32(c.len),u16(c.nameB.length),u16(0),u16(0),u16(0),u16(0),u32(0),u32(c.off));centChunks.push(new Uint8Array(h),c.nameB);centTotal+=h.length+c.nameB.length;});
  const end=[].concat(u32(0x06054b50),u16(0),u16(0),u16(files.length),u16(files.length),u32(centTotal),u32(cstart),u16(0));
  return new Blob(chunks.concat(centChunks,[new Uint8Array(end)]),{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'});
}
const NAVY = "1C2752", GRY = "5D6685", TINT = "F4F6FB", PAL = ["1F4E9E", "0E7C66", "8A3FA0", "C2570C", "2B6F8E", "6B7A1F", "A33A5B", "4A5568"];
const TABS = [["gone|missing|punch|offline|critical|urgent", "C62828"], ["added|ok|online|labels", "2E7D32"], ["relabel|moved|plan vs|warn|finding", "E65100"], ["summary|read me|overview|contents", "1C2752"]];
const SEV = [[/^(urgent|critical|error|missing|moved|yes . check|offline|gone|bad)/i, { bg: "FBE3E1", c: "B3261E" }], [/^(fix|warning|warn|relabel|changed|partly)/i, { bg: "FFEBD6", c: "B45309" }], [/^(look|check|info|new|added)/i, { bg: "E3EEFB", c: "1565C0" }], [/^(as drawn|ok|online|matched|resolved|good|done)/i, { bg: "E2F4E6", c: "1B6B35" }]];
const sevOf = v => { const s = String(v == null ? "" : v).trim(); if (!s) return null; for (const [re, st] of SEV) if (re.test(s)) return st; return null; };
const STATUSH = /^(status|priority|severity|level|match|wired differently\??|bacnet enabled|done)$/i;
const GROUPH = [/bridge/i, /^(section|location)/i, /zone/i, /room/i, /model/i];
const tabFor = (name, i) => { for (const [re, c] of TABS) if (new RegExp(re, "i").test(name)) return c; return PAL[i % PAL.length]; };
function autoGroup(head, rows) {
  if (rows.length < 25) return -1;
  for (const re of GROUPH) for (let c = 0; c < head.length; c++) if (re.test(String(head[c]))) {
    const m = new Set(rows.map(r => String(r[c] == null ? "" : r[c]))); if (m.size >= 2 && m.size <= 80 && rows.length / m.size >= 2.5) return c;
  }
  return -1;
}
// sheets: [name, rows (first row = headers), widths, opts] -> Blob.  opts: { group: colIndex | false, status: [cols], note, plain, keyval, tab, title, print }
// wopt: { sub, title, plain, creator, print: false (no repeated header row / page-number footer when printed) }
function workbook(sheets, wopt) {
  wopt = wopt || {};
  const sub = wopt.sub || "", out = [];
  // printed pages: the column header row on every page; footer = file name (or the sheet's name) left, page numbers right
  const foot = "&L" + (sub ? String(sub).slice(0, 120).replace(/&/g, "&&") : "&A") + "&RPage &P of &N";
  const pr = (o, titles) => o.print !== undefined ? o.print : wopt.print === false ? undefined : { titles, footer: foot };
  const list = sheets.map(s => ({ name: s[0], rows: s[1], widths: s[2] || [], o: s[3] || {} }));
  const contents = !wopt.plain && list.length >= 3 && !/^(summary|read me|overview)$/i.test(list[0].name);
  list.forEach((s, si) => {
    const head = (s.rows[0] || []).slice(), body = s.rows.slice(1);
    const n = head.length, o = s.o, plain = wopt.plain || o.plain;
    let g = plain || o.group === false ? -1 : (typeof o.group === "number" ? o.group : autoGroup(head, body));
    const keyval = !plain && (o.keyval || (n === 2 && /^(item|field)$/i.test(head[0]) && /^value$/i.test(head[1])));
    const st = new Set(o.status || head.map((h, i) => STATUSH.test(String(h)) ? i : -1).filter(i => i >= 0));
    let cols = head.map((_, i) => i).filter(i => i !== g);
    const wid = i => Math.max(6, Math.min(70, s.widths[i] || 16));
    const widths = cols.map(wid), span = Math.max(cols.length, 1);
    if (o.free) { // plain text page (e.g. a Read Me): title line, then text as given
      const fr = s.rows.map((r, ri) => ({ cells: r.map((v, ci) => ({ v, o: ri === 0 ? { b: 1, sz: 15, c: "FFFFFF", bg: NAVY } : { b: ci === 0 && r.length > 1, c: ci === 0 && r.length > 1 ? NAVY : "333B57", v: "top" } })) }));
      fr.forEach((r, ri) => { r.h = ri === 0 ? 30 : 18; if (ri === 0) r.cells = r.cells.concat([{ v: "", o: { bg: NAVY } }]); });
      out.push({ name: s.name, tab: o.tab || NAVY, widths: s.widths.map(w => w || 14), rows: fr, print: pr(o) }); s.n = s.rows.length - 1; return;
    }
    const rowsOut = [];
    if (!plain) {
      rowsOut.push({ h: 32, cells: [{ v: o.title || s.name, span, o: { b: 1, sz: 16, c: "FFFFFF", bg: NAVY, v: "center" } }] });
      rowsOut.push({ h: 20, cells: [{ v: [sub, o.note].filter(Boolean).join("   ·   ") || " ", span, o: { i: 1, sz: 10, c: GRY, bg: "EEF1F8" } }] });
    }
    const hdr = { h: plain ? 22 : 24, cells: cols.map(i => ({ v: head[i], o: plain ? { b: 1, c: "FFFFFF", bg: "2D3A6B", bd: 1, v: "center", w: 1 } : { b: 1, c: "FFFFFF", bg: "2D3A6B", bd: 1, v: "center", w: 1 } })) };
    rowsOut.push(hdr); const headRow = rowsOut.length;
    const ro = i => /read only/i.test(String(head[i]));
    const cellOf = (r, i, z) => {
      const v = r[i] == null ? "" : r[i], num = typeof v === "number";
      const base = { bd: 1, v: "center", w: 1, bg: z ? TINT : undefined };
      if (o.boldWhen && String(r[o.boldWhen[0]]) === o.boldWhen[1]) { base.b = 1; base.bg = "E3EEFB"; }
      if (ro(i) && !keyval) { base.bg = z || base.bg ? "E9ECF3" : "F1F2F6"; base.c = "6B7390"; }
      if (keyval && cols.indexOf(i) === 0) return { v, o: { ...base, b: 1, bg: "E8ECF6", c: NAVY } };
      if (st.has(i)) { const t = sevOf(v); if (t) return { v, o: { ...base, b: 1, bg: t.bg, c: t.c, h: "center" } }; }
      return { v, o: { ...base, h: num ? "center" : "left" } };
    };
    const groups = []; const seen = new Map();
    if (g >= 0) for (const r of body) { const k = String(r[g] == null || r[g] === "" ? "(none)" : r[g]); if (!seen.has(k)) { seen.set(k, []); groups.push(k); } seen.get(k).push(r); }
    let z = 0, gi = 0;
    if (g >= 0) for (const k of groups) {
      const rs = seen.get(k), t = sevOf(k);
      rowsOut.push({ h: 26, cells: [{ v: `${k}   ·   ${rs.length} ${rs.length === 1 ? "row" : "rows"}`, span, o: { b: 1, sz: 12, c: t ? t.c : "FFFFFF", bg: t ? t.bg : PAL[gi % PAL.length], v: "center" } }] });
      z = 0; for (const r of rs) rowsOut.push({ cells: cols.map(i => cellOf(r, i, z & 1)) }), z++;
      gi++;
    } else { let last = null; for (const r of body) { if (typeof o.band === "number") { const k = String(r[o.band]); if (k !== last) { z++; last = k; } } else z++; rowsOut.push({ cells: cols.map(i => cellOf(r, i, z & 1)) }); } }
    const endCol = (n => { let t = ""; n++; while (n) { const m = (n - 1) % 26; t = String.fromCharCode(65 + m) + t; n = (n - m - 1) / 26; } return t; })(span - 1);
    out.push({ name: s.name, tab: o.tab || tabFor(s.name, si), widths, rows: rowsOut, freeze: headRow, filter: g < 0 && body.length > 1 ? `A${headRow}:${endCol}${rowsOut.length}` : undefined, print: pr(o, headRow) });
    s.n = body.length;
  });
  if (contents) {
    const rows = [{ h: 32, cells: [{ v: wopt.title || "Contents", span: 3, o: { b: 1, sz: 16, c: "FFFFFF", bg: NAVY, v: "center" } }] }, { h: 20, cells: [{ v: sub || " ", span: 3, o: { i: 1, sz: 10, c: GRY, bg: "EEF1F8" } }] },
      { h: 24, cells: ["Tab", "What's in it", "Rows"].map(v => ({ v, o: { b: 1, c: "FFFFFF", bg: "2D3A6B", bd: 1, v: "center" } })) }];
    list.forEach((s, i) => rows.push({ h: 22, cells: [{ v: s.name, o: { b: 1, c: tabFor(s.name, i), bd: 1, v: "center" } }, { v: s.o.note || "", o: { bd: 1, v: "center", w: 1 } }, { v: s.n, o: { bd: 1, h: "center", v: "center" } }] }));
    out.unshift({ name: "Contents", tab: NAVY, widths: [24, 64, 8], rows, freeze: 3, print: pr({}, 3) });
  }
  return build(out, { title: wopt.title || sub || (list[0] && (list[0].o.title || list[0].name)) || undefined, creator: wopt.creator, subject: wopt.subject });
}
const api = { build, workbook, deflateRaw };
window.TaskyXl = api;
})();
