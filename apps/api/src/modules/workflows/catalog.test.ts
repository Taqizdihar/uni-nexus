import { describe, expect, it } from 'vitest';
import { passedManufacturing } from '../../services/catalog-eligibility.js';
import { manufacturedQuantity } from './catalog.js';

describe('manufactured product evidence', () => {
  it('requires a successful print and an eligible passing inspection', () => {
    const print = { id: 4n, status: 'SUCCESS', completed_at: new Date('2026-01-05') };
    const qc = {
      result: 'PASS',
      print_job_id: 4n,
      inspected_at: new Date('2026-01-06'),
      created_at: new Date('2026-01-06'),
    };
    expect(passedManufacturing({ print_jobs: [print], qc_inspections: [qc] })).toBe(true);
    expect(
      passedManufacturing({ print_jobs: [print], qc_inspections: [{ ...qc, result: 'FAIL' }] }),
    ).toBe(false);
    expect(
      passedManufacturing({ print_jobs: [print], qc_inspections: [{ ...qc, print_job_id: 3n }] }),
    ).toBe(false);
    expect(
      passedManufacturing({
        print_jobs: [{ ...print, status: 'CANCELLED' }],
        qc_inspections: [qc],
      }),
    ).toBe(false);
  });

  it('counts the inferred legacy quantity once while preserving recorded batch totals', () => {
    expect(manufacturedQuantity(10, [null, null])).toBe(10);
    expect(manufacturedQuantity(10, [2, 3])).toBe(5);
    expect(manufacturedQuantity(10, [8, 6, null])).toBe(14);
  });
});
