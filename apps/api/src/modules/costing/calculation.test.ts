import { describe, expect, it } from 'vitest';
import { calculationSchema } from '@uni-nexus/shared';
import { calculateBatch } from './calculation.js';

const base = calculationSchema.parse({
  name: 'Kotak',
  mode: 'estimated',
  produced: 10,
  sellable: null,
  failure: '20',
  filaments: [
    { purchase: '100000', weight: '1000', model: '100', support: '10', purge: '5', waste: '5' },
    { purchase: '250000', weight: '1000', model: '40' },
  ],
  electricity: {
    watts: '200',
    hours: '1',
    minutes: 30,
    tariff: '1500',
    equipmentWatts: '50',
    equipmentHours: '1',
  },
  costs: {
    purchase: '1000000',
    residual: '100000',
    equipment: '100000',
    usefulHours: '1000',
    maintenance: '1000',
    sellingFee: '100',
  },
  painting: '6000',
  labor: [{ kind: 'operation', hours: '0.25', rate: '20000', fixed: '1000' }],
  pricing: {
    strategy: 'margin',
    markup: '25',
    margin: '20',
    marketplace: '10',
    sellingPrice: null,
    monthlyUnits: 10,
  },
});

describe('batch costing', () => {
  it('uses material, additional batch costs and optional painting, excluding legacy costs', () => {
    const result = calculateBatch(base);
    expect(result).toMatchObject({
      material: '22000.00',
      electricity: '0.00',
      investment: '0.00',
      depreciationPerHour: '0.00',
      machine: '0.00',
      labor: '6000.00',
      extra: '1000.00',
      manufacturing: '29000.00',
      expectedUnits: '8.000',
      hpp: '3625.00',
      recommendation: '5321.43',
      markupPrice: '5145.84',
      margin: '20.00',
      contribution: '1064.29',
      breakEvenUnits: null,
      paybackMonths: null,
    });
    const unpainted = calculateBatch({ ...base, painting: null });
    expect(unpainted).toMatchObject({ labor: '0.00', manufacturing: '23000.00', hpp: '2875.00' });
    expect(calculateBatch({ ...base, painting: undefined })).toEqual(unpainted);
    expect(calculationSchema.safeParse({ ...base, painting: '-100' }).success).toBe(false);
  });

  it('uses actual output once and rejects invalid numeric and yield inputs', () => {
    const actual = calculationSchema.parse({ ...base, mode: 'actual', sellable: 5 });
    expect(calculateBatch(actual)).toMatchObject({
      manufacturing: '29000.00',
      expectedUnits: '5',
      hpp: '5800.00',
    });
    expect(calculationSchema.safeParse({ ...actual, sellable: 11 }).success).toBe(false);
    expect(calculationSchema.safeParse({ ...base, failure: '101' }).success).toBe(false);
    expect(
      calculationSchema.safeParse({ ...base, costs: { ...base.costs, overhead: '-1' } }).success,
    ).toBe(false);
    expect(() =>
      calculateBatch({ ...base, filaments: [{ ...base.filaments[0]!, weight: '0' }] }),
    ).toThrow(/berat bersih/);
  });

  it('returns unavailable values when yield or the pricing denominator is zero', () => {
    expect(calculateBatch({ ...base, failure: '100' })).toMatchObject({
      hpp: null,
      profit: null,
      breakEvenUnits: null,
    });
    expect(
      calculateBatch({ ...base, pricing: { ...base.pricing, margin: '90', marketplace: '10' } })
        .marginPrice,
    ).toBeNull();
  });
});
