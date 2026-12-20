---
description: Build a one-page supply dashboard (tablero de suministro) with fill rate, OTIF, days of inventory and cost vs. budget, in the ELYUM visual identity.
---

# Tablero de suministro

Turn purchase-order lines and an inventory snapshot into one page, 1056×816 px, that says whether material supply is covered and which supplier or material needs attention first.

## When to Use

- Weekly supply meeting or month-end close for a serial housing project
- Before telling management whether a phase can keep its pace
- When you need fill rate, OTIF, inventory coverage and cost deviation side by side, per supplier

## Usage

```bash
/tablero-suministro pedidos.csv inventario.csv
/tablero-suministro pedidos.csv --cutoff 2026-12-20 --logo Logo_Elyum.png
```

## Inputs

`pedidos.csv`: one row per purchase-order line. It needs these columns:

| Column | Meaning |
|---|---|
| `pedido` | Purchase order number |
| `proveedor` | Supplier |
| `material` | Material |
| `fecha_requerida` | Date needed on site, `AAAA-MM-DD` |
| `fecha_entrega` | Actual delivery date, empty if not delivered |
| `cantidad_pedida` | Quantity ordered |
| `cantidad_entregada` | Quantity delivered |
| `costo_presupuesto` | Budgeted cost, MXN before VAT |
| `costo_real` | Actual cost, MXN before VAT, empty if not invoiced |

`inventario.csv` (optional): `material`, `existencia`, `consumo_diario`.

See `examples/supply-dashboard/` for a working pair of files.

## Process

### Step 1: Check the files

Confirm both files exist and the columns match. When a column is missing, ask for it rather than guessing. Dates must be `AAAA-MM-DD`.

### Step 2: Build the page

```bash
node scripts/supply-dashboard.js --orders pedidos.csv --inventory inventario.csv \
  --cutoff AAAA-MM-DD --out tablero-suministro.html --logo Logo_Elyum.png
```

Optional flags: `--title`, `--subtitle`, `--audience`, `--sources`, `--compare-days` (default 7, `0` turns the trend off). Without `--logo` the header has no logo, and the script says so: tell the user, never replace the logo with text.

When any line is pending, the script also writes `<out>-anexo.csv`: one row per pending line, most days late first. The page footer names that file.

### Step 3: Check before delivering

- Recompute two or three figures by hand against the CSV (one supplier's OTIF, the total cost deviation).
- Read the script's warnings: excluded lines and missing inventory belong in the reply.
- Open the HTML and confirm it fits one page. Up to 6 suppliers and 8 materials are shown; the alert box names how many were left out.

### Step 4: Report

Lead with the page's headline, then the two or three items that need a decision; the annex names the orders behind them. Give both file paths. For a PDF, print the HTML at 1056×816 px.

## How the figures are computed

- Only lines whose `fecha_requerida` is on or before the cutoff count.
- A delivery dated after the cutoff had not happened yet at the cutoff: it counts as undelivered.
- **Fill rate**: average, per line, of delivered ÷ ordered (capped at 100%). Averaging per line keeps pieces and cubic meters from mixing.
- **OTIF**: share of lines delivered on or before the date needed and in full.
- **Pendientes**: lines not delivered or delivered short.
- **Cost vs. budget**: actual ÷ budget − 1, using only lines that carry both amounts.
- **Days of inventory**: stock ÷ daily usage. Zero or missing usage reads "No calculable". Beside each material, the first open order for it (any due date), or "sin pedido" when none exists. Materials match by name, ignoring case and outer spaces.
- **Trend**: the same fill rate and OTIF recomputed as of the cutoff minus `--compare-days`, shown in points.

## Traffic-light rules (adjustable)

| Indicator | ● Favorable | ▲ Partial | ■ Unfavorable |
|---|---|---|---|
| Fill rate | ≥ 95% | ≥ 85% | < 85% |
| OTIF | ≥ 90% | ≥ 75% | < 75% |
| Days of inventory | ≥ 10 | ≥ 5 | < 5 |
| Cost vs. budget | ≤ 0% | ≤ +5% | > +5% |

The page prints these rules in its footer and panels, so the reader sees the criterion next to the result. The targets live in `DEFAULT_TARGETS` in `scripts/lib/supply-dashboard.js`.
