import {
  additionalBatchCostKeys,
  costLabels,
  laborLabels,
  type CalculationInput,
  type CalculationMetrics,
} from '@uni-nexus/shared';
import { downloadBlob } from './api';
import { money } from './format';

const resultLabels: Record<keyof CalculationMetrics, string> = {
  investment: 'Total Modal Awal',
  manufacturing: 'Total Biaya Produksi',
  material: 'Biaya Material',
  electricity: 'Biaya Listrik',
  machine: 'Biaya Penyusutan Mesin',
  depreciationPerHour: 'Penyusutan / Jam',
  labor: 'Biaya Tenaga Kerja',
  extra: 'Biaya Tambahan',
  expectedUnits: 'Unit Layak Jual',
  hpp: 'HPP per Unit',
  recommendation: 'Rekomendasi Harga Jual',
  markupPrice: 'Harga dengan Markup',
  marginPrice: 'Harga dengan Target Margin',
  sellingPrice: 'Harga Jual yang Dianalisis',
  sellingFees: 'Biaya Penjualan per Unit',
  profit: 'Estimasi Laba per Unit',
  margin: 'Margin Keuntungan',
  contribution: 'Kontribusi per Unit',
  breakEvenUnits: 'Titik Impas',
  paybackMonths: 'Pengembalian Modal',
  rulePrice: 'Acuan Aturan Harga',
};

export const costResultKeys = ['material', 'labor', 'extra'] as const;
export const legacyCostResultKeys = [
  'material',
  'electricity',
  'machine',
  'labor',
  'extra',
] as const;
export const mainResultKeys = ['hpp', 'manufacturing', 'recommendation'] as const;
export const pricingResultKeys = [
  'expectedUnits',
  'sellingPrice',
  'sellingFees',
  'profit',
  'margin',
  'markupPrice',
  'marginPrice',
  'rulePrice',
] as const;
export const legacyResultKeys = [
  'investment',
  'depreciationPerHour',
  'contribution',
  'breakEvenUnits',
  'paybackMonths',
] as const;

export function resultLabel(key: keyof CalculationMetrics, historical = false) {
  return key === 'labor' && !historical ? 'Jasa Cat' : resultLabels[key];
}

export function resultValue(key: keyof CalculationMetrics, value: string | null) {
  if (value === null) return 'Belum tersedia';
  if (key === 'breakEvenUnits' || key === 'expectedUnits')
    return Number(value).toLocaleString('id-ID', { maximumFractionDigits: 3 }) + ' unit';
  if (key === 'paybackMonths') return Number(value).toLocaleString('id-ID') + ' bulan';
  if (key === 'margin') return Number(value).toLocaleString('id-ID') + '%';
  return money(value);
}

export type CalculationSummary = {
  input: CalculationInput;
  result: CalculationMetrics;
  labels: {
    product?: string;
    material?: string;
    printer?: string;
    profile?: string;
    rule?: string;
    generation?: string;
    filaments?: string[];
  };
};

function exportRows(summary: CalculationSummary): string[][] {
  const { input, result, labels } = summary;
  const historical = input.painting === undefined;
  const resultKeys = historical
    ? [...mainResultKeys, ...legacyCostResultKeys, ...pricingResultKeys, ...legacyResultKeys]
    : [...mainResultKeys, ...costResultKeys, ...pricingResultKeys];
  const inputCosts = historical
    ? (Object.keys(costLabels) as Array<keyof typeof costLabels>)
    : (['materialExtras', ...additionalBatchCostKeys, 'sellingFee'] as const);
  return [
    ['Kalkulasi UNI-NEXUS', input.name],
    ['Metode', input.mode === 'actual' ? 'Aktual' : 'Estimasi'],
    ['Produk terkait', labels.product ?? '—'],
    ['Material', labels.material ?? '—'],
    ['Printer', labels.printer ?? '—'],
    ['Profil cetak', labels.profile ?? '—'],
    ['Aturan harga', labels.rule ?? '—'],
    ['Model 3D', labels.generation ?? '—'],
    ['Jumlah produksi', String(input.produced)],
    ['Unit layak aktual', input.sellable?.toString() ?? '—'],
    ['Tingkat kegagalan estimasi', input.failure + '%'],
    ...resultKeys.map((key) => [resultLabel(key, historical), resultValue(key, result[key])]),
    ...inputCosts.map((key) => [
      costLabels[key],
      key === 'usefulHours' ? input.costs.usefulHours : money(input.costs[key]),
    ]),
    ...(historical
      ? [
          ['Daya printer (W)', input.electricity.watts],
          [
            'Durasi printer (jam:menit)',
            input.electricity.hours + ':' + String(input.electricity.minutes).padStart(2, '0'),
          ],
          ['Tarif per kWh', money(input.electricity.tariff)],
          ['Daya alat tambahan (W)', input.electricity.equipmentWatts],
          ['Durasi alat tambahan (jam)', input.electricity.equipmentHours],
          ['Perkiraan penjualan bulanan', String(input.pricing.monthlyUnits)],
        ]
      : [['Pengecatan', input.painting === null ? 'Tanpa cat' : 'Dicat']]),
    ['Markup', input.pricing.markup + '%'],
    ['Target margin', input.pricing.margin + '%'],
    ['Biaya marketplace', input.pricing.marketplace + '%'],
    ...input.filaments.flatMap((row, index) => [
      ['Roll ' + (index + 1), labels.filaments?.[index] || 'Filamen manual'],
      ['Harga beli roll', row.purchase == null ? '—' : money(row.purchase)],
      ['Berat bersih (g)', row.weight ?? '—'],
      ['Model (g)', row.model],
      ['Support (g)', row.support],
      ['Purge (g)', row.purge],
      ['Sisa / gagal (g)', row.waste],
    ]),
    ...input.labor.flatMap((row) => [
      [laborLabels[row.kind] + ' (jam aktif)', row.hours],
      [laborLabels[row.kind] + ' (tarif per jam)', money(row.rate)],
      [laborLabels[row.kind] + ' (biaya tetap)', money(row.fixed)],
    ]),
  ];
}

const escapeMarkup = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (character) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!,
  );

export function printCalculation(summary: CalculationSummary) {
  const popup = window.open('', '_blank', 'popup');
  if (!popup) throw new Error('Izinkan jendela cetak untuk mengekspor PDF.');
  popup.opener = null;
  const doc = popup.document;
  doc.title = 'Kalkulasi ' + summary.input.name;
  const style = doc.createElement('style');
  style.textContent =
    'body{font:12pt system-ui;color:#222;padding:24px}table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid #ddd;text-align:left;padding:6px}tr{break-inside:avoid}@media print{body{padding:0}thead{display:table-header-group}}';
  doc.head.append(style);
  const title = doc.createElement('h1');
  title.textContent = 'Kalkulasi UNI-NEXUS';
  doc.body.append(title);
  const table = doc.createElement('table');
  for (const [label, value] of exportRows(summary)) {
    const row = table.insertRow();
    row.insertCell().textContent = label ?? '';
    row.insertCell().textContent = value ?? '';
  }
  doc.body.append(table);
  popup.focus();
  popup.print();
}

const utf8 = new TextEncoder();
const crcValues = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
  return value;
});

function zipWorkbook(parts: Record<string, string>) {
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  const directory: Uint8Array<ArrayBuffer>[] = [];
  let offset = 0;
  const encodeHeader = (length: number, fields: [number, number, 2 | 4][]) => {
    const bytes = new Uint8Array(length);
    const view = new DataView(bytes.buffer);
    for (const [at, value, size] of fields) {
      if (size === 2) view.setUint16(at, value, true);
      else view.setUint32(at, value, true);
    }
    return bytes;
  };
  for (const [name, xml] of Object.entries(parts)) {
    const path = utf8.encode(name);
    const bytes = utf8.encode(xml);
    const crc =
      (bytes.reduce((value, byte) => (value >>> 8) ^ crcValues[(value ^ byte) & 255]!, 0xffffffff) ^
        0xffffffff) >>>
      0;
    const local = encodeHeader(30, [
      [0, 0x04034b50, 4],
      [4, 20, 2],
      [12, 33, 2],
      [14, crc, 4],
      [18, bytes.length, 4],
      [22, bytes.length, 4],
      [26, path.length, 2],
    ]);
    const central = encodeHeader(46, [
      [0, 0x02014b50, 4],
      [4, 20, 2],
      [6, 20, 2],
      [14, 33, 2],
      [16, crc, 4],
      [20, bytes.length, 4],
      [24, bytes.length, 4],
      [28, path.length, 2],
      [42, offset, 4],
    ]);
    chunks.push(local, path, bytes);
    directory.push(central, path);
    offset += local.length + path.length + bytes.length;
  }
  const directorySize = directory.reduce((total, chunk) => total + chunk.length, 0);
  const count = Object.keys(parts).length;
  const end = encodeHeader(22, [
    [0, 0x06054b50, 4],
    [8, count, 2],
    [10, count, 2],
    [12, directorySize, 4],
    [16, offset, 4],
  ]);
  return new Blob([...chunks, ...directory, end], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
}

export function exportCalculationWorkbook(summary: CalculationSummary) {
  const office = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const sheet = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const pkg = 'http://schemas.openxmlformats.org/package/2006';
  const rows = exportRows(summary)
    .map(
      (cells, index) =>
        '<row r="' +
        (index + 1) +
        '">' +
        cells
          .map(
            (cell) =>
              '<c t="inlineStr"><is><t xml:space="preserve">' +
              escapeMarkup(cell.replace(/[^\P{Cc}\t\n\r]/gu, '')) +
              '</t></is></c>',
          )
          .join('') +
        '</row>',
    )
    .join('');
  const file = zipWorkbook({
    '[Content_Types].xml':
      '<Types xmlns="' +
      pkg +
      '/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>',
    '_rels/.rels':
      '<Relationships xmlns="' +
      pkg +
      '/relationships"><Relationship Id="rId1" Type="' +
      office +
      '/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    'xl/workbook.xml':
      '<workbook xmlns="' +
      sheet +
      '" xmlns:r="' +
      office +
      '"><sheets><sheet name="Kalkulasi" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels':
      '<Relationships xmlns="' +
      pkg +
      '/relationships"><Relationship Id="rId1" Type="' +
      office +
      '/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/worksheets/sheet1.xml':
      '<worksheet xmlns="' +
      sheet +
      '"><cols><col min="1" max="1" width="36" customWidth="1"/><col min="2" max="2" width="32" customWidth="1"/></cols><sheetData>' +
      rows +
      '</sheetData></worksheet>',
  });
  downloadBlob(file, 'Kalkulasi-' + summary.input.name.replace(/[\\/:*?"<>|]/g, '_') + '.xlsx');
}
