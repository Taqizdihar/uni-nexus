import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../lib/prisma.js';
import { AppError } from '../../lib/errors.js';
import { authorize, hasPermission, parseId } from '../../middleware/auth.js';
import { audit, type WorkspaceContext } from '../../services/audit.js';
import { beforeWrite } from '../../services/domain.js';
import { HPP_V1_COMPONENT_CODES } from '../../services/costing.js';
import { decimal, documentTotal, money, sumMoney } from '../../services/money.js';
import { InAppNotificationProvider } from '../../services/notifications.js';
import { linkRequestDesign } from '../../services/design-links.js';
import { assertOrderCanComplete } from '../../services/workflow-sync.js';
import { availableStatuses, validateTransition } from '../../services/status.js';
import { upsertOrderHpp } from '../../services/hpp.js';
import { calculateQuotationItemPricing } from './pricing.js';
import { createProductFromDesign, productionPersonnel, updateProductionAssignment } from './operations.js';
import { listManufacturedProducts } from './catalog.js';
import {
  listProductionWorkflows,
  listSalesWorkflows,
  salesWorkflowDetail,
  type ProductionWorkflowFilters,
  type SalesWorkflowFilters,
} from './service.js';

export const workflowsRouter = Router();

const decimalInput = z
  .string()
  .regex(
    /^\d+(\.\d{1,3})?$/,
    'Gunakan angka desimal non-negatif dengan maksimal tiga angka di belakang koma.',
  );
const materialUsageInput = z
  .object({
    filamentSpoolId: z.string().regex(/^\d+$/),
    usageType: z.enum(['MODEL', 'SUPPORT', 'WASTE', 'PURGE', 'OTHER']),
    weightGram: decimalInput,
    notes: z.string().trim().max(5000).optional(),
  })
  .strict();
const hppAmountInput = z
  .object({
    componentCode: z.enum(HPP_V1_COMPONENT_CODES),
    amount: z.string().regex(/^\d+(\.\d{1,2})?$/, 'Masukkan nominal Rupiah yang valid.'),
  })
  .strict();
const optionalId = z.string().regex(/^\d+$/).optional();
const filterId = z.string().regex(/^[1-9]\d{0,19}$/).optional();
const orderStatuses = availableStatuses('orders');
const productionStatuses = availableStatuses('production_jobs');
const workflowListInput = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(10),
  stage: z
    .enum([
      'REQUEST',
      'DESIGN',
      'QUOTATION',
      'READY_FOR_PRODUCTION',
      'PRODUCTION',
      'COMPLETION',
      'COMPLETED',
      'CANCELLED',
    ])
    .optional(),
  tab: z
    .enum([
      'NEEDS_PROCESSING',
      'PRINT_QUEUE',
      'PRINTING',
      'ATTENTION',
      'QC',
      'PACKAGING',
      'COMPLETED',
    ])
    .optional(),
  search: z.string().trim().max(150).optional(),
  customer: z.string().trim().max(150).optional(),
  customerId: filterId,
  qcId: filterId,
  operatorOrQcId: filterId,
  orderStatus: z.string().refine((status) => orderStatuses.includes(status), 'Status pesanan tidak valid.').optional(),
  productionStatus: z.string().refine((status) => productionStatuses.includes(status), 'Status produksi tidak valid.').optional(),
  status: z.string().trim().max(60).optional(),
  targetDate: z.iso.date().optional(),
  deadline: z.enum(['OVERDUE', 'UPCOMING']).optional(),
  priority: z.enum(['LOW', 'NORMAL', 'HIGH', 'URGENT']).optional(),
  assigned: z.string().trim().max(150).optional(),
  paymentStatus: z.enum(['UNPAID', 'PARTIAL', 'PAID', 'REFUNDED']).optional(),
  source: z
    .enum([
      'CUSTOMER_APP',
      'WHATSAPP',
      'SHOPEE',
      'TOKOPEDIA',
      'TIKTOK_SHOP',
      'SHOPIFY',
      'OFFLINE',
      'OTHER',
    ])
    .optional(),
  sort: z.enum(['updated_at', 'target_date', 'value']).optional(),
  direction: z.enum(['asc', 'desc']).optional(),
});

async function currentPricingRule(
  tx: Prisma.TransactionClient,
  pricingRuleId: bigint,
  workspaceId: bigint,
) {
  const now = new Date();
  const rule = await tx.pricing_rules.findFirst({
    where: {
      id: pricingRuleId,
      workspace_id: workspaceId,
      is_active: true,
      AND: [
        { OR: [{ effective_from: null }, { effective_from: { lte: now } }] },
        { OR: [{ effective_until: null }, { effective_until: { gte: now } }] },
      ],
    },
  });
  if (!rule)
    throw new AppError(
      404,
      'Aturan harga aktif tidak ditemukan untuk tanggal saat ini.',
      'PRICING_RULE_NOT_FOUND',
    );
  return rule;
}

async function refreshQuotationTotals(tx: Prisma.TransactionClient, quotationId: bigint) {
  const quote = await tx.quotations.findUniqueOrThrow({ where: { id: quotationId } });
  const subtotal = (
    await tx.quotation_items.aggregate({
      where: { quotation_id: quotationId },
      _sum: { amount: true },
    })
  )._sum.amount;
  return tx.quotations.update({
    where: { id: quotationId },
    data: {
      subtotal: money(subtotal),
      total_price: documentTotal(subtotal, quote.discount_amount, quote.additional_cost),
    },
  });
}

export async function createQuotationRevision(
  tx: Prisma.TransactionClient,
  quotationId: bigint,
  context: WorkspaceContext,
) {
  await tx.$queryRaw(
    Prisma.sql`SELECT id FROM quotations WHERE id = ${quotationId} AND workspace_id = ${context.workspaceId} FOR UPDATE`,
  );
  const source = await tx.quotations.findFirst({
    where: { id: quotationId, workspace_id: context.workspaceId },
    include: { quotation_items: true },
  });
  if (!source) throw new AppError(404, 'Penawaran tidak ditemukan.', 'QUOTATION_NOT_FOUND');
  const maximum = await tx.quotations.aggregate({
    where: { workspace_id: context.workspaceId, custom_request_id: source.custom_request_id },
    _max: { revision_no: true },
  });
  const revisionNo = (maximum._max.revision_no ?? 0) + 1;
  const revision = await tx.quotations.create({
    data: {
      workspace_id: context.workspaceId,
      quotation_number: `QT-${randomUUID().slice(0, 8).toUpperCase()}`,
      revision_no: revisionNo,
      custom_request_id: source.custom_request_id,
      customer_id: source.customer_id,
      subtotal: source.subtotal,
      discount_amount: source.discount_amount,
      additional_cost: source.additional_cost,
      total_price: source.total_price,
      currency_code: source.currency_code,
      status: 'DRAFT',
      valid_until: source.valid_until,
      notes: source.notes,
      quotation_items: {
        create: source.quotation_items.map((item) => ({
          product_id: item.product_id,
          product_variant_id: item.product_variant_id,
          pricing_rule_id: item.pricing_rule_id,
          material_id: item.material_id,
          billable_weight_gram: item.billable_weight_gram,
          pricing_rule_name_snapshot: item.pricing_rule_name_snapshot,
          pricing_rule_type_snapshot: item.pricing_rule_type_snapshot,
          price_per_gram_snapshot: item.price_per_gram_snapshot,
          minimum_price_snapshot: item.minimum_price_snapshot,
          design_fee_snapshot: item.design_fee_snapshot,
          finishing_fee_snapshot: item.finishing_fee_snapshot,
          pricing_breakdown_json:
            item.pricing_breakdown_json === null
              ? Prisma.JsonNull
              : (item.pricing_breakdown_json as Prisma.InputJsonValue),
          pricing_calculated_at: item.pricing_calculated_at,
          description: item.description,
          quantity: item.quantity,
          unit_price: item.unit_price,
          amount: item.amount,
        })),
      },
    },
  });
  await audit(
    tx,
    context,
    'QUOTATION_REVISED',
    'quotations',
    revision.id,
    { source_quotation_id: source.id, source_revision_no: source.revision_no },
    revision,
  );
  return revision;
}

type PricedQuotationItemInput = {
  description: string;
  quantity: string;
  pricingRuleId: string;
  materialId?: string;
  billableWeightGram?: string;
  manualUnitPrice?: string;
  productId?: string;
  productVariantId?: string;
};

export async function createPricedQuotationItem(
  tx: Prisma.TransactionClient,
  quotationId: bigint,
  input: PricedQuotationItemInput,
  context: WorkspaceContext,
) {
  await tx.$queryRaw(
    Prisma.sql`SELECT id FROM quotations WHERE id = ${quotationId} AND workspace_id = ${context.workspaceId} FOR UPDATE`,
  );
  const quote = await tx.quotations.findFirst({
    where: { id: quotationId, workspace_id: context.workspaceId },
  });
  if (!quote) throw new AppError(404, 'Penawaran tidak ditemukan.', 'QUOTATION_NOT_FOUND');
  if (quote.status !== 'DRAFT')
    throw new AppError(
      409,
      'Item hanya dapat ditambahkan pada penawaran draf.',
      'QUOTATION_LOCKED',
    );
  const pricingRuleId = BigInt(input.pricingRuleId);
  const materialId = input.materialId ? BigInt(input.materialId) : null;
  if (
    materialId &&
    !(await tx.materials.findFirst({
      where: { id: materialId, workspace_id: context.workspaceId },
      select: { id: true },
    }))
  )
    throw new AppError(404, 'Material tidak ditemukan di workspace ini.', 'MATERIAL_NOT_FOUND');
  if (
    input.productId &&
    !(await tx.products.findFirst({
      where: { id: BigInt(input.productId), workspace_id: context.workspaceId },
      select: { id: true },
    }))
  )
    throw new AppError(404, 'Produk tidak ditemukan di workspace ini.', 'PRODUCT_NOT_FOUND');
  if (
    input.productVariantId &&
    !(await tx.product_variants.findFirst({
      where: {
        id: BigInt(input.productVariantId),
        products: { workspace_id: context.workspaceId },
      },
      select: { id: true },
    }))
  )
    throw new AppError(404, 'Varian produk tidak ditemukan di workspace ini.', 'VARIANT_NOT_FOUND');
  const rule = await currentPricingRule(tx, pricingRuleId, context.workspaceId);
  const priced = calculateQuotationItemPricing(rule, {
    materialId,
    billableWeightGram: input.billableWeightGram,
    manualUnitPrice: input.manualUnitPrice,
  });
  const item = await tx.quotation_items.create({
    data: {
      quotation_id: quotationId,
      product_id: input.productId ? BigInt(input.productId) : null,
      product_variant_id: input.productVariantId ? BigInt(input.productVariantId) : null,
      description: input.description,
      quantity: input.quantity,
      ...priced,
      pricing_rule_id: pricingRuleId,
      material_id: materialId,
      amount: decimal(input.quantity).mul(decimal(priced.unit_price)).toFixed(2),
    },
  });
  const updatedQuote = await refreshQuotationTotals(tx, quotationId);
  await audit(
    tx,
    context,
    'PRICED_QUOTATION_ITEM_CREATED',
    'quotation_items',
    item.id,
    undefined,
    item,
  );
  await audit(tx, context, 'RECALCULATED', 'quotations', quotationId, quote, updatedQuote);
  return item;
}

const pricedItemInput = z
  .object({
    description: z.string().trim().min(1).max(255),
    quantity: decimalInput.default('1.000'),
    pricingRuleId: z.string().regex(/^\d+$/),
    materialId: optionalId,
    billableWeightGram: decimalInput.optional(),
    manualUnitPrice: z
      .string()
      .regex(/^\d+(\.\d{1,2})?$/)
      .optional(),
    productId: optionalId,
    productVariantId: optionalId,
  })
  .strict();

workflowsRouter.get('/workflows/filament-spools', authorize('read'), async (req, res) => {
  const spools = await prisma.filament_spools.findMany({
    where: {
      workspace_id: req.workspace!.id,
      status: { not: 'ARCHIVED' },
      remaining_weight_gram: { gt: '0' },
    },
    orderBy: [{ status: 'asc' }, { updated_at: 'desc' }],
    select: {
      id: true,
      spool_code: true,
      brand: true,
      color_name: true,
      remaining_weight_gram: true,
      cost_per_gram: true,
      materials: { select: { id: true, name: true, material_type: true } },
    },
  });
  res.json({ data: spools });
});

workflowsRouter.post('/workflows/print-jobs/:id/material-usages', authorize('production'), async (req, res) => {
  const input = materialUsageInput.parse(req.body);
  const printJobId = parseId(req.params.id, 'print job ID');
  const context = { workspaceId: req.workspace!.id, userId: req.auth!.userId };
  const data = await prisma.$transaction(
    async (tx) => {
      const print = await tx.print_jobs.findFirst({
        where: { id: printJobId, workspace_id: context.workspaceId },
        select: { id: true },
      });
      if (!print) throw new AppError(404, 'Print job tidak ditemukan di workspace ini.', 'PRINT_JOB_NOT_FOUND');
      const prepared = await beforeWrite(
        tx,
        'material_usages',
        {
          workspace_id: context.workspaceId,
          print_job_id: printJobId,
          filament_spool_id: BigInt(input.filamentSpoolId),
          usage_type: input.usageType,
          weight_gram: input.weightGram,
          notes: input.notes,
        },
        null,
        context,
      );
      const usage = await tx.material_usages.create({ data: prepared as Prisma.material_usagesUncheckedCreateInput });
      await audit(tx, context, 'MATERIAL_USAGE_RECORDED', 'material_usages', usage.id, undefined, usage);
      return usage;
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 15000 },
  );
  res.status(201).json({ data });
});

workflowsRouter.post('/workflows/orders/:id/hpp', authorize('finance'), async (req, res) => {
  const input = hppAmountInput.parse(req.body);
  const orderId = parseId(req.params.id, 'order ID');
  const context = { workspaceId: req.workspace!.id, userId: req.auth!.userId };
  const data = await prisma.$transaction(
    (tx) => upsertOrderHpp(tx, orderId, input, context),
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 15000 },
  );
  res.json({ data });
});

workflowsRouter.post('/workflows/orders/:id/complete', authorize('production'), async (req, res) => {
  const orderId = parseId(req.params.id, 'order ID');
  const context = { workspaceId: req.workspace!.id, userId: req.auth!.userId };
  const data = await prisma.$transaction(async (tx) => {
    const order = await tx.orders.findFirst({ where: { id: orderId, workspace_id: context.workspaceId } });
    if (!order) throw new AppError(404, 'Pesanan tidak ditemukan.', 'ORDER_NOT_FOUND');
    await assertOrderCanComplete(tx, order.id, context);
    validateTransition('orders', order.status, 'COMPLETED');
    const completed = await tx.orders.update({ where: { id: order.id }, data: { status: 'COMPLETED', completed_at: new Date(), updated_at: new Date() } });
    await audit(tx, context, 'ORDER_COMPLETED', 'orders', order.id, order, completed);
    return completed;
  });
  res.json({ data });
});

workflowsRouter.get('/workflows/orders', authorize('read'), async (req, res) => {
  const input = workflowListInput.parse(req.query) as SalesWorkflowFilters;
  const role = req.workspace!.role;
  res.json(await listSalesWorkflows(prisma, req.workspace!.id, input, {
    canSeeSales: hasPermission(role, 'sales'),
    canSeeFinance: hasPermission(role, 'finance'),
  }));
});

workflowsRouter.get('/workflows/filter-options', authorize('read'), async (req, res) => {
  const workspaceId = req.workspace!.id;
  const [customers, personnel] = await Promise.all([
    prisma.customers.findMany({
      where: { OR: [{ orders: { some: { workspace_id: workspaceId } } }, { custom_requests: { some: { workspace_id: workspaceId } } }] },
      select: { id: true, full_name: true, customer_code: true },
      orderBy: [{ full_name: 'asc' }, { id: 'asc' }],
    }),
    productionPersonnel(prisma, workspaceId),
  ]);
  res.json({ data: { customers, personnel, orderStatuses, productionStatuses, canAssign: hasPermission(req.workspace!.role, 'production') } });
});

workflowsRouter.get('/workflows/catalog', authorize('read'), async (req, res) => {
  const filters = workflowListInput.pick({ page: true, pageSize: true, search: true }).parse(req.query);
  res.json(await listManufacturedProducts(prisma, req.workspace!.id, filters, hasPermission(req.workspace!.role, 'finance')));
});

workflowsRouter.patch('/workflows/production/:id/assignment', authorize('production'), async (req, res) => {
  const input = z.object({
    qcId: filterId.nullable(),
    completedQuantity: z.number().int().min(0).max(4294967295).nullable().optional(),
  }).strict().refine((value) => Object.keys(value).length > 0).parse(req.body);
  const context = { workspaceId: req.workspace!.id, userId: req.auth!.userId };
  const id = parseId(req.params.id);
  const data = await prisma.$transaction((tx) => updateProductionAssignment(tx, context, id, {
    qcId: typeof input.qcId === 'string' ? parseId(input.qcId) : input.qcId,
    completedQuantity: input.completedQuantity,
  }));
  res.json({ data });
});

workflowsRouter.get('/workflows/orders/:workflowKey', authorize('read'), async (req, res) => {
  const role = req.workspace!.role;
  res.json(
    await salesWorkflowDetail(
      prisma,
      req.workspace!.id,
      typeof req.params.workflowKey === 'string' ? req.params.workflowKey : '',
      { canSeeSales: hasPermission(role, 'sales'), canSeeFinance: hasPermission(role, 'finance') },
    ),
  );
});

workflowsRouter.get('/workflows/production', authorize('read'), async (req, res) => {
  const input = workflowListInput.parse(req.query) as ProductionWorkflowFilters;
  res.json(await listProductionWorkflows(prisma, req.workspace!.id, input));
});

workflowsRouter.post('/workflows/pricing/estimate', authorize('sales'), async (req, res) => {
  const input = z
    .object({
      pricingRuleId: z.string().regex(/^\d+$/),
      materialId: optionalId,
      billableWeightGram: decimalInput.optional(),
      manualUnitPrice: z
        .string()
        .regex(/^\d+(\.\d{1,2})?$/)
        .optional(),
    })
    .strict()
    .parse(req.body);
  const data = await prisma.$transaction(async (tx) => {
    const materialId = input.materialId ? BigInt(input.materialId) : null;
    if (
      materialId &&
      !(await tx.materials.findFirst({
        where: { id: materialId, workspace_id: req.workspace!.id },
        select: { id: true },
      }))
    )
      throw new AppError(404, 'Material tidak ditemukan di workspace ini.', 'MATERIAL_NOT_FOUND');
    const rule = await currentPricingRule(tx, BigInt(input.pricingRuleId), req.workspace!.id);
    return calculateQuotationItemPricing(rule, {
      materialId,
      billableWeightGram: input.billableWeightGram,
      manualUnitPrice: input.manualUnitPrice,
    });
  });
  res.json({ data });
});

workflowsRouter.post('/workflows/quotations/:id/revision', authorize('sales'), async (req, res) => {
  const context = { workspaceId: req.workspace!.id, userId: req.auth!.userId };
  const data = await prisma.$transaction(
    (tx) => createQuotationRevision(tx, parseId(req.params.id), context),
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 15000 },
  );
  res.status(201).json({ data });
});

workflowsRouter.post('/workflows/quotations/:id/items', authorize('sales'), async (req, res) => {
  const input = pricedItemInput.parse(req.body);
  const context = { workspaceId: req.workspace!.id, userId: req.auth!.userId };
  const data = await prisma.$transaction(
    (tx) => createPricedQuotationItem(tx, parseId(req.params.id), input, context),
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 15000 },
  );
  res.status(201).json({ data });
});

export async function convertQuotation(
  tx: Prisma.TransactionClient,
  quotationId: bigint,
  context: WorkspaceContext,
) {
  await tx.$queryRaw(
    Prisma.sql`SELECT id FROM quotations WHERE id = ${quotationId} AND workspace_id = ${context.workspaceId} FOR UPDATE`,
  );
  const quote = await tx.quotations.findFirst({
    where: { id: quotationId, workspace_id: context.workspaceId },
    include: { quotation_items: true, custom_requests: true },
  });
  if (!quote) throw new AppError(404, 'Quotation not found.');
  const previous = await tx.orders.findFirst({
    where: { quotation_id: quotationId, workspace_id: context.workspaceId },
  });
  if (previous) return previous;
  if (quote.status !== 'ACCEPTED')
    throw new AppError(409, 'Accept the quotation before converting it to an order.');
  if (!quote.quotation_items.length)
    throw new AppError(422, 'The quotation must contain at least one item.');
  for (const item of quote.quotation_items)
    if (
      !decimal(item.quantity).isInteger() ||
      decimal(item.quantity).lte(0) ||
      decimal(item.quantity).gt(4294967295)
    )
      throw new AppError(
        422,
        'Order quantities must be positive whole numbers. Create a quotation revision with whole quantities.',
      );
  const subtotal = decimal(sumMoney(quote.quotation_items.map((item) => item.amount))).plus(
    decimal(quote.additional_cost),
  );
  const order = await tx.orders.create({
    data: {
      workspace_id: context.workspaceId,
      customer_id: quote.customer_id,
      custom_request_id: quote.custom_request_id,
      quotation_id: quote.id,
      order_source: quote.custom_requests.source,
      status: 'CONFIRMED',
      payment_status: 'UNPAID',
      target_date: quote.custom_requests.target_date,
      subtotal: money(subtotal),
      discount_amount: quote.discount_amount,
      total_price: documentTotal(subtotal, quote.discount_amount),
      currency_code: quote.currency_code,
      created_by_user_id: context.userId,
      internal_notes: `Created from quotation ${quote.quotation_number ?? quote.id.toString()}, revision ${quote.revision_no}.`,
      order_items: {
        create: [
          ...quote.quotation_items.map((item) => ({
            product_id: item.product_id,
            product_variant_id: item.product_variant_id,
            item_name: item.description.slice(0, 180),
            description: item.description,
            quantity: decimal(item.quantity).toNumber(),
            unit_price: item.unit_price,
            total_price: item.amount,
          })),
          ...(decimal(quote.additional_cost).gt(0)
            ? [
                {
                  item_name: 'Quotation additional cost',
                  description: 'Additional charge carried from the accepted quotation.',
                  quantity: 1,
                  unit_price: quote.additional_cost,
                  total_price: quote.additional_cost,
                },
              ]
            : []),
        ],
      },
    },
  });
  if (quote.custom_requests.status === 'QUOTED') {
    const acceptedRequest = await tx.custom_requests.update({
      where: { id: quote.custom_requests.id },
      data: { status: 'ACCEPTED' },
    });
    await audit(
      tx,
      context,
      'REQUEST_ACCEPTED',
      'custom_requests',
      quote.custom_requests.id,
      quote.custom_requests,
      acceptedRequest,
    );
  }
  await audit(tx, context, 'QUOTATION_CONVERTED', 'orders', order.id, undefined, order);
  await linkRequestDesign(tx, quote.custom_request_id, context);
  await new InAppNotificationProvider(tx).send({
    workspaceId: context.workspaceId,
    recipientUserId: context.userId,
    event: 'order.created',
    title: 'Quotation converted to order',
    entityType: 'orders',
    entityId: order.id,
  });
  return order;
}
workflowsRouter.post(
  ['/quotations/:id/convert', '/quotations/:id/convert-to-order'],
  authorize('sales'),
  async (req, res) => {
    const context = { workspaceId: req.workspace!.id, userId: req.auth!.userId };
    const data = await prisma.$transaction(
      (tx) => convertQuotation(tx, parseId(req.params.id), context),
      { timeout: 15000 },
    );
    res.json({ data });
  },
);

workflowsRouter.post('/design-assets/:id/create-product', authorize('design'), async (req, res) => {
  const input = z
    .object({ name: z.string().trim().min(1).max(180).optional() })
    .parse(req.body ?? {});
  const context = { workspaceId: req.workspace!.id, userId: req.auth!.userId };
  const assetId = parseId(req.params.id);
  const data = await prisma.$transaction((tx) => createProductFromDesign(tx, assetId, input.name, context));
  res.status(201).json({ data });
});
