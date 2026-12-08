import { z } from 'zod';

export const laborLabels = {
  design: 'Desain',
  preparation: 'Persiapan Model',
  slicing: 'Slicing',
  operation: 'Operator',
  qc: 'Kontrol Kualitas',
  finishing: 'Finishing',
  packaging: 'Pengemasan',
} as const;
export const costLabels = {
  purchase: 'Harga Beli Printer',
  equipment: 'Peralatan Pendukung',
  investment: 'Investasi Tambahan',
  residual: 'Nilai Residu Printer',
  usefulHours: 'Umur Ekonomis (jam)',
  maintenance: 'Alokasi Perawatan',
  spareParts: 'Suku Cadang',
  nozzle: 'Nozzle',
  buildPlate: 'Build Plate',
  materialExtras: 'Material Tambahan',
  packageMaterials: 'Bahan Pengemasan',
  finishingMaterials: 'Perekat dan Bahan Finishing',
  overhead: 'Overhead Produksi',
  otherManufacturing: 'Biaya Produksi Lainnya',
  sellingFee: 'Biaya Penjualan Tetap / Unit',
} as const;

export const additionalBatchCostKeys = [
  'maintenance',
  'spareParts',
  'nozzle',
  'buildPlate',
  'packageMaterials',
  'finishingMaterials',
  'overhead',
  'otherManufacturing',
] as const;

const legacyCapitalCosts = {
  purchase: '0',
  equipment: '0',
  investment: '0',
  residual: '0',
  usefulHours: '0',
};

const numeric = z
  .string()
  .trim()
  .regex(/^\d{1,12}(?:\.\d{1,4})?$/, 'Masukkan angka nonnegatif yang valid.');
const amount = numeric.default('0');
const percentage = numeric
  .refine((value) => Number(value) <= 100, 'Persentase harus antara 0 dan 100.')
  .default('0');
const reference = z
  .string()
  .regex(/^[1-9]\d{0,19}$/, 'Pilihan tidak valid.')
  .refine((id) => BigInt(id) <= 18446744073709551615n, 'Pilihan tidak valid.')
  .nullable()
  .default(null);

export const calculationSchema = z
  .object({
    name: z.string().trim().min(1, 'Nama produk atau kalkulasi wajib diisi.').max(180),
    productId: reference,
    generationId: reference,
    materialId: reference,
    printerId: reference,
    profileId: reference,
    ruleId: reference,
    mode: z.enum(['actual', 'estimated']),
    produced: z.number().int().min(1).max(1_000_000),
    sellable: z.number().int().min(0).max(1_000_000).nullable(),
    failure: percentage,
    filaments: z
      .array(
        z
          .object({
            spoolId: reference,
            materialId: reference,
            color: z.string().trim().max(100).default(''),
            purchase: numeric.nullable(),
            weight: numeric.nullable(),
            model: amount,
            support: amount,
            purge: amount,
            waste: amount,
          })
          .strict(),
      )
      .max(30),
    electricity: z
      .object({
        watts: amount,
        hours: amount,
        minutes: z.number().int().min(0).max(59),
        tariff: amount,
        equipmentWatts: amount,
        equipmentHours: amount,
      })
      .strict(),
    costs: z
      .object({
        purchase: amount,
        equipment: amount,
        investment: amount,
        residual: amount,
        usefulHours: amount,
        maintenance: amount,
        spareParts: amount,
        nozzle: amount,
        buildPlate: amount,
        materialExtras: amount,
        packageMaterials: amount,
        finishingMaterials: amount,
        overhead: amount,
        otherManufacturing: amount,
        sellingFee: amount,
      })
      .strict(),
    painting: numeric.nullable().optional(),
    labor: z
      .array(
        z
          .object({
            kind: z.enum(
              Object.keys(laborLabels) as [
                keyof typeof laborLabels,
                ...Array<keyof typeof laborLabels>,
              ],
            ),
            hours: amount,
            rate: amount,
            fixed: amount,
          })
          .strict(),
      )
      .max(7),
    pricing: z
      .object({
        strategy: z.enum(['markup', 'margin']),
        markup: amount,
        margin: percentage,
        marketplace: percentage,
        sellingPrice: numeric.nullable(),
        monthlyUnits: z.number().int().min(0).max(1_000_000),
      })
      .strict(),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.mode === 'actual' && (value.sellable == null || value.sellable > value.produced))
      context.addIssue({
        code: 'custom',
        path: ['sellable'],
        message: 'Jumlah unit layak jual harus di antara nol dan jumlah produksi.',
      });
    if (value.mode === 'estimated' && value.sellable !== null)
      context.addIssue({
        code: 'custom',
        path: ['sellable'],
        message: 'Untuk estimasi, masukkan tingkat kegagalan guna menghitung unit layak jual.',
      });
    if (Number(value.costs.residual) > Number(value.costs.purchase))
      context.addIssue({
        code: 'custom',
        path: ['costs', 'residual'],
        message: 'Nilai residu tidak boleh melebihi harga beli printer.',
      });
    if (new Set(value.labor.map((row) => row.kind)).size !== value.labor.length)
      context.addIssue({
        code: 'custom',
        path: ['labor'],
        message: 'Setiap jenis tenaga kerja hanya dapat dicatat satu kali.',
      });
  });

export type CalculationInput = z.output<typeof calculationSchema>;

export function batchCalculationInput(
  input: Omit<CalculationInput, 'electricity' | 'labor' | 'costs' | 'pricing'> & {
    costs: Omit<CalculationInput['costs'], keyof typeof legacyCapitalCosts>;
    pricing: Omit<CalculationInput['pricing'], 'monthlyUnits'>;
  },
): CalculationInput {
  return {
    ...input,
    painting: input.painting ?? null,
    costs: { ...input.costs, ...legacyCapitalCosts },
    electricity: {
      watts: '0',
      hours: '0',
      minutes: 0,
      tariff: '0',
      equipmentWatts: '0',
      equipmentHours: '0',
    },
    labor: [],
    pricing: { ...input.pricing, monthlyUnits: 0 },
  };
}

export type CalculationMetrics = {
  investment: string;
  material: string;
  electricity: string;
  machine: string;
  depreciationPerHour: string;
  labor: string;
  extra: string;
  manufacturing: string;
  expectedUnits: string;
  hpp: string | null;
  markupPrice: string | null;
  marginPrice: string | null;
  recommendation: string | null;
  sellingPrice: string | null;
  sellingFees: string | null;
  profit: string | null;
  margin: string | null;
  contribution: string | null;
  breakEvenUnits: string | null;
  paybackMonths: string | null;
  rulePrice: string | null;
};
