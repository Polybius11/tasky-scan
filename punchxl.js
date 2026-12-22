// Tasky lite: the Eclypse -> bridge -> port device list shared by the Device Checklist Builder and Database Labeler
// (both punch lists and the checklist Excel). One tab per Eclypse in floor order; inside it every bridge in number
// order (big banner), every port in order (port banner), and ONE ROW PER DEVICE with Online / Offline tick boxes.
// All devices on a port are listed together, online and offline. Punch lists show only the ports that have a
// problem; the checklist shows every port. Needs xl.js (TaskyXl.build).
//
// item: { bk ("B1", "HUB", "" = unknown), bname?, bnote?, port (number or ""), room?, n?, dev?, id?, label?,
//         on (true = online, false = offline, "?" = not checked yet, null = not a device: a fault or a note),
//         st ("" = fine | "BRIDGE DOWN" | "URGENT" | "FAULT" | "OFFLINE" | "NOT FOUND" | "MOVED" | "CHECK"), note?, whole?,
//         model?, pname? (name on the print), type?, src? ("sticker" | "plan": where a NOT FOUND device comes from), behind? (its bridge is down),
//         bridge rows: feed? ("BRIDGE_HUB port 2"), fbk? + fport? (the bridge key and port that feed it),
//         nost? (Tasky Scan: online on the Eclypse but never scanned: listed even though it is online) }
// panel: { name, items, ecy?: { model, id }, battery?: [{ id, model, label, bk, bname?, port, room }] }
//   A bridge's own row has port "" and bridge: true.
//   battery (Tasky Scan / Tasky Hub): the devices the Eclypse says need a new battery (Battery Status 2 = Replace Battery):
//   a "Replace battery" section at the top of that Eclypse (tab and web page). opts.words.batt / battNote: its wording.
(function () {
  const NAVY = "1C2752", GRY = "5D6685", RED = "C62828", ORG = "E65100", BLU = "1565C0", GRN = "2E7D32", PUR = "6A1B9A";
  const BRIDGE_BG = "1F4E9E", PORT_BG = "DCE6F7", PORT_C = "16306B";
  const TONE = {
    "BRIDGE DOWN": { c: "FFFFFF", bg: RED }, URGENT: { c: RED, bg: "FBE3E1" }, FAULT: { c: ORG, bg: "FFEBD6" },
    OFFLINE: { c: RED, bg: "FBE3E1" }, "NOT FOUND": { c: "8A4B00", bg: "FFF2B3" }, MOVED: { c: BLU, bg: "E3EEFB" }, CHECK: { c: PUR, bg: "EFE3F8" }
  };
  const PROBLEM = new Set(Object.keys(TONE));
  // The tab reads like SensorView's Network tree: nECY -> bridge -> Port n · zone -> model (ID), one level of indent each.
  // Device rows stay white; the Status column says what is wrong in a word or two, colored. Bridges and ports are Excel
  // outline groups (+ / - beside the row, 1 2 3 at the top left = bridges / ports / every device).
  const HEAD = ["Online", "Offline", "Device (as SensorView shows it)", "Status", "Label", "Print name", "Type", "Notes"];
  const WID = [8, 8, 42, 19, 22, 28, 13, 50], NC = HEAD.length, LASTCOL = String.fromCharCode(64 + NC), SUMC = 9;
  const TOP = 4; // rows above the first data row: title, subtitle, counts + how to fold, column headings
  // ----- ordering -----
  // Eclypse by floor: FL_1, FL4, LEVEL 12; P1 / B1 (parking, basement) before floor 1; unknown floors last.
  function floorOf(name) {
    const s = String(name || "").replace(/[0-9A-F]{8}/gi, "");
    let m = /(?:^|[^A-Z])(?:FL|FLR|FLOOR|LEVEL|LVL|L)[\s_.-]*(P|B)?[\s_.-]*(\d+)/i.exec(s);
    if (!m) m = /(?:^|[^A-Z0-9])(P|B)?(\d+)/i.exec(s);
    if (!m) return null;
    return m[1] ? -(+m[2]) : +m[2];
  }
  const cmpEcy = (a, b) => {
    if (!a !== !b) return a ? -1 : 1;
    const fa = floorOf(a), fb = floorOf(b);
    if (fa != null && fb != null && fa !== fb) return fa - fb;
    if ((fa == null) !== (fb == null)) return fa == null ? 1 : -1;
    return String(a).localeCompare(String(b), undefined, { numeric: true });
  };
  // Bridges by number: BRIDGE_1, BRIDGE_2 … BRIDGE_18, BRIDGE_18_2 … then the hub, then bridges SensorView
  // only knows by their ID ("Bridge 047150F1"), then anything else, unknown last. Takes a key ("B18") or a name.
  function bridgeRank(bk) {
    const k = String(bk || "").toUpperCase().trim();
    if (!k) return [9, 0, 0, ""];
    if (/^ECY\d*$|^N?ECY\w*\s*PORTS?$/.test(k)) return [-1, 0, 0, ""]; // devices wired straight to the Eclypse come first
    if (/^BRIDGE [0-9A-F]{8}$/.test(k)) return [2, 0, 0, k];
    if (/HUB/.test(k)) { const h = /HUB[\s_-]*(\d*)/.exec(k); return [1, +(h[1] || 0), 0, ""]; }
    const m = /^(?:B|BRG|BRIDGE)[\s_-]*(\d+)(?:[\s_-]+(\d+))?/.exec(k); if (m) return [0, +m[1], +(m[2] || 0), ""];
    const d = /(\d+)/.exec(k); return [3, d ? +d[1] : 0, 0, k];
  }
  const cmpBridge = (a, b) => { const x = bridgeRank(a), y = bridgeRank(b); return x[0] - y[0] || x[1] - y[1] || x[2] - y[2] || x[3].localeCompare(y[3]); };
  const bridgeName = (bk, it) => (it && it.bname) || (!bk ? "" : /^ECY\d*$/i.test(bk) ? "nECY PORTS" : /^B\d+$/i.test(bk) ? "BRIDGE_" + bk.slice(1) : /^HUB\d*$/i.test(bk) ? "BRIDGE_" + bk.toUpperCase() : String(bk));
  const portNum = p => p === "" || p == null || isNaN(+p) ? null : +p;
  // A bridge key from any text: "B2", "BRG 2", "BRIDGE_2", "nBRG 8 – B2", "HUB 1"
  function bridgeKeyOf(t) {
    const s = String(t || "");
    if (/\bN?ECY[A-Z]?\d*\s*PORTS?\b|^\s*N?ECY[A-Z]?\d*\s*$|\bN?ECY[A-Z]?\d+\s+PORT\b/i.test(s)) return "ECY"; // "nECY ports", "NECY1", "NECY1 Port 2"
    let m = /\b(?:N?BRG8?|BRIDGE|BR|B)[\s_-]*HUB[\s_-]*(\d*)\b|\bHUB[\s_-]*(\d*)\b/i.exec(s);
    if (m) return "HUB" + (m[1] || m[2] || "");
    m = /\b(?:BRIDGE|BRG|BR|B)[\s_#-]*0*(\d{1,3})\b/i.exec(s.replace(/\bnBRG[\s_-]*8\b/gi, ""));
    return m ? "B" + m[1] : "";
  }
  // "Port 3" wins over a bare "P3" (so "LVL P1 Lobby · B2 · Port 3" is port 3, not the P1 parking level)
  function portOf(t) { const s = String(t || ""), m = /\bPORT[\s_#-]*(\d{1,2})\b/i.exec(s) || /\bP[\s_#-]*(\d{1,2})\b/i.exec(s); return m ? +m[1] : null; }

  // Every offline device is RED and says OFFLINE (the user's rule, Dec 9 2026). One that SensorView has also says
  // "shows in SensorView"; a sticker ID SensorView doesn't have at all just says OFFLINE.
  const OFF_BG = "F6C4BF", OFF_C = "B71C1C";
  const KIND = {
    on: { bg: "E3F2E8", c: "1B5E20", t: "Online" },
    sticker: { bg: OFF_BG, c: OFF_C, t: "Offline: has a sticker, SensorView doesn't have it" },
    off: { bg: OFF_BG, c: OFF_C, t: "Offline, shows in SensorView (not answering)" },
    print: { bg: "FFF2B3", c: "6D4C00", t: "On the print only: no sticker, never found" },
    behind: { bg: OFF_BG, c: OFF_C, t: "Offline, shows in SensorView: its bridge is offline" },
    check: { bg: "EADCF5", c: "6A1B9A", t: "Check: ID may be wrong, wired elsewhere, or a fault" },
    todo: { bg: "FFFFFF", c: "1C2752", t: "Not checked yet" }
  };
  // the Status column: a word or two per kind (colors from KIND); SUB = the small line under it
  const STATUS = { on: "Online", todo: "Not checked", sticker: "OFFLINE", off: "OFFLINE", print: "On print only", behind: "OFFLINE", check: "Check" };
  const SUB = { off: "shows in SensorView", behind: "shows in SensorView" };
  const statusOf = it => it.on == null ? (it.st === "MOVED" ? "Wired elsewhere" : it.st === "URGENT" ? "URGENT" : it.st === "FAULT" ? "Fault" : it.st || "Note")
    : it.st === "MOVED" ? "Wired elsewhere" : STATUS[kindOf(it)];
  const subOf = it => it.on == null || it.st === "MOVED" ? "" : SUB[kindOf(it)] || "";
  // the color already says these, so they are not repeated in the Notes column
  const GENERIC = /^(Has a sticker, (not in SensorView|not on the network|but it is in no Eclypse)|On the wiring diagram, not in SensorView|Not answering on the network|The bridge is offline|Not in SensorView\.?$)/i;
  function kindOf(it) {
    if (it.on == null) return it.st === "URGENT" ? "sticker" : "check";
    if (it.st === "CHECK" || it.st === "MOVED") return "check";
    if (it.on === true) return "on";
    if (it.on === "?") return "todo";
    if (it.st === "NOT FOUND") return it.src === "plan" ? "print" : "sticker";
    if (it.behind || /bridge is offline/i.test(it.note || "")) return "behind";
    return "off";
  }
  // Model and print name: items may carry them, otherwise "NPP16 D EFP · AP#1 Can LT" is model · print text
  const split = it => { const p = String(it.dev || "").split(" · "); return { model: it.model || p[0] || "", pname: it.pname != null ? it.pname : [it.n !== "" && it.n != null ? "#" + it.n : "", p.slice(1).join(" · ")].filter(Boolean).join("  ") }; };
  const TYPE = { bridge: "Bridge", pp16er: "ER relay", pcder: "ER relay", pp16: "Relay", pp20: "Relay", pp: "Relay", pcd: "Phase dimmer", arp: "Relay panel", ps: "Power supply",
    pod1P: "Switch", pod2P: "Switch", pod2S: "Switch", pod4P: "Switch", pod4S: "Switch", touch: "Switch", wsx: "Switch sensor", adcx: "Photocell", io: "Input module", ecy: "Eclypse", gwy: "Gateway", fx: "Fixture", fresco: "Fresco", dmx: "DMX", panel: "Panel" };
  function typeOf(it, model) {
    if (it.type) return it.type;
    if (it.bridge) return /ECY|eclypse/i.test(model + " " + (it.bname || "")) ? "Eclypse" : "Bridge";
    const NL = window.NLMatch; if (!NL || !model) return "";
    let f = NL.family(model); if (!f || !(f in TYPE) && !/^cm/.test(f)) f = NL.familyFromText(model) || f;
    return TYPE[f] || (/^cm/.test(String(f)) ? "Sensor" : "");
  }
  // Order inside a port, like the user lays it out: relays, then switches, then sensors, then anything else
  const RANK = { "Relay": 0, "ER relay": 0, "Phase dimmer": 0, "Relay panel": 0, "Power supply": 0, "Switch": 1, "Switch sensor": 2, "Sensor": 3, "Photocell": 3 };
  const typeRank = it => { const r = RANK[typeOf(it, split(it).model)]; return r == null ? 4 : r; };
  // faults first, then by type, then device number, name and ID
  const cmpDev = (a, b) => (b.on == null) - (a.on == null) || typeRank(a) - typeRank(b) || (+a.n || 1e9) - (+b.n || 1e9) || String(a.dev || "").localeCompare(String(b.dev || ""), undefined, { numeric: true }) || String(a.id || "").localeCompare(String(b.id || ""));
  const isProblem = it => PROBLEM.has(it.st) || it.on === false || !!it.nost;
  // an Eclypse's own device row (bridge: true, no bridge key, an nECY model or "Eclypse" name), not a bridge
  const isEcyItem = it => !!it.bridge && portNum(it.port) == null && !it.bk && typeOf(it, split(it).model) === "Eclypse";
  // tall enough for the wrapped Notes column (about 55 characters a line at its width)
  const rowH = (t, min) => Math.max(min, Math.ceil(String(t || "").length / 55) * 14 + 6);
  const svName = (model, id) => [model || "", id ? `(${id})` : ""].filter(Boolean).join(" ");

  // reading remarks ("[also read as …]", "(sticker order assumed …)", "· also read as 050208C1 (IMG_6732.jpeg)") go to Notes,
  // not the print name. Returns { pname, asides }.
  function printParts(it) {
    const asides = [];
    let pname = String(split(it).pname || "").replace(/\s*\[([^\]]*)\]|\s*\(([^()]*\b(?:assumed|sticker|swapped|overlapping|read as|hand|verify|print said|corrected)\b[^()]*)\)/gi, (x, p, q) => { asides.push(p || q); return ""; }).trim();
    pname = pname.split(" · ").filter(seg => { if (/^\s*(?:also\s+)?read as\b/i.test(seg)) { asides.push(seg.trim()); return false; } return true; }).join(" · ").trim();
    return { pname, asides };
  }
  // A port's room as shown on its banner: reading notes ("(print B9 P6, hand-corrected P2)") come off the name and are
  // returned separately (NLMatch.stripNotes decides what is a note).
  function roomParts(text) {
    const full = String(text || ""), NL = window.NLMatch, room = NL && NL.stripNotes ? NL.stripNotes(full) : full, notes = [];
    if (room !== full) full.replace(/\(([^()]*)\)/g, (x, t) => { if (!room.includes(x)) notes.push(t.trim()); return x; });
    return { room, note: notes.join("; ") };
  }

  // ----- one device row (indent 3, under its port): white, with a colored Status cell -----
  // lvl = Excel outline level (2 under a port, 1 under a bridge)
  function rowFor(it, ind, lvl) {
    const kk = kindOf(it), k = KIND[kk], dev = it.on != null, base = { bd: 1, v: "center" };
    const { model } = split(it);
    const { pname, asides } = printParts(it);
    const note = dev ? [it.note && !GENERIC.test(it.note) ? it.note : "", ...asides].filter(Boolean).join(". ") : [it.note].filter(Boolean).join("");
    const stc = { ...base, b: 1, sz: 10, c: k.c, bg: kk === "on" ? "EEF7F0" : kk === "todo" ? "" : k.bg, h: "center" };
    if (!dev) { // a fault or moved wiring: one wide line under its port (or bridge)
      const t = [it.dev, note].filter(Boolean).join("   ·   ");
      const tint = { ...base, bg: k.bg === "FFFFFF" ? "" : k.bg };
      return { lvl, h: Math.max(22, Math.ceil(t.length / 115) * 14 + 6), cells: [{ v: "", o: tint }, { v: "", o: tint },
        { v: statusOf(it).toUpperCase(), o: { ...tint, ind: ind == null ? 3 : ind, c: k.c, b: 1 } }, { v: t, span: NC - 3, o: { ...tint, c: k.c, b: 1, w: 1 } }] };
    }
    const sub = subOf(it);
    return { lvl, h: rowH(note, sub ? 30 : 20), cells: [
      { v: it.on === true ? "☑" : "☐", o: { ...base, sz: 13, h: "center", c: GRN } },
      { v: it.on === false ? "☑" : "☐", o: { ...base, sz: 13, h: "center", c: RED } },
      { v: svName(model, it.id) || "(device)", o: { ...base, ind: ind == null ? 3 : ind, c: "1C2752" } },
      { v: statusOf(it) + (sub ? "\n" + sub : ""), o: sub ? { ...stc, w: 1, sz: 9 } : stc },
      { v: it.label || "", o: { ...base, b: 1, c: "1C2752" } },
      { v: pname, o: { ...base, c: "3C4566" } },
      { v: typeOf(it, model), o: { ...base, c: "3C4566" } },
      { v: note, o: { ...base, c: kk === "on" || kk === "todo" ? "3C4566" : k.c, w: 1 } }
    ] };
  }
  // ----- the "Replace battery" section (panel.battery) -----
  const BATT = { t: "Replace battery", note: "The Eclypse says these battery devices need a new battery (rPOD Micro, rCMSB)." };
  const battWords = opts => ({ t: (opts && opts.words && opts.words.batt) || BATT.t, note: (opts && opts.words && opts.words.battNote) || BATT.note });
  // the panel's battery list in tree order, each with where it is: bridge · Port n · room, the bridge named as the tree names it
  // (a bridge key's name from any row of the panel that has one)
  function battPrep(p) {
    const l = p && Array.isArray(p.battery) ? p.battery : [], bn = new Map();
    if (!l.length) return [];
    (p.items || []).forEach(it => { const k = String(it.bk || "").toUpperCase(); if (k && it.bname && !bn.has(k)) bn.set(k, it.bname); });
    return l.map(b => { const k = String(b.bk || "").toUpperCase(), br = k === "ECY" ? "nECY PORTS" : b.bname || bn.get(k) || bridgeName(b.bk) || "";
      return Object.assign({}, b, { br, where: [br, portNum(b.port) != null ? "Port " + b.port : "", b.room || ""].filter(Boolean).join(" · ") }); })
      .sort((a, b) => cmpBridge(a.bk === "ECY" ? "ECY" : a.br, b.bk === "ECY" ? "ECY" : b.br) || (portNum(a.port) ?? 1e9) - (portNum(b.port) ?? 1e9) || String(a.id).localeCompare(String(b.id)));
  }
  const banner = (v, o, h) => ({ h: h || 26, cells: [{ v, span: NC, o: { b: 1, v: "center", ...o } }] });
  const header = () => ({ h: 24, cells: HEAD.map(v => ({ v, o: { b: 1, c: "FFFFFF", bg: "2D3A6B", bd: 1, h: "center", v: "center" } })) });
  const devCount = list => { const dv = list.filter(i => i.on != null && !i.bridge), off = dv.filter(i => i.on === false).length; return { n: dv.length, off }; };
  const offTxt = list => { const { n, off } = devCount(list); return `${n} device${n === 1 ? "" : "s"}${off ? `  ·  ${off} offline` : n ? "  ·  all online" : ""}`; };
  // the status of a bridge or port line: "all online" / "3 of 8 offline"
  const sumTxt = list => { const { n, off } = devCount(list); return !n ? "" : off ? `${off} of ${n} offline` : "all online"; };
  // a tree row for the Eclypse, a bridge or a port: name in the Device column, a summary in Status, the rest spread over the later columns
  // o: { bg, c, sz, h, lvl, it (the bridge's own device: its ticks), st (status text), stc (status color), e (label column), g (notes, spans to the end), gb (notes bold) }
  const treeRow = (ind, name, o) => {
    const st = { bd: 1, v: "center", bg: o.bg, c: o.c || "16306B" };
    const it = o.it, dev = !!it;
    return { lvl: o.lvl, fold: o.fold, h: Math.max(o.h || 22, Math.ceil(String(o.g || "").length / 110) * 14 + 6), cells: [
      { v: dev ? (it.on === true ? "☑" : "☐") : "", o: { ...st, sz: 13, h: "center", c: dev ? (o.c === "FFFFFF" ? "FFFFFF" : GRN) : st.c } },
      { v: dev ? (it.on === false ? "☑" : "☐") : "", o: { ...st, sz: 13, h: "center", c: dev ? (o.c === "FFFFFF" ? "FFFFFF" : RED) : st.c } },
      { v: name, o: { ...st, b: 1, sz: o.sz || 11, ind } },
      { v: o.st || "", o: { ...st, b: 1, sz: 10, h: "center", c: o.stc || st.c } },
      { v: o.e || "", o: { ...st, b: 1 } },
      { v: o.g || "", span: NC - 5, o: { ...st, b: !!o.gb, w: 1 } }
    ] };
  };

  // One Eclypse tab. all = every port (checklist); otherwise only bridges/ports with a problem (punch list).
  // Outline: bridge rows level 0, ports 1, devices 2, so Excel's 1 2 3 buttons show bridges / ports / everything.
  function ecySheet(title, sub, items, all, ecy, bat, W) {
    const rows = [banner(title, { sz: 18, c: "FFFFFF", bg: NAVY }, 36), banner(sub, { i: 1, b: 0, sz: 10, c: GRY, bg: "EEF1F8" }, 20), null, header()];
    // rows a tick can recolor: Online always turns a row green; Offline turns red only rows that are not colored by a known problem
    const tickRows = [], devRows = [];
    const put = (it, ind, lvl) => { rows.push(rowFor(it, ind, lvl)); if (it.on == null) return; devRows.push(rows.length); const k = kindOf(it); if (k === "on" || k === "todo") tickRows.push(rows.length); };
    rows.push(treeRow(0, ecy && ecy.id ? `${ecy.name || "Eclypse"}   ·   ${ecy.model || "nECY"} (${ecy.id})` : (ecy && ecy.name) || "Eclypse",
      { bg: NAVY, c: "FFFFFF", sz: 12, h: 28, st: sumTxt(items), g: offTxt(items) }));
    const panelWide = items.filter(it => !it.bk && !it.bname && it.on == null && (it.st === "FAULT" || it.st === "URGENT"));
    // the Eclypse's own device row (the checklist lists it with bridge: true): it sits right under the Eclypse, not as a bridge of its own
    const ecyOwn = items.filter(isEcyItem), ecyShow = ecyOwn.filter(it => all || isProblem(it));
    ecyShow.forEach(it => put(it, 1, 0));
    const rest = items.filter(it => !panelWide.includes(it) && !ecyOwn.includes(it));
    if (panelWide.length) {
      rows.push(treeRow(1, `FIX FIRST: network / wiring faults on this Eclypse`, { bg: RED, c: "FFFFFF", st: `${panelWide.length} fault${panelWide.length > 1 ? "s" : ""}`, g: "These often bring devices back by themselves." }));
      panelWide.forEach(it => put(it, 2, 1));
    }
    // Replace battery: one row per device, where it is in the Notes column (not a tick row: online / offline counts stay as they are)
    bat = bat || [];
    if (bat.length) {
      rows.push(treeRow(1, W.t.toUpperCase(), { bg: ORG, c: "FFFFFF", st: String(bat.length), stc: "FFFFFF", g: W.note }));
      const base = { bd: 1, v: "center" };
      bat.forEach(b => rows.push({ lvl: 1, h: 20, cells: [{ v: "", o: base }, { v: "", o: base },
        { v: svName(b.model, b.id) || "(device)", o: { ...base, ind: 2, c: "1C2752" } },
        { v: W.t, o: { ...base, b: 1, sz: 10, c: ORG, bg: "FFEBD6", h: "center" } },
        { v: b.label || "", o: { ...base, b: 1, c: "1C2752" } }, { v: "", o: base },
        { v: typeOf({}, b.model), o: { ...base, c: "3C4566" } },
        { v: b.where, o: { ...base, c: "3C4566", w: 1 } }] }));
    }
    const byB = new Map();
    for (const it of rest) { const k = String(it.bk || "").toUpperCase() || (it.bname ? "~" + it.bname : ""); if (!byB.has(k)) byB.set(k, []); byB.get(k).push(it); }
    const bare = k => k.startsWith("~") ? k.slice(1) : (byB.get(k).map(it => it.bname).find(Boolean) || k); // sort by the name shown
    // which port feeds which bridge (from SensorView): "BRIDGE_HUB" port 2 -> BRIDGE_1
    const feeds = new Map();
    for (const it of rest) if (it.bridge && it.fbk != null && it.fport != null && it.fport !== "") { const key = String(it.fbk).toUpperCase() + ":" + it.fport, nm = it.bname || bridgeName(it.bk, it) || it.label || it.id; if (!feeds.has(key)) feeds.set(key, []); if (!feeds.get(key).includes(nm)) feeds.get(key).push(nm); }
    let shown = 0;
    for (const k of [...byB.keys()].sort((a, b) => cmpBridge(bare(a), bare(b)))) {
      const list = byB.get(k), first = list[0], down = list.some(it => it.st === "BRIDGE DOWN");
      const own = list.filter(it => portNum(it.port) == null), byP = new Map();
      for (const it of list) { const p = portNum(it.port); if (p == null) continue; if (!byP.has(p)) byP.set(p, []); byP.get(p).push(it); }
      const ports = [...byP.keys()].sort((a, b) => a - b).filter(p => all || byP.get(p).some(isProblem));
      const ownShow = all || down || own.some(isProblem) ? own : [];
      if (!ports.length && !ownShow.length) continue;
      shown++;
      const name = k ? (list.map(it => it.bname).find(Boolean) || bridgeName(first.bk)) : "BRIDGE NOT KNOWN";
      const bdev = own.find(it => it.bridge && (it.st === "BRIDGE DOWN" || it.on === false)) || own.find(it => it.bridge), bnote = list.map(it => it.bnote).find(Boolean);
      const isEcyPorts = /^ECY\d*$/i.test(k);
      const nf = !isEcyPorts && !bdev && !!k, bOff = down || nf; // a bridge that is offline OR missing from SensorView is OFFLINE (red)
      const bdevOff = bdev && (bdev.st === "BRIDGE DOWN" || bdev.on === false), inSv = bdevOff && bdev.src !== "sticker" && bdev.src !== "plan";
      const label = isEcyPorts ? "nECY PORTS (wired to the Eclypse)" : bdev ? `${name}   ·   ${svName(split(bdev).model || "nBRG 8", bdev.id)}` : `${name}   ·   OFFLINE`;
      const g = [bdev && bdev.feed ? "on " + bdev.feed : "", bnote, offTxt(list), bOff ? (inSv ? "BRIDGE IS OFFLINE (shows in SensorView)" : "BRIDGE IS OFFLINE") : ""].filter(Boolean).join("   ·   ");
      const so = devCount(list).off;
      rows.push({ h: 6, cells: [] });
      rows.push(treeRow(1, label, { it: bdev, bg: bOff ? RED : BRIDGE_BG, c: "FFFFFF", sz: 12, h: 26, lvl: 0,
        st: bOff ? "OFFLINE" : sumTxt(list), stc: bOff ? "FFFFFF" : so ? "FFD6A5" : "C8F0D2", e: isEcyPorts ? "" : bdev && bdev.label && bdev.label !== name ? bdev.label : "", g, gb: bOff }));
      const bridgeRows = ownShow.filter(it => it.on == null), other = ownShow.filter(it => !it.bridge && it.on != null); // bridge-wide faults sit right under the bridge
      bridgeRows.forEach(it => put(it, 2, 1));
      if (other.length) { rows.push(treeRow(2, "Port not known", { bg: "E9ECF3", lvl: 1, st: sumTxt(other), stc: devCount(other).off ? ORG : GRN, g: offTxt(other) })); other.forEach(it => put(it, 3, 2)); }
      for (const p of ports) {
        const pl = byP.get(p), rp = roomParts(pl.map(it => it.room).find(Boolean)), room = rp.room, dv = pl.filter(i => i.on != null);
        const whole = pl.some(it => it.whole) || (dv.length > 1 && dv.every(i => i.on === false));
        const to = feeds.get((first.bk ? String(first.bk).toUpperCase() : k) + ":" + p) || feeds.get(k + ":" + p);
        const g = [to ? "feeds " + to.join(", ") : "", whole ? "WHOLE PORT OFFLINE" : "", rp.note ? "Sheet note: " + rp.note : ""].filter(Boolean).join("   ·   ");
        const off = devCount(pl).off;
        rows.push(treeRow(2, `Port ${p}${room ? "   ·   " + room : ""}`, { bg: whole ? "FFD3A8" : PORT_BG, c: whole ? "8A3B00" : PORT_C, lvl: 1, st: whole ? "WHOLE PORT OFF" : sumTxt(pl), stc: whole ? "8A3B00" : off ? "B23C00" : GRN, g, gb: whole }));
        pl.slice().sort(cmpDev).forEach(it => put(it, 3, 2));
      }
    }
    if (!panelWide.length && !shown && !ecyShow.length) rows.push({ h: 8, cells: [] }, banner(all ? "No devices." : "Nothing to fix on this Eclypse: every device is online.", { sz: 13, c: GRN, bg: "E3F2E8" }, 30));
    const last = Math.max(rows.length, TOP + 1), devs = items.filter(i => i.on != null).length;
    const cnt = (f, c, bg) => ({ f, str: 1, o: { b: 1, sz: 11, c, bg, h: "center", v: "center", bd: 1 } });
    rows[2] = { h: 30, cells: [
      { v: "Fold: the 1 2 3 buttons at the top left show bridges / ports / every device; + and − beside a row fold one bridge or port. Tap a box and pick ☑ to tick it.", span: 3, o: { i: 1, sz: 9, c: GRY, bg: "F5F7FC", v: "center", w: 1 } }, null, null,
      cnt(`"Online  "&COUNTIF(A${TOP + 1}:A${last},"☑")`, GRN, "E3F2E8"),
      cnt(`"Offline  "&COUNTIF(B${TOP + 1}:B${last},"☑")`, RED, "FBE3E1"),
      { v: `Total  ${devs}`, o: { b: 1, sz: 11, c: NAVY, bg: "F5F7FC", h: "center", v: "center", bd: 1 } },
      { v: "", span: 2, o: { bg: "F5F7FC" } }, null] };
    const tab = items.some(it => it.st === "BRIDGE DOWN" || it.st === "URGENT") ? RED : items.some(isProblem) || bat.length ? ORG : GRN;
    const blocksOf = list => { const bl = []; for (const r of list) { const b = bl[bl.length - 1]; if (b && b[1] === r - 1) b[1] = r; else bl.push([r, r]); } return bl; };
    const rule = (list, col, dxf) => { const bl = blocksOf(list); return bl.length ? `<conditionalFormatting sqref="${bl.map(([a, b]) => `A${a}:${LASTCOL}${b}`).join(" ")}"><cfRule type="expression" dxfId="${dxf}" priority="{P}"><formula>$${col}${bl[0][0]}="☑"</formula></cfRule></conditionalFormatting>` : ""; };
    const cf = [rule(devRows, "A", 2), rule(tickRows, "B", 1)].filter(Boolean);
    return { tab, widths: WID, rows, freeze: TOP, dv: `A${TOP + 1}:B${last}`, cf };
  }

  const tally = items => {
    const d = items.filter(i => i.on != null), nf = i => i.st === "NOT FOUND" || !!i.nf; // nf: a bridge row that is down because SensorView doesn't have it at all
    return { devs: d.length, on: d.filter(i => i.on === true).length, off: d.filter(i => i.on === false).length, nf: d.filter(nf).length, // offline counts every red OFFLINE, in SensorView or not
      down: items.filter(i => i.st === "BRIDGE DOWN").length, fault: items.filter(i => i.on == null && (i.st === "FAULT" || i.st === "URGENT")).length,
      moved: items.filter(i => i.st === "MOVED" || i.st === "CHECK").length };
  };
  const portsToVisit = items => { const s = new Set(); for (const i of items) if (isProblem(i)) s.add((i.bk || i.bname || "?") + ":" + (portNum(i.port) ?? "-")); return s.size; };

  // opts: { title, sub, all (every port: the checklist), panels: [{ name, items }], loose?: { name, note, items }, extra?: [raw sheets],
//         logo? ({ url } of a PNG / JPEG: the web page shows it in its header; Excel gets it from TaskyLogo.stamp) }
  // Returns the raw sheet list for TaskyXl.build.
  function sheets(opts) {
    // opts.date (optional, e.g. "December 22, 2026"): shown on line 2 of every title block. Callers that leave it out get exactly
    // what they got before (Tasky Scan's tests compare with the earlier output).
    const withDate = t => opts.date ? [t, "Made " + opts.date].filter(Boolean).join("   ·   ") : t;
    const xlFoot = t => String(t).slice(0, 80).replace(/&/g, "&&");
    const all = !!opts.all, kind = all ? "DEVICE CHECKLIST" : "PUNCH LIST";
    const panels = (opts.panels || []).filter(p => p.items.length || !all).slice().sort((a, b) => cmpEcy(a.name, b.name));
    const list = panels.concat(opts.loose && opts.loose.items.length ? [{ name: opts.loose.name, items: opts.loose.items, loose: true }] : []);
    const out = [], used = new Set(["SUMMARY"]), W = battWords(opts), nBatt = p => battPrep(p).length, anyBatt = list.some(p => nBatt(p));
    const sum = [banner(`${kind}   ·   ${opts.title || "Job"}`, { sz: 18, c: "FFFFFF", bg: NAVY }, 36),
      banner(withDate(opts.sub || "One tab per Eclypse, in floor order. Inside each tab: bridge by bridge, port by port."), { i: 1, b: 0, sz: 10, c: GRY, bg: "EEF1F8" }, 20), { h: 10, cells: [] }];
    const th = v => ({ v, o: { b: 1, c: "FFFFFF", bg: "2D3A6B", bd: 1, h: "center", v: "center", w: 1 } });
    sum.push({ h: 30, cells: [{ ...th("Eclypse"), span: 2 }, null, th("Online"), th("Offline"), th("Bridges offline"), th("Faults / moved"), th("Total devices"), th("Ports to visit"), th(anyBatt ? W.t : "")] });
    const num = (n, c, bg, good) => ({ v: n, o: { b: 1, sz: 13, c: n || good ? c : GRN, bg: n || good ? bg : "E3F2E8", bd: 1, h: "center", v: "center" } });
    const T = { devs: 0, on: 0, off: 0, nf: 0, down: 0, fault: 0, moved: 0, pv: 0, bat: 0 };
    for (const p of list) {
      const t = tally(p.items), pv = portsToVisit(p.items), nb = nBatt(p); for (const k in t) T[k] += t[k]; T.pv += pv; T.bat += nb;
      sum.push({ h: 26, cells: [{ v: p.name || "Eclypse not known", span: 2, o: { b: 1, sz: 12, c: NAVY, bd: 1, v: "center" } }, null,
        num(t.on, GRN, "E3F2E8", true), num(t.off, RED, "FBE3E1"), num(t.down, RED, "FBE3E1"), num(t.fault + t.moved, BLU, "E3EEFB"),
        num(t.devs, NAVY, "F5F7FC", true), num(pv, ORG, "FFEBD6"), anyBatt ? num(nb, ORG, "FFEBD6") : { v: "", o: {} }] });
    }
    if (list.length > 1) sum.push({ h: 26, cells: [{ v: "All", span: 2, o: { b: 1, sz: 12, c: NAVY, bg: "EEF1F8", bd: 1, v: "center" } }, null,
      num(T.on, GRN, "E3F2E8", true), num(T.off, RED, "FBE3E1"), num(T.down, RED, "FBE3E1"), num(T.fault + T.moved, BLU, "E3EEFB"), num(T.devs, NAVY, "EEF1F8", true), num(T.pv, ORG, "FFEBD6"), anyBatt ? num(T.bat, ORG, "FFEBD6") : { v: "", o: {} }] });
    sum.push({ h: 12, cells: [] }, banner("How to use this list", { sz: 12, c: "FFFFFF", bg: "3949AB" }));
    for (const t of ["1.  Open the tab for your Eclypse (they are in floor order).",
      "2.  If the tab starts with a RED section, fix those network / wiring faults first: they often bring devices back by themselves.",
      "3.  Each tab reads like SensorView's Network tree: the Eclypse, then each bridge (dark blue bar), then each port with its zone (light blue bar), then every device on it as SensorView names it (model and ID). A RED bridge bar means the bridge itself is offline (or SensorView doesn't have it at all). \"feeds BRIDGE_5\" on a port means that port feeds that bridge.",
      "4.  Fold it: the 1 2 3 buttons at the top left of a tab show only the bridges (1), the bridges and ports (2) or every device (3). The + / − beside a bridge or port folds just that one. The Status column says what is wrong with each device (words below); an orange port bar means nothing on that port is online.",
      all ? "5.  Tick Online or Offline for each device (tap the box and pick ☑). Online rows turn green, offline rows red." : "5.  Only ports with a problem are listed, with every device on them. When a device comes back, tick Online (tap the box and pick ☑). The row turns green.",
      "6.  When finished, run a rediscovery in SensorView and check again."].concat(anyBatt ? ["7.  " + W.t + ": " + W.note + " They are listed at the top of their Eclypse's tab, with the bridge, port and room in the Notes column."] : []))
      sum.push({ cells: [{ v: t, span: SUMC, o: { w: 1, bg: "F5F7FC", bd: 1 } }] });
    sum.push({ h: 12, cells: [] }, banner("Status column", { sz: 12, c: "FFFFFF", bg: "3949AB" }));
    for (const [k, txt] of [["on", "Online in SensorView."], ...(all ? [["todo", "Not checked yet: tick Online or Offline."]] : []),
      ["sticker", "Its sticker ID is not in SensorView at all. Check the ID against the sticker, then power and wiring at the device."],
      ["off", "OFFLINE, shows in SensorView: SensorView has it, but it is not answering. Check its power and the cable back to the bridge. (If its bridge is offline the Notes say so: fix the bridge first.)"],
      ["print", "On the wiring diagram only: no sticker, and SensorView never found it. It may not be installed yet."],
      ["check", "Double-check on site: the ID may be one character off, it is wired somewhere other than the drawings show, or a network fault (the Notes say which)."]])
      sum.push({ cells: [{ v: STATUS[k] + (SUB[k] ? " · " + SUB[k] : ""), span: 3, o: { b: 1, c: KIND[k].c, bg: KIND[k].bg, h: "center", bd: 1, w: 1 } }, null, null, { v: txt, span: SUMC - 3, o: { bd: 1, w: 1 } }] });
    sum.push({ cells: [{ v: "Wired elsewhere", span: 3, o: { b: 1, c: KIND.check.c, bg: KIND.check.bg, h: "center", bd: 1 } }, null, null, { v: "SensorView has these devices on another bridge or port than the drawings or sticker sheets show. Move the cable or mark the prints as-built.", span: SUMC - 3, o: { bd: 1, w: 1 } }] });
    if (anyBatt) sum.push({ cells: [{ v: W.t, span: 3, o: { b: 1, c: ORG, bg: "FFEBD6", h: "center", bd: 1 } }, null, null, { v: W.note, span: SUMC - 3, o: { bd: 1, w: 1 } }] });
    sum.push({ cells: [{ v: "Red bridge bar", span: 3, o: { b: 1, c: "FFFFFF", bg: RED, h: "center", bd: 1 } }, null, null, { v: "The bridge is OFFLINE (not answering, or SensorView doesn't have it), so nothing below it can be online. Check its power and the cable up to the hub / Eclypse.", span: SUMC - 3, o: { bd: 1, w: 1 } }] });
    out.push({ name: "SUMMARY", tab: NAVY, widths: [20, 10, 12, 12, 12, 14, 14, 14, 30], rows: sum, freeze: 2 });
    for (const p of list) {
      const t = tally(p.items);
      let nm = String(p.name || "Eclypse not known").replace(/[\\\/?*\[\]:]/g, " ").slice(0, 28).trim() || "Eclypse"; while (used.has(nm)) nm += "_"; used.add(nm);
      const sub = p.loose ? (opts.loose.note || "Not tied to any Eclypse.") : [opts.title, `${t.on} of ${t.devs} devices online`, t.off ? `${t.off} offline` : "", t.down ? `${t.down} bridge${t.down > 1 ? "s" : ""} offline` : "", all ? "every port" : "only ports with a problem"].filter(Boolean).join("   ·   ");
      const es = ecySheet(`${p.name || "Eclypse not known"}   ·   ${kind}`, withDate(sub), p.items, all, { name: p.name || "Eclypse not known", ...(p.ecy || {}) }, battPrep(p), W);
      // printing hints (opts.date only): repeat the column header row on every page, job + page numbers in the footer (xl.js build uses
      // sh.print when it supports it; other writers ignore the field)
      if (opts.date) es.print = { titles: es.freeze, footer: `&L${xlFoot(opts.title || "Job")} · ${xlFoot(p.name || "Eclypse not known")}&RPage &P of &N` };
      out.push({ name: nm, ...es });
    }
    if (opts.date) out[0].print = { footer: `&L${xlFoot(opts.title || "Job")}&RPage &P of &N` };
    return out.concat(opts.extra || []);
  }
  // opts.where (Tasky Scan: "the Eclypse"): the list came from somewhere else than SensorView, as in html()
  const swapWhere = (x, w) => typeof x === "string" ? x.replace(/\bSensorView\b/g, w) : Array.isArray(x) ? x.map(y => swapWhere(y, w)) : x && Object.getPrototypeOf(x) === Object.prototype ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, swapWhere(v, w)])) : x;
  const blob = opts => window.TaskyXl.build(opts.where ? swapWhere(sheets(opts), opts.where) : sheets(opts), { creator: opts.app, title: (opts.title || "Job") + " - " + (opts.all ? "device checklist" : "punch list") });

  // ----- the same tree as data: one Eclypse's items grouped by bridge and port (for screens and the web-page list) -----
  // all = every port; otherwise only ports with a problem. Returns { faults, ecyOwn, bridges: [{ key, name, label, bdev, down, nf,
  // ecyPorts, feed, bnote, list, notes, other, ports: [{ p, room, rnote, rwhy, list (sorted), whole, to }] }] }
  function groups(items, all) {
    const faults = items.filter(it => !it.bk && !it.bname && it.on == null && (it.st === "FAULT" || it.st === "URGENT"));
    const ecyAll = items.filter(isEcyItem), skip = new Set(faults.concat(ecyAll));
    const byB = new Map();
    for (const it of items) { if (skip.has(it)) continue; const k = String(it.bk || "").toUpperCase() || (it.bname ? "~" + it.bname : ""); if (!byB.has(k)) byB.set(k, []); byB.get(k).push(it); }
    const bare = k => k.startsWith("~") ? k.slice(1) : (byB.get(k).map(it => it.bname).find(Boolean) || k);
    const feeds = new Map();
    for (const it of items) if (it.bridge && it.fbk != null && it.fport != null && it.fport !== "") { const key = String(it.fbk).toUpperCase() + ":" + it.fport, nm = it.bname || bridgeName(it.bk, it) || it.label || it.id; if (!feeds.has(key)) feeds.set(key, []); if (!feeds.get(key).includes(nm)) feeds.get(key).push(nm); }
    const bridges = [];
    for (const k of [...byB.keys()].sort((a, b) => cmpBridge(bare(a), bare(b)))) {
      const list = byB.get(k), first = list[0], down = list.some(it => it.st === "BRIDGE DOWN");
      const own = list.filter(it => portNum(it.port) == null), byP = new Map();
      for (const it of list) { const p = portNum(it.port); if (p == null) continue; if (!byP.has(p)) byP.set(p, []); byP.get(p).push(it); }
      const pnums = [...byP.keys()].sort((a, b) => a - b).filter(p => all || byP.get(p).some(isProblem));
      const ownShow = all || down || own.some(isProblem) ? own : [];
      if (!pnums.length && !ownShow.length) continue;
      const name = k ? (list.map(it => it.bname).find(Boolean) || bridgeName(first.bk)) : "Bridge not known";
      const bdev = own.find(it => it.bridge && (it.st === "BRIDGE DOWN" || it.on === false)) || own.find(it => it.bridge);
      const ecyPorts = /^ECY\d*$/i.test(k);
      bridges.push({ key: k, name: ecyPorts ? "nECY PORTS" : name, bdev, down, ecyPorts, nf: !ecyPorts && !bdev && !!k, feed: bdev && bdev.feed || "", bnote: list.map(it => it.bnote).find(Boolean) || "",
        label: ecyPorts ? "nECY ports (wired to the Eclypse)" : bdev ? svName(split(bdev).model || "nBRG 8", bdev.id) : k ? "OFFLINE" : "",
        inSv: !!(bdev && down && bdev.src !== "sticker" && bdev.src !== "plan"), // offline but shows in SensorView
        list, notes: ownShow.filter(it => it.on == null), other: ownShow.filter(it => !it.bridge && it.on != null).sort(cmpDev),
        ports: pnums.map(p => {
          const pl = byP.get(p), rp = roomParts(pl.map(it => it.room).find(Boolean)), dv = pl.filter(i => i.on != null);
          return { p, room: rp.room, rnote: rp.note, rwhy: pl.map(it => it.rwhy).find(Boolean) || "", list: pl.slice().sort(cmpDev),
            whole: pl.some(it => it.whole) || (dv.length > 1 && dv.every(i => i.on === false)),
            to: feeds.get((first.bk ? String(first.bk).toUpperCase() : k) + ":" + p) || feeds.get(k + ":" + p) || null };
        }) });
    }
    return { faults, ecyOwn: ecyAll.filter(it => all || isProblem(it)), bridges };
  }

  // ----- the punch list as ONE offline web page: tap an Eclypse, a bridge or a port to fold it; search; tick boxes kept in the browser;
  // prints with everything unfolded. Same opts as sheets(). Returns the whole .html document as a string.
  function html(opts) {
    const ES = opts.lang === "es", w = (en, es) => ES ? es : en;
    // Spanish for the fixed words this page shows (statuses, types, the legend); anything else (notes, names) stays as it came
    const XES = { "Online": "En línea", "Not checked": "Sin revisar", "OFFLINE": "FUERA DE LÍNEA", "On print only": "Solo en el plano", "Check": "Revisar",
      "shows in SensorView": "aparece en SensorView", "Wired elsewhere": "Cableado en otro lugar", "URGENT": "URGENTE", "Fault": "Falla", "Note": "Nota",
      "BRIDGE DOWN": "PUENTE FUERA DE LÍNEA", "NOT FOUND": "NO ENCONTRADO", "MOVED": "MOVIDO", "CHECK": "REVISAR", "FAULT": "FALLA",
      "Offline: has a sticker, SensorView doesn't have it": "Fuera de línea: tiene etiqueta, SensorView no lo tiene",
      "Offline, shows in SensorView (not answering)": "Fuera de línea, aparece en SensorView (no responde)",
      "On the print only: no sticker, never found": "Solo en el plano: sin etiqueta, nunca encontrado",
      "Offline, shows in SensorView: its bridge is offline": "Fuera de línea, aparece en SensorView: su puente está fuera de línea",
      "Check: ID may be wrong, wired elsewhere, or a fault": "Revisar: el ID puede estar mal, cableado en otro lugar, o una falla",
      "Not checked yet": "Sin revisar todavía", "Bridge not known": "Puente no conocido", "nECY ports (wired to the Eclypse)": "puertos del nECY (cableados al Eclypse)",
      "Eclypse not known": "Eclypse desconocido", "Bridge": "Puente", "ER relay": "Relé ER", "Relay": "Relé", "Phase dimmer": "Atenuador de fase", "Relay panel": "Panel de relés",
      "Power supply": "Fuente de poder", "Switch": "Interruptor", "Switch sensor": "Interruptor con sensor", "Photocell": "Fotocelda", "Input module": "Módulo de entrada",
      "Fixture": "Luminaria", "Sensor": "Sensor" };
    const tr = s => ES && Object.prototype.hasOwnProperty.call(XES, s) ? XES[s] : s;
    const all = !!opts.all, kind = all ? w("Device checklist", "Lista de equipos") : w("Punch list", "Lista de pendientes");
    // opts.fixback (Tasky Scan): { job (job id), jobName, made (ISO), to (who made the list) }: the contractor marks devices Fixed,
    // adds a note and sends back a small file ({format:"tasky-scan-fixes"}) that Tasky Scan opens into the job
    const fb = opts.fixback && opts.fixback.job ? opts.fixback : null;
    const E = s => String(s == null ? "" : s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
    const panels = (opts.panels || []).filter(p => p.items.length || !all).slice().sort((a, b) => cmpEcy(a.name, b.name));
    const list = panels.concat(opts.loose && opts.loose.items.length ? [{ name: opts.loose.name, items: opts.loose.items, loose: true, note: opts.loose.note }] : []);
    const pill = (txt, k, sub) => `<span class="pill k-${k}">${E(tr(txt))}${sub ? `<small>${E(tr(sub))}</small>` : ""}</span>`;
    const cnt = l => { const { n, off } = devCount(l); return !n ? "" : off ? `<span class="c bad">${off} ${w("of", "de")} ${n} ${w("offline", "fuera de línea")}</span>` : `<span class="c ok">${n} · ${w("all online", "todos en línea")}</span>`; };
    const kseen = new Map(); // a device with no ID is keyed by what it is (bridge, port, number, device), so a re-saved list keeps its ticks
    const devRow = it => {
      const kk = kindOf(it), sp = split(it), pp = printParts(it);
      const note = [it.note && !GENERIC.test(it.note) ? it.note : "", ...pp.asides].filter(Boolean).join(". ");
      const key = it.id || (k0 => { const c = (kseen.get(k0) || 0) + 1; kseen.set(k0, c); return c > 1 ? k0 + "#" + c : k0; })(["row", it.bk || it.bname || "", it.port == null ? "" : it.port, it.n || "", it.dev || "", it.model || ""].join("|")), init = it.on === true ? "on" : it.on === false ? "off" : "";
      const find = [it.id, it.label, sp.model, pp.pname, it.room].filter(Boolean).join(" ").toLowerCase();
      // the contractor's fix-back (Tasky Scan's punch list): a Fixed button and a note on every device that is not online
      const fx = fb && kk !== "on";
      const fxa = fx ? ` data-fk="${E(it.fk || key)}" data-id="${E(it.id || "")}" data-w="${E([it.bname || bridgeName(it.bk, it), portNum(it.port) != null ? "Port " + it.port : "", it.room, svName(sp.model, it.id)].filter(Boolean).join(" · "))}"` : "";
      return `<li class="dv k-${kk}" data-k="${E(key)}" data-init="${init}" data-f="${E(find)}"${fxa}><span class="tk"><button type="button" class="t on" title="${w("Online", "En línea")}">✓</button><button type="button" class="t off" title="${w("Offline", "Fuera de línea")}">✗</button></span>`
        + `${pill(statusOf(it), kk, subOf(it))}<span class="nm">${E(svName(sp.model, it.id) || w("(device)", "(equipo)"))}</span><span class="lb">${E(it.label || "")}</span><span class="pn">${E(pp.pname)}</span><span class="ty">${E(tr(typeOf(it, sp.model)))}</span><span class="no">${E(note)}</span>`
        + `${fx ? `<span class="fx"><button type="button" class="fb">${w("Fixed", "Arreglado")}</button><input class="fn" type="text" maxlength="200" placeholder="${w("Note (what was done)", "Nota (lo que se hizo)")}"></span>` : ""}</li>`;
    };
    const noteRow = it => { const kk = kindOf(it); return `<li class="nt k-${kk}" data-f="${E([it.dev, it.note].join(" ").toLowerCase())}">${pill(statusOf(it), kk)}<span>${E([it.dev, it.note].filter(Boolean).join(" · "))}</span></li>`; };
    const rows = l => l.map(it => it.on == null ? noteRow(it) : devRow(it)).join("");
    let body = "", sumRows = "";
    const T = { devs: 0, on: 0, off: 0, nf: 0, bat: 0 }, W = battWords(opts), anyBatt = list.some(p => battPrep(p).length);
    // Replace battery: a section at the top of its Eclypse (plain rows: no ticks, not in the online / offline counts)
    const battRow = b => `<li class="nt k-batt" data-f="${E([b.id, b.label, b.model, b.where].filter(Boolean).join(" ").toLowerCase())}">${pill(W.t, "batt")}<span class="nm">${E(svName(b.model, b.id) || w("(device)", "(equipo)"))}</span><span class="lb">${E(b.label || "")}</span><span class="pn">${E(b.where)}</span></li>`;
    for (const p of list) {
      const g = groups(p.items, all), t = tally(p.items); for (const k in T) T[k] += t[k];
      const bat = battPrep(p); T.bat += bat.length;
      sumRows += `<tr><td><b>${E(p.name || tr("Eclypse not known"))}</b></td><td class="ok">${t.on}</td><td class="${t.off ? "bad" : ""}">${t.off}</td><td>${t.devs}</td>${anyBatt ? `<td class="${bat.length ? "warn" : ""}">${bat.length}</td>` : ""}</tr>`;
      let h = "";
      if (g.faults.length) h += `<ul class="rows faults">${rows(g.faults)}</ul>`;
      if (g.ecyOwn.length) h += `<ul class="rows">${rows(g.ecyOwn)}</ul>`;
      for (const b of g.bridges) {
        let bh = "";
        if (b.notes.length) bh += `<ul class="rows">${rows(b.notes)}</ul>`;
        if (b.other.length) bh += `<details class="port"><summary><span class="tag">P</span><b>${w("Port not known", "Puerto no conocido")}</b>${cnt(b.other)}</summary><ul class="rows">${rows(b.other)}</ul></details>`;
        for (const pt of b.ports) {
          const off = devCount(pt.list).off;
          bh += `<details class="port${pt.whole ? " whole" : off ? " prob" : ""}"><summary><span class="tag">P</span><b>${w("Port", "Puerto")} ${pt.p}</b>${pt.room ? `<span class="rm">${E(pt.room)}</span>` : ""}${pt.to ? `<span class="fd">${w("feeds", "alimenta")} ${E(pt.to.join(", "))}</span>` : ""}${pt.whole ? `<span class="warn">${w("whole port offline", "todo el puerto fuera de línea")}</span>` : ""}${cnt(pt.list)}</summary>${pt.rnote ? `<p class="small">${w("Sheet note:", "Nota de la hoja:")} ${E(pt.rnote)}</p>` : ""}<ul class="rows">${rows(pt.list)}</ul></details>`;
        }
        const bst = b.down || b.nf ? `<span class="c down">${w("BRIDGE OFFLINE", "PUENTE FUERA DE LÍNEA")}${b.inSv ? " · " + tr("shows in SensorView") : ""}</span>` : cnt(b.list);
        h += `<details class="brg${b.down || b.nf ? " down" : ""}" open><summary><span class="tag">${b.ecyPorts ? "ECY" : "BRG"}</span><b>${E(tr(b.name))}</b><span class="id">${E(tr(b.label))}</span>${b.feed ? `<span class="fd">${w("on", "en")} ${E(b.feed)}</span>` : ""}${b.bnote ? `<span class="warn">${E(b.bnote)}</span>` : ""}${bst}</summary>${bh}</details>`;
      }
      if (!h) h = `<p class="none">${all ? w("No devices.", "Sin equipos.") : w("Nothing to fix here: every device is online.", "Nada que arreglar aquí: todos los equipos están en línea.")}</p>`;
      if (bat.length) h = `<details class="batt" open><summary><span class="tag">BAT</span><b>${E(W.t)}</b><span class="id">${E(W.note)}</span><span class="c bad">${bat.length}</span></summary><ul class="rows">${bat.map(battRow).join("")}</ul></details>` + h;
      const e = p.ecy || {};
      body += `<details class="ecy" open><summary><span class="tag">ECY</span><b>${E(p.name || tr("Eclypse not known"))}</b>${e.id ? `<span class="id">${E((e.model || "nECY") + " (" + e.id + ")")}</span>` : ""}${cnt(p.items)}</summary>${p.note ? `<p class="small">${E(p.note)}</p>` : ""}${h}</details>`;
    }
    const legend = ["on", ...(all ? ["todo"] : []), "off", "sticker", "print", "check"].map(k => `<li>${pill(STATUS[k], k, SUB[k])} ${E(tr(KIND[k].t))}</li>`).join("") + (anyBatt ? `<li>${pill(W.t, "batt")} ${E(W.note)}</li>` : "");
    const css = `
*{box-sizing:border-box}body{margin:0;font:15px/1.4 "Segoe UI",system-ui,-apple-system,Arial,sans-serif;color:#18212b;background:#eef1f4}
header{background:#1C2752;color:#fff;padding:14px 18px}header .logo{float:right;max-height:46px;max-width:170px;margin:0 0 6px 12px;background:#fff;border-radius:4px;padding:3px}header h1{margin:0;font-size:21px}header p{margin:4px 0 0;opacity:.85;font-size:13px}
.bar{position:sticky;top:0;z-index:5;display:flex;flex-wrap:wrap;gap:8px;align-items:center;background:#fff;border-bottom:1px solid #d6dde5;padding:8px 18px}
.bar input[type=search]{flex:1 1 220px;min-width:0;font:inherit;padding:8px 10px;border:1px solid #b9c3cf;border-radius:8px}
.bar button,.bar label{font:inherit;font-size:14px;padding:7px 12px;border:1px solid #b9c3cf;border-radius:8px;background:#fff;cursor:pointer;white-space:nowrap}
.bar label{display:inline-flex;gap:6px;align-items:center}.bar .tl{font-size:13px;color:#5d6b7a;border:0;padding:0;cursor:default}
main{padding:12px 18px 40px;max-width:1500px;margin:0 auto}
table.sum{border-collapse:collapse;background:#fff;margin:4px 0 12px;font-size:14px}table.sum th,table.sum td{border:1px solid #d6dde5;padding:5px 12px;text-align:center}
table.sum th{background:#2D3A6B;color:#fff}table.sum td:first-child{text-align:left}td.ok{color:#1b5e20;font-weight:700}td.bad{color:#c62828;font-weight:700}td.warn{color:#8a4b00;font-weight:700}
details{margin:0}summary{list-style:none;cursor:pointer;display:flex;flex-wrap:wrap;gap:8px;align-items:center;padding:8px 10px;border-radius:8px}
summary::-webkit-details-marker{display:none}summary::before{content:"▸";width:12px;opacity:.7}details[open]>summary::before{content:"▾"}
.ecy{background:#fff;border:1px solid #d6dde5;border-radius:10px;margin:0 0 14px;padding:4px}.ecy>summary{background:#1C2752;color:#fff;font-size:17px}
.brg{margin:6px 4px 6px 10px}.brg>summary{background:#1F4E9E;color:#fff}.brg.down>summary{background:#c62828}.brg.nf>summary{background:#6b7390}
.port{margin:3px 4px 3px 22px}.port>summary{background:#DCE6F7;color:#16306B}.port.prob>summary{background:#fde3cf;color:#7a3300}.port.whole>summary{background:#FFD3A8;color:#8A3B00}
.tag{font:700 10px/1 Consolas,monospace;padding:3px 5px;border-radius:4px;background:rgba(255,255,255,.22)}.port .tag{background:#6b7390;color:#fff}
.id,.fd,.rm{font-size:13px;opacity:.9}.rm{font-weight:600}.warn{font-weight:700;font-size:13px}
.c{margin-left:auto;font-size:13px;font-weight:700;padding:2px 8px;border-radius:999px;background:rgba(255,255,255,.85);color:#1b5e20}.c.bad{color:#b23c00}.c.down{background:#fff;color:#c62828}
ul.rows{list-style:none;margin:2px 0 8px 34px;padding:0}
li.dv{display:grid;grid-template-columns:70px 140px minmax(170px,1.2fr) minmax(130px,1fr) minmax(120px,1fr) 90px minmax(140px,1.3fr);gap:8px;align-items:center;padding:5px 8px;border-bottom:1px solid #e6eaf0;background:#fff}
li.dv.t-on{background:#e3f2e8}li.dv.t-off{background:#fbe3e1}
li.nt{display:flex;gap:8px;align-items:center;padding:6px 8px;font-weight:600;border-bottom:1px solid #e6eaf0}li.nt.k-check{background:#f3eafa;color:#6a1b9a}li.nt.k-sticker{background:#fbe3e1;color:#b71c1c}
.pill{display:inline-block;font-size:11.5px;font-weight:700;padding:3px 8px;border-radius:999px;text-align:center;white-space:nowrap}.pill small{display:block;font-size:9.5px;font-weight:600;line-height:1.1}
.k-on .pill,.pill.k-on{background:#e3f2e8;color:#1b5e20}.pill.k-todo{background:#eef1f4;color:#5d6b7a}.pill.k-sticker,.pill.k-off,.pill.k-behind{background:#f6c4bf;color:#b71c1c}.pill.k-off,.pill.k-behind{border-radius:9px}
.pill.k-print{background:#fff2b3;color:#6d4c00}.pill.k-check{background:#eadcf5;color:#6a1b9a}${anyBatt ? `
.pill.k-batt{background:#ffebd6;color:#e65100}.batt{margin:6px 4px 6px 10px}.batt>summary{background:#E65100;color:#fff}li.nt.k-batt{background:#fff8f0;color:#18212b;font-weight:400}li.nt.k-batt .pn{margin-left:auto}` : ""}
.nm{font-family:Consolas,ui-monospace,monospace;font-size:13px}.lb{font-weight:700}.pn,.ty{color:#3c4566;font-size:13.5px}.no{font-size:13px;color:#8a3b00}
.tk{display:flex;gap:4px}.t{width:30px;height:30px;border:1.5px solid #b9c3cf;border-radius:6px;background:#fff;font-weight:700;cursor:pointer;color:#b9c3cf}
.t-on .t.on{background:#2e7d32;border-color:#2e7d32;color:#fff}.t-off .t.off{background:#c62828;border-color:#c62828;color:#fff}
.none{padding:8px 14px;color:#1b5e20;font-weight:600}.small{font-size:13px;color:#5d6b7a;margin:4px 14px}.hide{display:none!important}
.legend{columns:2;list-style:none;padding:0;font-size:13.5px}.legend li{margin:3px 0;break-inside:avoid}
.fx{grid-column:1/-1;display:flex;gap:8px;align-items:center;padding:2px 0 2px 78px}.fb{font:inherit;font-size:13px;font-weight:700;padding:6px 14px;border:1.5px solid #1565c0;border-radius:6px;background:#fff;color:#1565c0;cursor:pointer;white-space:nowrap}
.fn{flex:1 1 auto;min-width:0;font:inherit;font-size:13.5px;padding:6px 8px;border:1px solid #b9c3cf;border-radius:6px}li.dv.t-fix{box-shadow:inset 5px 0 #1565c0}li.dv.t-fix .fb{background:#1565c0;color:#fff}
.bar .fxs{background:#1565c0;border-color:#1565c0;color:#fff;font-weight:700}.bar .fxs:disabled{opacity:.45;cursor:default}
@media(max-width:800px){li.dv{grid-template-columns:70px 1fr;gap:3px 8px}li.dv .pill{justify-self:start}li.dv>span:empty{display:none}li.dv .nm,li.dv .lb,li.dv .pn,li.dv .ty,li.dv .no{grid-column:2}ul.rows{margin-left:6px}.port{margin-left:8px}.legend{columns:1}.fx{padding-left:0}}
@media print{.bar,.tk,.fb,.fn:placeholder-shown{display:none}.fn{border:0;padding:0;font-style:italic}body{background:#fff;font-size:12px}li.dv{grid-template-columns:120px minmax(150px,1.2fr) minmax(120px,1fr) minmax(110px,1fr) 80px minmax(130px,1.3fr)}details>summary::before{content:""}.ecy{break-before:page;border:0}.ecy:first-of-type{break-before:auto}summary,li{break-inside:avoid}}`;
    const js = `(function(){var KEY="tasky-punch:"+document.title,st={};try{st=JSON.parse(localStorage.getItem(KEY)||"{}")}catch(e){}
var rows=[].slice.call(document.querySelectorAll("li.dv"));function paint(li){var k=li.dataset.k,v=k in st?st[k]:li.dataset.init;li.classList.toggle("t-on",v==="on");li.classList.toggle("t-off",v==="off")}
function tally(){var on=0,off=0;rows.forEach(function(li){if(li.classList.contains("t-on"))on++;else if(li.classList.contains("t-off"))off++});document.getElementById("tl").textContent=${JSON.stringify(w("Ticked: ", "Marcados: "))}+on+${JSON.stringify(w(" online · ", " en línea · "))}+off+${JSON.stringify(w(" offline · ", " fuera de línea · "))}+rows.length+${JSON.stringify(w(" devices", " equipos"))}}
rows.forEach(function(li){paint(li);li.querySelector(".tk").addEventListener("click",function(e){var b=e.target.closest(".t");if(!b)return;var v=b.classList.contains("on")?"on":"off",k=li.dataset.k,cur=k in st?st[k]:li.dataset.init;st[k]=cur===v?"":v;try{localStorage.setItem(KEY,JSON.stringify(st))}catch(x){}paint(li);tally()})});tally();
var D=[].slice.call(document.querySelectorAll("details"));function setAll(o){D.forEach(function(d){d.open=o})}
document.getElementById("xa").onclick=function(){setAll(true)};document.getElementById("ca").onclick=function(){D.forEach(function(d){d.open=d.classList.contains("ecy")})};
var q=document.getElementById("q"),pr=document.getElementById("pr");
function filt(){var s=q.value.trim().toLowerCase(),po=pr&&pr.checked;document.querySelectorAll("li.dv,li.nt").forEach(function(li){var m=!s||li.dataset.f.indexOf(s)>=0;if(po&&li.matches(".dv.k-on,.dv.k-todo"))m=false;li.classList.toggle("hide",!m)});
document.querySelectorAll("details.port,details.brg,details.ecy").forEach(function(d){var any=d.querySelector("li:not(.hide)");var hit=s&&d.querySelector(":scope>summary").textContent.toLowerCase().indexOf(s)>=0;d.classList.toggle("hide",!any&&!hit&&!!(s||po));if((s||po)&&any)d.open=true})}
q.addEventListener("input",filt);if(pr)pr.addEventListener("change",filt);
var was=null;addEventListener("beforeprint",function(){was=D.map(function(d){return d.open});setAll(true)});addEventListener("afterprint",function(){if(was)D.forEach(function(d,i){d.open=was[i]})});
document.getElementById("pp").onclick=function(){print()};})();`;
    // the fix-back: Fixed + note per device, kept in this browser per list; "Send fixes" shares (or saves) the fixes file
    const meta = fb ? JSON.stringify({ job: String(fb.job), jobName: String(fb.jobName || opts.title || "Job"), made: String(fb.made || ""), to: String(fb.to || "") }).replace(/</g, "\\u003c") : "";
    const WJ = JSON.stringify(ES ? { sf: "Enviar arreglos", fx: "Arreglado", nm: "Su nombre (va con los arreglos):", fn: " - arreglos ", sv: "Se guardó ", sv2: " (en Descargas). Envíe ese archivo a ", who: "la persona que le envió esta lista" }
      : { sf: "Send fixes", fx: "Fixed", nm: "Your name (it goes with the fixes):", fn: " - fixes ", sv: "Saved ", sv2: " (in Downloads). Send that file to ", who: "the person who sent you this list" }).replace(/</g, "\\u003c");
    const fjs = !fb ? "" : `(function(){var W=${WJ},M=${meta},FK="tasky-fix:"+M.job+":"+M.made,fx={};try{fx=JSON.parse(localStorage.getItem(FK)||"{}")}catch(e){}
var L=[].slice.call(document.querySelectorAll("li.dv[data-fk]")),sb=document.getElementById("fxs");
function keep(){try{localStorage.setItem(FK,JSON.stringify(fx))}catch(e){}}
function cnt(){var n=0;for(var k in fx)if(fx[k]&&(fx[k].fixed||fx[k].note))n++;sb.textContent=n?W.sf+" ("+n+")":W.sf;sb.disabled=!n}
L.forEach(function(li){var k=li.dataset.fk,b=li.querySelector(".fb"),i=li.querySelector(".fn");
function paint(){var v=fx[k];li.classList.toggle("t-fix",!!(v&&v.fixed));b.textContent=v&&v.fixed?"\\u2713 "+W.fx:W.fx}
if(fx[k])i.value=fx[k].note||"";paint();
function set(f){var v=fx[k]||{fixed:false,note:""};f(v);v.at=new Date().toISOString();if(!v.fixed&&!v.note)delete fx[k];else fx[k]=v;keep();paint();cnt()}
b.addEventListener("click",function(){set(function(v){v.fixed=!v.fixed})});
i.addEventListener("input",function(){set(function(v){v.note=i.value.slice(0,200)})})});
cnt();
sb.addEventListener("click",function(){var nm="";try{nm=localStorage.getItem("tasky-fix-name")||""}catch(e){}
nm=prompt(W.nm,nm);if(nm==null)return;nm=nm.trim().slice(0,60);if(!nm)return;try{localStorage.setItem("tasky-fix-name",nm)}catch(e){}
var items=[];L.forEach(function(li){var v=fx[li.dataset.fk];if(v&&(v.fixed||v.note))items.push({k:li.dataset.fk,id:li.dataset.id||"",dev:li.dataset.w||"",fixed:!!v.fixed,note:v.note||"",at:v.at})});
var now=new Date(),out={format:"tasky-scan-fixes",v:1,job:M.job,jobName:M.jobName,punchAt:M.made,by:nm,at:now.toISOString(),items:items};
var p=function(n){return String(n).padStart(2,"0")},fn=String(M.jobName||"Job").replace(/[\\\\\\/:*?"<>|]+/g," ").trim()+W.fn+now.getFullYear()+"-"+p(now.getMonth()+1)+"-"+p(now.getDate())+" "+p(now.getHours())+"-"+p(now.getMinutes())+".json";
var blob=new Blob([JSON.stringify(out,null,1)],{type:"application/json"}),file=null;try{file=new File([blob],fn,{type:"application/json"})}catch(e){}
function dl(){var a=document.createElement("a");a.href=URL.createObjectURL(blob);a.download=fn;document.body.appendChild(a);a.click();setTimeout(function(){URL.revokeObjectURL(a.href);a.remove()},4000);
alert(W.sv+fn+W.sv2+(M.to||W.who)+".")}
if(file&&navigator.canShare&&navigator.canShare({files:[file]}))navigator.share({files:[file],title:fn}).catch(function(e){if(!e||e.name!=="AbortError")dl()});else dl()});})();`;
    const when = new Date().toLocaleString();
    // opts.where: the list came from somewhere else than SensorView (Tasky Scan: "the Eclypse"); opts.app: the app that made it
    const fix = s => opts.where ? s.replace(/\bSensorView\b/g, opts.where) : s;
    return fix(`<!doctype html><html lang="${ES ? "es" : "en"}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${E(kind + " · " + (opts.title || "Job"))}</title><style>${css}</style></head><body>
<header>${opts.logo && /^data:image\/(png|jpeg);/.test(opts.logo.url || "") ? `<img class="logo" src="${E(opts.logo.url)}" alt="">` : ""}<h1>${E(kind)} · ${E(opts.title || "Job")}</h1><p>${E(opts.sub || "")}${opts.sub ? " · " : ""}${w("made", "hecha el")} ${E(when)} ${w("with", "con")} ${E(opts.app || "Tasky lite")}. ${w("Works offline in any browser. Tap an Eclypse, bridge or port to fold it.", "Funciona sin internet en cualquier navegador. Toque un Eclypse, puente o puerto para plegarlo.")}</p></header>
<div class="bar"><input type="search" id="q" placeholder="${w("Find a device ID, label, room or model", "Buscar ID, etiqueta, cuarto o modelo")}"><button type="button" id="xa">${w("Unfold all", "Desplegar todo")}</button><button type="button" id="ca">${w("Fold to bridges", "Plegar a puentes")}</button>${all ? `<label><input type="checkbox" id="pr"> ${w("Only problems", "Solo problemas")}</label>` : ""}<button type="button" id="pp">${w("Print", "Imprimir")}</button>${fb ? `<button type="button" id="fxs" class="fxs" disabled>${w("Send fixes", "Enviar arreglos")}</button>` : ""}<span class="tl" id="tl"></span></div>
<main><table class="sum"><thead><tr><th>Eclypse</th><th>${w("Online", "En línea")}</th><th>${w("Offline", "Fuera de línea")}</th><th>Total</th>${anyBatt ? `<th>${E(W.t)}</th>` : ""}</tr></thead><tbody>${sumRows}${list.length > 1 ? `<tr><td><b>${w("All", "Todos")}</b></td><td class="ok">${T.on}</td><td class="${T.off ? "bad" : ""}">${T.off}</td><td>${T.devs}</td>${anyBatt ? `<td class="${T.bat ? "warn" : ""}">${T.bat}</td>` : ""}</tr>` : ""}</tbody></table>
<details><summary><b>${w("What the words mean", "Qué significan las palabras")}</b></summary><ul class="legend">${legend}</ul><p class="small">${all ? w("Every port is listed.", "Se listan todos los puertos.") : w("Only ports with a problem are listed, with every device on them.", "Solo se listan los puertos con un problema, con todos sus equipos.")} ${w("Tick ✓ (online) or ✗ (offline) as you go: the ticks stay in this browser on this device. A red bridge bar means the bridge itself is offline.", "Marque ✓ (en línea) o ✗ (fuera de línea) al avanzar: las marcas quedan en este navegador en este equipo. Una barra roja de puente quiere decir que el puente mismo está fuera de línea.")}</p></details>${fb ? `
<p class="small"><b>${w("Fixed something?", "¿Arregló algo?")}</b> ${w("Tap Fixed on that device and add a note if you like. Then tap Send fixes and send the file to", "Toque Arreglado en ese equipo y agregue una nota si quiere. Luego toque Enviar arreglos y envíe el archivo a")} ${E(fb.to || w("the person who sent you this list", "la persona que le envió esta lista"))}.</p>` : ""}
${body || `<p class="none">${w("Nothing to list.", "Nada que listar.")}</p>`}</main><script>${js}${fjs ? "\n" + fjs : ""}</script></body></html>`);
  }

  // A plain checklist tab in the same style (title banner, note, header, a Done box on every line).
  // o: { tab, title, note, head: [..], widths: [..], rows: [[..]], group?: column index to band by }
  function listSheet(name, o) {
    const head = ["Done"].concat(o.head), widths = [7].concat(o.widths), n = head.length;
    const ban = (v, st, h) => ({ h: h || 26, cells: [{ v, span: n, o: { b: 1, v: "center", ...st } }] });
    const rows = [ban(o.title || name, { sz: 16, c: "FFFFFF", bg: NAVY }, 32), ban(o.note || " ", { i: 1, b: 0, sz: 10, c: GRY, bg: "EEF1F8" }, 20),
      { h: 24, cells: head.map(v => ({ v, o: { b: 1, c: "FFFFFF", bg: "2D3A6B", bd: 1, h: "center", v: "center", w: 1 } })) }];
    let last = null;
    for (const r of o.rows) {
      if (o.group != null && r[o.group] !== last) { last = r[o.group]; rows.push(ban(String(last || "—"), { sz: 12, c: PORT_C, bg: PORT_BG }, 24)); }
      rows.push({ h: 20, cells: [{ v: "☐", o: { h: "center", bd: 1, sz: 13, v: "center" } }].concat(r.map(v => ({ v: v == null ? "" : v, o: { bd: 1, v: "center" } }))) });
    }
    const end = String.fromCharCode(64 + n), lastR = Math.max(rows.length, 4);
    return { name, tab: o.tab || ORG, widths, rows, freeze: 3, dv: `A4:A${lastR}`,
      cf: [`<conditionalFormatting sqref="A4:${end}${lastR}"><cfRule type="expression" dxfId="0" priority="{P}"><formula>$A4="☑"</formula></cfRule></conditionalFormatting>`] };
  }

  window.TaskyPunch = { sheets, blob, groups, html, listSheet, STATUS, SUB, statusOf, subOf, isProblem, devCount, sumTxt, offTxt, portNum, cmpEcy, cmpBridge, bridgeName, bridgeKeyOf, portOf, floorOf, TONE, KIND, kindOf, typeOf, split, printParts, roomParts, isEcyItem, typeRank, cmpDev };
})();
