import type { Prisma, PrismaClient } from '@prisma/client';
import { Router, type Request } from 'express';
import { z } from 'zod';
import {
  batchCalculationInput,
  calculationSchema,
  type CalculationInput,
  type CalculationMetrics,
} from '@uni-nexus/shared';
import { prisma } from '../../lib/prisma.js';
import { AppError } from '../../lib/errors.js';
import { authorize, hasPermission, parseId } from '../../middleware/auth.js';
import { audit, safeJson } from '../../services/audit.js';
import { decimal } from '../../services/money.js';
import { calculateQuotationItemPricing } from '../workflows/pricing.js';
import { calculateBatch } from './calculation.js';

type Db = PrismaClient | Prisma.TransactionClient;
const relatedId = (id: string | null) => (id === null ? null : BigInt(id));
const named = { id: true, name: true } as const;
const validRule = () => {
  const now = new Date();
  return {
    is_active: true,
    AND: [
      { OR: [{ effective_from: null }, { effective_from: { lte: now } }] },
      { OR: [{ effective_until: null }, { effective_until: { gte: now } }] },
    ],
  };
};

function settingsObject(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function defaultNumber(value: unknown): string | null {
  return (typeof value === 'string' || typeof value === 'number') &&
    /^\d{1,12}(?:\.\d{1,4})?$/.test(String(value))
    ? String(value)
    : null;
}

export const calculationRouter = Router();
calculationRouter.use(authorize('calculate_hpp'));
const canViewFinance = (req: Request) => hasPermission(req.workspace!.role, 'finance');
const ownerScope = (req: Request) =>
  canViewFinance(req) ? {} : { created_by_id: req.auth!.userId };

calculationRouter.get('/options', async (req, res) => {
  const workspace_id = req.workspace!.id;
  const scope = { workspace_id, is_active: true };
  const finance = canViewFinance(req);
  const generationId =
    typeof req.query.generation === 'string' ? parseId(req.query.generation) : null;
  const [products, materials, printers, profiles, spools, rules, tariff, generation] =
    await Promise.all([
      prisma.products.findMany({
        where: scope,
        select: { ...named, product_code: true, default_material_id: true },
        orderBy: { name: 'asc' },
      }),
      prisma.materials.findMany({
        where: scope,
        select: { ...named, material_type: true },
        orderBy: { name: 'asc' },
      }),
      prisma.printers.findMany({ where: scope, select: named, orderBy: { name: 'asc' } }),
      prisma.print_profiles.findMany({
        where: scope,
        select: { ...named, material_id: true, printer_id: true, additional_settings_json: true },
        orderBy: { name: 'asc' },
      }),
      prisma.filament_spools.findMany({
        where: { workspace_id, status: { not: 'ARCHIVED' } },
        select: {
          id: true,
          brand: true,
          color_name: true,
          spool_code: true,
          material_id: true,
          purchase_price: true,
          initial_weight_gram: true,
          materials: { select: { name: true } },
        },
        orderBy: [{ updated_at: 'desc' }, { id: 'asc' }],
      }),
      finance
        ? prisma.pricing_rules.findMany({
            where: { workspace_id, ...validRule() },
            select: { ...named, rule_type: true, material_id: true, product_id: true },
            orderBy: { name: 'asc' },
          })
        : [],
      prisma.workspace_settings.findUnique({
        where: {
          workspace_id_setting_key: { workspace_id, setting_key: 'electricity_tariff_idr_kwh' },
        },
        select: { setting_value: true },
      }),
      generationId
        ? prisma.ai_generation_jobs.findFirst({
            where: { id: generationId, workspace_id, status: 'COMPLETED', ...ownerScope(req) },
            select: { ...named, product_id: true },
          })
        : null,
    ]);
  res.json({
    data: {
      products,
      materials,
      printers,
      spools,
      rules,
      generation,
      tariff: defaultNumber(tariff?.setting_value),
      canViewFinance: finance,
      canApply: finance && hasPermission(req.workspace!.role, 'sales'),
      profiles: profiles.map(({ additional_settings_json, ...profile }) => {
        const settings = settingsObject(additional_settings_json);
        return {
          ...profile,
          watts: defaultNumber(settings.average_power_watts),
          estimated_minutes: defaultNumber(settings.estimated_print_minutes),
        };
      }),
    },
  });
});

async function calculateForWorkspace(db: Db, req: Request, input: CalculationInput) {
  const workspace_id = req.workspace!.id;
  if (input.ruleId && !canViewFinance(req))
    throw new AppError(403, 'Aturan harga memerlukan izin keuangan.', 'FORBIDDEN');
  const productId = relatedId(input.productId);
  const printerId = relatedId(input.printerId);
  const materialId = relatedId(input.materialId);
  const profileId = relatedId(input.profileId);
  const ruleId = relatedId(input.ruleId);
  const generationId = relatedId(input.generationId);
  const spoolIds = [
    ...new Set(input.filaments.flatMap((row) => (row.spoolId ? [BigInt(row.spoolId)] : []))),
  ];
  const materialIds = [
    ...new Set(
      [materialId, ...input.filaments.map((row) => relatedId(row.materialId))].filter(
        (id): id is bigint => id !== null,
      ),
    ),
  ];
  const [product, printer, profile, materials, spools, rule, generation] = await Promise.all([
    productId
      ? db.products.findFirst({ where: { id: productId, workspace_id }, select: named })
      : null,
    printerId
      ? db.printers.findFirst({ where: { id: printerId, workspace_id }, select: named })
      : null,
    profileId
      ? db.print_profiles.findFirst({
          where: { id: profileId, workspace_id },
          select: { ...named, printer_id: true, material_id: true },
        })
      : null,
    db.materials.findMany({ where: { id: { in: materialIds }, workspace_id }, select: named }),
    db.filament_spools.findMany({
      where: { id: { in: spoolIds }, workspace_id },
      select: {
        id: true,
        spool_code: true,
        brand: true,
        color_name: true,
        material_id: true,
        initial_weight_gram: true,
        purchase_price: true,
        materials: { select: { name: true } },
      },
    }),
    ruleId
      ? db.pricing_rules.findFirst({ where: { id: ruleId, workspace_id, ...validRule() } })
      : null,
    generationId
      ? db.ai_generation_jobs.findFirst({
          where: { id: generationId, workspace_id, status: 'COMPLETED', ...ownerScope(req) },
          select: { ...named, product_id: true },
        })
      : null,
  ]);
  if (
    (productId && !product) ||
    (printerId && !printer) ||
    (profileId && !profile) ||
    (ruleId && !rule) ||
    (generationId && !generation) ||
    materials.length !== materialIds.length ||
    spools.length !== spoolIds.length
  )
    throw new AppError(422, 'Salah satu referensi kalkulasi tidak tersedia di ruang kerja ini.');
  if (
    (printerId && profile?.printer_id && printerId !== profile.printer_id) ||
    (materialId && profile?.material_id && materialId !== profile.material_id)
  )
    throw new AppError(422, 'Profil cetak tidak sesuai dengan printer atau material yang dipilih.');
  if (productId && generation?.product_id && productId !== generation.product_id)
    throw new AppError(422, 'Model sudah terhubung dengan produk lain.');
  if (rule?.product_id && productId !== rule.product_id)
    throw new AppError(422, 'Aturan harga tidak berlaku untuk produk ini.');
  const spoolsById = new Map(spools.map((spool) => [String(spool.id), spool]));
  const normalized = batchCalculationInput({
    ...input,
    failure: input.mode === 'actual' ? '0' : input.failure,
    filaments: input.filaments.map((row) => {
      const spool = row.spoolId ? spoolsById.get(row.spoolId) : undefined;
      if (spool && row.materialId && String(spool.material_id) !== row.materialId)
        throw new AppError(422, 'Material pada roll filamen tidak sesuai.');
      return {
        ...row,
        purchase: row.purchase ?? spool?.purchase_price.toString() ?? null,
        weight: row.weight ?? spool?.initial_weight_gram.toString() ?? null,
        materialId: row.materialId ?? (spool ? String(spool.material_id) : null),
        color: row.color || spool?.color_name || '',
      };
    }),
  });
  const billableGrams = input.filaments
    .reduce((total, row) => total.plus(decimal(row.model)), decimal(0))
    .div(input.produced);
  const ruleSnapshot = rule
    ? calculateQuotationItemPricing(rule, {
        materialId,
        billableWeightGram: billableGrams,
        manualUnitPrice: input.pricing.sellingPrice,
      })
    : null;
  const result = calculateBatch(normalized, ruleSnapshot?.unit_price ?? null);
  const labels = {
    product: product?.name,
    printer: printer?.name,
    profile: profile?.name,
    material: materials.find((material) => material.id === materialId)?.name,
    generation: generation?.name,
    rule: rule?.name,
    filaments: normalized.filaments.map((row) => {
      const spool = row.spoolId ? spoolsById.get(row.spoolId) : undefined;
      const material =
        spool?.materials.name ?? materials.find((item) => String(item.id) === row.materialId)?.name;
      return [material, spool?.spool_code, spool?.brand, row.color].filter(Boolean).join(' · ');
    }),
  };
  return { input: normalized, result, labels, ruleSnapshot };
}

calculationRouter.post('/preview', async (req, res) => {
  const data = await calculateForWorkspace(prisma, req, calculationSchema.parse(req.body));
  res.json({ data });
});

calculationRouter.get('/', async (req, res) => {
  const page = z.coerce.number().int().min(1).max(10_000).default(1).parse(req.query.page);
  const pageSize = 20;
  const productId = req.query.product === undefined ? undefined : parseId(req.query.product);
  const where = { workspace_id: req.workspace!.id, product_id: productId, ...ownerScope(req) };
  const [data, total] = await Promise.all([
    prisma.cost_calculations.findMany({
      where,
      orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
      skip: (page - 1) * pageSize,
      take: pageSize,
      include: { users: { select: { full_name: true } } },
    }),
    prisma.cost_calculations.count({ where }),
  ]);
  res.json({
    data,
    meta: { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) },
  });
});

calculationRouter.post('/', async (req, res) => {
  const input = calculationSchema.parse(req.body);
  const context = { workspaceId: req.workspace!.id, userId: req.auth!.userId };
  const data = await prisma.$transaction(
    async (tx) => {
      const calculation = await calculateForWorkspace(tx, req, input);
      const row = await tx.cost_calculations.create({
        data: {
          workspace_id: context.workspaceId,
          created_by_id: context.userId,
          product_id: relatedId(input.productId),
          generation_id: relatedId(input.generationId),
          name: input.name,
          input_snapshot: safeJson({
            input: calculation.input,
            labels: calculation.labels,
            rule: calculation.ruleSnapshot,
          }),
          result_snapshot: safeJson(calculation.result),
        },
      });
      await audit(tx, context, 'COST_CALCULATION_SAVED', 'cost_calculations', row.id, undefined, {
        name: row.name,
        product_id: row.product_id,
      });
      return row;
    },
    { isolationLevel: 'RepeatableRead' },
  );
  res.status(201).json({ data });
});

calculationRouter.post(
  '/:id/apply-price',
  authorize('finance'),
  authorize('sales'),
  async (req, res) => {
    const input = z
      .object({ confirmed: z.literal(true), price: z.string().regex(/^\d{1,12}\.\d{2}$/) })
      .strict()
      .parse(req.body);
    const calculationId = parseId(req.params.id);
    const context = { workspaceId: req.workspace!.id, userId: req.auth!.userId };
    const data = await prisma.$transaction(async (tx) => {
      const row = await tx.cost_calculations.findFirst({
        where: { id: calculationId, workspace_id: context.workspaceId },
      });
      if (!row?.product_id)
        throw new AppError(404, 'Kalkulasi dengan produk terkait tidak ditemukan.');
      const price = (row.result_snapshot as CalculationMetrics).sellingPrice;
      if (price !== input.price || decimal(price).lte(0))
        throw new AppError(422, 'Konfirmasi harga jual dari kalkulasi tersimpan yang valid.');
      const [locked] = await tx.$queryRaw<Array<{ id: bigint }>>`
      SELECT id FROM products WHERE id = ${row.product_id} AND workspace_id = ${context.workspaceId} FOR UPDATE
    `;
      if (!locked) throw new AppError(404, 'Produk tidak ditemukan di ruang kerja ini.');
      const product = await tx.products.findUniqueOrThrow({ where: { id: row.product_id } });
      if (product.currency_code !== 'IDR')
        throw new AppError(422, 'Harga hanya dapat diterapkan pada produk dengan mata uang IDR.');
      if (product.base_price?.equals(price))
        return { id: product.id, base_price: product.base_price };
      const updated = await tx.products.update({
        where: { id: product.id },
        data: { base_price: price, updated_at: new Date() },
      });
      await audit(
        tx,
        context,
        'COST_PRICE_APPLIED',
        'products',
        product.id,
        { base_price: product.base_price },
        { base_price: price, calculation_id: row.id },
      );
      return { id: updated.id, base_price: updated.base_price };
    });
    res.json({ data });
  },
);
