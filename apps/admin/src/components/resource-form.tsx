import { useMemo, useState } from 'react';
import { Controller, useForm, type Control, type FieldErrors } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Check, LoaderCircle, Search, Upload } from 'lucide-react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { hasPermission, type FieldDefinition, type ResourceDefinition } from '@uni-nexus/shared';
import { ApiError, api, body, message, type Envelope, type Page, type Row } from '../lib/api';
import { useAuth } from '../lib/auth';
import { fieldValueLabel, metadataLabel, recordName, resourcePath } from '../lib/format';
import { PageHeader, useToast } from './ui';
import { PrinterPhoto, PrinterRelationSelector } from './special-resource-grids';
import { RequestConnectionPicker, requestConnections } from './request-connection-picker';

export const uploadResources = new Set(['request-files', 'design-assets', 'product-assets', 'product-images']);
type Values = Record<string, unknown>;
const draftConnectionFields: Partial<Record<string, string>> = {
  customer_id: 'new_customer_name',
  existing_product_id: 'new_product_name',
};
const designAssetTypes: Partial<Record<string, string>> = {
  stl: 'STL', '3mf': '3MF', obj: 'OBJ', blend: 'BLEND', gcode: 'GCODE',
};

function trimInput(value: unknown) {
  return typeof value === 'string' ? value.trim() : value;
}

function isHttpUrl(value: string) {
  try {
    return ['https:', 'http:'].includes(new URL(value).protocol);
  } catch {
    return false;
  }
}

function validationDetails(error: unknown): { path: string; message: string }[] {
  if (!(error instanceof ApiError) || !Array.isArray(error.details)) return [];
  return error.details.filter((detail) =>
    detail && typeof detail.path === 'string' && typeof detail.message === 'string',
  );
}

function isConnectionDraft(value: unknown): value is { name: string } {
  return typeof value === 'object' && value !== null && 'name' in value && typeof value.name === 'string';
}

function inputValue(value: unknown, field: FieldDefinition): unknown {
  if (value === null || value === undefined) return field.type === 'boolean' ? false : '';
  if (field.type === 'json') return typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  if (field.type === 'date') return String(value).slice(0, 10);
  if (field.type === 'datetime') { const date = new Date(String(value)); if (Number.isNaN(date.valueOf())) return ''; return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16); }
  if (field.type === 'boolean') return Boolean(value);
  return String(value);
}

function fieldGroup(field: FieldDefinition): string {
  if (field.type === 'relation') return 'Koneksi';
  if (field.type === 'textarea' || field.type === 'json') return 'Catatan & detail tambahan';
  if (field.type === 'decimal' || field.type === 'integer') return 'Kuantitas & pengukuran';
  return 'Detail utama';
}

function RelationInput({ field, value, change, invalid, inputRef, onBlur }: { field: FieldDefinition; value: string; change: (value: string) => void; invalid: boolean; inputRef: (element: HTMLSelectElement | null) => void; onBlur: () => void }) {
  const { workspace } = useAuth();
  const [search, setSearch] = useState('');
  const query = useQuery({ queryKey: ['options', workspace!.id, field.reference, search], queryFn: () => api<Page>(`/${field.reference}?pageSize=100&search=${encodeURIComponent(search)}`, { workspace: workspace!.id }), staleTime: 60_000 });
  const selected = useQuery({ queryKey: ['record', workspace!.id, field.reference, value], enabled: !!value && !query.data?.data.some((item) => item.id === value), queryFn: async () => (await api<Envelope<Row>>(`/${field.reference}/${value}`, { workspace: workspace!.id })).data, staleTime: 60_000 });
  const options = query.data?.data || [];
  return <div className="relation-picker"><div className="relation-search"><Search size={14} /><input aria-label={`Cari ${metadataLabel(field.label).toLowerCase()}`} placeholder="Cari catatan…" value={search} onChange={(event) => setSearch(event.target.value)} /></div><select id={field.name} ref={inputRef} onBlur={onBlur} aria-label={metadataLabel(field.label)} aria-invalid={invalid} aria-describedby={invalid ? `${field.name}-error` : undefined} value={value} onChange={(event) => change(event.target.value)}><option value="">{query.isPending ? 'Memuat opsi…' : `Pilih ${metadataLabel(field.label).toLowerCase()}`}</option>{value && !options.some((option) => option.id === value) && <option value={value}>{selected.data ? recordName(selected.data) : `Catatan terpilih #${value}`}</option>}{options.map((option) => <option value={option.id} key={option.id}>{recordName(option)}</option>)}</select>{query.isError ? <small className="field-error">{message(query.error)}</small> : !query.isPending && !options.length && <small>Tidak ada catatan yang cocok. Buat catatan terkait terlebih dahulu.</small>}{(query.data?.meta?.total || 0) > 100 && <small>Ketik untuk mempersempit daftar catatan yang tersedia.</small>}</div>;
}

function FormField({ field, control, errors, isCustomRequest }: { field: FieldDefinition; control: Control<Values>; errors: FieldErrors<Values>; isCustomRequest: boolean }) {
  const error = errors[field.name];
  const wide = field.type === 'textarea' || field.type === 'json';
  const requestConnection = isCustomRequest ? requestConnections[field.name as keyof typeof requestConnections] : undefined;
  const label = isCustomRequest && field.name === 'existing_product_id' ? 'Produk Terkait' : metadataLabel(field.label);
  return <div className={`field ${wide ? 'full-width' : ''}`}><label htmlFor={field.name}>{label}{field.required && <span className="required" aria-hidden={requestConnection ? true : undefined}> *</span>}</label><Controller control={control} name={field.name} render={({ field: controller }) => {
    const common = { id: field.name, name: controller.name, onBlur: controller.onBlur, ref: controller.ref, 'aria-invalid': !!error, 'aria-describedby': error ? `${field.name}-error` : undefined };
    if (requestConnection) return (
      <RequestConnectionPicker
        id={field.name}
        connection={requestConnection}
        value={isConnectionDraft(controller.value) ? controller.value : String(controller.value || '')}
        required={field.required}
        invalid={!!error}
        inputRef={controller.ref}
        onBlur={controller.onBlur}
        onChange={controller.onChange}
      />
    );
    if (field.type === 'relation' && field.reference === 'printers') return <PrinterRelationSelector value={String(controller.value || '')} onChange={controller.onChange} invalid={!!error} />;
    if (field.type === 'relation') return <RelationInput field={field} value={String(controller.value || '')} change={controller.onChange} invalid={!!error} inputRef={controller.ref} onBlur={controller.onBlur} />;
    if (field.type === 'boolean') return <label className="checkbox-field"><input {...common} type="checkbox" checked={Boolean(controller.value)} onChange={(event) => controller.onChange(event.target.checked)} /><span>{controller.value ? 'Aktif' : 'Nonaktif'}</span></label>;
    if (field.type === 'select') return <select {...common} value={String(controller.value || '')} onChange={controller.onChange}><option value="">Pilih {metadataLabel(field.label).toLowerCase()}</option>{field.options?.map((option) => <option key={option} value={option}>{fieldValueLabel(field.name, option)}</option>)}</select>;
    if (wide) return <textarea {...common} className={field.type === 'json' ? 'json-input' : undefined} rows={field.type === 'json' ? 6 : 4} maxLength={field.maxLength} value={String(controller.value || '')} onChange={controller.onChange} placeholder={field.type === 'json' ? '{ }' : field.name === 'external_url' ? 'https://…' : `Tambahkan ${metadataLabel(field.label).toLowerCase()}…`} />;
    if (field.name === 'color_hex') {
      const color = String(controller.value ?? '');
      const picker = /^#[0-9a-fA-F]{6}$/.test(color) ? color.toUpperCase() : '#B9BDC3';
      return <div className="color-hex-input"><input {...common} type="text" maxLength={7} value={color} placeholder="#FAD02C" onChange={(event) => controller.onChange(event.target.value.toUpperCase())} /><input type="color" aria-label="Pilih warna filamen" value={picker} onChange={(event) => controller.onChange(event.target.value.toUpperCase())} /></div>;
    }
    return <input {...common} type={field.type === 'date' ? 'date' : field.type === 'datetime' ? 'datetime-local' : field.name === 'email' ? 'email' : 'text'} inputMode={field.type === 'decimal' ? 'decimal' : field.type === 'integer' ? 'numeric' : undefined} maxLength={field.maxLength} value={String(controller.value ?? '')} onChange={controller.onChange} placeholder={field.type === 'decimal' || field.type === 'integer' ? '0' : undefined} />;
  }} />{error && <small id={`${field.name}-error`} className="field-error">{String(error.message)}</small>}{field.type === 'decimal' && <small>{/gram/.test(field.name) ? 'Berat dalam gram.' : /_mm|diameter|nozzle|layer_height/.test(field.name) ? 'Ukuran dalam milimeter.' : /price|cost|fee|amount/.test(field.name) ? 'Nominal dalam Rupiah. Gunakan titik untuk desimal.' : 'Gunakan titik sebagai pemisah desimal.'}</small>}{field.type === 'json' && <small>Masukkan JSON yang valid. Kosongkan jika tidak ada data tambahan.</small>}</div>;
}

export function ResourceForm({ resource, record }: { resource: ResourceDefinition; record?: Row }) {
  const { workspace } = useAuth();
  const [params] = useSearchParams();
  const [file, setFile] = useState<File | null>(null);
  const [printerPhoto, setPrinterPhoto] = useState<File | null>(null);
  const navigate = useNavigate();
  const client = useQueryClient();
  const toast = useToast();
  const isCto = workspace?.role.toUpperCase() === 'CTO';
  const isCustomRequest = resource.key === 'custom-requests';
  const isDesignAsset = resource.key === 'design-assets';
  const newDesignTask = resource.key === 'design-tasks' && !record;
  const restrictedIntake = isCustomRequest && !record && !hasPermission(workspace?.role ?? '', 'sales');
  const printerOperationalFields = new Set(['serial_number', 'location', 'status', 'last_maintenance_at']);
  const fields = resource.fields.filter((field) =>
    !field.readOnly &&
    (resource.key !== 'printers' || printerOperationalFields.has(field.name)) &&
    (!restrictedIntake || !['status', 'assigned_designer_id'].includes(field.name)) &&
    (!newDesignTask || !['status', 'started_at', 'completed_at'].includes(field.name)),
  ).map((field) => {
    if (newDesignTask && field.name === 'assigned_to_user_id') return { ...field, required: true };
    if (resource.key === 'design-tasks' && field.name === 'notes') return { ...field, label: 'Instruksi Desain' };
    if (isDesignAsset && field.name === 'external_url') return { ...field, label: 'Tautan Eksternal (opsional)' };
    return field;
  });
  const groups = ['Detail utama', 'Koneksi', 'Kuantitas & pengukuran', 'Catatan & detail tambahan'].map((title) => ({ title, fields: fields.filter((field) => fieldGroup(field) === title) })).filter((group) => group.fields.length);
  const schema = useMemo(() => z.record(z.string(), z.unknown()).superRefine((values, context) => {
    for (const field of fields) {
      const value = trimInput(values[field.name]);
      const empty = value === '' || value === undefined || value === null;
      const issue = (message: string) => context.addIssue({ code: 'custom', message, path: [field.name] });
      if (field.required && empty) { issue(`${metadataLabel(field.label)} wajib diisi.`); continue; }
      if (empty) continue;
      if (field.type === 'decimal' && !/^-?\d+(\.\d+)?$/.test(String(value))) issue('Masukkan angka desimal yang valid.');
      if (field.type === 'decimal' && field.scale !== undefined && (String(value).split('.')[1]?.length || 0) > field.scale) issue(`Gunakan maksimal ${field.scale} angka desimal.`);
      if (field.type === 'integer' && (!/^-?\d+$/.test(String(value)) || !Number.isSafeInteger(Number(value)))) issue('Masukkan angka bulat yang valid.');
      if (field.type === 'relation' && !isConnectionDraft(value) && !/^[1-9]\d{0,19}$/.test(String(value))) issue('Pilih catatan yang valid.');
      if (field.maxLength && String(value).length > field.maxLength) issue(`Gunakan maksimal ${field.maxLength} karakter.`);
      if (field.type === 'json') { try { JSON.parse(String(value)); } catch { issue('Masukkan JSON yang valid.'); } }
      if (field.name === 'email' && !z.string().email().safeParse(value).success) issue('Masukkan alamat email yang valid.');
      if (/(?:url)$/.test(field.name) && !isHttpUrl(String(value))) issue('Masukkan tautan lengkap yang diawali https:// atau http://.');
      if (field.name === 'color_hex' && !/^#[0-9A-F]{6}$/.test(String(value).toUpperCase())) issue('Gunakan kode warna HEX dengan format #RRGGBB.');
      if ((field.type === 'date' || field.type === 'datetime') && Number.isNaN(new Date(String(value)).valueOf())) issue('Masukkan tanggal yang valid.');
    }
  }), [fields]);
  const defaults = Object.fromEntries(fields.map((field) => [field.name, inputValue(record ? record[field.name] : params.get(field.name) ?? field.default, field)]));
  const form = useForm<Values>({ resolver: zodResolver(schema), defaultValues: defaults });
  const selectAttachment = (attachment: File | null) => {
    setFile(attachment);
    if (!isDesignAsset || !attachment) return;
    const filename = attachment.name.slice(0, 255);
    const extension = filename.split('.').pop()?.toLowerCase() ?? '';
    form.setValue('file_name', filename, { shouldDirty: true, shouldValidate: true });
    const inferredType = designAssetTypes[extension];
    if (inferredType || !form.getValues('asset_type')) {
      form.setValue('asset_type', inferredType ?? 'OTHER', { shouldDirty: true, shouldValidate: true });
    }
  };
  const mutation = useMutation({ mutationFn: async (values: Values) => {
    const payload: Values = {};
    for (const field of fields) {
      if (record && !form.formState.dirtyFields[field.name]) continue;
      const value = trimInput(values[field.name]);
      const draftField = isCustomRequest && draftConnectionFields[field.name];
      if (draftField && isConnectionDraft(value)) {
        payload[draftField] = value.name;
        continue;
      }
      if (value === '' || value === undefined || value === null) { if (record && field.nullable) payload[field.name] = null; continue; }
      payload[field.name] = field.type === 'integer' ? Number(value) : field.type === 'datetime' ? new Date(String(value)).toISOString() : field.type === 'json' ? JSON.parse(String(value)) : value;
    }
    if (isDesignAsset && file && !record) {
      const data = new FormData();
      data.append('metadata', body(payload));
      data.append('file', file);
      return (await api<Envelope<Row>>('/files/design-assets', { method: 'POST', body: data, workspace: workspace!.id })).data;
    }
    const result = await api<Envelope<Row>>(`/${resource.key}${record ? `/${record.id}` : ''}`, { method: record ? 'PATCH' : 'POST', body: body(payload), workspace: workspace!.id });
    if (file) {
      const data = new FormData(); data.append('file', file);
      try { await api(`/files/${resource.key}/${result.data.id}`, { method: 'POST', body: data, workspace: workspace!.id }); }
      catch (error) { toast(`Catatan disimpan. Unggah berkas gagal: ${message(error)} Buka catatan untuk mencoba mengunggah kembali.`, true); }
    }
    if (printerPhoto) {
      const data = new FormData(); data.append('file', printerPhoto);
      try { await api(`/printers/${result.data.id}/photo`, { method: 'POST', body: data, workspace: workspace!.id }); }
      catch (error) { toast(`Printer disimpan. Unggah foto gagal: ${message(error)}`, true); }
    }
    return result.data;
  }, onError: (error) => {
    let focus = true;
    for (const detail of validationDetails(error)) {
      if (fields.some((field) => field.name === detail.path)) {
        form.setError(detail.path, { type: 'server', message: detail.message }, { shouldFocus: focus });
        focus = false;
      }
    }
  }, onSuccess: async (saved) => {
    await client.invalidateQueries({ predicate: (query) => !['session', 'resources', 'setup-status'].includes(String(query.queryKey[0])) });
    toast(newDesignTask ? 'Tugas desain diajukan.' : `${resource.singular} ${record ? 'diperbarui' : 'dibuat'}.`);
    navigate(`${resourcePath(resource.key)}/${saved.id}`);
  } });
  const removePrinterPhoto = useMutation({ mutationFn: () => api(`/printers/${record!.id}/photo`, { method: 'DELETE', workspace: workspace!.id }), onSuccess: async () => { await client.invalidateQueries({ predicate: (query) => ['record', 'records'].includes(String(query.queryKey[0])) }); toast('Foto printer dihapus.'); }, onError: (error) => toast(message(error), true) });
  const hasPrinterPhoto = Boolean(record?.photo_url);
  const offFormErrors = validationDetails(mutation.error).filter((detail) => !fields.some((field) => field.name === detail.path));
  const printerPhotoSection = resource.key === 'printers' && isCto && record && !record.printer_catalog_id ? <section className="panel form-section"><div className="form-section-heading"><Upload size={18} /><h2>Foto Printer</h2></div><label className="upload-drop"><Upload size={25} /><strong>{printerPhoto ? printerPhoto.name : hasPrinterPhoto ? 'Ganti foto printer' : 'Pilih foto printer'}</strong><span>PNG, JPG, WEBP, atau GIF. Foto unit lama hanya dapat dikelola oleh CTO.</span><input type="file" accept="image/png,image/jpeg,image/webp,image/gif" aria-label="Pilih foto printer" onChange={(event) => setPrinterPhoto(event.target.files?.[0] || null)} /></label>{hasPrinterPhoto && <button type="button" className="button danger small" onClick={() => removePrinterPhoto.mutate()} disabled={removePrinterPhoto.isPending}>Hapus Foto</button>}</section> : resource.key === 'printers' && record ? <section className="panel form-section"><div className="form-section-heading"><h2>Data Printer</h2></div><PrinterPhoto printer={record} className="printer-edit-photo" /><p className="helper-note">Foto dan spesifikasi model dikelola melalui Data Printer oleh CTO.</p></section> : null;
  return <><Link className="back-link" to={`${resourcePath(resource.key)}${record ? `/${record.id}` : ''}`}><ArrowLeft size={16} />Kembali ke {record ? resource.singular.toLowerCase() : resource.title.toLowerCase()}</Link><PageHeader eyebrow={resource.group.toUpperCase()} title={`${record ? 'Edit' : 'Baru'} ${resource.singular.toLowerCase()}`} description={record ? `Perbarui detail untuk ${recordName(record)}.` : resource.description} /><form onSubmit={form.handleSubmit((values) => mutation.mutate(values))} noValidate><div className="form-layout"><div className="form-sections">{groups.map((group) => <section className="panel form-section" key={group.title}><div className="form-section-heading"><h2>{group.title}</h2></div><div className="form-grid">{group.fields.map((field) => <FormField field={field} key={field.name} control={form.control} errors={form.formState.errors} isCustomRequest={resource.key === 'custom-requests'} />)}</div></section>)}{printerPhotoSection}{uploadResources.has(resource.key) && <section className="panel form-section"><div className="form-section-heading"><Upload size={18} /><h2>Lampirkan Berkas</h2></div><label className="upload-drop"><Upload size={25} /><strong>{file ? file.name : 'Pilih berkas untuk dilampirkan'}</strong><span>Gambar, dokumen, atau berkas model 3D yang didukung. Unggahan bersifat privat.</span><input type="file" aria-label="Pilih lampiran" onChange={(event) => selectAttachment(event.target.files?.[0] ?? null)} /></label></section>}</div><aside className="form-aside"><div className="panel form-guidance"><h3>Detail Penyimpanan</h3><p><span className="required">*</span> Kolom wajib diisi</p><p>Perubahan disimpan ke <strong>{workspace?.name}</strong>.</p></div></aside></div>{mutation.isError && <div className="form-error save-error" role="alert"><div>{message(mutation.error)}{offFormErrors.length > 0 && <ul>{offFormErrors.map((detail, index) => <li key={index}>{detail.message}</li>)}</ul>}</div></div>}<div className="form-actions"><Link className="button secondary" to={`${resourcePath(resource.key)}${record ? `/${record.id}` : ''}`}>Batal</Link><button className="button primary" type="submit" disabled={mutation.isPending}>{mutation.isPending ? <LoaderCircle className="spin" size={16} /> : <Check size={16} />}{mutation.isPending ? 'Menyimpan…' : record ? 'Simpan Perubahan' : newDesignTask ? 'Ajukan Tugas Desain' : `Buat ${resource.singular.toLowerCase()}`}</button></div></form></>;
}
