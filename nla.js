/* nLight / SensorView diagnostic archive analyzer. analyze(files) where files = {normalizedPath: text} */
(function (root) {
  const HEX = /[0-9A-F]{8}/g;
  const pad = n => String(n).padStart(2, '0');
  const dayOf = ts => ts.slice(0, 10);
  const parseTs = ts => new Date(ts.replace(' ', 'T'));
  const hoursBetween = (a, b) => (b - a) / 36e5;
  const fmtDay = d => { const [y, m, dd] = d.split('-'); return `${+m}/${+dd}`; };
  const plural = (n, w, p) => `${n.toLocaleString()} ${n === 1 ? w : (p || w + 's')}`;

  /* ---------- topology ---------- */
  function parseTopology(text) {
    const nodes = {}; const stack = []; let gateway = null;
    for (const raw of (text || '').split(/\r?\n/)) {
      const line = raw.replace(/\s+$/, '');
      if (!line.trim() || /^Last update|^Report took/.test(line)) continue;
      const m = line.match(/^(\|(-*))?\s*(.*)$/);
      const depth = m[1] ? m[2].length : 0;
      const body = m[3];
      const pm = body.match(/^Port\s+(\d+)$/i);
      if (pm) { stack[depth] = { kind: 'port', port: +pm[1] }; stack.length = depth + 1; continue; }
      let rest = body, offline = false;
      if (/\s-\s*OFFLINE$/.test(rest)) { offline = true; rest = rest.replace(/\s-\s*OFFLINE$/, ''); }
      const parts = rest.split(' - ');
      if (!/^[0-9A-F]{8}$/i.test(parts[0])) continue;
      const id = parts[0].toUpperCase();
      const model = (parts[1] || '').trim().replace(/\s+-$/, ''); // an online device with no label reads "ID - model -"
      const label = parts.slice(2).join(' - ').trim();
      let parent = null, port = null;
      for (let d = depth - 1; d >= 0; d--) {
        const s = stack[d]; if (!s) continue;
        if (s.kind === 'port' && port === null) { port = s.port; continue; }
        if (s.kind === 'dev') { parent = s.node; break; }
      }
      const node = { id, model, label, offline, depth, parent: parent ? parent.id : null, port, children: {} };
      nodes[id] = node;
      if (parent) (parent.children[port ?? 0] ||= []).push(id);
      else if (!gateway) gateway = node;
      stack[depth] = { kind: 'dev', node }; stack.length = depth + 1;
    }
    return { nodes, gateway };
  }
  const isBridge = n => n && (/^nBRG/i.test(n.model) || Object.keys(n.children).length > 0);

  /* ---------- small file parsers ---------- */
  function parseHealth(t) {
    if (!t) return null;
    const g = re => (t.match(re) || [])[1];
    const threads = [...t.matchAll(/thread_status\[\s*\d+\s*-\s*(\S+)\s*\].*?status\s*=\s*(\w+),\s*alive\s*=\s*(\w+)/g)]
      .map(m => ({ name: m[1], status: m[2], alive: m[3] }));
    return { id: g(/Gateway nLight ID:\s*(\S+)/), version: g(/Gateway version:\s*(\S+)/),
      uptime: g(/up time:\s*([^,\n]*(?:,\s*\d+:\d+:\d+)?)/), mqtt: g(/MQTT client status:\s*(\w+)/), threads };
  }
  function uptimeHours(u) {
    if (!u) return null; const m = u.match(/(?:(\d+)\s*days?,\s*)?(\d+):(\d+):(\d+)/);
    return m ? (+(m[1] || 0)) * 24 + (+m[2]) + (+m[3]) / 60 : null;
  }
  function parseDiscovery(t) {
    const m = (t || '').match(/plateaued:(\w+)\s+totalCountExpected:(\d+)\s+totalCount:(\d+)\s+onlineCount:(\d+)/);
    return m ? { plateaued: m[1] === 'yes', expected: +m[2], total: +m[3], online: +m[4] } : null;
  }
  function parseProfileStatus(t) {
    if (!t) return [];
    return [...t.matchAll(/<Profile-Schedule>([\s\S]*?)<\/Profile-Schedule>/g)].map(b => {
      const x = b[1], g = re => ((x.match(re) || [])[1] || '').trim();
      return { name: g(/Profile Name="([^"]*)"/), state: g(/<State>([^<]*)/), next: g(/<NextStartTime>([^<]*)/), end: g(/<NextEndTime>([^<]*)/) };
    });
  }
  function parseProfiles(t) {
    if (!t) return [];
    return [...t.matchAll(/<Profile\b[^>]*Name="([^"]*)"[^>]*>([\s\S]*?)<\/Profile>/g)].map(m => ({
      name: m[1], astroStart: /StartTime[^>]*(Sunset|Sunrise)Offset/.test(m[2]), astroEnd: /EndTime[^>]*(Sunset|Sunrise)Offset/.test(m[2]),
      startKind: (m[2].match(/StartTime[^>]*(Sunset|Sunrise)Offset/) || [])[1], endKind: (m[2].match(/EndTime[^>]*(Sunset|Sunrise)Offset/) || [])[1] }));
  }
  function parseLocation(t) {
    const m = (t || '').match(/<Location\s+LatitudeNorth="([-\d.]+)"\s+LongitudeEast="([-\d.]+)"\s+TimeZone="([^"]+)"/);
    return m ? { lat: +m[1], lng: +m[2], tz: m[3] } : null;
  }

  /* ---------- sun position (SunCalc formulas) ---------- */
  function sunTimes(date, lat, lng) {
    const rad = Math.PI / 180, dayMs = 864e5, J1970 = 2440588, J2000 = 2451545, e = rad * 23.4397, J0 = 0.0009;
    const toDays = d => d.valueOf() / dayMs - 0.5 + J1970 - J2000;
    const fromJulian = j => new Date((j + 0.5 - J1970) * dayMs);
    const lw = rad * -lng, phi = rad * lat, d = toDays(date);
    const n = Math.round(d - J0 - lw / (2 * Math.PI));
    const approx = (ht) => J0 + (ht + lw) / (2 * Math.PI) + n;
    const ds = approx(0);
    const M = rad * (357.5291 + 0.98560028 * ds);
    const L = M + rad * (1.9148 * Math.sin(M) + 0.02 * Math.sin(2 * M) + 0.0003 * Math.sin(3 * M)) + rad * 102.9372 + Math.PI;
    const dec = Math.asin(Math.sin(e) * Math.sin(L));
    const transit = a => J2000 + a + 0.0053 * Math.sin(M) - 0.0069 * Math.sin(2 * L);
    const Jnoon = transit(ds);
    const w = Math.acos((Math.sin(-0.833 * rad) - Math.sin(phi) * Math.sin(dec)) / (Math.cos(phi) * Math.cos(dec)));
    const Jset = transit(approx(w));
    return { sunrise: fromJulian(Jnoon - (Jset - Jnoon)), sunset: fromJulian(Jset) };
  }
  function tzOffsetHours(tz, date) {
    try {
      const s = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'shortOffset' }).formatToParts(date)
        .find(p => p.type === 'timeZoneName').value; // GMT-7 / GMT+5:30
      const m = s.match(/GMT([+-]\d+)(?::(\d+))?/); return m ? +m[1] + (m[2] ? Math.sign(+m[1]) * m[2] / 60 : 0) : 0;
    } catch (e) { return null; }
  }
  function timeIn(tz, date) {
    try { return new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit' }).format(date); }
    catch (e) { return date.toISOString().slice(11, 16) + ' UTC'; }
  }
  const fmtOffset = h => `UTC${h >= 0 ? '+' : '−'}${Math.abs(h) % 1 ? Math.abs(h).toFixed(1) : Math.abs(h)}`;

  /* ---------- status log ---------- */
  function parseStatus(text) {
    const out = [];
    for (const line of (text || '').split(/\r?\n/)) {
      const f = line.split('\t'); const ts = (f[0] || '').trim();
      if (!/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(ts)) continue;
      out.push({ ts, level: (f[1] || '').trim(), src: (f[2] || '').trim(), desc: (f[3] || '').trim(), ext: (f[4] || '').trim() });
    }
    return out;
  }
  /* ---------- SensorView PC logs ---------- */
  function parsePcLogs(files) {
    const res = { days: 0, levels: {}, cats: {}, udpFail: 0, lostGateway: [], first: null, last: null };
    for (const [p, t] of Object.entries(files)) {
      if (!/^Logs\/\d{4}_\d\d_\d\d\.log$/i.test(p)) continue;
      res.days++;
      const re = /^(\d{1,2}\/\d{1,2}\/\d{4} \d{1,2}:\d\d:\d\d [AP]M);\t(\w+);\t\s*(.*)$/;
      const lines = t.split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        const m = lines[i].match(re); if (!m) continue;
        const msg = (lines[i + 1] || '');
        res.levels[m[2]] = (res.levels[m[2]] || 0) + 1;
        if (m[2] === 'Error') res.cats[m[3].trim()] = (res.cats[m[3].trim()] || 0) + 1;
        if (/UDP scan failed/.test(msg)) res.udpFail++;
        if (/disappeared from database/.test(msg)) res.lostGateway.push(m[1]);
        const day = p.match(/(\d{4})_(\d\d)_(\d\d)/).slice(1).join('-');
        if (!res.first || day < res.first) res.first = day; if (!res.last || day > res.last) res.last = day;
      }
    }
    return res;
  }

  /* ---------- names from sticker sheet data (.json) ---------- */
  let STICKERS = null;
  function setStickers(rows) {
    if (rows && !Array.isArray(rows)) rows = rows.rows || rows.devices || rows.stickers || null;
    rows = (rows || []).filter(r => r && typeof r === 'object' && /^(?:[0-9A-F]{8}|(?:nLA\s*:?\s*)?[0-9A-F]{4})$/i.test(String(r.id || '').trim())); // 4 = an nLight AIR sticker's nLA
    STICKERS = rows.length ? rows : null; return STICKERS ? STICKERS.length : 0;
  }
  // Gives bridges and Eclypses the names from the sticker sheets: exact when the bridge's own sticker is in the data, otherwise
  // by the devices on its ports (the sticker sheet lists which bridge each device hangs off).
  function nameFromStickers(topo) {
    const N = topo.nodes, info = { exact: 0, byDevices: 0, bridges: 0, ecy: 0, unnamed: [] };
    const by = new Map(); for (const r of STICKERS) by.set(String(r.id).trim().toUpperCase().replace(/^NLA\s*:?\s*/, ''), r);
    // nLight AIR devices: SensorView names them <nLA>_<group> (5831_589), and Tasky's AIR labels keep the nLA in front
    // (5831_593_OFC_OS); the sticker data has only the nLA
    const rowOf = n => by.get(n.id) || (n.model && !/^r[A-Z]/.test(n.model) ? null : (m => m ? by.get(m[1].toUpperCase()) : null)(/^\s*([0-9A-F]{4})_/i.exec(String(n.origLabel !== undefined ? n.origLabel : n.label || ''))));
    const clean = (nm, note) => {
      let w = String(note || '').trim(), low = w.toLowerCase(), n0 = String(nm).toLowerCase();
      if (low.startsWith(n0)) w = w.slice(n0.length).trim();
      else {
        w = w.replace(/^[A-Za-z]*\s*\d*\s*[-–:]\s*/, '').trim();
        // the name somewhere else in the note ("Level 2 B9", "HUB 2"): drop it, keep the location
        const t = String(nm).replace(/[^A-Za-z0-9]/g, '').replace(/([A-Za-z])(\d)/, '$1[\\s_-]*$2');
        if (t) w = w.replace(new RegExp('\\b' + t + '\\b', 'i'), ' ').replace(/\s{2,}/g, ' ').replace(/^[\s,;:–-]+|[\s,;:–-]+$/g, '');
      }
      const p = w.match(/^\(([^)]*)\)\s*(?:[-–]\s*.*)?$/); if (p) w = p[1].trim();
      w = w.replace(/^[-–:\s]+/, '').replace(/\s*[-–]\s*n?ECY$/i, '').trim();
      return w;
    };
    const apply = (n, nm, where) => {
      if (n.origLabel === undefined) n.origLabel = n.label;
      const orig = n.origLabel && n.origLabel.toLowerCase() !== nm.toLowerCase() && n.origLabel !== n.model ? n.origLabel : '';
      n.label = nm + (where ? ' · ' + where : '') + (orig ? ' (' + orig + ')' : ''); n.stickerName = nm;
    };
    // The installer's name for a network device: "bname", or (sticker data without it) the name in the note of an
    // "area":"Network Devices" row ("HUB1 - Level 1, ...", "Level 2 B9", "Gateway - Level 12"). Same rule as Database Labeler.
    const netName = r => {
      if (!r) return '';
      const t = String(r.bname || (/network/i.test(String(r.area || '')) ? r.note : '') || '').toUpperCase().replace(/[_-]/g, ' ');
      const m = /\b(HUB\s*\d*|B\s*\d+[A-Z]?)\b/.exec(t); if (m) return m[1].replace(/\s+/g, '');
      if (/NECY|GATEWAY|ECLYPSE/.test(t + ' ' + String(r.type || '').toUpperCase())) return 'GATEWAY';
      return r.bname ? String(r.bname).trim() : '';
    };
    // Display names follow the SensorView labeling: bridges by number (BRIDGE_2, BRIDGE_HUB), Eclypses by floor (FL1_ECLYPSE, the way the user labels them).
    // One hub per panel is BRIDGE_HUB whatever its sticker number (as NLMatch.bridgeLabel); a second hub on the same gateway gets _2.
    const usedHub = new Set();
    const bridgeDisp = nm => {
      const k = String(nm || '').toUpperCase().replace(/[^A-Z0-9]+/g, '');
      if (/^(?:NBRG8?|BRIDGE|BRG|BR|B)?HUB\d*$/.test(k)) { let s = 'BRIDGE_HUB', i = 2; while (usedHub.has(s)) s = 'BRIDGE_HUB_' + i++; usedHub.add(s); return s; }
      const m = k.match(/^(?:NBRG8?|BRIDGE|BRG|BR|B)(\d+[A-Z]?)$/); return m ? 'BRIDGE_' + m[1] : String(nm).trim();
    };
    const ecyDisp = (r, used) => {
      const t = [r.note, r.area, r.bname].join(' '), f = t.match(/(?:level|lvl|floor|fl)[\s_.-]*(P?\d+(?:\.5)?)/i);
      let base = f ? 'FL' + f[1].toUpperCase() + '_ECLYPSE' : 'ECLYPSE', nm = base, k = 2;
      while (used.has(nm)) nm = base + '_' + k++; used.add(nm); return nm;
    };
    const usedEcy = new Set();
    const kids = n => Object.values(n.children).flat();
    const votes = {};
    for (const n of Object.values(N)) {
      const r = rowOf(n);
      if (netName(r)) continue;
      if (r && r.bridge && n.parent && N[n.parent]) { const v = (votes[n.parent] ||= {}); const b = String(r.bridge).trim().toUpperCase(); v[b] = (v[b] || 0) + 1; }
    }
    for (const n of Object.values(N)) {
      const r = rowOf(n);
      const isB = /^nBRG/i.test(n.model) || kids(n).length > 0 || !n.parent;
      if (!isB) continue;
      if (n.parent) info.bridges++;
      const nn = netName(r);
      if (nn && !n.parent) { apply(n, ecyDisp(r, usedEcy), ''); info.ecy++; continue; }
      if (nn && nn !== 'GATEWAY') { apply(n, bridgeDisp(nn), clean(nn, r.note)); info.exact++; continue; }
      if (!n.parent) continue; // the Eclypse itself: only its own sticker names it
      const v = votes[n.id]; if (!v) { info.unnamed.push(n.id); continue; }
      const top = Object.entries(v).sort((a, b) => b[1] - a[1])[0];
      apply(n, bridgeDisp(top[0]), ''); info.byDevices++;
    }
    return info;
  }

  /* ---------- per-gateway analysis ---------- */
  function analyzeGateway(gid, F, archiveDate) {
    const topo = parseTopology(F['network_topology.txt']);
    const N = topo.nodes;
    const naming = STICKERS ? nameFromStickers(topo) : null;
    const short = id => { const n = N[id]; return n ? (n.label || n.model || id) : id; };
    // an unlabeled device is shown as "model ID", so two unlabeled bridges in one finding can be told apart
    const name = id => { const n = N[id]; return n ? (n.label || (n.model ? `${n.model} ${id}` : id)) : id; };
    const nameId = id => (N[id] && N[id].label) ? `${N[id].label} (${id})` : name(id);
    const ref = id => { const n = N[id]; return n ? `${n.label || '(no label)'} (${id}${n.model ? ', ' + n.model : ''})` : id; };
    const health = parseHealth(F['health_metrics.txt']);
    const disc = parseDiscovery(F['discovery_stats.txt']);
    const pstat = parseProfileStatus(F['profile_status.xml']);
    const profiles = parseProfiles(F['profiles.xml']);
    const loc = parseLocation(F['devices.xml']);
    // devices wired straight to an Eclypse port sit under a room line in network_topology.txt (no "Port n" line): take the port
    // from devices.xml (<Parent ID=".." Port="n"/>)
    { const re = /<(Device(?:-offline)?)\s[^>]*?\bID="([0-9A-Fa-f]{8})"([\s\S]*?)<\/\1>/g; let m;
      while ((m = re.exec(F['devices.xml'] || ''))) {
        const p = /<Parent\s+ID="([0-9A-Fa-f]{8})"\s+Port="(\d+)"/.exec(m[3]), n = N[m[2].toUpperCase()];
        if (p && n && n.port == null && n.parent === p[1].toUpperCase()) n.port = +p[2]; } }
    const ev = parseStatus(F['status.0.txt']).concat(parseStatus(F['status.txt'])).sort((a, b) => a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0);
    const gw = topo.gateway || { id: gid, model: '', label: '' };

    /* device counts (exclude gateway) */
    const devs = Object.values(N).filter(n => n !== topo.gateway);
    const offline = devs.filter(n => n.offline);
    const bridges = devs.filter(isBridge);
    const offBridges = bridges.filter(n => n.offline);
    const unnamed = devs.filter(n => !(n.origLabel !== undefined ? n.origLabel : n.label)).length;
    const questionLabels = devs.filter(n => /\?/.test(n.origLabel !== undefined ? n.origLabel : n.label)).length;

    /* offline groups by parent+port */
    const pathOf = id => { const parts = []; let n = N[id]; while (n && n.parent) { parts.unshift(`${name(n.parent)} › Port ${n.port}`); n = N[n.parent]; } return parts.join(' › '); };
    const gmap = new Map();
    for (const n of offline) {
      const key = `${n.parent}|${n.port}`;
      if (!gmap.has(key)) gmap.set(key, { parent: n.parent, port: n.port, parentLabel: short(n.parent), parentOffline: !!(N[n.parent] && N[n.parent].offline), path: pathOf(n.id), devices: [] });
      gmap.get(key).devices.push({ id: n.id, model: n.model, label: n.label, bridge: isBridge(n) });
    }
    const offlineGroups = [...gmap.values()];

    /* event categorisation */
    const days = [...new Set(ev.map(e => dayOf(e.ts)))].sort();
    const series = { flow: {}, timeout: {}, del: {}, reject: {}, redisc: {} };
    const inc = (o, k, n = 1) => (o[k] = (o[k] || 0) + n);
    const flowBy = {}, flowFirst = {}, flowLast = {}, flowDay = {}, timeoutDest = {}, redisc = {}, churn = {}, addDel = {}, rejects = [], restarts = [], profFail = {}, profAct = [], topEv = {};
    for (const e of ev) {
      const d = dayOf(e.ts); let m;
      const norm = `${e.level}|${e.desc.replace(HEX, '#')}`; topEv[norm] = (topEv[norm] || 0) + 1;
      if ((m = e.desc.match(/bridge ([0-9A-F]{8}) port (\d+) .*flow control not ready/i))) {
        const k = `${m[1]}|${m[2]}`; inc(flowBy, k); flowFirst[k] ||= e.ts; flowLast[k] = e.ts; inc(flowDay[k] ||= {}, d); inc(series.flow, d);
      } else if ((m = e.desc.match(/^Timeout: Port (\d+), Source: ([0-9A-F]{8}), Dest ([0-9A-F]{8})/i))) {
        inc(timeoutDest, m[3]); inc(series.timeout, d);
      } else if ((m = e.desc.match(/Add device:([0-9A-F]{8}) on port:(\d+) of parent:([0-9A-F]{8}) rejected/i))) {
        rejects.push({ ts: e.ts, id: m[1], port: +m[2], parent: m[3], self: m[1] === m[3], ext: e.ext }); inc(series.reject, d);
      } else if ((m = e.desc.match(/Re-discovering bridge ([0-9A-F]{8})/i))) {
        inc(redisc, m[1]); inc(series.redisc, d);
      } else if ((m = e.desc.match(/^Delete (?:device|bridge) ([0-9A-F]{8}) from port (\d+) of parent ([0-9A-F]{8})/i))) {
        inc(churn, `${m[3]}|${m[2]}`); inc(series.del, d);
      } else if ((m = e.desc.match(/Bridge ([0-9A-F]{8}) Port (\d+) reports too many device adds\/deletes/i))) {
        const k = `${m[1]}|${m[2]}`; const a = addDel[k] ||= { n: 0, first: e.ts, last: e.ts }; a.n++; a.last = e.ts;
      } else if ((m = e.desc.match(/^Add (?:device|bridge) ([0-9A-F]{8}) on port (\d+) of parent ([0-9A-F]{8})/i))) {
        inc(churn, `${m[3]}|${m[2]}`);
      } else if (/Successfully opened nLight port 1\b/i.test(e.desc)) {
        restarts.push(e.ts);
      } else if ((m = e.desc.match(/Profile (start|end) command failed for device:\s*([0-9A-F]{8})/i))) {
        inc(profFail, m[2]);
      } else if (e.src === 'profile' && /->/.test(e.ext)) {
        profAct.push({ ts: e.ts, name: e.desc, change: e.ext });
      }
    }
    const opened = new Set(ev.filter(e => /Successfully opened nLight port (\d+)/i.test(e.desc)).map(e => +e.desc.match(/port (\d+)/i)[1]));
    const logStart = ev.length ? ev[0].ts : null, logEnd = ev.length ? ev[ev.length - 1].ts : null;
    const endDate = logEnd ? parseTs(logEnd) : archiveDate;

    const findings = [];
    const add = f => findings.push(f);

    /* 1. offline devices */
    if (devs.length) {
      const frac = offline.length / devs.length;
      if (offline.length) {
        const onlineBridgesWithOffline = bridges.filter(b => !b.offline && Object.values(b.children).flat().some(c => N[c] && N[c].offline));
        const big = offlineGroups.slice().sort((a, b) => b.devices.length - a.devices.length).slice(0, 4);
        add({ sev: frac >= 0.25 ? 'critical' : frac >= 0.05 ? 'warning' : 'info', key: 'offline',
          title: frac >= 0.25 ? `Most of the network is offline: ${offline.length} of ${devs.length} devices` : `${plural(offline.length, 'device')} offline (of ${devs.length})`,
          summary: offBridges.length ? `${plural(offBridges.length, 'bridge')} offline, taking everything downstream with them.` : `All bridges respond, but devices behind them don't.`,
          evidence: [
            `${devs.length - offline.length} online, ${offline.length} offline (${Math.round(frac * 100)}%).`,
            ...(onlineBridgesWithOffline.length ? [`Bridges that are online but have offline devices: ${onlineBridgesWithOffline.slice(0, 6).map(b => b.label || b.id).join(', ')}${onlineBridgesWithOffline.length > 6 ? '…' : ''}.`] : []),
            ...big.map(g => `${name(g.parent)} port ${g.port}: ${g.devices.length} offline${g.parentOffline ? ' (bridge itself offline)' : ''}.`)],
          cause: frac >= 0.25 ? 'A network-wide outage like this usually comes from one fault that floods or breaks the bus (a wiring loop, a shorted cable or a failing device), not from many separate failures. Check the communication findings below.' : 'Offline devices clustered on one bridge port usually point to a cable, connector or power problem on that run.',
          steps: frac >= 0.25 ? ['Work through the communication findings below first; fixing the root cause usually brings devices back on their own.', 'After a fix, run a rediscovery from SensorView and export a new archive to confirm.'] : ['Check the cable and connectors on the listed bridge ports.', 'Confirm the devices have power.', 'Rediscover from SensorView.'] });
      } else add({ sev: 'ok', key: 'offline', title: `All ${devs.length} devices are online`, summary: '', evidence: [], cause: '', steps: [] });
    }
    if (disc && !disc.plateaued) add({ sev: 'info', key: 'disc', title: 'Discovery was still running when the archive was made',
      summary: `The gateway expected ${disc.expected} devices and had brought ${disc.online} back online so far.`, evidence: [`discovery_stats: plateaued:no, expected ${disc.expected}, found ${disc.total}, online ${disc.online}.`],
      cause: 'Online counts in this archive may be lower than the real steady state.', steps: ['Wait a few minutes after a restart or rediscovery before exporting the archive.'] });

    /* 2. wiring loop */
    const selfRej = rejects.filter(r => r.self);
    if (selfRej.length) {
      const sp = {}; selfRej.forEach(r => inc(sp, `${r.id}|${r.port}`));
      const inSet = new Set(Object.keys(sp).map(k => k.split('|')[0]));
      const chain = Object.keys(sp).map(k => { const [b, p] = k.split('|'); return { b, p: +p, n: sp[k] }; });
      // deepest: a self-rejecting bridge whose port leads to no other self-rejecting bridge
      const deepest = chain.filter(c => !(N[c.b] && (N[c.b].children[c.p] || []).some(ch => inSet.has(ch))));
      const tip = deepest.sort((a, b) => (N[b.b]?.depth || 0) - (N[a.b]?.depth || 0))[0] || chain[0];
      const onTip = (N[tip.b] && N[tip.b].children[tip.p] || []).map(ref);
      const loopQuiet = endDate ? hoursBetween(parseTs(selfRej[selfRej.length - 1].ts), endDate) : 0;
      const loopDone = loopQuiet >= 24;
      add({ sev: loopDone ? 'resolved' : 'critical', key: 'loop', title: loopDone ? 'Wiring-loop warnings have stopped' : 'Likely wiring loop',
        summary: `Bridges reported seeing their own ID on their own ports ${plural(selfRej.length, 'time')} ("possible wiring issue"). That only happens when a cable loops back into the network.`,
        evidence: [...chain.sort((a, b) => (N[a.b]?.depth || 0) - (N[b.b]?.depth || 0)).map(c => `${nameId(c.b)} saw itself on port ${c.p}: ${plural(c.n, 'time')}.`),
          `First: ${selfRej[0].ts}. Last: ${selfRej[selfRej.length - 1].ts}.`],
        cause: `The chain points to ${name(tip.b)} port ${tip.p}${onTip.length ? `, where ${onTip.join(', ')} ${onTip.length === 1 ? 'is' : 'are'} connected` : ''}. A cable from there is probably plugged back into another bridge port.`,
        steps: loopDone ? [`The last one was ${Math.round(loopQuiet / 24 * 10) / 10} days before the end of the log. If ${name(tip.b)} is still disconnected, reconnect it carefully and watch for the warning to return.`] : [`Unplug the cable from ${name(tip.b)} port ${tip.p}, rediscover, and see if the warnings stop.`, `If not, unplug the branch one level up and repeat until the warnings stop.`, 'Ask whether anyone recently worked on that branch’s wiring or added equipment there.'] });
    }
    const otherRej = rejects.filter(r => !r.self);
    if (otherRej.length) add({ sev: 'warning', key: 'rej', title: `${plural(otherRej.length, 'device add')} rejected`, summary: 'The gateway refused to add devices because of a possible wiring issue.',
      evidence: otherRej.slice(0, 5).map(r => `${r.ts}: ${ref(r.id)} on port ${r.port} of ${name(r.parent)}.`), cause: 'Usually a wiring fault or a device seen in two places.', steps: ['Check the wiring on the listed ports.'] });

    /* 3. flow control */
    for (const [k, n] of Object.entries(flowBy).sort((a, b) => b[1] - a[1])) {
      if (n < 20) continue;
      const [b, p] = k.split('|');
      const quietH = endDate && hoursBetween(parseTs(flowLast[k]), endDate);
      const perDay = days.map(d => flowDay[k][d] || 0); /* this bridge port only (series.flow is every bridge together) */ const peak = Math.max(...perDay); const peakDay = days[perDay.indexOf(peak)];
      const resolved = quietH !== null && quietH >= 24;
      add({ sev: resolved ? 'resolved' : 'critical', key: 'flow',
        title: resolved ? `Bridge flooding stopped: ${name(b)}` : `Bridge is jammed: ${nameId(b)}`,
        summary: resolved ? `"Flow control not ready" warnings on port ${p} stopped ${Math.round(quietH / 24 * 10) / 10} days before the end of the log.` : `The gateway logged "out-bound flow control not ready" ${plural(n, 'time')} on port ${p}. The bridge is too busy to accept data, so commands and status stop getting through.`,
        evidence: [`First: ${flowFirst[k]}. Last: ${flowLast[k]}.`, `Peak: ${peak.toLocaleString()} on ${peakDay}.`],
        cause: resolved ? 'Whatever was flooding the bus was fixed or removed.' : 'Something downstream is flooding the bus: most often a wiring loop, a shorted or miswired cable, or a device stuck transmitting.',
        steps: resolved ? [] : ['If a wiring-loop finding is listed, fix that first.', `Otherwise unplug the ports of ${name(b)} one at a time until the warnings stop, then inspect that branch.`] });
    }

    /* 4. flapping ports / rediscovery */
    const churnTop = Object.entries(churn).sort((a, b) => b[1] - a[1]).filter(([, n]) => n >= 100).slice(0, 3);
    for (const [k, n] of churnTop) {
      const [b, p] = k.split('|'); const onPort = (N[b] && N[b].children[p] || []).length;
      add({ sev: 'warning', key: 'churn', port: k, title: `Unstable segment: ${name(b)} port ${p}`,
        summary: `Devices on this port dropped off and were re-added ${plural(n, 'time')}${redisc[b] ? `, and the gateway rediscovered the bridge ${plural(redisc[b], 'time')}` : ''}.`,
        evidence: [`${plural(onPort, 'device')} on that port.`, ...(timeoutDest[b] ? [`${plural(timeoutDest[b], 'timeout')} talking to the bridge.`] : [])],
        cause: 'A run that keeps disappearing usually has an intermittent cable or connector, or one failing device dragging the segment down.',
        steps: [`Check the cable on ${name(b)} port ${p} and the feed into ${name(b)}.`, 'Disconnect devices on that run one at a time to find a bad one.'] });
    }
    // `Bridge … Port n reports too many device adds/deletes`: devices on that run keep dropping off and rejoining. SensorView's manual
    // lists it as a port error that needs a bridge reset. Added to the unstable-segment finding for that port, or a finding of its own.
    for (const [k, a] of Object.entries(addDel)) {
      const [b, p] = k.split('|'), onPort = (N[b] && N[b].children[p] || []), offNow = onPort.filter(id => N[id] && N[id].offline).length;
      const ev0 = `The bridge reported \u201Ctoo many device adds/deletes\u201D on port ${p} ${plural(a.n, 'time')} (first ${a.first}, last ${a.last}).`;
      const f = findings.find(x => x.key === 'churn' && x.port === k);
      if (f) { f.evidence.unshift(ev0); continue; }
      const quietH = endDate ? hoursBetween(parseTs(a.last), endDate) : 0, past = quietH >= 24 && !offNow; // an old alarm, and everything on the port is online now
      add({ sev: past ? 'resolved' : 'warning', key: 'adddel', port: k, title: past ? `Devices dropped off and rejoined earlier: ${name(b)} port ${p}` : `Devices keep dropping off and rejoining: ${name(b)} port ${p}`, summary: ev0 + (past ? ` Everything on the port is online now; keep an eye on it.` : ''),
        evidence: [`Bridge: ${ref(b)}.`, `There ${onPort.length === 1 ? 'is' : 'are'} ${plural(onPort.length, 'device')} on that port${offNow ? `, ${offNow} offline now` : ''}.`],
        cause: 'Devices on this run keep dropping off the network and coming back. That is usually a loose or damaged cable or connector, a device losing power, or one failing device on the run. SensorView\u2019s manual lists this as a port error that needs a bridge reset.',
        steps: [`Check the cable, connectors and power on ${name(b)} port ${p}.`, 'Disconnect devices on that run one at a time to find a bad one.', `When it is fixed, power-cycle ${name(b)} and rediscover in SensorView.`] });
    }
    const rTop = Object.entries(redisc).filter(([b]) => !churnTop.some(([k]) => k.startsWith(b))).sort((a, b) => b[1] - a[1]).filter(([, n]) => n >= 20).slice(0, 2);
    for (const [b, n] of rTop) add({ sev: 'warning', key: 'redisc', title: `Repeated rediscovery: ${name(b)}`, summary: `The gateway rediscovered this bridge ${plural(n, 'time')} after device-count mismatches.`, evidence: [ref(b)], cause: 'Devices behind it keep appearing and disappearing.', steps: ['Check that bridge’s ports for loose or damaged cables.'] });

    /* 5. timeouts */
    const tTotal = Object.values(timeoutDest).reduce((a, b) => a + b, 0);
    if (tTotal >= 200) {
      const top = Object.entries(timeoutDest).sort((a, b) => b[1] - a[1]).slice(0, 5);
      add({ sev: 'info', key: 'timeouts', title: `${plural(tTotal, 'communication timeout')}`, summary: 'Devices that most often failed to answer:', evidence: top.map(([id, n]) => `${ref(id)}: ${n.toLocaleString()}`), cause: 'Timeouts follow from the problems above; a device that leads this list on its own may have a local fault.', steps: [] });
    }

    /* 6. restarts */
    if (restarts.length >= 3) add({ sev: 'warning', key: 'restarts', title: `Gateway restarted ${restarts.length} times`, summary: `Restarts logged between ${restarts[0].slice(0, 10)} and ${restarts[restarts.length - 1].slice(0, 10)}.`, evidence: restarts.slice(-6).map(t => `Started ${t}`), cause: 'Repeated restarts are usually manual power cycles while troubleshooting, or a power problem. They don’t fix bus-level faults.', steps: ['If nobody restarted it on purpose, check the gateway’s power supply.'] });

    /* 7. threads */
    if (health) {
      const bad = health.threads.filter(t => t.status !== 'OK' && !/wifi/i.test(t.name)).filter(t => { const m = t.name.match(/Port(\d)/); return !m || opened.has(+m[1]) || !opened.size; });
      if (bad.length) add({ sev: 'warning', key: 'threads', title: `${plural(bad.length, 'gateway service')} not running`, summary: bad.map(t => t.name).join(', '), evidence: bad.map(t => `${t.name}: ${t.status}, alive=${t.alive}`), cause: 'A stalled gateway service.', steps: ['Restart the gateway. If it comes back, contact Acuity support with this archive.'] });
      if (health.mqtt && health.mqtt !== 'connected') add({ sev: 'warning', key: 'mqtt', title: 'Gateway is not connected to its MQTT broker', summary: `MQTT status: ${health.mqtt}.`, evidence: [], cause: 'SensorView may not get live status.', steps: ['Check the network between the gateway and SensorView.'] });
    }

    /* 8. schedules / location */
    let schedule = null;
    if (loc) {
      const ref0 = pstat[0] && pstat[0].next ? new Date(pstat[0].next.replace(/^\w+\s+/, '')) : (endDate || new Date());
      const refDate = isNaN(ref0) ? (endDate || new Date()) : ref0;
      const tzOff = tzOffsetHours(loc.tz, refDate);
      const lonOff = Math.round(loc.lng / 15);
      const st = sunTimes(refDate, loc.lat, loc.lng);
      schedule = { loc, tzOff, lonOff, sunset: timeIn(loc.tz, st.sunset), sunrise: timeIn(loc.tz, st.sunrise), profiles: pstat, defs: profiles, history: profAct.slice(-6) };
      if (tzOff !== null && Math.abs(tzOff - lonOff) >= 2 && profiles.some(p => p.astroStart || p.astroEnd)) {
        add({ sev: 'warning', key: 'tz', title: 'Astronomic schedules run at the wrong time',
          summary: `The gateway’s coordinates (${loc.lat}, ${loc.lng}) are in roughly ${fmtOffset(lonOff)}, but its time zone is ${loc.tz} (${fmtOffset(tzOff)}). Sunset and sunrise events fire about ${Math.abs(tzOff - lonOff)} hours ${tzOff < lonOff ? 'early' : 'late'}.`,
          evidence: [`Sunset at those coordinates shows up as ${schedule.sunset} on the gateway’s clock; sunrise as ${schedule.sunrise}.`,
            ...pstat.filter(p => p.next).map(p => `${p.name}: next on ${p.next}, next off ${p.end}.`),
            ...profAct.slice(-2).map(a => `${a.ts}: ${a.name} ${a.change}.`)],
          cause: 'Either the latitude/longitude or the time zone is wrong for the site.',
          steps: ['If the building is in the time zone shown, correct the latitude/longitude in SensorView.', 'If the coordinates are right, change the gateway’s time zone to match them.'] });
      }
    }
    const pf = Object.entries(profFail);
    if (pf.length) add({ sev: 'warning', key: 'proffail', title: `Schedule commands failed for ${plural(pf.length, 'device')}`, summary: 'The gateway could not deliver scheduled on/off commands.', evidence: pf.slice(0, 6).map(([id, n]) => `${ref(id)}: ${plural(n, 'failure')}${N[id] && N[id].offline ? ' (offline)' : ''}.`), cause: 'The target devices were offline when the schedule ran.', steps: ['Fix the offline devices; the schedule will work again once they respond.'] });

    /* 9. housekeeping */
    if (unnamed || questionLabels) add({ sev: 'info', key: 'labels', title: 'Device labels need cleanup', summary: `${plural(unnamed, 'device')} without a label${questionLabels ? `, ${plural(questionLabels, 'label')} with a "?"` : ''}.`, evidence: [], cause: 'Unlabeled devices make troubleshooting slower.', steps: ['Name devices in SensorView after the system is stable.'] });

    const order = { critical: 0, warning: 1, resolved: 2, info: 3, ok: 4 };
    findings.sort((a, b) => order[a.sev] - order[b.sev]);

    const topEvents = Object.entries(topEv).sort((a, b) => b[1] - a[1]).slice(0, 12).map(([k, n]) => { const [level, text] = k.split('|'); return { level, text, n }; });
    return { id: gw.id || gid, model: gw.model, name: gw.label, health, discovery: disc, total: devs.length, online: devs.length - offline.length, offline: offline.length,
      bridges: bridges.length, offBridges: offBridges.length, offlineGroups, nodes: devs.map(n => ({ id: n.id, label: n.label || '', model: n.model || '', offline: !!n.offline, where: pathOf(n.id) })), days, series, logStart, logEnd, restarts: restarts.length, findings, topEvents, schedule, events: ev.length, naming };
  }

  function analyze(files, archiveName) {
    const gws = {};
    for (const [p, t] of Object.entries(files)) {
      const m = p.match(/^Gateways\/([^/]+)\/([^/]+)$/i); if (!m) continue;
      (gws[m[1]] ||= {})[m[2]] = t;
    }
    const desc = files['Description.txt'] || '';
    const genM = desc.match(/Generated Diagnostic Archive at ([^\n]*?) local time/);
    const sv = ((files['Active.txt'] || '').match(/v[\d.]+[-\w]*/) || [])[0] || null;
    const archiveDate = genM ? new Date(genM[1]) : null;
    const gateways = Object.entries(gws).map(([id, F]) => analyzeGateway(id, F, archiveDate && !isNaN(archiveDate) ? archiveDate : null));
    const pc = parsePcLogs(files);
    if (pc.lostGateway.length && gateways[0]) {
      const fl = gateways[0].findings, at = fl.findIndex(f => f.sev === 'ok'); // keep the sort order: notes before "all online"
      fl.splice(at < 0 ? fl.length : at, 0, { sev: 'info', key: 'pc', title: `SensorView lost contact with the gateway ${plural(pc.lostGateway.length, 'time')}`, summary: `Logged by the SensorView PC between ${pc.first} and ${pc.last}.`, evidence: pc.lostGateway.slice(-4).map(t => `Gateway disappeared at ${t}.`), cause: 'Often a side effect of gateway restarts; otherwise a network problem between the PC and the gateway.', steps: ['If it happens without restarts, check the network cable and switch between the PC and the gateway.'] });
    }
    return { archiveName, generated: genM ? genM[1] : null, sensorView: sv, gateways, pc, userDescription: (desc.split(/\r?\n/).slice(2).join(' ').trim()) || null };
  }
  root.NLA = { analyze, parseTopology, sunTimes, setStickers };
})(typeof window !== 'undefined' ? window : globalThis);
