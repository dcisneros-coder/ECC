/**
 * Tests for scripts/lib/supply-dashboard.js and scripts/supply-dashboard.js
 *
 * Run with: node tests/lib/supply-dashboard.test.js
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const lib = require('../../scripts/lib/supply-dashboard');
const cli = require('../../scripts/supply-dashboard');

const EXAMPLES = path.join(__dirname, '..', '..', 'examples', 'supply-dashboard');

function test(name, fn) {
  try {
    fn();
    console.log(`  \u2713 ${name}`);
    return true;
  } catch (err) {
    console.log(`  \u2717 ${name}`);
    console.log(`    Error: ${err.message}`);
    return false;
  }
}

function line(overrides) {
  return {
    pedido: 'OC-1', proveedor: 'Prov A', material: 'Varilla', fecha_requerida: '2026-12-01',
    fecha_entrega: '2026-12-01', cantidad_pedida: '10', cantidad_entregada: '10',
    costo_presupuesto: '1000', costo_real: '1000', ...overrides
  };
}

function runTests() {
  console.log('\n=== Testing supply-dashboard ===\n');
  const results = [];

  results.push(test('parseCsv handles BOM, quotes, embedded commas and CRLF', () => {
    const rows = lib.parseCsv('\uFEFFa,b,c\r\n"x, y","say ""hi""",3\r\n\r\n');
    assert.deepStrictEqual(rows, [{ a: 'x, y', b: 'say "hi"', c: '3' }]);
  }));

  results.push(test('parseNumber strips currency symbols and thousands separators', () => {
    assert.strictEqual(lib.parseNumber('$186,000.50'), 186000.5);
    assert.strictEqual(lib.parseNumber(''), null);
    assert.strictEqual(lib.parseNumber('abc'), null);
  }));

  results.push(test('requireColumns names the missing columns', () => {
    assert.throws(() => lib.requireColumns([{ pedido: '1' }], ['pedido', 'proveedor'], 'pedidos.csv'), /proveedor/);
    assert.throws(() => lib.requireColumns([], ['pedido'], 'pedidos.csv'), /no tiene filas/);
  }));

  results.push(test('computeKpis rejects an invalid cutoff date', () => {
    assert.throws(() => lib.computeKpis([], [], { cutoff: '20/12/2026' }), /AAAA-MM-DD/);
  }));

  results.push(test('fill rate averages lines, so mixed units do not dominate', () => {
    const kpis = lib.computeKpis([
      line({ cantidad_pedida: '9000', cantidad_entregada: '9000' }),
      line({ cantidad_pedida: '10', cantidad_entregada: '0', fecha_entrega: '' })
    ], [], { cutoff: '2026-12-20' });
    assert.strictEqual(kpis.total.fillRate, 0.5);
  }));

  results.push(test('OTIF requires on-time and in-full; future lines are excluded', () => {
    const kpis = lib.computeKpis([
      line({}),
      line({ fecha_entrega: '2026-12-03' }),
      line({ cantidad_entregada: '8' }),
      line({ fecha_requerida: '2027-01-15', fecha_entrega: '' })
    ], [], { cutoff: '2026-12-20' });
    assert.strictEqual(kpis.total.lines, 3);
    assert.strictEqual(kpis.total.otif, 1 / 3);
    assert.strictEqual(kpis.total.overdue, 1);
  }));

  results.push(test('cost deviation uses only lines with both amounts', () => {
    const kpis = lib.computeKpis([
      line({ costo_presupuesto: '1000', costo_real: '1100' }),
      line({ costo_presupuesto: '5000', costo_real: '' })
    ], [], { cutoff: '2026-12-20' });
    assert.ok(Math.abs(kpis.total.costDeviation - 0.1) < 1e-9);
    assert.strictEqual(kpis.total.status.costDeviation, 'bad');
  }));

  results.push(test('invalid lines are counted as an issue, not silently dropped', () => {
    const kpis = lib.computeKpis([line({}), line({ fecha_requerida: '12/01/2026' })], [], { cutoff: '2026-12-20' });
    assert.strictEqual(kpis.total.lines, 1);
    assert.ok(kpis.issues.some(i => i.startsWith('1 lineas')));
  }));

  results.push(test('inventory days are graded and zero usage is not calculable', () => {
    const kpis = lib.computeKpis([line({})], [
      { material: 'A', existencia: '30', consumo_diario: '2' },
      { material: 'B', existencia: '4', consumo_diario: '1' },
      { material: 'C', existencia: '5', consumo_diario: '0' }
    ], { cutoff: '2026-12-20' });
    const byName = Object.fromEntries(kpis.materials.map(m => [m.material, m]));
    assert.strictEqual(byName.A.days, 15);
    assert.strictEqual(byName.A.status, 'good');
    assert.strictEqual(byName.B.status, 'bad');
    assert.strictEqual(byName.C.days, null);
    assert.strictEqual(byName.C.reason, 'Consumo cero');
    assert.strictEqual(kpis.materials[0].material, 'B');
  }));

  results.push(test('headline states the critical materials first', () => {
    const kpis = lib.computeKpis([line({})], [{ material: 'B', existencia: '1', consumo_diario: '1' }], { cutoff: '2026-12-20' });
    assert.strictEqual(lib.headline(kpis), 'Abasto en riesgo: 1 material bajo 5 días, 1 sin pedido abierto');
  }));

  results.push(test('renderHtml escapes CSV text and keeps the fixed page size', () => {
    const kpis = lib.computeKpis([line({ proveedor: '<script>alert(1)</script>' })], [], { cutoff: '2026-12-20' });
    const html = lib.renderHtml(kpis, {});
    assert.ok(!html.includes('<script>alert(1)</script>'));
    assert.ok(html.includes('&lt;script&gt;'));
    assert.ok(html.includes('width:1056px;height:816px'));
    assert.ok(html.includes('#0B2447') && html.includes('#C9A24B'));
  }));

  results.push(test('a delivery dated after the cutoff has not happened yet', () => {
    const kpis = lib.computeKpis([line({ fecha_requerida: '2026-12-10', fecha_entrega: '2026-12-25' })], [], { cutoff: '2026-12-20' });
    assert.strictEqual(kpis.total.overdue, 1);
    assert.strictEqual(kpis.total.fillRate, 0);
    assert.strictEqual(kpis.pending[0].dias_atraso, 10);
  }));

  results.push(test('trend compares against the cutoff compareDays earlier', () => {
    const orders = [
      line({ fecha_requerida: '2026-12-01', fecha_entrega: '2026-12-01' }),
      line({ fecha_requerida: '2026-12-10', fecha_entrega: '2026-12-15' })
    ];
    const kpis = lib.computeKpis(orders, [], { cutoff: '2026-12-20', compareDays: 7 });
    assert.strictEqual(kpis.previous.cutoff, '2026-12-13');
    assert.strictEqual(kpis.previous.total.fillRate, 0.5);
    assert.strictEqual(kpis.total.fillRate, 1);
    assert.strictEqual(lib.computeKpis(orders, [], { cutoff: '2026-12-20', compareDays: 0 }).previous, null);
  }));

  results.push(test('materials list the open orders that cover them, matched case-insensitively', () => {
    const kpis = lib.computeKpis([
      line({ pedido: 'OC-9', material: 'Varilla 3/8', fecha_requerida: '2027-01-05', fecha_entrega: '' })
    ], [
      { material: 'varilla 3/8 ', existencia: '2', consumo_diario: '1' },
      { material: 'Block', existencia: '2', consumo_diario: '1' }
    ], { cutoff: '2026-12-20' });
    const byName = Object.fromEntries(kpis.materials.map(m => [m.material, m]));
    assert.deepStrictEqual(byName['varilla 3/8 '].openOrders, ['OC-9']);
    assert.deepStrictEqual(byName.Block.openOrders, []);
    assert.strictEqual(lib.headline(kpis), 'Abasto en riesgo: 2 materiales bajo 5 días, 1 sin pedido abierto');
  }));

  results.push(test('toCsv quotes commas, quotes and line breaks', () => {
    const csv = lib.toCsv([{ a: 'x, y', b: 'say "hi"', c: 'l1\nl2' }], ['a', 'b', 'c']);
    assert.strictEqual(csv, 'a,b,c\n"x, y","say ""hi""","l1\nl2"\n');
    assert.deepStrictEqual(lib.parseCsv(csv), [{ a: 'x, y', b: 'say "hi"', c: 'l1\nl2' }]);
  }));

  results.push(test('CLI renders the bundled example and rejects unknown flags', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'supply-dashboard-'));
    try {
      const out = path.join(dir, 'tablero.html');
      const origLog = console.log;
      const origErr = console.error;
      console.log = () => {};
      console.error = () => {};
      try {
        cli.main(['--orders', path.join(EXAMPLES, 'pedidos.csv'), '--inventory', path.join(EXAMPLES, 'inventario.csv'),
          '--cutoff', '2026-12-20', '--out', out]);
      } finally {
        console.log = origLog;
        console.error = origErr;
      }
      const html = fs.readFileSync(out, 'utf8');
      assert.ok(html.includes('Abasto en riesgo: 3 materiales bajo 5 días, 1 sin pedido abierto'));
      assert.ok(html.includes('Aceros del Norte'));
      assert.ok(html.includes('tablero-anexo.csv'));
      const annex = lib.parseCsv(fs.readFileSync(path.join(dir, 'tablero-anexo.csv'), 'utf8'));
      assert.deepStrictEqual(annex.map(r => r.pedido), ['OC-1007', 'OC-1006']);
      assert.strictEqual(annex[0].dias_atraso, '12');
      assert.throws(() => cli.parseArgs(['--bogus', 'x']), /desconocida/);
      assert.throws(() => cli.parseArgs(['--orders']), /Falta el valor/);
      assert.throws(() => cli.main(['--orders', path.join(EXAMPLES, 'pedidos.csv'), '--compare-days', '-1', '--out', out]), /compare-days/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }));

  const passed = results.filter(Boolean).length;
  const failed = results.length - passed;
  console.log(`\nResults: Passed: ${passed}, Failed: ${failed}`);
  process.exit(failed > 0 ? 1 : 0);
}

runTests();
