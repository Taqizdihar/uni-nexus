import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { hasPermission, type ResourceDefinition } from '@uni-nexus/shared';
import { z } from 'zod';
import { prisma } from '../../lib/prisma.js';
import { AppError } from '../../lib/errors.js';
import { audit } from '../../services/audit.js';
import { beforeWrite, afterWrite } from '../../services/domain.js';
import { cleanRow, repository, scopeFor, verifyReferences, modelFor, type Row, type Database } from './repository.js';
import { identifier, inputSchema, listSchema } from './validation.js';

export interface ResourceContext {workspaceId: bigint; userId: bigint; role?: string}
const printerOperationalFields = new Set(['serial_number', 'location', 'status', 'last_maintenance_at']);
const printerProtectedMessage = 'Hanya CTO yang dapat mengubah data utama printer.';

export function resolvePrinterPresentation(row: Row): Row {
  const catalog = row.printer_catalogs as Row | null | undefined;
  if (!catalog) return cleanRow(row);
  const resolved = cleanRow({
    ...row,
    name: catalog.name,
    brand: catalog.brand,
    model: catalog.model,
    build_volume_x_mm: catalog.build_volume_x_mm,
    build_volume_y_mm: catalog.build_volume_y_mm,
    build_volume_z_mm: catalog.build_volume_z_mm,
    default_nozzle_size_mm: catalog.default_nozzle_size_mm,
    photo_original_file_name: catalog.photo_original_file_name,
    photo_mime_type: catalog.photo_mime_type,
    photo_file_size_bytes: catalog.photo_file_size_bytes,
    photo_storage_provider: catalog.photo_storage_provider,
    photo_bucket_name: catalog.photo_bucket_name,
    photo_object_key: catalog.photo_object_key,
    photo_public_url: catalog.photo_public_url,
    photo_alt_text: catalog.photo_alt_text,
  });
  delete resolved.printer_catalogs;
  if (catalog.photo_public_url || (catalog.photo_storage_provider === 'LOCAL' && catalog.id)) {
    resolved.photo_url = catalog.photo_public_url ?? `/api/v1/printers/catalog/${String(catalog.id)}/photo`;
  } else {
    delete resolved.photo_url;
  }
  return resolved;
}

export function assertPrinterPolicy(resource: ResourceDefinition, data: Row, context: ResourceContext, creating: boolean) {
  if (resource.table !== 'printers') return;
  if (creating) throw new AppError(403, 'Tambahkan unit printer melalui pilihan data printer yang tersedia.', 'PRINTER_CATALOG_REQUIRED');
  if (Object.keys(data).some((field) => !printerOperationalFields.has(field)))
    throw new AppError(403, printerProtectedMessage, 'PRINTER_MASTER_FORBIDDEN');
}

export async function normalizePrinterData(tx: Prisma.TransactionClient, data: Row, context: ResourceContext, id?: bigint) {
  if ('serial_number' in data && typeof data.serial_number === 'string') {
    data.serial_number = data.serial_number.trim() || null;
  }
  if (data.serial_number) {
    const duplicate = await tx.printers.findFirst({
      where: { workspace_id: context.workspaceId, serial_number: String(data.serial_number), ...(id ? { id: { not: id } } : {}) },
      select: { id: true },
    });
    if (duplicate) throw new AppError(409, 'Nomor serial tersebut sudah digunakan oleh printer lain.', 'DUPLICATE_PRINTER_SERIAL');
  }
}
export async function list(resource: ResourceDefinition, query: Row, context: ResourceContext) {
  const {page,pageSize,search,sort,direction}=listSchema.parse(query);
  const allowedSort=['id',...resource.fields.filter(field=>field.type!=='json').map(field=>field.name)];
  if(!allowedSort.includes(sort)) throw new AppError(422,'Invalid sort field.');
  const where:Row=scopeFor(resource.table,context.workspaceId,context.userId);
  if(search&&resource.search.length) where.OR=resource.search.map(name=>({[name]:{contains:search}}));
  for(const field of resource.fields) {
    if(query[field.name]===undefined||field.readOnly) continue;
    if(field.type==='relation') where[field.name]=BigInt(identifier.parse(query[field.name]));
    else if(field.type==='select'||field.type==='text') {
      if(typeof query[field.name]!=='string'||String(query[field.name]).length>200) throw new AppError(422,'Invalid filter.');
      where[field.name]=query[field.name];
    } else if(field.type==='boolean') where[field.name]=query[field.name]==='true';
  }
  if(resource.table==='notifications'&&query.unread==='true')where.read_at=null;
  const delegate=repository(prisma,resource.table);
  const [rows,total]=await Promise.all([
    resource.table === 'printers'
      ? prisma.printers.findMany({where,skip:(page-1)*pageSize,take:pageSize,orderBy:{[sort]:direction},include:{printer_catalogs:true}} as never) as unknown as Row[]
      : delegate.findMany({where,skip:(page-1)*pageSize,take:pageSize,orderBy:{[sort]:direction}}),
    delegate.count({where}),
  ]);
  return {data:rows.map(resource.table === 'printers' ? resolvePrinterPresentation : cleanRow),meta:{page,pageSize,total,totalPages:Math.ceil(total/pageSize)}};
}
export async function detail(resource: ResourceDefinition, id: bigint, context: ResourceContext, db: Database=prisma, present=true) {
  const row=resource.table === 'printers'
    ? await (db as unknown as {printers:{findFirst(args: Row): Promise<Row|null>}}).printers.findFirst({where:{id,...scopeFor(resource.table,context.workspaceId,context.userId)},include:{printer_catalogs:true}})
    : await repository(db,resource.table).findFirst({where:{id,...scopeFor(resource.table,context.workspaceId,context.userId)}});
  if(!row)throw new AppError(404,`${resource.singular} not found.`,'NOT_FOUND');
  return present && resource.table === 'printers' ? resolvePrinterPresentation(row) : row;
}
async function relationalConsistency(db:Database,resource:ResourceDefinition,data:Row,existing:Row|null) {
  const merged={...existing,...data};
  const links:[string,string,string][]=[];
  if(resource.table==='quotations')links.push(['custom_request_id','custom_requests','customer_id']);
  if(resource.table==='orders')links.push(['custom_request_id','custom_requests','customer_id'],['quotation_id','quotations','customer_id'],['quotation_id','quotations','custom_request_id']);
  if(['quotation_items','order_items'].includes(resource.table))links.push(['product_variant_id','product_variants','product_id']);
  if(resource.table==='design_assets')links.push(['design_task_id','design_tasks','custom_request_id']);
  if(['print_jobs','slicing_results'].includes(resource.table))links.push(['print_profile_id','print_profiles','printer_id']);
  if(resource.table==='print_jobs')links.push(['slicing_result_id','slicing_results','production_job_id']);
  if(resource.table==='qc_inspections')links.push(['print_job_id','print_jobs','production_job_id']);
  for(const [foreign,table,match] of links) {
    if(merged[foreign]==null)continue;
    const related=await repository(db,table).findFirst({where:{id:merged[foreign]}});
    if(related?.[match]!=null && merged[match]!=null && String(related[match])!==String(merged[match]))throw new AppError(422,`${foreign.replaceAll('_',' ')} does not match ${match.replaceAll('_',' ')}.`,'RELATION_MISMATCH');
  }
  if(existing) {
    const fixedParents=['quotation_id','order_id','order_item_id','production_job_id','print_job_id','custom_request_id','product_id','experiment_id','qc_inspection_id','ip_review_id'];
    for(const key of fixedParents)if(data[key]!==undefined&&String(data[key])!==String(existing[key]))throw new AppError(409,'Parent relationships cannot be changed after creation. Create a new record instead.','IMMUTABLE_PARENT');
  }
}
const newCustomerName = z.string().trim().min(1).max(150).optional();
const newProductName = z.string().trim().min(1).max(180).optional();
const assigneeDesignStatuses = new Set(['IN_PROGRESS', 'REVIEW', 'COMPLETED']);

type DesignAssetUpload = { filename: string; mime: string; key: string; size: number };

export async function save(resource:ResourceDefinition, body:unknown, context:ResourceContext, id?:bigint, designAssetUpload?: DesignAssetUpload) {
  if(resource.readOnly)throw new AppError(403,'This resource is read-only.');
  let input = designAssetUpload
    ? { ...z.record(z.string(), z.unknown()).parse(body), file_name: designAssetUpload.filename }
    : body;
  let customerName: string | undefined;
  let productName: string | undefined;
  const isCustomRequest = resource.table === 'custom_requests';
  if (isCustomRequest) {
    const {new_customer_name, new_product_name, ...fields} = z.record(z.string(), z.unknown()).parse(body);
    customerName = newCustomerName.parse(new_customer_name);
    productName = newProductName.parse(new_product_name);
    if ((customerName && fields.customer_id != null) || (productName && fields.existing_product_id != null))
      throw new AppError(422, 'Gunakan satu pilihan untuk setiap koneksi.');
    input = fields;
  }
  const schema = inputSchema(resource, id!==undefined);
  const parsed = (customerName ? schema.partial({customer_id: true}) : schema).parse(input) as Row;
  const isDesignTask = resource.table === 'design_tasks';
  const canManageDesignTask = isDesignTask && hasPermission(context.role ?? '', 'design');
  if (isDesignTask && !id) {
    if (parsed.assigned_to_user_id == null)
      throw new AppError(422, 'Pilih anggota yang akan mengerjakan desain.', 'DESIGN_ASSIGNEE_REQUIRED');
    if (!canManageDesignTask && (
      (parsed.status !== undefined && parsed.status !== 'PENDING') ||
      parsed.started_at != null || parsed.completed_at != null
    ))
      throw new AppError(403, 'Tugas desain baru harus dimulai dengan status Menunggu.', 'FORBIDDEN');
  }
  if (isCustomRequest && !id && !hasPermission(context.role ?? '', 'sales')) {
    if ((parsed.status && parsed.status !== 'NEW') || parsed.assigned_designer_id != null)
      throw new AppError(403, 'Permintaan baru harus berstatus Baru. Penugasan desainer memerlukan izin penjualan.', 'FORBIDDEN');
  }
  assertPrinterPolicy(resource, parsed, context, id === undefined);
  if(id&&Object.keys(parsed).length===0&&!customerName&&!productName)throw new AppError(422,'Provide at least one editable field.');
  // SERIALIZABLE protects scope validation, stock, state transitions, and parent totals as one unit.
  for(let attempt=0;attempt<3;attempt++) {
    try {
      return await prisma.$transaction(async tx=>{
        const existing=id?await detail(resource,id,context,tx,false):null;
        if (isDesignTask && existing && !canManageDesignTask && (
          String(existing.assigned_to_user_id) !== String(context.userId) ||
          Object.keys(parsed).length !== 1 ||
          !assigneeDesignStatuses.has(String(parsed.status))
        ))
          throw new AppError(403, 'Hanya anggota yang ditugaskan dapat memperbarui progres tugas ini.', 'FORBIDDEN');
        let data: Row = designAssetUpload ? {
          ...parsed,
          storage_provider: 'LOCAL',
          bucket_name: null,
          object_key: designAssetUpload.key,
          mime_type: designAssetUpload.mime,
          file_size_bytes: BigInt(designAssetUpload.size),
        } : { ...parsed };
        if(resource.table==='printers') await normalizePrinterData(tx,data,context,id);
        await verifyReferences(tx,resource,data,context.workspaceId,context.userId);
        await relationalConsistency(tx,resource,data,existing);
        if (customerName) {
          const customer = await tx.customers.create({ data: { full_name: customerName } });
          data.customer_id = customer.id;
          await audit(tx, context, 'CREATE', 'customers', customer.id, undefined, customer);
        }
        if (productName) {
          const product = await tx.products.create({ data: {
            name: productName,
            product_type: 'CUSTOM',
            workspace_id: context.workspaceId,
            created_by_user_id: context.userId,
          } });
          data.existing_product_id = product.id;
          await audit(tx, context, 'CREATE', 'products', product.id, undefined, product);
        }
        const names=modelFor(resource.table).fields.map(field=>field.name);
        if(!id){
          if(names.includes('workspace_id'))data.workspace_id=context.workspaceId;
          for(const field of ['created_by_user_id','uploaded_by_user_id','recorded_by_user_id','reported_by_user_id'])if(names.includes(field))data[field]=context.userId;
          if(resource.table==='request_notes')data.user_id=context.userId;
          const numberField=names.find(name=>['request_number','quotation_number','order_number','job_number','print_job_number','experiment_number'].includes(name));
          if(numberField&&!data[numberField])data[numberField]=`${resource.key.split('-').map(word=>word[0]).join('').toUpperCase()}-${randomUUID().slice(0,8).toUpperCase()}`;
        }
        if(id&&names.includes('updated_at'))data.updated_at=new Date();
        data=await beforeWrite(tx,resource.table,data,existing,context);
        const row=id?await repository(tx,resource.table).update({where:{id},data}):await repository(tx,resource.table).create({data});
        await afterWrite(tx,resource.table,row,existing,context);
        await audit(tx,context,id?(data.status&&existing?.status!==data.status?'STATUS_CHANGE':'UPDATE'):'CREATE',resource.table,BigInt(String(row.id)),existing??undefined,row);
        return cleanRow(row);
      },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable,maxWait:10000,timeout:20000});
    }catch(error){
      if(error instanceof Prisma.PrismaClientKnownRequestError && error.code==='P2034'&&attempt<2)continue;
      if(error instanceof Prisma.PrismaClientKnownRequestError && error.code==='P2002' && resource.table==='printers') {
        const target = error.meta?.target;
        const names = Array.isArray(target) ? target.map(String) : [String(target ?? '')];
        if(names.some((name) => name.includes('serial_number')))
          throw new AppError(409,'Nomor serial tersebut sudah digunakan oleh printer lain.','DUPLICATE_PRINTER_SERIAL');
      }
      throw error;
    }
  }
  throw new AppError(409,'This record changed concurrently. Please try again.');
}
