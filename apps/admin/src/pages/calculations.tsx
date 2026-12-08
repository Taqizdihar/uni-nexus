import { useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Calculator, Copy, Download, Plus, Trash2 } from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  additionalBatchCostKeys,
  batchCalculationInput,
  costLabels,
  type CalculationInput,
  type CalculationMetrics,
} from '@uni-nexus/shared';
import { AccountActionModal } from '../components/account-action-modal';
import { EmptyState, ErrorState, PageHeader, Spinner, useToast } from '../components/ui';
import { ApiError, api, body, message, type Envelope, type Page } from '../lib/api';
import { useAuth } from '../lib/auth';
import {
  costResultKeys,
  exportCalculationWorkbook,
  legacyCostResultKeys,
  legacyResultKeys,
  mainResultKeys,
  pricingResultKeys,
  printCalculation,
  resultLabel,
  resultValue,
  type CalculationSummary,
} from '../lib/calculation-export';
import { money } from '../lib/format';
import '../styles/calculations.css';

type Named = { id: string; name: string };
type Options = {
  products: Array<Named & { product_code: string | null; default_material_id: string | null }>;
  materials: Array<Named & { material_type: string }>;
  printers: Named[];
  profiles: Array<
    Named & {
      printer_id: string | null;
      material_id: string | null;
    }
  >;
  rules: Array<
    Named & { rule_type: string; material_id: string | null; product_id: string | null }
  >;
  spools: Array<{
    id: string;
    material_id: string;
    materials: { name: string };
    spool_code: string | null;
    brand: string | null;
    color_name: string | null;
    purchase_price: string;
    initial_weight_gram: string;
  }>;
  generation: (Named & { product_id: string | null }) | null;
  canViewFinance: boolean;
  canApply: boolean;
};
type HistoryRow = {
  id: string;
  name: string;
  product_id: string | null;
  created_at: string;
  input_snapshot: Pick<CalculationSummary, 'input' | 'labels'>;
  result_snapshot: CalculationMetrics;
  users?: { full_name: string } | null;
};
type RecordedCosts = {
  actualHpp: string;
  estimatedHpp: string | null;
  filamentCost: string;
  designCost: string;
  paintCost: string;
  wasteCost: string;
  packagingCost: string;
};
const blankFilament: CalculationInput['filaments'][number] = {
  spoolId: null,
  materialId: null,
  color: '',
  purchase: null,
  weight: null,
  model: '0',
  support: '0',
  purge: '0',
  waste: '0',
};

function initial(options: Options): CalculationInput {
  const product = options.products.find((row) => row.id === options.generation?.product_id);
  return batchCalculationInput({
    name: product?.name ?? options.generation?.name ?? '',
    productId: product?.id ?? null,
    generationId: options.generation?.id ?? null,
    materialId: product?.default_material_id ?? null,
    printerId: null,
    profileId: null,
    ruleId: null,
    mode: 'estimated',
    produced: 1,
    sellable: null,
    failure: '0',
    filaments: [{ ...blankFilament }],
    costs: {
      maintenance: '0',
      spareParts: '0',
      nozzle: '0',
      buildPlate: '0',
      materialExtras: '0',
      packageMaterials: '0',
      finishingMaterials: '0',
      overhead: '0',
      otherManufacturing: '0',
      sellingFee: '0',
    },
    painting: null,
    pricing: {
      strategy: 'margin',
      markup: '0',
      margin: '0',
      marketplace: '0',
      sellingPrice: null,
    },
  });
}

function NumberField({
  label,
  value,
  onChange,
  whole = false,
  max,
  required,
}: {
  label: string;
  value: string | number | null;
  onChange: (value: string) => void;
  whole?: boolean;
  max?: number;
  required?: boolean;
}) {
  return (
    <label className="field">
      <span>{label}</span>
      <input
        type="number"
        min="0"
        max={max}
        required={required}
        step={whole ? '1' : '0.0001'}
        value={value ?? ''}
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  );
}

function Choice({
  label,
  value,
  onChange,
  options,
  placeholder = 'Pilih jika ada',
}: {
  label: string;
  value: string | null;
  onChange: (value: string | null) => void;
  options: Named[];
  placeholder?: string;
}) {
  return (
    <label className="field">
      <span>{label}</span>
      <select value={value ?? ''} onChange={(event) => onChange(event.target.value || null)}>
        <option value="">{placeholder}</option>
        {value && !options.some((option) => option.id === value) && (
          <option value={value}>Referensi tersimpan</option>
        )}
        {options.map((option) => (
          <option key={option.id} value={option.id}>
            {option.name}
          </option>
        ))}
      </select>
    </label>
  );
}

function Fields({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="panel calculation-section">
      <h2>{title}</h2>
      {children}
    </section>
  );
}

function CalculationResult({
  summary,
  actions,
}: {
  summary: CalculationSummary;
  actions: ReactNode;
}) {
  const { input, result, labels } = summary;
  const historical = input.painting === undefined;
  const components = historical ? legacyCostResultKeys : costResultKeys;
  const pricing = historical
    ? [...pricingResultKeys, ...legacyResultKeys]
    : pricingResultKeys.filter((key) => key !== 'rulePrice' || result.rulePrice !== null);
  const total = Number(result.manufacturing);
  return (
    <section className="panel calculation-section" aria-labelledby="calculation-result-heading">
      <div className="calculation-section-heading">
        <div>
          <h2 id="calculation-result-heading">Hasil Kalkulasi</h2>
          {labels.product && <p className="helper-note">{labels.product}</p>}
        </div>
        <div className="calculation-actions">{actions}</div>
      </div>
      {historical && (
        <p className="calculation-history-note">
          Hasil lama memakai komponen biaya sebelumnya. Hitung ulang untuk melihat HPP sesuai biaya
          pada formulir saat ini.
        </p>
      )}
      <dl className="calculation-metrics">
        {mainResultKeys.map((key) => (
          <div key={key} className={key === 'hpp' ? 'metric-card emphasized' : 'metric-card'}>
            <dt>{resultLabel(key)}</dt>
            <dd>{resultValue(key, result[key])}</dd>
          </div>
        ))}
      </dl>
      <div className="calculation-result-grid">
        <div>
          <h3>Biaya Produksi</h3>
          <dl className="calculation-chart">
            {components.map((key) => (
              <div key={key}>
                <dt>{resultLabel(key, historical)}</dt>
                <dd>{money(result[key])}</dd>
                <progress max={total || 1} value={Number(result[key])} aria-hidden="true" />
              </div>
            ))}
          </dl>
        </div>
        <div>
          <h3>Rincian Harga Jual</h3>
          <dl className="calculation-result-list">
            {pricing.map((key) => (
              <div key={key}>
                <dt>{resultLabel(key)}</dt>
                <dd>{resultValue(key, result[key])}</dd>
              </div>
            ))}
          </dl>
        </div>
      </div>
    </section>
  );
}

function RecordedCostSummary({ workspace }: { workspace: string }) {
  const query = useQuery({
    queryKey: ['costs-summary', workspace],
    queryFn: async () => (await api<Envelope<RecordedCosts>>('/costs/summary', { workspace })).data,
  });
  return (
    <section className="panel calculation-section">
      <div className="panel-heading">
        <h2>Biaya Produksi Tercatat</h2>
        <Link className="button secondary small" to="/app/production-costs">
          Buka Rincian Biaya
        </Link>
      </div>
      {query.isPending ? (
        <Spinner />
      ) : query.isError ? (
        <ErrorState error={query.error} />
      ) : (
        <dl className="calculation-metrics">
          {[
            ['HPP Aktual', query.data.actualHpp],
            ['Estimasi HPP', query.data.estimatedHpp],
            ['Filamen', query.data.filamentCost],
            ['Desain', query.data.designCost],
            ['Cat', query.data.paintCost],
            ['Sisa Filamen', query.data.wasteCost],
            ['Pengemasan', query.data.packagingCost],
          ].map(([label, amount]) => (
            <div className="metric-card" key={label}>
              <dt>{label}</dt>
              <dd>{amount == null ? '—' : money(amount)}</dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}

function CalculationWorkbench({ options, workspace }: { options: Options; workspace: string }) {
  const [form, setForm] = useState(() => initial(options));
  const [preview, setPreview] = useState<{
    key: string;
    summary: CalculationSummary;
    saved?: HistoryRow;
  }>();
  const [confirm, setConfirm] = useState<HistoryRow>();
  const [historyPage, setHistoryPage] = useState(1);
  const [historyProduct, setHistoryProduct] = useState(form.productId);
  const productOptions = options.products.map((product) => ({
    id: product.id,
    name: product.product_code ? product.name + ' · ' + product.product_code : product.name,
  }));
  const client = useQueryClient();
  const toast = useToast();
  const history = useQuery({
    queryKey: ['calculations', workspace, historyPage, historyProduct],
    queryFn: () => {
      const params = new URLSearchParams({ page: String(historyPage) });
      if (historyProduct) params.set('product', historyProduct);
      return api<Page<HistoryRow>>('/calculations?' + params, { workspace });
    },
  });
  const formKey = JSON.stringify(form);
  const active = preview?.key === formKey ? preview : undefined;
  const update = (patch: Partial<CalculationInput>) =>
    setForm((previous) => ({ ...previous, ...patch }));
  const updateCost = (key: keyof CalculationInput['costs'], value: string) =>
    setForm((previous) => ({ ...previous, costs: { ...previous.costs, [key]: value || '0' } }));
  const price = (patch: Partial<CalculationInput['pricing']>) =>
    setForm((previous) => ({ ...previous, pricing: { ...previous.pricing, ...patch } }));
  const updateSpool = (index: number, patch: Partial<CalculationInput['filaments'][number]>) =>
    setForm((previous) => ({
      ...previous,
      filaments: previous.filaments.map((row, current) =>
        current === index ? { ...row, ...patch } : row,
      ),
    }));
  const calculate = useMutation({
    mutationFn: (draft: CalculationInput) =>
      api<Envelope<CalculationSummary>>('/calculations/preview', {
        workspace,
        method: 'POST',
        body: body(draft),
      }),
    onSuccess: ({ data }, draft) => setPreview({ key: JSON.stringify(draft), summary: data }),
  });
  const save = useMutation({
    mutationFn: (draft: CalculationInput) =>
      api<Envelope<HistoryRow>>('/calculations', { workspace, method: 'POST', body: body(draft) }),
    onSuccess: async ({ data }, draft) => {
      setPreview({
        key: JSON.stringify(draft),
        summary: { ...data.input_snapshot, result: data.result_snapshot },
        saved: data,
      });
      await client.invalidateQueries({ queryKey: ['calculations', workspace] });
      toast('Kalkulasi disimpan.');
    },
  });
  const apply = useMutation({
    mutationFn: (record: HistoryRow) =>
      api('/calculations/' + record.id + '/apply-price', {
        workspace,
        method: 'POST',
        body: body({ confirmed: true, price: record.result_snapshot.sellingPrice }),
      }),
    onSuccess: async () => {
      setConfirm(undefined);
      await client.invalidateQueries({ queryKey: ['production-catalog', workspace] });
      toast('Harga jual produk diperbarui.');
    },
  });
  const requestError = calculate.error ?? save.error;
  const processing = calculate.isPending || save.isPending;
  const duplicate = (source: CalculationInput) => {
    setPreview(undefined);
    setForm(batchCalculationInput({ ...source, name: ('Salinan ' + source.name).slice(0, 180) }));
    calculate.reset();
    save.reset();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };
  const open = (row: HistoryRow) => {
    const draft = batchCalculationInput(row.input_snapshot.input);
    setForm(draft);
    setPreview({
      key: JSON.stringify(draft),
      summary: { ...row.input_snapshot, result: row.result_snapshot },
      saved: row,
    });
    calculate.reset();
    save.reset();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };
  const download = (format: 'pdf' | 'excel') => {
    if (!active) return;
    try {
      if (format === 'pdf') printCalculation(active.summary);
      else exportCalculationWorkbook(active.summary);
    } catch (error) {
      toast(message(error), true);
    }
  };
  return (
    <div className="calculation-page">
      <PageHeader
        title="Kalkulasi"
        eyebrow="KEUANGAN"
        description="Hitung HPP per unit dari biaya satu batch cetak."
      />
      <form
        className="calculation-form"
        onSubmit={(event) => {
          event.preventDefault();
          save.reset();
          calculate.mutate(form);
        }}
      >
        <Fields title="Informasi Produk">
          <div className="calculation-grid calculation-product-grid">
            <Choice
              label="Produk"
              value={form.productId}
              options={productOptions}
              placeholder="Pilih produk"
              onChange={(id) => {
                const product = options.products.find((row) => row.id === id);
                const previous = options.products.find((row) => row.id === form.productId);
                const materialId = id ? (product?.default_material_id ?? null) : form.materialId;
                update({
                  productId: id,
                  name:
                    !form.name || form.name === previous?.name ? (product?.name ?? '') : form.name,
                  materialId,
                  profileId: materialId === form.materialId ? form.profileId : null,
                  generationId: form.productId && form.productId !== id ? null : form.generationId,
                  ruleId: null,
                });
                setHistoryProduct(id);
                setHistoryPage(1);
              }}
            />
            <label className="field">
              <span>Nama Kalkulasi</span>
              <input
                required
                maxLength={180}
                value={form.name}
                title={form.name || undefined}
                onChange={(event) => update({ name: event.target.value })}
              />
            </label>
          </div>
          <div className="calculation-grid">
            <Choice
              label="Jenis Material"
              value={form.materialId}
              options={options.materials}
              onChange={(id) => update({ materialId: id, profileId: null, ruleId: null })}
            />
            <Choice
              label="Printer"
              value={form.printerId}
              options={options.printers}
              onChange={(id) => update({ printerId: id, profileId: null })}
            />
            <Choice
              label="Profil Cetak"
              value={form.profileId}
              options={options.profiles.filter(
                (row) =>
                  (!form.printerId || !row.printer_id || row.printer_id === form.printerId) &&
                  (!form.materialId || !row.material_id || row.material_id === form.materialId),
              )}
              onChange={(id) => {
                const profile = options.profiles.find((row) => row.id === id);
                update({
                  profileId: id,
                  printerId: form.printerId ?? profile?.printer_id ?? null,
                  materialId: form.materialId ?? profile?.material_id ?? null,
                });
              }}
            />
            <label className="field">
              <span>Jenis Kalkulasi</span>
              <select
                value={form.mode}
                onChange={(event) => {
                  const mode = event.target.value as CalculationInput['mode'];
                  update({ mode, sellable: mode === 'actual' ? form.produced : null });
                }}
              >
                <option value="estimated">Estimasi</option>
                <option value="actual">Aktual</option>
              </select>
            </label>
            <NumberField
              label="Jumlah Unit Produksi"
              whole
              max={1_000_000}
              value={form.produced}
              onChange={(value) => update({ produced: Number(value) })}
            />
            {form.mode === 'actual' ? (
              <NumberField
                label="Jumlah Unit Layak Jual"
                whole
                max={form.produced}
                value={form.sellable}
                onChange={(value) => update({ sellable: value === '' ? null : Number(value) })}
              />
            ) : (
              <NumberField
                label="Perkiraan Kegagalan (%)"
                max={100}
                value={form.failure}
                onChange={(value) => update({ failure: value || '0' })}
              />
            )}
            {form.generationId && (
              <p className="calculation-note">
                Model 3D terkait{' '}
                <strong>{options.generation?.name ?? '#' + form.generationId}</strong>
              </p>
            )}
          </div>
        </Fields>

        <Fields title="Biaya Material">
          <p className="helper-note">Catat pemakaian setiap roll untuk seluruh batch cetak.</p>
          {form.filaments.map((row, index) => (
            <div className="calculation-roll" key={index}>
              <div className="calculation-roll-heading">
                <h3>Roll {index + 1}</h3>
                <button
                  type="button"
                  className="button secondary small"
                  aria-label={'Hapus roll ' + (index + 1)}
                  onClick={() =>
                    update({ filaments: form.filaments.filter((_, number) => number !== index) })
                  }
                >
                  <Trash2 size={15} />
                  Hapus
                </button>
              </div>
              <div className="calculation-grid">
                <Choice
                  label="Roll dari Stok"
                  value={row.spoolId}
                  options={options.spools.map((spool) => ({
                    id: spool.id,
                    name: [spool.materials.name, spool.brand, spool.color_name, spool.spool_code]
                      .filter(Boolean)
                      .join(' · '),
                  }))}
                  onChange={(id) => {
                    const spool = options.spools.find((item) => item.id === id);
                    updateSpool(index, {
                      spoolId: id,
                      materialId: spool?.material_id ?? null,
                      color: spool?.color_name ?? '',
                      purchase: spool?.purchase_price ?? null,
                      weight: spool?.initial_weight_gram ?? null,
                    });
                  }}
                />
                <Choice
                  label="Material Filamen"
                  value={row.materialId}
                  options={options.materials}
                  onChange={(id) => updateSpool(index, { materialId: id, spoolId: null })}
                />
                <label className="field">
                  <span>Warna</span>
                  <input
                    maxLength={100}
                    value={row.color}
                    onChange={(event) => updateSpool(index, { color: event.target.value })}
                  />
                </label>
                <NumberField
                  label="Harga Beli Roll (Rp)"
                  value={row.purchase}
                  onChange={(value) => updateSpool(index, { purchase: value || null })}
                />
                <NumberField
                  label="Berat Bersih Roll (g)"
                  value={row.weight}
                  onChange={(value) => updateSpool(index, { weight: value || null })}
                />
                {(
                  [
                    ['model', 'Berat Model'],
                    ['support', 'Berat Support'],
                    ['purge', 'Berat Purge'],
                    ['waste', 'Berat Sisa / Gagal'],
                  ] as const
                ).map(([key, label]) => (
                  <NumberField
                    key={key}
                    label={label + ' (g)'}
                    value={row[key]}
                    onChange={(value) => updateSpool(index, { [key]: value || '0' })}
                  />
                ))}
              </div>
            </div>
          ))}
          <div className="calculation-material-footer">
            <button
              type="button"
              className="button secondary small"
              disabled={form.filaments.length >= 30}
              onClick={() =>
                update({
                  filaments: [...form.filaments, { ...blankFilament, materialId: form.materialId }],
                })
              }
            >
              <Plus size={16} />
              Tambah Roll
            </button>
            <NumberField
              label="Material Tambahan (Rp)"
              value={form.costs.materialExtras}
              onChange={(value) => updateCost('materialExtras', value)}
            />
          </div>
        </Fields>

        <Fields title="Jasa Cat">
          <div className="calculation-paint">
            <fieldset className="calculation-paint-options">
              <legend>Kebutuhan Pengecatan</legend>
              <label>
                <input
                  type="radio"
                  name="painting"
                  checked={form.painting == null}
                  onChange={() => update({ painting: null })}
                />
                Tanpa cat
              </label>
              <label>
                <input
                  type="radio"
                  name="painting"
                  checked={form.painting != null}
                  onChange={() => update({ painting: '' })}
                />
                Dicat
              </label>
            </fieldset>
            {form.painting != null && (
              <NumberField
                label="Total Jasa Cat per Batch (Rp)"
                required
                value={form.painting}
                onChange={(value) => update({ painting: value })}
              />
            )}
          </div>
        </Fields>

        <Fields title="Biaya Tambahan">
          <div className="calculation-grid">
            {additionalBatchCostKeys.map((key) => (
              <NumberField
                key={key}
                label={costLabels[key] + ' (Rp)'}
                value={form.costs[key]}
                onChange={(value) => updateCost(key, value)}
              />
            ))}
          </div>
        </Fields>

        <Fields title="Harga Jual">
          <div className="calculation-grid">
            {options.canViewFinance && (
              <Choice
                label="Aturan Harga (Acuan)"
                value={form.ruleId}
                options={options.rules.filter(
                  (rule) =>
                    (!rule.material_id || rule.material_id === form.materialId) &&
                    (!rule.product_id || rule.product_id === form.productId),
                )}
                onChange={(id) => update({ ruleId: id })}
              />
            )}
            <label className="field">
              <span>Strategi Harga</span>
              <select
                value={form.pricing.strategy}
                onChange={(event) =>
                  price({ strategy: event.target.value as CalculationInput['pricing']['strategy'] })
                }
              >
                <option value="margin">Target Margin</option>
                <option value="markup">Markup</option>
              </select>
            </label>
            <NumberField
              label="Markup (%)"
              value={form.pricing.markup}
              onChange={(value) => price({ markup: value || '0' })}
            />
            <NumberField
              label="Target Margin (%)"
              max={100}
              value={form.pricing.margin}
              onChange={(value) => price({ margin: value || '0' })}
            />
            <NumberField
              label="Biaya Marketplace (%)"
              max={100}
              value={form.pricing.marketplace}
              onChange={(value) => price({ marketplace: value || '0' })}
            />
            <NumberField
              label="Biaya Penjualan Tetap per Unit (Rp)"
              value={form.costs.sellingFee}
              onChange={(value) => updateCost('sellingFee', value)}
            />
            <NumberField
              label="Harga Jual Manual (Rp)"
              value={form.pricing.sellingPrice}
              onChange={(value) => price({ sellingPrice: value || null })}
            />
          </div>
        </Fields>

        {requestError && (
          <div role="alert" className="field-error">
            {message(requestError)}
            {requestError instanceof ApiError && Array.isArray(requestError.details) && (
              <ul>
                {requestError.details.map(
                  (detail: { path: string; message: string }, index: number) => (
                    <li key={index}>{detail.message}</li>
                  ),
                )}
              </ul>
            )}
          </div>
        )}
        <div className="calculation-actions calculation-form-actions">
          <button className="button primary" disabled={processing}>
            <Calculator size={16} />
            Hitung HPP
          </button>
          <button
            type="button"
            className="button secondary"
            disabled={processing || !form.name.trim()}
            onClick={(event) => {
              if (event.currentTarget.form?.reportValidity()) {
                calculate.reset();
                save.mutate(form);
              }
            }}
          >
            Simpan Kalkulasi
          </button>
          <button
            type="button"
            className="button secondary"
            disabled={processing}
            onClick={() => {
              const next = initial(options);
              setForm(next);
              setHistoryProduct(next.productId);
              setHistoryPage(1);
              setPreview(undefined);
              calculate.reset();
              save.reset();
            }}
          >
            Atur Ulang
          </button>
        </div>
      </form>
      {active && (
        <CalculationResult
          summary={active.summary}
          actions={
            <>
              <button
                type="button"
                className="button secondary small"
                onClick={() => duplicate(active.summary.input)}
              >
                <Copy size={16} />
                Duplikat
              </button>
              <button
                type="button"
                className="button secondary small"
                onClick={() => download('pdf')}
              >
                <Download size={16} />
                Ekspor PDF
              </button>
              <button
                type="button"
                className="button secondary small"
                onClick={() => download('excel')}
              >
                <Download size={16} />
                Ekspor Excel
              </button>
              {options.canApply &&
                active.saved?.product_id &&
                Number(active.saved.result_snapshot.sellingPrice) > 0 && (
                  <button
                    type="button"
                    className="button secondary small"
                    onClick={() => {
                      apply.reset();
                      setConfirm(active.saved);
                    }}
                  >
                    Terapkan Harga ke Produk
                  </button>
                )}
            </>
          }
        />
      )}
      <section className="panel calculation-section">
        <div className="calculation-section-heading calculation-history-heading">
          <h2 id="calculation-history-heading">Riwayat Kalkulasi</h2>
          <Choice
            label="Filter Produk"
            value={historyProduct}
            options={productOptions}
            placeholder="Semua produk"
            onChange={(id) => {
              setHistoryProduct(id);
              setHistoryPage(1);
            }}
          />
        </div>
        {history.isPending ? (
          <Spinner />
        ) : history.isError ? (
          <ErrorState error={history.error} retry={() => void history.refetch()} />
        ) : history.data.meta.total === 0 ? (
          <EmptyState
            title={
              historyProduct
                ? 'Belum ada kalkulasi untuk produk ini'
                : 'Belum ada kalkulasi tersimpan'
            }
            description="Simpan hasil kalkulasi untuk membandingkan biaya dan harga dari waktu ke waktu."
          />
        ) : (
          <>
            <div
              className="workbench-table"
              tabIndex={0}
              role="region"
              aria-labelledby="calculation-history-heading"
            >
              <table>
                <thead>
                  <tr>
                    {[
                      'Kalkulasi',
                      'Produk',
                      'Tanggal',
                      'HPP',
                      'Harga Jual',
                      'Laba',
                      'Dibuat Oleh',
                      '',
                    ].map((label) => (
                      <th key={label} scope="col">
                        {label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {history.data.data.map((row) => (
                    <tr key={row.id}>
                      <td>
                        <strong>{row.name}</strong>
                      </td>
                      <td>{row.input_snapshot.labels.product ?? '—'}</td>
                      <td>{new Date(row.created_at).toLocaleDateString('id-ID')}</td>
                      <td>{resultValue('hpp', row.result_snapshot.hpp)}</td>
                      <td>{resultValue('sellingPrice', row.result_snapshot.sellingPrice)}</td>
                      <td>{resultValue('profit', row.result_snapshot.profit)}</td>
                      <td>{row.users?.full_name ?? '—'}</td>
                      <td>
                        <button className="button secondary small" onClick={() => open(row)}>
                          Buka
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {history.data.meta.totalPages > 1 && (
              <div className="workbench-pagination">
                <button
                  className="button secondary small"
                  disabled={historyPage <= 1}
                  onClick={() => setHistoryPage(historyPage - 1)}
                >
                  Sebelumnya
                </button>
                <span>
                  Halaman {historyPage} dari {history.data.meta.totalPages}
                </span>
                <button
                  className="button secondary small"
                  disabled={historyPage >= history.data.meta.totalPages}
                  onClick={() => setHistoryPage(historyPage + 1)}
                >
                  Berikutnya
                </button>
              </div>
            )}
          </>
        )}
      </section>
      {options.canViewFinance && <RecordedCostSummary workspace={workspace} />}
      {confirm && (
        <AccountActionModal
          title="Terapkan harga jual ke produk?"
          confirmLabel="Terapkan Harga"
          confirmTone="primary"
          showReason={false}
          busy={apply.isPending}
          error={apply.isError ? message(apply.error) : undefined}
          onClose={() => setConfirm(undefined)}
          onConfirm={() => apply.mutate(confirm)}
        >
          <p>
            Harga jual <strong>{confirm.input_snapshot.labels.product ?? confirm.name}</strong> akan
            diubah menjadi <strong>{money(confirm.result_snapshot.sellingPrice)}</strong>.
          </p>
        </AccountActionModal>
      )}
    </div>
  );
}

export function Calculations() {
  const { workspace } = useAuth();
  const [params] = useSearchParams();
  const generation = params.get('model');
  const query = useQuery({
    queryKey: ['calculation-options', workspace!.id, generation],
    queryFn: async () =>
      (
        await api<Envelope<Options>>(
          '/calculations/options' +
            (generation ? '?generation=' + encodeURIComponent(generation) : ''),
          { workspace: workspace!.id },
        )
      ).data,
  });
  if (query.isPending) return <Spinner />;
  if (query.error instanceof ApiError && query.error.code === 'FORBIDDEN')
    return (
      <>
        <PageHeader title="Kalkulasi" eyebrow="KEUANGAN" />
        <EmptyState
          title="Akses kalkulasi dibatasi"
          description="Hubungi pengelola ruang kerja jika kamu perlu menghitung HPP produk."
        />
      </>
    );
  if (query.isError) return <ErrorState error={query.error} retry={() => void query.refetch()} />;
  return (
    <CalculationWorkbench
      key={JSON.stringify([workspace!.id, generation])}
      options={query.data}
      workspace={workspace!.id}
    />
  );
}
