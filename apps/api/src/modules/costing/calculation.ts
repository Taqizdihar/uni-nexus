import { Decimal } from 'decimal.js';
import {
  additionalBatchCostKeys,
  type CalculationInput,
  type CalculationMetrics,
} from '@uni-nexus/shared';
import { AppError } from '../../lib/errors.js';
import { decimal } from '../../services/money.js';

export function calculateBatch(
  input: CalculationInput,
  rulePrice: string | null = null,
): CalculationMetrics {
  const c = input.costs;
  const pricing = input.pricing;
  const sum = (values: Array<string | Decimal>) =>
    values.reduce<Decimal>((total, value) => total.plus(decimal(value)), decimal(0));
  const material = sum(
    input.filaments.map((row) => {
      const grams = sum([row.model, row.support, row.purge, row.waste]);
      if (grams.isZero()) return decimal(0);
      if (row.purchase == null || row.weight == null || decimal(row.weight).lte(0))
        throw new AppError(
          422,
          'Isi harga beli dan berat bersih setiap roll filamen yang dipakai.',
          'FILAMENT_COST_REQUIRED',
        );
      return decimal(row.purchase).times(grams).div(row.weight);
    }),
  ).plus(c.materialExtras);
  const labor = decimal(input.painting);
  const extra = sum(additionalBatchCostKeys.map((key) => c[key]));
  const manufacturing = sum([material, labor, extra]);
  const units =
    input.mode === 'actual'
      ? decimal(input.sellable)
      : decimal(input.produced).times(decimal(1).minus(decimal(input.failure).div(100)));
  const hpp = units.gt(0) ? manufacturing.div(units) : null;
  const feeRate = decimal(pricing.marketplace).div(100);
  const targetMargin = decimal(pricing.margin).div(100);
  const fixedFee = decimal(c.sellingFee);
  const feesDenominator = decimal(1).minus(feeRate);
  const marginDenominator = feesDenominator.minus(targetMargin);
  const roundUp = (value: Decimal) => value.toDecimalPlaces(2, Decimal.ROUND_CEIL);
  const markupPrice =
    hpp && feesDenominator.gt(0)
      ? roundUp(
          hpp
            .times(decimal(1).plus(decimal(pricing.markup).div(100)))
            .plus(fixedFee)
            .div(feesDenominator),
        )
      : null;
  const marginPrice =
    hpp && marginDenominator.gt(0) ? roundUp(hpp.plus(fixedFee).div(marginDenominator)) : null;
  const recommendation = pricing.strategy === 'markup' ? markupPrice : marginPrice;
  const price = pricing.sellingPrice == null ? recommendation : decimal(pricing.sellingPrice);
  const sellingFees = price?.times(feeRate).plus(fixedFee) ?? null;
  const netAfterFees = price && sellingFees ? price.minus(sellingFees) : null;
  const profit = netAfterFees && hpp ? netAfterFees.minus(hpp) : null;
  return {
    investment: '0.00',
    material: material.toFixed(2),
    electricity: '0.00',
    machine: '0.00',
    depreciationPerHour: '0.00',
    labor: labor.toFixed(2),
    extra: extra.toFixed(2),
    manufacturing: manufacturing.toFixed(2),
    expectedUnits: units.toFixed(input.mode === 'actual' ? 0 : 3),
    hpp: hpp?.toFixed(2) ?? null,
    markupPrice: markupPrice?.toFixed(2) ?? null,
    marginPrice: marginPrice?.toFixed(2) ?? null,
    recommendation: recommendation?.toFixed(2) ?? null,
    sellingPrice: price?.toFixed(2) ?? null,
    sellingFees: sellingFees?.toFixed(2) ?? null,
    profit: profit?.toFixed(2) ?? null,
    margin: price?.gt(0) ? (profit?.div(price).times(100).toFixed(2) ?? null) : null,
    contribution: profit?.toFixed(2) ?? null,
    breakEvenUnits: null,
    paybackMonths: null,
    rulePrice,
  };
}
