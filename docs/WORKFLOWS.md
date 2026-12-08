# Unified sales and production workflows

## Antarmuka workspace

UNI-NEXUS menggunakan logo yang sudah ada dan font Technique untuk identitas merek.
Teks kerja memakai tumpukan font antarmuka yang ada. Palet dipusatkan di
[`tokens.css`](../apps/admin/src/styles/tokens.css) dan tersedia sebagai variabel CSS
serta token warna Tailwind v4. Berikut warna dasar yang dipertahankan.

| Peran | Warna |
| --- | --- |
| Aksen, aksen gelap, dan aksen muda | `#FAD02C`, `#E5B900`, `#FFF3C4` |
| Hitam dan putih merek | `#111111`, `#FFFFFF` |
| Latar kerja dan panel | `#F4F6F6`, `#FFFFFF` |
| Teks utama, sekunder, dan redup | `#10262B`, `#4C6066`, `#7C8D92` |
| Garis panel dan pemisah | `#E1E7E7`, `#EDF1F1` |
| Sukses, peringatan, galat, dan informasi | `#15803D`, `#B7791F`, `#B3413A`, `#2F5FA8` |

- Sidebar desktop dibuka pada lebar 252 px. Tombol di topbar menciutkan sidebar ke
  68 px atau mengembalikan lebar sebelumnya.
- Seret tepi kanan untuk memilih lebar hingga 320 px. Sidebar beralih ke ikon
  saat lebarnya kurang dari 156 px. Saat kontrol lebar memiliki fokus, gunakan
  panah kiri atau kanan untuk menyesuaikan. Home menciutkan dan End membuka lebar maksimum.
- Lebar dan mode disimpan di browser. Di mode ikon, submenu Pesanan dan Produksi
  terbuka dalam popover. Escape menutup popover.
- Pada lebar 768 px atau kurang, buka navigasi melalui tombol menu di topbar.
  Escape, tombol tutup, atau memilih tautan menutup drawer.
- Tabel dengan banyak kolom dapat digulir di dalam panel. Tampilan layar sempit
  mengikuti lebar konten saat sidebar digeser.

Untuk meninjau lokal, nyalakan MySQL/Laragon dan jalankan `npm.cmd run dev` dari
root repositori. Buka [UNI-NEXUS di localhost](http://localhost:5173). Gunakan
konfigurasi yang sudah ada atau ikuti [panduan setup](../README.md#running-the-app).

### Berkas modernisasi antarmuka

- `apps/admin/src/main.tsx`
- `apps/admin/src/components/public/account-frame.tsx`
- `apps/admin/src/components/resource-form.tsx`
- `apps/admin/src/components/resource-table.tsx`
- `apps/admin/src/components/shell.tsx`
- `apps/admin/src/components/ui.tsx`
- `apps/admin/src/components/workspace-navigation.tsx`
- `apps/admin/src/components/workspace-update-modal.tsx`
- `apps/admin/src/pages/account-status.tsx`
- `apps/admin/src/pages/auth.tsx`
- `apps/admin/src/pages/dashboard.tsx`
- `apps/admin/src/pages/landing.tsx`
- `apps/admin/src/pages/notifications.tsx`
- `apps/admin/src/pages/resources.tsx`
- `apps/admin/src/pages/settings.tsx`
- `apps/admin/src/pages/user-management.tsx`
- `apps/admin/src/styles/global.css`
- `apps/admin/src/styles/tokens.css`
- `apps/admin/src/styles/workspace.css`
- `docs/WORKFLOWS.md`

### Hasil pemeriksaan

- Typecheck, lint, dan build produksi lulus. Vitest melaporkan 521 pengujian lulus.
- Pengujian browser mencakup 49 rute dan tab workspace, empat halaman publik,
  serta 66 pemeriksaan tampilan pada lebar 1920, 1440, 1280, 1024, 768, dan 390 px.
- Pengujian browser memakai data uji untuk login, akses peran, daftar, tambah,
  dan edit pelanggan, kalkulasi HPP produk, serta kondisi memuat dan galat.
  Uji kesiapan API lokal mengonfirmasi koneksi MySQL.
- Pratinjau Google AI Studio dan generasi model 3D melalui penyedia eksternal
  belum diuji untuk perubahan antarmuka ini.

## Purpose

`/app/pesanan` and `/app/produksi` are operational workspaces over the existing
business records. They do not introduce a persisted workflow-stage column or replace
the established request, quotation, order, production, print, QC, packaging, cost, or
audit tables. A user can still open each legacy resource route when a full CRUD form is
needed.

The API derives the stage on every read in
[`stages.ts`](../apps/api/src/modules/workflows/stages.ts). This keeps dashboard cards,
tab counts, list filters, and detail pages consistent with the authoritative statuses.

## Sales workspace

Route: `/app/pesanan` (permission: `read`)

The tabs are `Semua`, `Permintaan Baru`, `Desain`, `Penawaran`, `Siap Produksi`,
`Produksi`, `Penyelesaian`, `Selesai`, and `Dibatalkan`. A row represents either:

- one `custom_requests` lifecycle, including all quotations and orders tied to it; or
- one direct `orders` record whose `custom_request_id` is `NULL`.

This prevents a request-to-order conversion from appearing twice while still retaining
direct/offline orders in the same sales queue. The UI offers customer, order status,
assigned QC and target date. Status and QC filters use the displayed order on grouped
request rows. Legacy API query parameters remain supported. Stage counters show the
workspace totals and pagination shows the number of filtered results.

### Stage precedence

The resolver intentionally evaluates the following rules in order:

1. A completed order is `COMPLETED` even if historic child records contain a failure.
2. A cancelled order, an infeasible/cancelled request without an active order, or a
   declined/expired quotation without an active order is `CANCELLED`.
3. A failed print or QC result `REPRINT` is `PRODUCTION`.
4. Successful prints, QC, or packaging work are `COMPLETION`.
5. Active order/production/print statuses are `PRODUCTION`.
6. An extant order without active production is `READY_FOR_PRODUCTION`.
7. A live quotation is `QUOTATION`; a design task is `DESIGN`; otherwise the request is
   `REQUEST`.

The detail page presents the request, design work, quotation revisions and pricing,
order/payment/shipping information, production/QC/packaging records, HPP, and relevant
audit trail together. Contextual actions link to the existing purpose-built forms, so
their authorization and validation rules remain the source of truth.

## Production workspace

Route: `/app/produksi` (permission: `read`)

Production jobs appear in a single operational queue with tabs for `Perlu Diproses`,
`Antrean Cetak`, `Sedang Dicetak`, `Perlu Perhatian`, `QC`, `Pengemasan`, and `Selesai`.
The resolver uses production-job, print-job, QC, packaging, and parent-order statuses;
failed prints and QC `FAIL`/`REWORK`/`REPRINT` take precedence as `Perlu Perhatian`.
The queue filters by production-job status, assigned operator or QC, and target date.
The order detail accepts QC assignments from active workspace members with production
permission and records completed sellable units separately from print attempts.

## API surface

All endpoints are workspace-scoped and use the existing permission middleware:

| Endpoint                                            | Purpose                                                                       |
| --------------------------------------------------- | ----------------------------------------------------------------------------- |
| `GET /api/v1/workflows/orders`                      | Derived sales rows, counts, filters, sorting, pagination                      |
| `GET /api/v1/workflows/orders/:workflowKey`         | Full request or direct-order workspace detail (`request:<id>` / `order:<id>`) |
| `GET /api/v1/workflows/production`                  | Derived production queue, counts, filters, pagination                         |
| `GET /api/v1/workflows/filter-options`              | Workspace customer and production personnel choices                           |
| `PATCH /api/v1/workflows/production/:id/assignment` | Assign QC and record sellable quantity                                        |
| `GET /api/v1/workflows/catalog`                     | Products with qualifying completed manufacturing                              |
| `POST /api/v1/workflows/pricing/estimate`           | Preview a rule-based quotation price without writing                          |
| `POST /api/v1/workflows/quotations/:id/items`       | Add a priced item to a DRAFT quotation and refresh totals                     |
| `POST /api/v1/workflows/quotations/:id/revision`    | Clone a quotation and its item snapshots as the next DRAFT revision           |
| `POST /api/v1/quotations/:id/convert`               | Idempotently convert an accepted quotation to an order                        |

Queue endpoints use compact relation graphs for the data required to resolve workflow
status. Detail-only records such as files, design assets, price breakdowns, slicing
history, and audit history are read only by the detail endpoint.

## Pricing, snapshots, and revisions

Pricing is calculated server-side by
[`pricing.ts`](../apps/api/src/modules/workflows/pricing.ts). `PER_GRAM` delegates to
the existing money rules, including the minimum price; `FIXED` uses a configured fixed
price; and `CUSTOM` requires an explicit manual unit price. A rule must be active,
within its effective dates, and belong to the current workspace. The material, product,
and variant are validated in that same workspace before an item is created.

When a rule-based item is written, the item stores the billable weight, pricing rule and
material IDs, rule name/type, rate/minimum/design/finishing values, calculation time,
and an auditable price breakdown JSON. These snapshots are immutable historical evidence:
editing a pricing rule later never changes a previously calculated quotation or order.

`POST /workflows/quotations/:id/revision` locks the source quotation, finds the next
revision number for that request, and clones all item and pricing snapshots into a new
`DRAFT` quotation. It writes an audit event. A database unique constraint on
`(custom_request_id, revision_no)` protects the revision sequence.

## Conversion and audit behavior

Converting an accepted quotation runs in one transaction, locks the quotation, returns
an earlier converted order if one exists, and otherwise creates the order with its
quotation/request references and product/variant item references. A normally `QUOTED`
request is advanced to `ACCEPTED` in that same transaction. It creates audit events and
an in-app notification. No production record is fabricated by conversion; production
planning remains an explicit operational action.

Existing generic resource APIs, status validation, stock/material deductions, legacy
links, and audit behavior remain in place. The workflow module only aggregates and
orchestrates them. Automatic scheduling, printer hardware control, and marketplace
delivery synchronization remain out of scope. The current `order_item -> production_job
-> print_job` model is also preserved; multi-order build-plate batching is a future
schema concern and is not introduced by this workflow consolidation.

## Katalog Produk

The catalog is derived from completed production jobs, the latest eligible successful print,
and its passing QC evidence. A qualifying run can activate a linked internal draft product
on production completion. The report groups runs by the existing product ID, keeping one row
per product. Archived products with qualifying history appear as unavailable. A draft with
historical production evidence can be activated through the product's existing status control.
Jobs with explicit sellable quantities contribute those values. For older jobs without counts,
an order item's quantity is used at most once across qualifying runs.

The catalog's HPP column reports recorded HPP v1 from production- or print-linked records
and uses the existing finance permission. Aggregate order-level costs cannot be attributed
automatically to a product in a mixed order. The column displays an unavailable value
when the qualifying runs have no attributable cost.

## Kalkulasi

The calculator uses `/app/kalkulasi` and `/api/v1/calculations`. Choose a product
to prefill the calculation name and default material, then filter saved results by product. Select real
workspace records for products, materials, printers, profiles, stock rolls and pricing
rules. Manual values can be entered as overrides.

Enter filament use and any additional costs for the batch. Select **Tanpa cat** for
zero labor cost or **Dicat** to enter the total painting service cost for that batch.
HPP divides material, painting service, and additional batch costs by sellable units.
An estimate uses attempted units × (1 − expected failure rate). An actual batch uses
the recorded sellable count. Markup and target margin account for percentage and
fixed market fees. The selected pricing rule appears as a separate reference.

The database stores the input, labels, applicable rule and calculated result as a snapshot.
Existing snapshots retain their original totals. Recalculating or duplicating an older
entry uses the current form and asks for a painting fee only if **Dicat** is selected.
Staff of Specialty can calculate HPP and see the calculations they saved in the active workspace.
Finance users can see the workspace's full calculation history, pricing rules and recorded costs.
Updating a product's IDR selling price requires finance and sales permission, a saved
calculation and explicit confirmation. Excel downloads as XLSX. The PDF action opens
a print layout where the browser can save a PDF.

## Generate 3D Model

Generate 3D Model turns text or a reference image into a model using the Gemini API. Configure the backend in
`apps/api/.env`, then restart it.

- Set `GEMINI_API_KEY` to the project's API key from Google AI Studio.
- `GEMINI_GENERATION_MODEL` defaults to `gemini-3.5-flash-lite`. Check the project's tier
  and model limits in [Google AI Studio](https://aistudio.google.com/rate-limit).
- On HTTP 503, generation waits briefly and tries `GEMINI_FALLBACK_MODEL`, which
  defaults to `gemini-3.8-flash`. Set it to an empty value to retry the main model instead.
  If generation still returns HTTP 503, the job waits up to 15 and 45 seconds
  before its next two attempts.

The provider check requests model metadata. Text to 3D takes a description.
Image to 3D accepts one PNG, JPEG, or WebP file with optional notes. The upload limit
is 6 MiB or the configured API limit, whichever is lower. The backend saves
the reference in workspace-scoped storage and sends it to Gemini at generation time.
Gemini estimates the proportions, colors, and unseen sides of the main object.

The backend validates the plan, builds the GLB, and stores it in the workspace.
The result uses up to 28 geometric shapes, so individual pieces may overlap.
The mesh report helps inspect the result before export.

Staff of Specialty can submit jobs, retry eligible failures, and open or download
their own models in the current workspace. Design permission grants access to
workspace generation history and the existing design and order-linking actions.
Completed models in stored history can be opened and downloaded through the same page.

See the [Gemini Structured Outputs guide](https://aistudio.google.com/docs/structured-output).

The original GLB preserves embedded materials and textures. Standard OBJ and STL
exports contain scaled geometry in millimeters. The mesh report checks open edges,
non-manifold edges, degenerate faces, winding and connected components. Compressed
or unsupported geometry can still be downloaded as the original GLB. Automated
repair and 3MF export are outside this implementation. Use a slicer for print setup.

## Local execution

After applying the migration in [Database](DATABASE.md), run from the repository root:

```powershell
npm.cmd install
npm.cmd run db:generate
npm.cmd run dev
```

Open `http://127.0.0.1:5173`. When a Windows environment cannot start the TypeScript
watcher, run `npm.cmd run build`, then start the compiled API with
`npm.cmd run start -w @uni-nexus/api` and the frontend with
`npm.cmd run dev -w @uni-nexus/admin` in separate terminals.

## Implementation files

- Admin routing and navigation: `apps/admin/src/main.tsx`, `components/shell.tsx`
  and `styles/global.css` under `apps/admin/src`.
- Admin workspaces: `pages/workflows.tsx`, `pages/catalog.tsx`, `pages/calculations.tsx`,
  `pages/generate-3d.tsx`, `pages/resources.tsx` and `components/model-viewer.tsx`
  under `apps/admin/src`.
- Admin infrastructure: `apps/admin/src/lib/api.ts`, `calculation-export.ts`,
  `format.ts` and `resources.ts`.
- API: `apps/api/src/modules/workflows/{router,service,operations,catalog}.ts`,
  `apps/api/src/modules/costing/calculation{,-router}.ts`,
  `apps/api/src/modules/generation/{router,providers,jobs,mesh}.ts`,
  `apps/api/src/modules/resources/router.ts`, `apps/api/src/services/{catalog-eligibility,workflow-sync}.ts`,
  `apps/api/src/services/{status,storage,storage.test}.ts`, `apps/api/src/config/env.ts`,
  `apps/api/src/lib/errors.ts` and `apps/api/src/server.ts`.
- Shared contracts and tests: `packages/shared/src/{calculation,index}.ts`
  and the `calculation.test.ts`, `catalog.test.ts` and `mesh.test.ts` files beside their API modules.
- Database and dependencies: `apps/api/prisma/schema.prisma`,
  `docs/migrations/2026-12-production-workspace.sql`, `apps/api/.env.example`,
  `apps/api/package.json` and `package-lock.json`.
