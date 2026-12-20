#!/usr/bin/env node
'use strict';

/**
 * CLI: build the one-page supply dashboard (tablero de suministro).
 *
 *   node scripts/supply-dashboard.js --orders pedidos.csv [--inventory inventario.csv]
 *     [--out tablero.html] [--cutoff AAAA-MM-DD] [--title "..."] [--audience "..."]
 *     [--logo Logo_Elyum.png] [--sources "..."]
 */

const fs = require('fs');
const path = require('path');
const {
  ORDER_COLUMNS, INVENTORY_COLUMNS, PENDING_COLUMNS, parseCsv, requireColumns, computeKpis, renderHtml, toCsv
} = require('./lib/supply-dashboard');

const USAGE = 'Uso: node scripts/supply-dashboard.js --orders pedidos.csv [--inventory inventario.csv] ' +
  '[--out tablero.html] [--cutoff AAAA-MM-DD] [--compare-days 7] [--title texto] [--audience texto] [--logo archivo.png] [--sources texto]';
const FLAGS = new Set(['orders', 'inventory', 'out', 'cutoff', 'title', 'audience', 'logo', 'sources', 'subtitle', 'compare-days']);

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '--help' || token === '-h') { args.help = true; continue; }
    const name = token.startsWith('--') ? token.slice(2) : null;
    if (!name || !FLAGS.has(name)) throw new Error(`Opción desconocida: ${token}`);
    const value = argv[i + 1];
    if (value == null || value.startsWith('--')) throw new Error(`Falta el valor de --${name}`);
    args[name] = value;
    i++;
  }
  return args;
}

function today() {
  const d = new Date();
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function logoDataUri(file) {
  const ext = path.extname(file).toLowerCase();
  const mime = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml' }[ext];
  if (!mime) throw new Error(`Formato de logo no soportado: ${ext || 'sin extensión'}`);
  return `data:${mime};base64,${fs.readFileSync(file).toString('base64')}`;
}

function main(argv) {
  const args = parseArgs(argv);
  if (args.help) { console.log(USAGE); return 0; }
  if (!args.orders) throw new Error(`Falta --orders\n${USAGE}`);

  const orders = parseCsv(fs.readFileSync(args.orders, 'utf8'));
  requireColumns(orders, ORDER_COLUMNS, path.basename(args.orders));
  let inventory = [];
  if (args.inventory) {
    inventory = parseCsv(fs.readFileSync(args.inventory, 'utf8'));
    requireColumns(inventory, INVENTORY_COLUMNS, path.basename(args.inventory));
  }

  let compareDays = 7;
  if (args['compare-days'] !== undefined) {
    compareDays = Number(args['compare-days']);
    if (!Number.isInteger(compareDays) || compareDays < 0) throw new Error('--compare-days debe ser un entero >= 0');
  }
  const kpis = computeKpis(orders, inventory, { cutoff: args.cutoff || today(), compareDays });
  const out = args.out || 'tablero-suministro.html';
  const annex = kpis.pending.length > 0 ? out.replace(/\.html?$/i, '') + '-anexo.csv' : null;
  if (!args.logo) console.error('[supply-dashboard] Sin --logo: el encabezado sale sin logo ELYUM.');
  const html = renderHtml(kpis, {
    title: args.title,
    subtitle: args.subtitle,
    audience: args.audience,
    sources: args.sources,
    logoDataUri: args.logo ? logoDataUri(args.logo) : null,
    annexName: annex ? path.basename(annex) : null
  });

  fs.writeFileSync(out, html, 'utf8');
  if (annex) fs.writeFileSync(annex, '\uFEFF' + toCsv(kpis.pending, PENDING_COLUMNS), 'utf8');
  const t = kpis.total;
  const pct = v => (v == null ? 'n/c' : `${Math.round(v * 100)}%`);
  console.log(`Tablero escrito en ${out}`);
  if (annex) console.log(`Anexo de pendientes en ${annex} (${kpis.pending.length} líneas)`);
  console.log(`Corte ${kpis.cutoff} · líneas ${t.lines} · fill rate ${pct(t.fillRate)} · OTIF ${pct(t.otif)} · pendientes ${t.overdue}`);
  for (const issue of kpis.issues) console.log(`Aviso: ${issue}`);
  return 0;
}

if (require.main === module) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (err) {
    console.error(`[supply-dashboard] ${err.message}`);
    process.exitCode = 1;
  }
}

module.exports = { main, parseArgs };
