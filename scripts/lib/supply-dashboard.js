'use strict';

/**
 * Supply dashboard (tablero de suministro) for serial housing construction.
 *
 * Reads purchase-order lines and optional inventory rows, computes fill rate,
 * OTIF, days of inventory and cost vs. budget, and renders a one-page HTML
 * dashboard (1056x816 px, ELYUM visual identity).
 */

const DEFAULT_TARGETS = Object.freeze({
  fillRate: { green: 0.95, amber: 0.85 },
  otif: { green: 0.9, amber: 0.75 },
  inventoryDays: { green: 10, amber: 5 },
  costDeviation: { green: 0, amber: 0.05 }
});

const ORDER_COLUMNS = [
  'pedido', 'proveedor', 'material', 'fecha_requerida', 'fecha_entrega',
  'cantidad_pedida', 'cantidad_entregada', 'costo_presupuesto', 'costo_real'
];
const INVENTORY_COLUMNS = ['material', 'existencia', 'consumo_diario'];

const STATUS = Object.freeze({
  good: { symbol: '\u25CF', word: 'Favorable', color: '#1E8A4C', tint: '#E4F4EA' },
  partial: { symbol: '\u25B2', word: 'Parcial', color: '#B87700', tint: '#FFF3D1' },
  bad: { symbol: '\u25A0', word: 'Desfavorable', color: '#C0392B', tint: '#FBE3E0' },
  none: { symbol: '\u25B2', word: 'Sin dato', color: '#5A6578', tint: '#F3F5F9' }
});

const MAX_SUPPLIER_ROWS = 6;
const MAX_MATERIAL_BARS = 8;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function parseCsv(text) {
  const source = String(text || '').replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (inQuotes) {
      if (ch === '"' && source[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') inQuotes = false;
      else field += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && source[i + 1] === '\n') i++;
      row.push(field); field = '';
      rows.push(row); row = [];
    } else field += ch;
  }
  if (field !== '' || row.length > 0) { row.push(field); rows.push(row); }
  const nonEmpty = rows.filter(r => r.some(cell => cell.trim() !== ''));
  if (nonEmpty.length === 0) return [];
  const header = nonEmpty[0].map(h => h.trim().toLowerCase());
  return nonEmpty.slice(1).map(cells => {
    const record = {};
    header.forEach((name, idx) => { record[name] = (cells[idx] || '').trim(); });
    return record;
  });
}

function requireColumns(records, columns, label) {
  if (records.length === 0) throw new Error(`${label}: el archivo no tiene filas de datos`);
  const missing = columns.filter(c => !(c in records[0]));
  if (missing.length > 0) throw new Error(`${label}: faltan columnas ${missing.join(', ')}`);
}

function parseNumber(value) {
  const cleaned = String(value == null ? '' : value).replace(/[$,\s]/g, '');
  if (cleaned === '') return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

function parseDate(value) {
  const v = String(value || '').trim();
  return ISO_DATE.test(v) ? v : null;
}

function grade(value, rule, higherIsBetter) {
  if (value == null) return 'none';
  if (higherIsBetter) {
    if (value >= rule.green) return 'good';
    return value >= rule.amber ? 'partial' : 'bad';
  }
  if (value <= rule.green) return 'good';
  return value <= rule.amber ? 'partial' : 'bad';
}

function emptyStats() {
  return { due: 0, onTimeInFull: 0, fillSum: 0, budget: 0, actual: 0, overdue: 0 };
}

function summarize(stats, targets) {
  const fillRate = stats.due > 0 ? stats.fillSum / stats.due : null;
  const otif = stats.due > 0 ? stats.onTimeInFull / stats.due : null;
  const costDeviation = stats.budget > 0 ? stats.actual / stats.budget - 1 : null;
  return {
    lines: stats.due,
    overdue: stats.overdue,
    fillRate,
    otif,
    budget: stats.budget,
    actual: stats.actual,
    costDeviation,
    status: {
      fillRate: grade(fillRate, targets.fillRate, true),
      otif: grade(otif, targets.otif, true),
      costDeviation: grade(costDeviation, targets.costDeviation, false),
      overdue: stats.due === 0 ? 'none' : (stats.overdue === 0 ? 'good' : 'bad')
    }
  };
}

function shiftDate(isoDate, days) {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function daysBetween(from, to) {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000);
}

function materialKey(name) {
  return String(name || '').trim().toLowerCase();
}

/**
 * Evaluate order lines as they stood on `asOf`: a delivery dated after
 * `asOf` had not happened yet, so it counts as undelivered.
 */
function evaluateLines(orders, asOf) {
  const total = emptyStats();
  const bySupplier = new Map();
  const pending = [];
  const openByMaterial = new Map();
  let skipped = 0;

  for (const line of orders) {
    const required = parseDate(line.fecha_requerida);
    const ordered = parseNumber(line.cantidad_pedida);
    if (!required || ordered === null || ordered <= 0) { skipped++; continue; }
    const rawDate = parseDate(line.fecha_entrega);
    const deliveredDate = rawDate && rawDate <= asOf ? rawDate : null;
    const delivered = deliveredDate ? (parseNumber(line.cantidad_entregada) || 0) : 0;
    const open = delivered < ordered;
    if (open) {
      const key = materialKey(line.material);
      if (!openByMaterial.has(key)) openByMaterial.set(key, []);
      openByMaterial.get(key).push(line.pedido || 'sin folio');
    }
    if (required > asOf) continue;

    const budget = parseNumber(line.costo_presupuesto);
    const actual = parseNumber(line.costo_real);
    const supplier = line.proveedor || 'Sin proveedor';
    if (!bySupplier.has(supplier)) bySupplier.set(supplier, emptyStats());
    for (const s of [total, bySupplier.get(supplier)]) {
      s.due++;
      s.fillSum += Math.min(delivered, ordered) / ordered;
      if (deliveredDate && deliveredDate <= required && !open) s.onTimeInFull++;
      if (open) s.overdue++;
      if (budget !== null && actual !== null) { s.budget += budget; s.actual += actual; }
    }
    if (open) {
      pending.push({
        pedido: line.pedido || '',
        proveedor: supplier,
        material: line.material || '',
        fecha_requerida: required,
        dias_atraso: daysBetween(required, asOf),
        cantidad_pendiente: ordered - delivered
      });
    }
  }
  pending.sort((a, b) => b.dias_atraso - a.dias_atraso);
  return { total, bySupplier, pending, openByMaterial, skipped };
}

function computeKpis(orders, inventory, options = {}) {
  const cutoff = parseDate(options.cutoff);
  if (!cutoff) throw new Error('Fecha de corte invalida: use AAAA-MM-DD');
  const targets = { ...DEFAULT_TARGETS, ...(options.targets || {}) };
  const compareDays = options.compareDays === undefined ? 7 : options.compareDays;
  const issues = [];

  const now = evaluateLines(orders, cutoff);
  if (now.skipped > 0) issues.push(`${now.skipped} lineas sin fecha requerida o cantidad valida, excluidas`);

  let previous = null;
  if (compareDays > 0) {
    const prevCutoff = shiftDate(cutoff, -compareDays);
    const prev = evaluateLines(orders, prevCutoff);
    previous = { cutoff: prevCutoff, days: compareDays, total: summarize(prev.total, targets) };
  }

  const materials = (inventory || []).map(item => {
    const stock = parseNumber(item.existencia);
    const usage = parseNumber(item.consumo_diario);
    const days = stock !== null && usage !== null && usage > 0 ? stock / usage : null;
    const openOrders = now.openByMaterial.get(materialKey(item.material)) || [];
    let reason = null;
    if (days === null) reason = usage === 0 ? 'Consumo cero' : 'Dato incompleto';
    return {
      material: item.material || 'Sin nombre',
      days,
      reason,
      openOrders,
      status: grade(days, targets.inventoryDays, true)
    };
  }).sort((a, b) => (a.days === null ? Infinity : a.days) - (b.days === null ? Infinity : b.days));

  const suppliers = [...now.bySupplier.entries()].map(([name, stats]) => ({ name, ...summarize(stats, targets) }))
    .sort((a, b) => (a.otif === null ? 2 : a.otif) - (b.otif === null ? 2 : b.otif) || b.overdue - a.overdue);

  return {
    cutoff, targets, total: summarize(now.total, targets), previous,
    suppliers, materials, pending: now.pending, issues
  };
}

function toCsv(rows, columns) {
  const quote = v => {
    const text = String(v === null || v === undefined ? '' : v);
    return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  return [columns.join(','), ...rows.map(r => columns.map(c => quote(r[c])).join(','))].join('\n') + '\n';
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

function pct(value) {
  return value == null ? 'No calculable' : `${Math.round(value * 100)}%`;
}

function signedPct(value) {
  if (value == null) return 'No calculable';
  const rounded = Math.round(value * 100);
  return `${rounded > 0 ? '+' : ''}${rounded}%`;
}

function mxn(value) {
  return `$${Math.round(value).toLocaleString('en-US')}`;
}

function headline(kpis) {
  const critical = kpis.materials.filter(m => m.status === 'bad');
  const late = kpis.total.overdue;
  if (critical.length > 0) {
    const uncovered = critical.filter(m => m.openOrders.length === 0).length;
    const base = `Abasto en riesgo: ${critical.length} ${critical.length === 1 ? 'material' : 'materiales'} bajo ${kpis.targets.inventoryDays.amber} días`;
    return uncovered > 0 ? `${base}, ${uncovered} sin pedido abierto` : base;
  }
  if (late > 0) return `${late} ${late === 1 ? 'entrega vencida' : 'entregas vencidas'} sin cerrar`;
  if (kpis.total.lines === 0) return 'Sin entregas vencidas al corte';
  return 'Abasto cubierto al corte';
}

function trend(current, previous) {
  if (current === null || previous === null || previous === undefined) return '';
  const diff = Math.round((current - previous) * 100);
  if (diff === 0) return 'sin cambio';
  return `${diff > 0 ? '+' : '-'}${Math.abs(diff)} pts`;
}

function coverageText(m) {
  if (m.days === null) return '';
  const order = m.openOrders.length === 0 ? 'sin pedido' : m.openOrders[0] + (m.openOrders.length > 1 ? ` +${m.openOrders.length - 1}` : '');
  return `${m.days.toFixed(1)} días · ${order}`;
}

function statusMark(key) {
  const s = STATUS[key];
  return `<span class="sym" style="color:${s.color}" aria-label="${s.word}">${s.symbol}</span>`;
}

function barRow(label, ratio, scaleMax, statusKey, valueText, reason, markerPct) {
  const safeLabel = escapeHtml(label);
  const marker = markerPct == null ? '' : `<span class="marker" style="left:${markerPct.toFixed(1)}%"></span>`;
  if (ratio == null) {
    return `<div class="bar-row"><span class="bar-label">${safeLabel}</span><span class="rail">${marker}</span>` +
      `<span class="bar-value">${statusMark('none')} No calculable · ${escapeHtml(reason || '')}</span></div>`;
  }
  const width = Math.max(1, Math.min(100, (ratio / scaleMax) * 100));
  const color = STATUS[statusKey].color;
  return `<div class="bar-row"><span class="bar-label">${safeLabel}</span>` +
    `<span class="rail">${marker}<span class="bar" style="width:${width.toFixed(1)}%;background:${color}" ` +
    `role="img" aria-label="${safeLabel}: ${escapeHtml(valueText)}"></span></span>` +
    `<span class="bar-value">${statusMark(statusKey)} ${escapeHtml(valueText)}</span></div>`;
}

function cell(statusKey, text) {
  return `<td style="background:${STATUS[statusKey].tint}">${statusMark(statusKey)} ${escapeHtml(text)}</td>`;
}

function renderHtml(kpis, meta = {}) {
  const t = kpis.targets;
  const title = meta.title || 'Tablero de suministro';
  const subtitle = meta.subtitle || 'Abasto de materiales · vivienda en serie';
  const audience = meta.audience || 'Dirección';
  const shownMaterials = kpis.materials.slice(0, MAX_MATERIAL_BARS);
  const daysMax = Math.max(t.inventoryDays.green * 2, ...shownMaterials.map(m => m.days || 0));
  const shownSuppliers = kpis.suppliers.slice(0, MAX_SUPPLIER_ROWS);
  const ratios = shownSuppliers.map(s => (s.costDeviation == null ? 0 : s.costDeviation + 1));
  const costMax = Math.max(1.2, ...ratios);
  const budgetPct = (1 / costMax) * 100;

  const alerts = [...kpis.issues];
  if (kpis.materials.length === 0) alerts.push('Sin archivo de inventario: días de inventario no calculables');
  if (kpis.suppliers.length > MAX_SUPPLIER_ROWS) alerts.push(`${kpis.suppliers.length - MAX_SUPPLIER_ROWS} proveedores más fuera de la página`);
  if (kpis.materials.length > MAX_MATERIAL_BARS) alerts.push(`${kpis.materials.length - MAX_MATERIAL_BARS} materiales más fuera de la página`);

  const materialRows = shownMaterials.length > 0
    ? shownMaterials.map(m => barRow(m.material, m.days, daysMax, m.status, coverageText(m), m.reason)).join('')
    : '<p class="empty">No calculable: falta el archivo de inventario.</p>';
  const costRows = shownSuppliers.length > 0
    ? shownSuppliers.map(s => barRow(s.name, s.costDeviation == null ? null : s.costDeviation + 1, costMax,
      s.status.costDeviation, s.costDeviation == null ? '' : `${signedPct(s.costDeviation)} · ${mxn(s.actual)}`, 'Sin costo presupuestado', budgetPct)).join('')
    : '<p class="empty">Sin entregas vencidas al corte.</p>';

  const supplierRows = shownSuppliers.map(s => `<tr><th>${escapeHtml(s.name)}</th>` +
    cell(s.status.fillRate, pct(s.fillRate)) +
    cell(s.status.otif, pct(s.otif)) +
    cell(s.status.costDeviation, signedPct(s.costDeviation)) +
    cell(s.status.overdue, `${s.overdue} de ${s.lines}`) + '</tr>').join('');
  const tot = kpis.total;
  const prev = kpis.previous;
  const prevTot = prev ? prev.total : null;
  const vs = (key) => {
    const t = prevTot ? trend(tot[key], prevTot[key]) : '';
    return t ? ` (${t})` : '';
  };
  const totalRow = `<tr class="total"><th>Total</th>` +
    cell(tot.status.fillRate, `${pct(tot.fillRate)}${vs('fillRate')}`) +
    cell(tot.status.otif, `${pct(tot.otif)}${vs('otif')}`) +
    cell(tot.status.costDeviation, `${signedPct(tot.costDeviation)} · ${mxn(tot.actual)}`) +
    cell(tot.status.overdue, `${tot.overdue} de ${tot.lines}`) + '</tr>';

  const logo = meta.logoDataUri
    ? `<span class="logo-plate"><img src="${escapeHtml(meta.logoDataUri)}" alt="ELYUM"></span>`
    : '';
  const alertBlock = alerts.length > 0
    ? `<div class="alert">${alerts.map(a => `<p>${statusMark('bad')} ${escapeHtml(a)}</p>`).join('')}</div>`
    : '';
  const sources = meta.sources ? escapeHtml(meta.sources) : 'Pedidos e inventario capturados';

  return `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="utf-8">
<title>${escapeHtml(title)}</title>
<style>
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:Carlito,Calibri,Arial,sans-serif;color:#2B3A4D;background:#fff}
.page{width:1056px;height:816px;display:grid;grid-template-rows:auto auto auto 1fr auto;overflow:hidden}
.sym{font-family:"Liberation Sans",Arial,sans-serif}
header{background:#0B2447;border-bottom:5px solid #C9A24B;color:#fff;display:flex;align-items:center;gap:16px;padding:12px 28px}
.logo-plate{background:#fff;border-radius:6px;padding:4px 8px;display:flex}
.logo-plate img{height:44px}
.h-text{flex:1}
.h-text h1{font-size:26px;text-transform:uppercase;letter-spacing:.5px}
.h-text p{color:#E3C46A;font-size:14px}
.h-meta{text-align:right;font-size:14px}
.h-meta b{color:#E3C46A}
.lead{display:flex;gap:20px;padding:14px 28px 6px;align-items:flex-start}
.lead div:first-child{flex:1}
.lead h2{font-size:28px;line-height:1.1}
.lead p{font-size:14px;color:#5A6578;margin-top:4px}
.alert{max-width:380px;border-left:4px solid #C0392B;background:#FBE3E0;padding:6px 10px;font-size:13px}
.panels{display:grid;grid-template-columns:1fr 1fr;gap:20px;padding:6px 28px}
.panel{background:#F3F5F9;border-radius:6px;padding:10px 14px}
.panel h3{font-size:16px;margin-bottom:6px}
.bar-row{display:grid;grid-template-columns:118px 1fr 178px;align-items:center;gap:8px;height:24px;font-size:13px}
.bar-label{font-weight:bold;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.rail{position:relative;height:18px;background:#C9D2DF;border-radius:4px;display:block}
.bar{display:block;height:18px;border-radius:4px}
.marker{position:absolute;top:-3px;bottom:-3px;border-left:2px dashed #0B2447}
.bar-value{white-space:nowrap}
.rule{font-size:13px;color:#5A6578;margin-top:6px}
.empty{font-size:13px;color:#5A6578}
.matrix{padding:6px 28px;display:flex}
table{width:100%;border-collapse:separate;border-spacing:3px;font-size:14px;height:100%}
th,td{padding:4px 8px;text-align:left;border-radius:4px}
thead th{background:#0B2447;color:#fff;font-size:14px}
tbody th{background:#F3F5F9;font-weight:bold}
tr.total th{background:#FBF3D6;border-top:2px solid #C9A24B}
footer{border-top:1px solid #C9D2DF;padding:6px 28px 10px;font-size:13px;color:#5A6578;display:flex;justify-content:space-between;gap:16px}
</style>
</head>
<body>
<div class="page">
<header>${logo}<div class="h-text"><h1>${escapeHtml(title)}</h1><p>${escapeHtml(subtitle)}</p></div>
<div class="h-meta">Para: <b>${escapeHtml(audience)}</b><br>Corte: <b>${escapeHtml(kpis.cutoff)}</b></div></header>
<section class="lead"><div><h2>${escapeHtml(headline(kpis))}</h2>
<p>${tot.lines} líneas con fecha requerida al corte · fill rate ${pct(tot.fillRate)} · OTIF ${pct(tot.otif)}${prev ? ` · contra el corte del ${escapeHtml(prev.cutoff)}: fill rate ${escapeHtml(trend(tot.fillRate, prevTot.fillRate) || 'n/c')}, OTIF ${escapeHtml(trend(tot.otif, prevTot.otif) || 'n/c')}` : ''}</p></div>${alertBlock}</section>
<section class="panels">
<div class="panel"><h3>Días de inventario por material</h3>${materialRows}
<p class="rule">● ≥ ${t.inventoryDays.green} días · ▲ ${t.inventoryDays.amber} a ${t.inventoryDays.green} · ■ &lt; ${t.inventoryDays.amber}. Existencia ÷ consumo diario; a la derecha, el pedido abierto que la cubre.</p></div>
<div class="panel"><h3>Costo real contra presupuesto por proveedor</h3>${costRows}
<p class="rule">● hasta ${signedPct(t.costDeviation.green)} · ▲ hasta ${signedPct(t.costDeviation.amber)} · ■ arriba. Línea punteada = presupuesto. MXN sin IVA.</p></div>
</section>
<section class="matrix"><table>
<thead><tr><th>Proveedor</th><th>Fill rate</th><th>OTIF</th><th>Costo vs presupuesto</th><th>Pendientes</th></tr></thead>
<tbody>${supplierRows}${totalRow}</tbody></table></section>
<footer><span>${statusMark('good')} Favorable · ${statusMark('partial')} Parcial o por confirmar · ${statusMark('bad')} Desfavorable, no cubierto o vencido.
Fill rate = promedio por línea de entregado ÷ pedido. Costo solo con líneas que traen ambos montos. Metas: fill rate ● ≥ ${pct(t.fillRate.green)}, ▲ ≥ ${pct(t.fillRate.amber)}; OTIF ● ≥ ${pct(t.otif.green)}, ▲ ≥ ${pct(t.otif.amber)}.</span>
<span>Fuente: ${sources}, corte ${escapeHtml(kpis.cutoff)}.${meta.annexName ? ` Pendientes por pedido en ${escapeHtml(meta.annexName)}.` : ''} Metas ajustables; valoración propia.</span></footer>
</div>
</body>
</html>
`;
}

const PENDING_COLUMNS = ['pedido', 'proveedor', 'material', 'fecha_requerida', 'dias_atraso', 'cantidad_pendiente'];

module.exports = {
  PENDING_COLUMNS,
  toCsv,
  shiftDate,
  DEFAULT_TARGETS,
  ORDER_COLUMNS,
  INVENTORY_COLUMNS,
  parseCsv,
  requireColumns,
  parseNumber,
  parseDate,
  grade,
  computeKpis,
  headline,
  escapeHtml,
  renderHtml
};
