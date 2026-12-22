/* The nLight Diagnostic Reader's report, without the Reader (window.TaskyDiag). ONE copy, used by:
   - tools/diagnostic.html (the Reader in Tasky lite and Tasky Hub): draws its screen with gatewayHtml, its web page with webPage
   - Tasky Scan (mobile/tasky-scan): makes the .svdo from the files it reads off an Eclypse (makeSvdo) and the report web page
     (report) without the Reader. Its copy carries the Reader's own CSS (TaskyDiag.css), written in by app/assemble.py.
   - Tasky Hub (hub/pages): reads a phone's .svdo (fromZip) for the Reader.
   Needs NLA (tools/nla.js) to analyze and JSZip for the zip parts. */
(function (root) {
  "use strict";
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const SEV = { critical: 'Critical', warning: 'Warning', resolved: 'Resolved', info: 'Note', ok: 'OK' };
  // the files of a diagnostic archive the Reader reads (SensorView's .svdo holds many more: the messages logs alone are ~40 MB)
  const WANT = /^(Active\.txt|Description\.txt|Logs\/\d{4}_\d\d_\d\d\.log|Gateways\/[^/]+\/(network_topology\.txt|health_metrics\.txt|discovery_stats\.txt|status(\.0)?\.txt|profile_status\.xml|profiles\.xml|devices\.xml))$/i;
  // the same files as an Eclypse serves them (/ngw/<name>, no sign-in; a missing one redirects to /ngw/404.html)
  const ECY_FILES = ['devices.xml', 'network_topology.txt', 'health_metrics.txt', 'discovery_stats.txt', 'status.txt', 'status.0.txt', 'profile_status.xml', 'profiles.xml'];

  function bars(days, map, color) {
    const n = Math.max(days.length, 1), vals = days.map(d => map[d] || 0), mx = Math.max(1, ...vals), W = n * 10;
    const rects = vals.map((v, i) => v ? `<rect x="${i * 10 + 1}" y="${30 - Math.max(1.5, v / mx * 28)}" width="8" height="${Math.max(1.5, v / mx * 28)}" style="fill:${color}"><title>${esc(days[i])}: ${v.toLocaleString()}</title></rect>` : '').join('');
    return { svg: `<svg viewBox="0 0 ${W} 30" preserveAspectRatio="none" role="img" aria-label="per-day counts"><rect x="0" y="29.5" width="${W}" height=".5" style="fill:var(--line)"/>${rects}</svg>`, max: Math.max(...vals, 0) };
  }

  function finding(f) {
    const body = `
    <p>${esc(f.summary)}</p>
    ${(f.evidence.length || f.cause || f.steps.length) ? `<div class="cols">
      <div>${f.evidence.length ? `<div class="sub">What the logs show</div><ul>${f.evidence.map(e => `<li>${esc(e)}</li>`).join('')}</ul>` : ''}</div>
      <div style="display:flex;flex-direction:column;gap:10px">${f.cause ? `<div><div class="sub">Likely cause</div><p style="margin-top:6px;font-size:.92rem">${esc(f.cause)}</p></div>` : ''}
        ${f.steps.length ? `<div><div class="sub">What to check</div><ol>${f.steps.map(s => `<li>${esc(s)}</li>`).join('')}</ol></div>` : ''}</div>
    </div>` : ''}`;
    const hd = `<span class="chip ${f.sev}">${SEV[f.sev]}</span><h3>${esc(f.title)}</h3>`;
    if (f.sev === 'info' || f.sev === 'ok' || f.sev === 'resolved')
      return `<details class="f ${f.sev}"><summary>${hd}</summary>${body}</details>`;
    return `<article class="f ${f.sev}"><div class="hd">${hd}</div>${body}</article>`;
  }

  // one gateway's report, as the Reader shows it
  function gatewayHtml(g, r, gi){
    const pct = g.total ? Math.round(g.online/g.total*100) : 0;
    const counts = g.findings.reduce((a,f)=>(a[f.sev]=(a[f.sev]||0)+1,a),{});
    const span = g.logStart ? `${g.logStart.slice(0,10)} → ${g.logEnd.slice(0,10)}` : '—';
    const series = [['Flow-control warnings','flow','var(--bar2)'],['Communication timeouts','timeout','var(--bar3)'],['Devices dropped','del','var(--bar1)'],['Wiring rejects','reject','var(--bar4)'],['Bridge rediscoveries','redisc','var(--bar5)']]
      .map(([lab,k,c]) => ({lab, ...bars(g.days, g.series[k], c)})).filter(s => s.max>0);
    const ax = g.days.length ? `<div></div><div class="axis"><span>${esc(g.days[0])}</span>${g.days.length>2?`<span>${esc(g.days[Math.floor(g.days.length/2)])}</span>`:''}<span>${esc(g.days[g.days.length-1])}</span></div><div></div>` : '';
    const groups = g.offlineGroups.slice().sort((a,b)=>b.devices.length-a.devices.length);
    const sch = g.schedule;
    return `<section class="gw" data-gw="${gi}">
      <div class="gwhead">
        <div style="display:flex;flex-direction:column;gap:6px">
          <div class="eyebrow">Gateway</div>
          <h2>${esc(g.name || g.id)}${g.name?` <span class="mono muted" style="font-size:.95rem">${esc(g.id)}</span>`:''}</h2>
          ${g.naming?`<div class="muted" style="font-size:.88rem">Names from your sticker data: ${g.naming.exact+g.naming.byDevices} of ${g.naming.bridges} bridges named${g.naming.byDevices?` (${g.naming.byDevices} found from the devices on their ports)`:''}${g.naming.ecy?', Eclypse named':''}${g.naming.unnamed.length?`. Not found: ${g.naming.unnamed.slice(0,6).join(', ')}${g.naming.unnamed.length>6?'…':''}`:''}.</div>`:''}
          <div class="facts">${g.model?`<span>Model <b>${esc(g.model)}</b></span>`:''}${g.health&&g.health.version?`<span>Firmware <b class="mono">${esc(g.health.version)}</b></span>`:''}${r.sensorView?`<span>SensorView <b class="mono">${esc(r.sensorView)}</b></span>`:''}${r.generated?`<span>Archive <b>${esc(r.generated)}</b></span>`:''}${g.health&&g.health.mqtt?`<span>MQTT <b>${esc(g.health.mqtt)}</b></span>`:''}</div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button type="button" class="xlRep" data-gw="${gi}" title="This report as an Excel file, in the same order as this screen. Offline device groups fold (+ / −) like here; tick Done as you fix things.">Report (Excel)</button>
          <button type="button" class="webRep" data-gw="${gi}" title="This report as one web page (.html), looking just like this screen. Opens in any browser or on a phone, no internet needed; tick each finding and offline device as you go.">Report (web page)</button>
        </div>
      </div>
      <div class="tiles">
        <div class="tile"><div class="eyebrow">Devices online</div><div class="v">${g.online}<small> / ${g.total}</small></div><div class="meter" title="${pct}% online"><i style="width:${pct}%"></i></div></div>
        <div class="tile"><div class="eyebrow">Bridges offline</div><div class="v">${g.offBridges}<small> / ${g.bridges}</small></div></div>
        <div class="tile"><div class="eyebrow">Gateway uptime</div><div class="v" style="font-size:1.35rem">${esc(g.health&&g.health.uptime||'—')}</div><div class="muted" style="font-size:.82rem">${g.restarts} restart${g.restarts===1?'':'s'} in log</div></div>
        <div class="tile"><div class="eyebrow">Findings</div><div class="v" style="font-size:1.35rem">${['critical','warning','resolved'].filter(s=>counts[s]).map(s=>`<span style="color:var(--${s==='critical'?'crit':s==='warning'?'warn':'res'})">${counts[s]}</span>`).join('<small> · </small>') || '<span style="color:var(--ok)">0</span>'}</div><div class="muted" style="font-size:.82rem">${counts.critical||0} critical · ${counts.warning||0} warning · ${counts.resolved||0} resolved</div></div>
      </div>
      <div class="findings">${g.findings.map(finding).join('')}</div>
      ${series.length ? `<section class="panel"><div class="ph"><h3>Gateway log, per day</h3><span class="muted mono" style="font-size:.8rem">${esc(span)} · ${g.events.toLocaleString()} entries</span></div>
        <div class="tl">${series.map(s=>`<div class="lab">${esc(s.lab)}</div><div>${s.svg}</div><div class="mx" title="busiest day">${s.max.toLocaleString()}</div>`).join('')}${ax}</div>
        <p class="muted" style="font-size:.8rem">Bars are scaled per row; the number on the right is the busiest day.</p></section>` : ''}
      ${groups.length ? `<section class="panel"><div class="ph"><h3>Offline devices <span class="muted" style="font-weight:500">(${g.offline})</span></h3><input type="search" class="filt" data-gw="${gi}" id="filt-${gi}" placeholder="Filter by label, ID or model" aria-label="Filter offline devices"></div>
        <div class="groups">${groups.map(gr=>`<details class="grp"><summary><span class="p">${esc(gr.path || gr.parentLabel)}${gr.parentOffline?' <span class="muted">(bridge offline)</span>':''}</span><span class="cnt">${gr.devices.length} offline</span></summary>
          <div class="tw"><table><thead><tr><th>Label</th><th>ID</th><th>Model</th></tr></thead><tbody>${gr.devices.map(d=>`<tr data-s="${esc((d.label+' '+d.id+' '+d.model).toLowerCase())}"><td>${d.label?esc(d.label):'<span class="muted">(no label)</span>'}${d.bridge?' <span class="chip info">bridge</span>':''}</td><td class="mono">${esc(d.id)}</td><td class="mono">${esc(d.model)}</td></tr>`).join('')}</tbody></table></div></details>`).join('')}</div></section>` : ''}
      <div class="two">
        ${sch ? `<section class="panel"><h3>Schedules &amp; location</h3><dl class="kv">
          <dt>Coordinates</dt><dd class="mono">${esc(sch.loc.lat)}, ${esc(sch.loc.lng)} <span class="muted">(≈ UTC${sch.lonOff>=0?'+':'−'}${Math.abs(sch.lonOff)})</span></dd>
          <dt>Time zone</dt><dd>${esc(sch.loc.tz)}${sch.tzOff!=null?` <span class="muted">(UTC${sch.tzOff>=0?'+':'−'}${Math.abs(sch.tzOff)})</span>`:''}</dd>
          <dt>Sunset / sunrise</dt><dd>${esc(sch.sunset)} / ${esc(sch.sunrise)} <span class="muted">on the gateway clock</span></dd>
          ${sch.profiles.map(p=>`<dt>${esc(p.name)}</dt><dd>${esc(p.state)}${p.next?` · on ${esc(p.next)}`:''}${p.end?` · off ${esc(p.end)}`:''}</dd>`).join('')}
        </dl></section>` : ''}
        <section class="panel"><h3>Most frequent gateway log entries</h3><div class="tw"><table><thead><tr><th>Level</th><th>Entry (IDs replaced by #)</th><th style="text-align:right">Count</th></tr></thead><tbody>
          ${g.topEvents.map(e=>`<tr><td>${esc(e.level)}</td><td class="mono" style="overflow-wrap:anywhere">${esc(e.text)}</td><td class="n">${e.n.toLocaleString()}</td></tr>`).join('') || '<tr><td colspan="3" class="muted">No gateway status log in this archive.</td></tr>'}
        </tbody></table></div></section>
      </div>
    </section>`;
  }

  // a zip (JSZip object) -> { normalized path: text } with only the files the Reader reads
  async function fromZip(zip, progress) {
    const entries = Object.values(zip.files).filter(f => !f.dir).map(f => ({ f, p: f.name.replace(/\\/g, '/').replace(/^\.?\//, '') }))
      .map(x => { const i = x.p.search(/(Gateways\/|Logs\/|Active\.txt|Description\.txt)/i); return { f: x.f, p: i > 0 ? x.p.slice(i) : x.p }; })
      .filter(x => WANT.test(x.p));
    if (!entries.some(x => /^Gateways\//i.test(x.p))) throw new Error('No gateway data found in this archive. Make sure the gateway was online when the archive was exported.');
    const files = {}; let done = 0;
    for (const x of entries) { files[x.p] = await x.f.async('string'); done++; if (progress) progress(done, entries.length); }
    return files;
  }
  // bytes (Uint8Array / ArrayBuffer / Blob) of a .svdo -> files
  async function readSvdo(data, progress) {
    const Z = root.JSZip; if (!Z) throw new Error('The unzip library didn’t load.');
    let zip; try { zip = await Z.loadAsync(data); } catch (e) { throw new Error('That file isn’t a diagnostic archive (.svdo).'); }
    return fromZip(zip, progress);
  }

  // the files read off one Eclypse { 'devices.xml': text, ... } -> a .svdo (Uint8Array) laid out like SensorView's, so the Reader,
  // Tasky lite and Tasky Hub open it like any other. at = when they were read (Date or ISO), by = what made it ("Tasky Scan 1.17.20").
  async function makeSvdo(gw, files, opt) {
    const Z = root.JSZip; if (!Z) throw new Error('The zip library didn’t load.');
    opt = opt || {}; gw = String(gw || '').toUpperCase(); if (!/^[0-9A-F]{8}$/.test(gw)) throw new Error('No Eclypse ID.');
    const at = opt.at ? new Date(opt.at) : new Date(), p = n => String(n).padStart(2, '0');
    const when = `${at.getMonth() + 1}/${at.getDate()}/${at.getFullYear()} ${p(at.getHours())}:${p(at.getMinutes())}:${p(at.getSeconds())}`;
    const z = new Z();
    z.file('Description.txt', `Generated Diagnostic Archive at ${when} local time:\r\n\r\nRead from the Eclypse${opt.host ? ' at ' + opt.host : ''} by ${opt.by || 'Tasky'}.\r\n`);
    ECY_FILES.forEach(n => { if (files[n] != null) z.file('Gateways/' + gw + '/' + n, files[n]); });
    return z.generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 6 } });
  }

  /* The report as one web page: the gateway sections as drawn (the Reader's screen or report() below), buttons taken off, a
     Done ✓ on every finding and offline device (kept in that browser), the filter box working, everything unfolded in print.
     o = { sections: [section elements], cmp: comparison section or null, css, title, head: the line at the top (HTML), lang } */
  function webPage(o) {
    const doc = o.sections[0] ? o.sections[0].ownerDocument : document, holder = doc.createElement('div');
    o.sections.forEach(s => holder.appendChild(s));
    holder.querySelectorAll('button').forEach(b => b.remove());
    // the page shows everything, whatever the on-screen filter hid; ticks are keyed by what they are (finding title, device ID), not by position
    holder.querySelectorAll('.grp[hidden], .grp tr[hidden], .groups tr[hidden]').forEach(x => x.removeAttribute('hidden'));
    let n = 0; const seen = new Map(), keyOf = s => { const k = String(s).replace(/\s+/g, ' ').trim().slice(0, 160), c = (seen.get(k) || 0) + 1; seen.set(k, c); return c > 1 ? k + '#' + c : k; };
    holder.querySelectorAll('.findings > article.f .hd, .findings > details.f > summary').forEach(h => h.insertAdjacentHTML('afterbegin', `<span class="tick" data-k="${esc('f:' + keyOf(h.textContent))}" title="Done">✓</span>`));
    holder.querySelectorAll('.groups thead tr').forEach(tr => tr.insertAdjacentHTML('afterbegin', '<th>Done</th>'));
    holder.querySelectorAll('.groups tbody tr').forEach(tr => { const id = (tr.querySelector('.mono') || {}).textContent || ('d' + n++); tr.insertAdjacentHTML('afterbegin', `<td><span class="tick" data-k="${esc(id)}" title="Done">✓</span></td>`); });
    const cmp = o.cmp ? o.cmp.cloneNode(true) : null; if (cmp) cmp.querySelectorAll('button').forEach(x => x.remove());
    const css = (o.css || '') + `.tick{display:inline-flex;align-items:center;justify-content:center;width:26px;height:26px;border:1.5px solid #b9c3cf;border-radius:6px;color:#b9c3cf;font-weight:700;cursor:pointer;flex:none;margin-right:6px;user-select:none}.tick.on{background:#2e7d32;border-color:#2e7d32;color:#fff}.done-row{opacity:.55}body{max-width:1400px;margin:0 auto;padding:14px 18px}@media print{.tick{border-color:#888}}`;
    const js = `(function(){var KEY="tasky-diag:"+document.title,st={};try{st=JSON.parse(localStorage.getItem(KEY)||"{}")}catch(e){}
function paint(t){var on=!!st[t.dataset.k];t.classList.toggle("on",on);var row=t.closest("tr,article,details");if(row)row.classList.toggle("done-row",on)}
document.querySelectorAll(".tick").forEach(function(t){paint(t);t.addEventListener("click",function(e){e.preventDefault();e.stopPropagation();st[t.dataset.k]=!st[t.dataset.k];try{localStorage.setItem(KEY,JSON.stringify(st))}catch(x){}paint(t)})});
document.querySelectorAll(".filt").forEach(function(inp){inp.addEventListener("input",function(){var q=inp.value.trim().toLowerCase(),sec=inp.closest(".panel");sec.querySelectorAll(".grp").forEach(function(gr){var any=false;gr.querySelectorAll("tbody tr").forEach(function(tr){var hit=!q||(tr.dataset.s||"").indexOf(q)>=0;tr.hidden=!hit;any=any||hit});gr.hidden=!any;if(q&&any)gr.open=true})})});
var D=[].slice.call(document.querySelectorAll("details")),was=null;addEventListener("beforeprint",function(){was=D.map(function(d){return d.open});D.forEach(function(d){d.open=true})});addEventListener("afterprint",function(){if(was)D.forEach(function(d,i){d.open=was[i]})});})();`;
    const secs = [...holder.children].map(x => x.outerHTML).join('<hr style="border:0;border-top:1px solid var(--line);margin:8px 0">');
    return `<!doctype html><html${o.attrs || ' lang="en"'}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(o.title)}</title><style>${css}</style></head><body>
<p class="muted" style="font-size:.85rem">${o.head || ''}</p>
${cmp ? cmp.outerHTML : ''}${secs}<script>${js}<\/script></body></html>`;
  }
  // the title keeps two archives' ticks apart (the archive's date is in it)
  const titleOf = (r, g) => `Diagnostics · ${g ? (g.name || g.id) : r.gateways.map(x => x.name || x.id).join(', ')}${r.generated ? ' · ' + r.generated : ''}`;

  // Tasky Scan: the report web page for an analyzed archive (r = NLA.analyze(...)), every gateway in it, without the Reader
  function report(r, opt) {
    opt = opt || {};
    const t = document.createElement('template');
    t.innerHTML = r.gateways.map((g, i) => gatewayHtml(g, r, i)).join('');
    const head = `${esc(opt.what || r.archiveName || '')}${r.generated ? ' · read ' + esc(r.generated) : ''} · made ${esc(new Date().toLocaleString())} with ${esc(opt.by || 'Tasky')} (Diagnostic Reader). Works offline in any browser. Tick ✓ as you fix things: the ticks stay in this browser on this device.`;
    return webPage({ sections: [...t.content.children], css: opt.css != null ? opt.css : api.css, title: titleOf(r), head });
  }

  const api = { esc, SEV, WANT, ECY_FILES, bars, finding, gatewayHtml, fromZip, readSvdo, makeSvdo, webPage, report, titleOf, css: '' };
  root.TaskyDiag = api;
})(typeof window !== 'undefined' ? window : globalThis);

TaskyDiag.css = "\n[hidden]{display:none!important} body{margin:0}\n/* Layout: one reading column; findings first, then evidence panels (timeline, offline tree, schedules, logs). */\n:root{\n  --bg:#F2F3F1; --surface:#FFFFFF; --sunken:#E8EAE6; --ink:#1B2024; --muted:#59626A; --line:#D5D9D3;\n  --accent:#0E6F86; --accent-ink:#FFFFFF;\n  --crit:#B42318; --crit-bg:#FDECEA; --warn:#A15C07; --warn-bg:#FDF3E2; --ok:#067647; --ok-bg:#E7F5EC;\n  --res:#4553B0; --res-bg:#ECEEFB; --info:#4A5560; --info-bg:#ECEFF1;\n  --bar1:#0E6F86; --bar2:#B42318; --bar3:#A15C07; --bar4:#6B4FB3; --bar5:#4A5560;\n  --f-display:\"Barlow Semi Condensed\",\"Arial Narrow\",Arial,sans-serif;\n  --f-body:\"IBM Plex Sans\",system-ui,-apple-system,\"Segoe UI\",sans-serif;\n  --f-mono:\"IBM Plex Mono\",ui-monospace,Consolas,monospace;\n}\n@media (prefers-color-scheme: dark){:root:not([data-theme=\"light\"]){\n  --bg:#111417; --surface:#191D21; --sunken:#22272C; --ink:#E5E8E3; --muted:#9CA5AD; --line:#2E353B;\n  --accent:#49BED6; --accent-ink:#06232B;\n  --crit:#F97066; --crit-bg:#3A1B19; --warn:#F2B04A; --warn-bg:#352812; --ok:#4FD18F; --ok-bg:#12301F;\n  --res:#A3AEF5; --res-bg:#22264A; --info:#AAB4BD; --info-bg:#252B31;\n  --bar1:#49BED6; --bar2:#F97066; --bar3:#F2B04A; --bar4:#B59CF5; --bar5:#AAB4BD; color-scheme:dark}}\n:root[data-theme=\"dark\"]{\n  --bg:#111417; --surface:#191D21; --sunken:#22272C; --ink:#E5E8E3; --muted:#9CA5AD; --line:#2E353B;\n  --accent:#49BED6; --accent-ink:#06232B;\n  --crit:#F97066; --crit-bg:#3A1B19; --warn:#F2B04A; --warn-bg:#352812; --ok:#4FD18F; --ok-bg:#12301F;\n  --res:#A3AEF5; --res-bg:#22264A; --info:#AAB4BD; --info-bg:#252B31;\n  --bar1:#49BED6; --bar2:#F97066; --bar3:#F2B04A; --bar4:#B59CF5; --bar5:#AAB4BD; color-scheme:dark}\n*{box-sizing:border-box}\nbody{background:var(--bg);color:var(--ink);font:15px/1.55 var(--f-body);}\n.wrap{max-width:1040px;margin:0 auto;padding-block:28px 64px;padding-left:max(16px,env(safe-area-inset-left,0px));padding-right:max(16px,env(safe-area-inset-right,0px));display:flex;flex-direction:column;gap:28px}\nh1,h2,h3{font-family:var(--f-display);font-weight:600;letter-spacing:.01em;text-wrap:balance;margin:0}\nh1{font-size:2.1rem;line-height:1.1} h2{font-size:1.45rem} h3{font-size:1.12rem}\np{margin:0}\n.mono{font-family:var(--f-mono);font-size:.88em}\n.muted{color:var(--muted)}\n.eyebrow{font:600 .72rem/1 var(--f-body);letter-spacing:.09em;text-transform:uppercase;color:var(--muted)}\nheader.top{display:grid;grid-template-columns:minmax(0,1.2fr) minmax(0,1fr);gap:24px;align-items:stretch}\nheader.top .intro{display:flex;flex-direction:column;gap:10px;justify-content:center}\nheader.top .intro p{max-width:58ch;color:var(--muted)}\n.drop{border:1.5px dashed var(--line);background:var(--surface);border-radius:10px;padding:22px;display:flex;flex-direction:column;gap:10px;align-items:flex-start;justify-content:center;transition:border-color .15s,background .15s}\n.drop.over{border-color:var(--accent);background:var(--sunken)}\n.drop .row{display:flex;gap:10px;flex-wrap:wrap;align-items:center}\nbutton,.btn{font:600 .9rem var(--f-body);border-radius:7px;border:1px solid var(--line);background:var(--surface);color:var(--ink);padding:.55em 1em;cursor:pointer}\nbutton.primary{background:var(--accent);border-color:var(--accent);color:var(--accent-ink)}\nbutton:focus-visible,summary:focus-visible,input:focus-visible{outline:2px solid var(--accent);outline-offset:2px}\n.status{font-size:.88rem;color:var(--muted);min-height:1.3em}\n.status.err{color:var(--crit)}\n.banner{display:flex;gap:10px;align-items:center;flex-wrap:wrap;padding:10px 14px;border-radius:8px;background:var(--sunken);font-size:.9rem}\n.banner b{font-weight:600}\n.gw{display:flex;flex-direction:column;gap:22px}\n.gwhead{display:flex;justify-content:space-between;align-items:flex-end;gap:16px;flex-wrap:wrap;border-bottom:1px solid var(--line);padding-bottom:12px}\n.facts{display:flex;flex-wrap:wrap;gap:4px 18px;font-size:.85rem;color:var(--muted)}\n.facts span b{color:var(--ink);font-weight:500}\n.tiles{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px}\n.tile{background:var(--surface);border:1px solid var(--line);border-radius:9px;padding:14px 16px;display:flex;flex-direction:column;gap:6px;min-width:0}\n.tile .v{font:600 1.7rem/1 var(--f-display);font-variant-numeric:tabular-nums}\n.tile .v small{font-size:.95rem;color:var(--muted);font-weight:500}\n.meter{height:6px;border-radius:3px;background:var(--crit-bg);overflow:hidden}\n.meter i{display:block;height:100%;background:var(--ok)}\n.findings{display:flex;flex-direction:column;gap:12px}\n.f{background:var(--surface);border:1px solid var(--line);border-radius:10px;padding:16px 18px;display:flex;flex-direction:column;gap:12px}\n.f.critical{border-color:color-mix(in srgb,var(--crit) 45%,var(--line))}\n.f .hd{display:flex;gap:10px;align-items:baseline;flex-wrap:wrap}\n.chip{font:600 .7rem/1 var(--f-body);letter-spacing:.07em;text-transform:uppercase;padding:.42em .6em;border-radius:5px;white-space:nowrap}\n.chip.critical{color:var(--crit);background:var(--crit-bg)} .chip.warning{color:var(--warn);background:var(--warn-bg)}\n.chip.resolved{color:var(--res);background:var(--res-bg)} .chip.info{color:var(--info);background:var(--info-bg)} .chip.ok{color:var(--ok);background:var(--ok-bg)}\n.f .cols{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:18px}\n.f ul,.f ol{margin:6px 0 0;padding-left:1.2em;display:flex;flex-direction:column;gap:3px}\n.f li{font-size:.92rem}\n.f .sub{font:600 .74rem var(--f-body);letter-spacing:.06em;text-transform:uppercase;color:var(--muted)}\ndetails.f>summary{cursor:pointer;list-style:none;display:flex;gap:10px;align-items:baseline;flex-wrap:wrap}\ndetails.f>summary::-webkit-details-marker{display:none}\ndetails.f>summary::after{content:\"Show\";margin-left:auto;font-size:.8rem;color:var(--accent)}\ndetails.f[open]>summary::after{content:\"Hide\"}\n:root[lang=\"es\"] details.f>summary::after{content:\"Mostrar\"} :root[lang=\"es\"] details.f[open]>summary::after{content:\"Ocultar\"}\n.cmp h4{margin:6px 0 0;font-size:1rem}.cmp details summary{cursor:pointer;font-weight:600}.cmp table{width:100%;border-collapse:collapse;font-size:.88rem;margin-top:6px}\n.cmp td{padding:3px 6px;border-top:1px solid var(--line);vertical-align:top}.cmp .up{color:var(--good,#2e7d32)}.cmp .dn{color:var(--bad,#c62828)}\nsection.panel{background:var(--surface);border:1px solid var(--line);border-radius:10px;padding:16px 18px;display:flex;flex-direction:column;gap:12px;min-width:0}\n.panel .ph{display:flex;justify-content:space-between;align-items:baseline;gap:12px;flex-wrap:wrap}\n.tl{display:grid;grid-template-columns:150px minmax(0,1fr) 58px;gap:6px 12px;align-items:center}\n.tl .lab{font-size:.85rem}\n.tl .mx{font:500 .8rem var(--f-mono);color:var(--muted);text-align:right;font-variant-numeric:tabular-nums}\n.tl svg{width:100%;height:30px;display:block}\n.tl .axis{font:.72rem var(--f-mono);color:var(--muted);display:flex;justify-content:space-between}\n.grp{border-top:1px solid var(--line);padding-top:8px}\n.grp summary{cursor:pointer;display:flex;gap:10px;justify-content:space-between;align-items:baseline;font-size:.9rem}\n.grp summary .p{min-width:0;overflow-wrap:anywhere}\n.cnt{font:600 .8rem var(--f-mono);color:var(--crit);white-space:nowrap}\n.tw{overflow-x:auto}\ntable{border-collapse:collapse;width:100%;font-size:.86rem}\nth,td{text-align:left;padding:6px 8px;border-bottom:1px solid var(--line);vertical-align:top}\nth{font:600 .72rem var(--f-body);letter-spacing:.06em;text-transform:uppercase;color:var(--muted)}\ntd.n{text-align:right;font-family:var(--f-mono);font-variant-numeric:tabular-nums;white-space:nowrap}\ninput[type=search]{font:inherit;padding:.45em .7em;border-radius:7px;border:1px solid var(--line);background:var(--bg);color:var(--ink);min-width:0;width:240px;max-width:100%}\n.two{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:16px}\ndl.kv{display:grid;grid-template-columns:auto minmax(0,1fr);gap:4px 14px;margin:0;font-size:.9rem}\ndl.kv dt{color:var(--muted)} dl.kv dd{margin:0}\nfooter{font-size:.82rem;color:var(--muted)}\n/* jump bar: one chip per gateway (Eclypse) with its critical count; sticks to the top while the report scrolls */\n.jump{position:sticky;top:0;z-index:20;display:flex;gap:6px;flex-wrap:wrap;align-items:center;padding:8px 10px;margin:-6px 0 0;background:color-mix(in srgb,var(--bg) 88%,transparent);backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);border:1px solid var(--line);border-radius:12px}\n.jump .jl{font:600 .72rem/1 var(--f-body);letter-spacing:.08em;text-transform:uppercase;color:var(--muted);margin-right:4px}\n.jump button{display:inline-flex;align-items:center;gap:8px;padding:.38em .75em;border-radius:999px;font-weight:600;font-size:.85rem;background:var(--surface)}\n.jump button:hover{border-color:var(--accent)}\n.jump button.on{border-color:var(--accent);box-shadow:inset 0 0 0 1px var(--accent)}\n.jump .jc{font:600 .75rem/1 var(--f-mono);padding:.28em .5em;border-radius:999px;background:var(--sunken);color:var(--muted);font-variant-numeric:tabular-nums}\n.jump .jc.bad{background:var(--crit-bg);color:var(--crit)}\nsection.gw{scroll-margin-top:72px}\n@media (max-width:760px){header.top,.f .cols,.two{grid-template-columns:minmax(0,1fr)} .tiles{grid-template-columns:repeat(2,minmax(0,1fr))} .tl{grid-template-columns:96px minmax(0,1fr) 44px} h1{font-size:1.75rem}}\n@media (prefers-reduced-motion:reduce){*{transition:none!important}}\n";
