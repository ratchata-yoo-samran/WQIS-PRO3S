/* global React */

// ── Reports Screen ────────────────────────────────────────────────────
const ReportsScreen = ({ projects, inspections, lang }) => {
  const t = k => (typeof window !== 'undefined' && window.t) ? window.t(k) : k;
  const insp = inspections || [];
  const proj = projects   || [];

  // ── Real data calculations ──────────────────────────────────────────
  const now           = new Date();
  const yyyyMM        = `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}`;
  const weekAgo       = new Date(now); weekAgo.setDate(weekAgo.getDate() - 7);
  const monthAgo      = new Date(now); monthAgo.setDate(monthAgo.getDate() - 30);

  const thisMonthInsp = insp.filter(i => (i.date || '').startsWith(yyyyMM));
  const autoGenInsp   = insp.filter(i => i.aiResult && i.aiResult !== 'pending');
  const pendingInsp   = insp.filter(i => !isJudged(i));
  const passRate      = inspStats(insp).rate.toFixed(1);

  // ── Build "Recent Reports" from real inspection dates (last 30 days) ──
  const recentInsp = insp.filter(i => i.date && new Date(i.date) >= monthAgo);
  const byDate = {};
  recentInsp.forEach(i => {
    if (!byDate[i.date]) byDate[i.date] = [];
    byDate[i.date].push(i);
  });
  const recentReports = Object.entries(byDate)
    .sort(([a],[b]) => b.localeCompare(a))
    .slice(0, 10)
    .map(([date, items]) => {
      const pRate    = inspStats(items).rate.toFixed(1);
      const projIds  = [...new Set(items.map(i => i.projectId).filter(Boolean))];
      const projCode = projIds.length === 1 ? projIds[0] : projIds.length > 1 ? 'Multiple' : '—';
      const allDone  = items.every(isJudged);
      return {
        id:          `DR-${date.replace(/-/g,'')}`,
        kind:        'Daily QA/QC',
        proj:        projCode,
        inspCount:   items.length,
        passRateVal: parseFloat(pRate),
        signed:      allDone ? 'AI Engine' : 'รอตรวจสอบ',
        date,
        status:      allDone ? 'signed' : 'open',
        items,
      };
    });

  // ── Export helpers ──────────────────────────────────────────────────
  const downloadCSV = (rows, filename) => {
    if (!userCan('export')) { denyToast(); return; }
    const csv = rows.map(r => r.map(c => `"${String(c ?? '').replace(/"/g,'""')}"`).join(',')).join('\n');
    const blob = new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8;' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
    a.download = filename; a.click(); URL.revokeObjectURL(a.href);
    window.showToast && window.showToast('Export CSV สำเร็จ ✓', 'success');
  };

  const exportAllCSV = () => {
    const header = ['#','Weld ID','Project','Weld Type','Welder','AI Result','QC Result','Date','Remarks'];
    const rows   = insp.map((i, idx) => [
      idx+1, i.weldId||'', i.projectId||'', i.weldType||'', i.welder||'',
      i.aiResult||'pending', i.result||'pending', i.date||'', i.comment||''
    ]);
    downloadCSV([header, ...rows], `WQIS-All-Inspections-${yyyyMM}.csv`);
  };

  const exportMonthCSV = () => {
    const header = ['#','Weld ID','Project','Weld Type','Welder','AI Result','QC Result','Date','Remarks'];
    const rows   = thisMonthInsp.map((i, idx) => [
      idx+1, i.weldId||'', i.projectId||'', i.weldType||'', i.welder||'',
      i.aiResult||'pending', i.result||'pending', i.date||'', i.comment||''
    ]);
    downloadCSV([header, ...rows], `WQIS-Monthly-${yyyyMM}.csv`);
  };

  const exportWelderCSV = () => {
    const welderMap = {};
    insp.forEach(i => {
      const w = i.welder || 'Unknown';
      if (!welderMap[w]) welderMap[w] = { total:0, pass:0, fail:0 };
      welderMap[w].total++;
      if (i.result === 'pass') welderMap[w].pass++;
      if (i.result === 'fail') welderMap[w].fail++;
    });
    const header = ['Welder','Total','Pass','Fail','Pass Rate %'];
    const rows   = Object.entries(welderMap).map(([w, s]) => [
      w, s.total, s.pass, s.fail,
      s.pass+s.fail ? (s.pass/(s.pass+s.fail)*100).toFixed(1) : '0.0'
    ]);
    downloadCSV([header, ...rows], `WQIS-Welder-Performance-${yyyyMM}.csv`);
  };

  const exportDefectCSV = () => {
    const defects = insp.filter(i => i.result === 'fail');
    const header  = ['#','Weld ID','Project','Welder','Date','Defect / Remarks'];
    const rows    = defects.map((i, idx) => [
      idx+1, i.weldId||'', i.projectId||'', i.welder||'', i.date||'', i.comment||'Fail'
    ]);
    downloadCSV([header, ...rows], `WQIS-Defect-Analytics-${yyyyMM}.csv`);
  };

  const exportDailyCSV = (report) => {
    const header = ['#','Weld ID','Project','Weld Type','Welder','AI Result','QC Result','Remarks'];
    const rows   = report.items.map((i, idx) => [
      idx+1, i.weldId||'', i.projectId||'', i.weldType||'', i.welder||'',
      i.aiResult||'pending', i.result||'pending', i.comment||''
    ]);
    downloadCSV([header, ...rows], `WQIS-Daily-${report.date}.csv`);
  };

  const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
  const printReport = (title, bodyHtml) => {
    if (!userCan('export')) { denyToast(); return; }
    const w = window.open('', '_blank');
    w.document.write(`<!DOCTYPE html><html><head>
      <meta charset="utf-8"/>
      <title>${title}</title>
      <style>
        body{font-family:sans-serif;padding:32px;color:#111;font-size:13px}
        h1{font-size:20px;margin-bottom:4px}
        .sub{color:#666;margin-bottom:24px;font-size:12px}
        table{width:100%;border-collapse:collapse;margin-top:16px}
        th{background:#1B3A6B;color:#fff;padding:8px 10px;text-align:left;font-size:12px}
        td{padding:7px 10px;border-bottom:1px solid #e5e5e5;font-size:12px}
        tr:nth-child(even) td{background:#f8f9fa}
        .pass{color:#22863a;font-weight:700} .fail{color:#cb2431;font-weight:700}
        .footer{margin-top:32px;font-size:11px;color:#999;text-align:center}
      </style>
    </head><body>
      <h1>${title}</h1>
      <div class="sub">PRO3S WQIS · Generated: ${new Date().toLocaleString('th-TH')}</div>
      ${bodyHtml}
      <div class="footer">PRO3S WQIS v1.0.0 · © 2026 PRO3S Co., Ltd.</div>
    </body></html>`);
    w.document.close();
    setTimeout(() => w.print(), 400);
  };

  const printAll = () => {
    const rows = insp.map((i, idx) => `
      <tr>
        <td>${idx+1}</td>
        <td><b>${esc(i.weldId||'—')}</b></td>
        <td>${esc(i.projectId||'—')}</td>
        <td>${esc(i.weldType||'—')}</td>
        <td>${esc(i.welder||'—')}</td>
        <td class="${i.result==='pass'?'pass':i.result==='fail'?'fail':''}">${esc(i.result||'pending')}</td>
        <td>${esc(i.date||'—')}</td>
        <td>${esc(i.comment||'—')}</td>
      </tr>`).join('');
    printReport('Inspection Records — All', `
      <table><thead><tr><th>#</th><th>Weld ID</th><th>Project</th><th>Type</th><th>Welder</th><th>Result</th><th>Date</th><th>Remarks</th></tr></thead>
      <tbody>${rows}</tbody></table>`);
  };

  const printWelder = () => {
    const welderMap = {};
    insp.forEach(i => {
      const w = i.welder || 'Unknown';
      if (!welderMap[w]) welderMap[w] = { total:0, pass:0, fail:0 };
      welderMap[w].total++;
      if (i.result === 'pass') welderMap[w].pass++;
      if (i.result === 'fail') welderMap[w].fail++;
    });
    const rows = Object.entries(welderMap).map(([w, s]) => `
      <tr>
        <td>${esc(w)}</td><td>${s.total}</td>
        <td class="pass">${s.pass}</td>
        <td class="fail">${s.fail}</td>
        <td><b>${s.pass+s.fail?(s.pass/(s.pass+s.fail)*100).toFixed(1):'0.0'}%</b></td>
      </tr>`).join('');
    printReport('Welder Performance Report', `
      <table><thead><tr><th>Welder</th><th>Total</th><th>Pass</th><th>Fail</th><th>Pass Rate</th></tr></thead>
      <tbody>${rows}</tbody></table>`);
  };

  const printDefect = () => {
    const defects = insp.filter(i => i.result === 'fail');
    const rows = defects.map((i, idx) => `
      <tr>
        <td>${idx+1}</td><td><b>${esc(i.weldId||'—')}</b></td>
        <td>${esc(i.projectId||'—')}</td><td>${esc(i.welder||'—')}</td>
        <td>${esc(i.date||'—')}</td><td class="fail">${esc(i.comment||'Fail')}</td>
      </tr>`).join('');
    printReport('Defect Analytics Report', `
      <table><thead><tr><th>#</th><th>Weld ID</th><th>Project</th><th>Welder</th><th>Date</th><th>Defect</th></tr></thead>
      <tbody>${rows}</tbody></table>`);
  };

  const printDailyReport = (report) => {
    const rows = report.items.map((i, idx) => `
      <tr>
        <td>${idx+1}</td><td><b>${esc(i.weldId||'—')}</b></td>
        <td>${esc(i.projectId||'—')}</td><td>${esc(i.weldType||'—')}</td><td>${esc(i.welder||'—')}</td>
        <td class="${i.result==='pass'?'pass':i.result==='fail'?'fail':''}">${esc(i.result||'pending')}</td>
        <td>${esc(i.comment||'—')}</td>
      </tr>`).join('');
    printReport(`Daily QA/QC Report — ${report.date}`, `
      <table><thead><tr><th>#</th><th>Weld ID</th><th>Project</th><th>Type</th><th>Welder</th><th>Result</th><th>Remarks</th></tr></thead>
      <tbody>${rows}</tbody></table>`);
  };

  // ── Report template cards ──────────────────────────────────────────
  const REPORT_TYPES = [
    { icon:'M8 5H6a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2v-1M8 5a2 2 0 002 2h2a2 2 0 002-2M8 5a2 2 0 012-2h2a2 2 0 012 2m0 0h2a2 2 0 012 2v3m2 4H10m0 0l3-3m-3 3l3 3',
      title:()=>t('rpt.daily'),       sub:'Daily QA/QC',        freq:`${t('rpt.auto')} · 06:00`,
      color:'var(--navy)', count: thisMonthInsp.length, unit: t('lbl.items'),
      onPDF: printAll, onCSV: exportMonthCSV },
    { icon:'M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z',
      title:()=>t('rpt.weekly'),      sub:'Weekly Summary',     freq:'Mon 07:00',
      color:'var(--teal)', count: insp.filter(i => i.date && new Date(i.date) >= weekAgo).length, unit: t('lbl.items'),
      onPDF: printAll, onCSV: exportAllCSV },
    { icon:'M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0z',
      title:()=>t('rpt.welder_perf'), sub:'Welder Performance', freq:t('rpt.weekly'),
      color:'var(--green)', count: [...new Set(insp.map(i=>i.welder).filter(Boolean))].length, unit: 'welders',
      onPDF: printWelder, onCSV: exportWelderCSV },
    { icon:'M9 17v-2m3 2v-4m3 4v-6m2 10H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z',
      title:()=>t('rpt.defect_ana'),  sub:'Defect Analytics',   freq:t('rpt.30d'),
      color:'var(--orange)', count: insp.filter(i=>i.result==='fail').length, unit: 'defects',
      onPDF: printDefect, onCSV: exportDefectCSV },
  ];

  return (
    <div>
      <div className="page-hd">
        <div>
          <div className="page-title">{t('rpt.title')}</div>
          <div className="page-sub">{t('rpt.sub')}</div>
        </div>
        <div className="page-hd-right">
          <button className="btn btn-ghost btn-sm" onClick={exportAllCSV}
            style={{ gap: 6 }}>
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4"/><polyline points="7 10 12 15 17 10"/>
              <line x1="12" y1="15" x2="12" y2="3"/>
            </svg>
            Export All CSV
          </button>
          <button className="btn btn-primary" onClick={printAll}
            style={{ gap: 6 }}>
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>
            </svg>
            {t('btn.create_report')}
          </button>
        </div>
      </div>

      {/* ── KPI strip — all real data ── */}
      <div className="grid-4 mb-24">
        {[
          { label: t('rpt.this_month'),   value: thisMonthInsp.length,    sub: `${t('lbl.items')} — ${yyyyMM}`,        clr:'var(--navy)',   bg:'var(--navy-soft)'  },
          { label: t('rpt.auto'),         value: autoGenInsp.length,      sub: 'AI วิเคราะห์แล้ว',                    clr:'var(--teal)',   bg:'var(--teal-soft)'  },
          { label: t('rpt.pending_sign'), value: pendingInsp.length,      sub: 'รอ QC ตรวจสอบ',                       clr:'var(--orange)', bg:'var(--orange-soft)'},
          { label: t('rpt.total_insp'),   value: insp.length,             sub: `${passRate}% pass rate`,               clr:'var(--green)',  bg:'var(--green-soft)' },
        ].map((k, i) => (
          <div key={i} className="stat-card">
            <div className="stat-icon" style={{ background: k.bg }}>
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke={k.clr}
                   strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/>
                <path d="M14 2v6h6M9 13h6M9 17h4"/>
              </svg>
            </div>
            <div>
              <div className="stat-label">{k.label}</div>
              <div className="stat-value" style={{ color: k.clr }}>{k.value}</div>
              <div className="stat-delta">{k.sub}</div>
            </div>
          </div>
        ))}
      </div>

      {/* ── Report template cards ── */}
      <div className="grid-4 mb-24">
        {REPORT_TYPES.map((rpt, i) => (
          <div key={i} className="card" style={{ cursor:'default', borderTop:`3px solid ${rpt.color}` }}>
            <div className="card-body">
              <div style={{ display:'flex', justifyContent:'space-between', alignItems:'flex-start', marginBottom:14 }}>
                <div style={{ width:40, height:40, borderRadius:10, background:`${rpt.color}18`,
                              border:`1px solid ${rpt.color}44`, display:'grid', placeItems:'center', color:rpt.color }}>
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
                       strokeLinecap="round" strokeLinejoin="round">
                    {rpt.icon.split('M').filter(Boolean).map((seg,j) => <path key={j} d={`M${seg}`}/>)}
                  </svg>
                </div>
                <div style={{ display:'flex', gap:4 }}>
                  <button className="btn btn-ghost btn-sm btn-icon" title="Print PDF" onClick={rpt.onPDF}>
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                      <path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/>
                      <path d="M14 2v6h6"/>
                    </svg>
                  </button>
                  <button className="btn btn-ghost btn-sm btn-icon" title="Export CSV" onClick={rpt.onCSV}>
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                      <path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4"/>
                      <polyline points="7 10 12 15 17 10"/>
                      <line x1="12" y1="15" x2="12" y2="3"/>
                    </svg>
                  </button>
                </div>
              </div>
              <div style={{ fontWeight:600, fontSize:13.5, color:'var(--text-1)' }}>{typeof rpt.title==='function' ? rpt.title() : rpt.title}</div>
              <div style={{ fontSize:11.5, color:'var(--text-3)', marginTop:2 }}>{rpt.sub}</div>
              <div style={{ marginTop:10 }}>
                <span style={{ fontSize:22, fontWeight:700, color:rpt.color }}>{rpt.count}</span>
                <span style={{ fontSize:11, color:'var(--text-3)', marginLeft:5 }}>{rpt.unit}</span>
              </div>
              <div style={{ marginTop:10, paddingTop:10, borderTop:'1px solid var(--border-lt)',
                            display:'flex', justifyContent:'space-between' }}>
                <span style={{ fontSize:11, color:'var(--text-4)' }}>
                  <span style={{ color:rpt.color }}>●</span> {rpt.freq}
                </span>
                <span style={{ fontSize:11, color:'var(--text-4)' }}>PDF · CSV</span>
              </div>
            </div>
          </div>
        ))}
      </div>

      {/* ── Project progress ── */}
      <div className="card mb-24">
        <div className="card-header">
          <div className="card-title">{t('rpt.proj_progress')}</div>
          <div className="card-subtitle">{t('rpt.rate_by_proj')}</div>
        </div>
        <div className="card-body" style={{ display:'flex', flexDirection:'column', gap:14 }}>
          {proj.filter(p => p.totalWelds > 0).length === 0 && (
            <div style={{ color:'var(--text-3)', fontSize:13, textAlign:'center', padding:'24px 0' }}>
              ยังไม่มีโปรเจค
            </div>
          )}
          {proj.filter(p => p.totalWelds > 0).map(p => {
            const pInsp   = insp.filter(i => i.projectId === p.id);
            const pStats  = inspStats(pInsp);
            const pPct    = p.totalWelds ? Math.round(pInsp.length / p.totalWelds * 100) : 0;
            const pRate   = pStats.pass + pStats.fail ? pStats.rate.toFixed(0) : '—';
            return (
              <div key={p.id}>
                <div style={{ display:'flex', justifyContent:'space-between', marginBottom:6, gap:8 }}>
                  <div style={{ minWidth:0 }}>
                    <span style={{ fontWeight:600, fontSize:13 }}>{p.code}</span>
                    <span style={{ fontSize:12, color:'var(--text-3)', marginLeft:8 }}>{p.client}</span>
                  </div>
                  <div style={{ display:'flex', alignItems:'center', gap:12, flexShrink:0 }}>
                    <span style={{ fontSize:11.5, color:'var(--text-3)' }}>
                      {pInsp.length}/{p.totalWelds} welds
                    </span>
                    <span style={{ fontSize:11.5, color:'var(--green)', fontWeight:600 }}>
                      {pRate !== '—' ? `${pRate}% pass` : '—'}
                    </span>
                    <span style={{ fontWeight:700, color:'var(--navy)', fontSize:14 }}>{pPct}%</span>
                  </div>
                </div>
                <div className="progress">
                  <div className={`progress-bar ${p.status==='completed'?'green':p.status==='active'?'teal':'orange'}`}
                       style={{ width:`${pPct}%` }}/>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* ── Recent reports — generated from real inspection data ── */}
      <div className="card">
        <div className="card-header">
          <div className="card-title">{t('rpt.recent')}</div>
          <div className="card-subtitle">
            {recentReports.length} {t('lbl.items')} · {t('rpt.30d')}
            {recentReports.length === 0 && <span style={{ color:'var(--text-4)' }}> — ยังไม่มีข้อมูลในช่วง 30 วัน</span>}
          </div>
        </div>
        <div className="tbl-wrap">
          <table className="tbl">
            <thead>
              <tr>
                <th>{t('col.report_id')}</th>
                <th>{t('col.type')}</th>
                <th>{t('col.project')}</th>
                <th style={{ textAlign:'center' }}>{t('col.inspected')}</th>
                <th style={{ textAlign:'center' }}>{t('col.pass_rate')}</th>
                <th>{t('col.signed_by')}</th>
                <th>{t('col.date')}</th>
                <th>{t('col.status')}</th>
                <th style={{ textAlign:'right' }}>{t('col.download')}</th>
              </tr>
            </thead>
            <tbody>
              {recentReports.length === 0 && (
                <tr>
                  <td colSpan="9" style={{ textAlign:'center', padding:'40px', color:'var(--text-3)' }}>
                    {t('lbl.no_records')}
                  </td>
                </tr>
              )}
              {recentReports.map(r => (
                <tr key={r.id}>
                  <td>
                    <code style={{ fontSize:12, color:'var(--navy)', fontFamily:'var(--mono)', fontWeight:600 }}>
                      {r.id}
                    </code>
                  </td>
                  <td className="text-sm">{r.kind}</td>
                  <td><code style={{ fontSize:11.5, fontFamily:'var(--mono)' }}>{r.proj}</code></td>
                  <td style={{ textAlign:'center', fontWeight:600 }}>{r.inspCount}</td>
                  <td style={{ textAlign:'center' }}>
                    <span style={{ fontWeight:700,
                                   color: r.passRateVal >= 95 ? 'var(--green)' : r.passRateVal >= 80 ? 'var(--orange)' : 'var(--red)' }}>
                      {r.passRateVal}%
                    </span>
                  </td>
                  <td className="text-sm">{r.signed}</td>
                  <td className="text-sm text-muted">{r.date}</td>
                  <td>
                    <span className={`badge ${r.status==='signed'?'badge-success':'badge-danger'}`}>
                      {r.status==='signed' ? t('status.signed') : t('status.unsigned')}
                    </span>
                  </td>
                  <td>
                    <div style={{ display:'flex', gap:4, justifyContent:'flex-end' }}>
                      <button className="btn btn-ghost btn-sm btn-icon" title="Print PDF"
                        onClick={() => printDailyReport(r)}>
                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                          <path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/>
                          <path d="M14 2v6h6"/>
                        </svg>
                      </button>
                      <button className="btn btn-ghost btn-sm btn-icon" title="Export CSV"
                        onClick={() => exportDailyCSV(r)}>
                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                          <path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4"/>
                          <polyline points="7 10 12 15 17 10"/>
                          <line x1="12" y1="15" x2="12" y2="3"/>
                        </svg>
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};

// ── Info Screen ───────────────────────────────────────────────────────
const InfoScreen = ({ lang }) => {
  const t = k => (typeof window !== 'undefined' && window.t) ? window.t(k) : k;
  return (
  <div>
    <div className="page-hd">
      <div>
        <div className="page-title">{t('info.title')}</div>
        <div className="page-sub">{t('info.sub')}</div>
      </div>
    </div>

    <div className="grid-2 mb-24">
      <div className="card">
        <div className="card-header"><div className="card-title">{t('info.sys_info')}</div></div>
        <div className="card-body">
          {[
            [t('info.sys_name'), 'PRO3S WQIS'],
            [t('info.version'),  'v1.0.0'],
            ['Build Date',  '2026-05-15'],
            ['AI Engine',   'YOLOv8 (WQIS Custom Model)'],
            ['Accuracy',    '99.24%'],
            ['Environment', 'Production · TH-1'],
            ['Platform',    'Netlify · Static'],
          ].map(([k, v]) => (
            <div key={k} style={{ display:'flex', justifyContent:'space-between', padding:'9px 0',
                                   borderBottom:'1px solid var(--border-lt)', fontSize:13 }}>
              <span style={{ color:'var(--text-3)' }}>{k}</span>
              <span style={{ fontWeight:600, color:'var(--text-1)' }}>{v}</span>
            </div>
          ))}
        </div>
      </div>

      <div className="card">
        <div className="card-header"><div className="card-title">{t('info.tech_stack')}</div></div>
        <div className="card-body">
          {[
            { name:'React 18.3.1',        desc:'UI framework',             color:'var(--teal)'   },
            { name:'Babel Standalone',    desc:'JSX transpiler (browser)', color:'var(--orange)' },
            { name:'Chart.js 4.4.4',      desc:'Data visualization',       color:'var(--navy)'   },
            { name:'Netlify',             desc:'Hosting & serverless',     color:'var(--green)'  },
            { name:'YOLOv8',              desc:'AI defect detection',      color:'var(--red)'    },
            { name:'ISO 5817 / AWS D18.2',desc:'Welding standards',        color:'var(--text-3)' },
          ].map((tech, i) => (
            <div key={i} style={{ display:'flex', alignItems:'center', gap:12, padding:'9px 0',
                                   borderBottom:'1px solid var(--border-lt)' }}>
              <div style={{ width:8, height:8, borderRadius:'50%', background:tech.color, flexShrink:0 }}/>
              <span style={{ fontWeight:600, fontSize:13, color:'var(--text-1)' }}>{tech.name}</span>
              <span style={{ marginLeft:'auto', fontSize:12, color:'var(--text-3)' }}>{tech.desc}</span>
            </div>
          ))}
        </div>
      </div>
    </div>

    <div className="card mb-24">
      <div className="card-header"><div className="card-title">{t('info.standards')}</div></div>
      <div className="card-body">
        <div className="grid-4">
          {[
            { std:'ISO 5817',   desc:'Quality levels for imperfections', clr:'#28a745' },
            { std:'AWS D18.2',  desc:'Stainless steel discoloration',    clr:'#fd7e14' },
            { std:'ASME IX',    desc:'Welding & brazing qualifications', clr:'#0D7377' },
            { std:'ASME BPE',   desc:'Bioprocessing equipment 2024',     clr:'#6f42c1' },
            { std:'AWS D1.1',   desc:'Structural welding (steel)',       clr:'#1B3A6B' },
            { std:'ISO 9606-1', desc:'Welder qualification',             clr:'#17a2b8' },
          ].map((s, i) => (
            <div key={i} style={{ padding:'12px 14px', borderRadius:'var(--r)',
                                   border:`1px solid ${s.clr}33`, background:`${s.clr}0d` }}>
              <div style={{ fontWeight:700, color:s.clr, fontSize:13, marginBottom:4 }}>{s.std}</div>
              <div style={{ fontSize:11.5, color:'var(--text-3)' }}>{s.desc}</div>
            </div>
          ))}
        </div>
      </div>
    </div>

    <div className="card">
      <div className="card-header"><div className="card-title">{t('info.contact')}</div></div>
      <div className="card-body">
        <div className="grid-2">
          {[
            { label:'Email',        value:'pro3s@pro3s.co.th',  href:'mailto:pro3s@pro3s.co.th' },
            { label:'Website',      value:'www.pro3s.co.th',    href:'#' },
            { label:'Line Official',value:'@pro3s.qc',          href:'#' },
            { label:'Tel',          value:'+66 2 XXX XXXX',     href:'#' },
          ].map((c, i) => (
            <div key={i} style={{ display:'flex', justifyContent:'space-between', padding:'10px 0',
                                   borderBottom:'1px solid var(--border-lt)', fontSize:13 }}>
              <span style={{ color:'var(--text-3)' }}>{c.label}</span>
              <a href={c.href} style={{ fontWeight:600, color:'var(--navy)', textDecoration:'none' }}>{c.value}</a>
            </div>
          ))}
        </div>
        <div style={{ marginTop:16, padding:'12px 16px', borderRadius:'var(--r)',
                      background:'var(--navy-soft)', fontSize:12.5, color:'var(--text-2)' }}>
          PRO3S WQIS v1.0.0 · Industrial QA/QC Platform · © 2026 PRO3S Co., Ltd. All rights reserved.
        </div>
      </div>
    </div>
  </div>
  );
};

Object.assign(window, { ReportsScreen, InfoScreen });
