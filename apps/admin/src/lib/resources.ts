import { useQuery } from '@tanstack/react-query';
import type { ResourceDefinition } from '@uni-nexus/shared';
import { api, type Envelope } from './api';
import { useAuth } from './auth';
import { metadataLabel } from './format';

const names: Record<string, [string, string?]> = {
  customers: ['Pelanggan'], 'product-categories': ['Kategori Produk'], products: ['Produk'],
  'product-variants': ['Varian Produk'], 'product-images': ['Gambar Produk'], 'product-assets': ['Berkas Produk'],
  'product-sales-channels': ['Kanal Penjualan'], 'request-files': ['Berkas Referensi'], 'request-notes': ['Catatan Permintaan'],
  'design-tasks': ['Tugas Desain'], 'design-assets': ['Aset Desain'], 'quotation-items': ['Item Penawaran'],
  'order-items': ['Item Pesanan'], 'print-profiles': ['Profil Cetak'], 'slicing-results': ['Hasil Slicing'],
  materials: ['Material'], 'print-failures': ['Kegagalan Cetak dan Sisa Filamen', 'Kegagalan Cetak'],
  experiments: ['Eksperimen'], 'experiment-measurements': ['Pengukuran'], 'production-costs': ['Rincian Biaya Produksi', 'Biaya Produksi'],
  'qc-check-items': ['Daftar Pemeriksaan QC', 'Pemeriksaan QC'], 'packaging-types': ['Jenis Pengemasan'],
  'ip-reviews': ['Pemeriksaan IP dan Lisensi'], 'ip-review-checklists': ['Daftar Pemeriksaan IP'],
  'notification-settings': ['Pengaturan Notifikasi'], notifications: ['Notifikasi'],
  'audit-logs': ['Riwayat Audit', 'Catatan Audit'], 'workspace-settings': ['Pengaturan Ruang Kerja'],
};
const groups: Record<string, string> = {
  Sales: 'Penjualan', Catalog: 'Penjualan', Design: 'Desain', Finance: 'Keuangan',
  Production: 'Operasional', Inventory: 'Operasional', Quality: 'Kualitas', Settings: 'Pengaturan',
  Workspace: 'Ruang Kerja', Produksi: 'Operasional', Inventaris: 'Operasional',
};
const descriptions: Record<string, string> = {
  customers: 'Kontak pelanggan yang digunakan bersama di seluruh ruang kerja.',
  products: 'Detail produk internal dan harga jual yang tercatat.',
  'print-profiles': 'Simpan setelan cetak sesuai printer dan material.',
  'production-costs': 'Catatan biaya aktual dan estimasi yang terkait dengan pekerjaan produksi.',
  'pricing-rules': 'Kelola tarif, harga minimum, dan biaya jasa untuk penawaran.',
  'design-tasks': 'Ajukan pekerjaan desain 3D untuk permintaan pelanggan dan pilih anggota yang akan mengerjakannya.',
  'design-assets': 'Model dan berkas desain yang dapat dihubungkan ke permintaan atau produk.',
};

function localizedResources(items: ResourceDefinition[]) {
  return items.map((item) => {
    const [title, singular = title] = names[item.key] ?? [item.title, item.singular];
    return {
      ...item, title, singular, description: descriptions[item.key] ?? '',
      group: groups[item.group] ?? item.group,
      fields: item.fields.map((field) => ({ ...field, label: metadataLabel(field.label) })),
      relations: item.relations?.map((relation) => ({ ...relation, label: names[relation.resource]?.[0] ?? metadataLabel(relation.label) })),
    };
  });
}

export function useResources() {
  const { workspace } = useAuth();
  return useQuery({ queryKey: ['resources', workspace?.id], enabled: !!workspace, staleTime: 300_000, queryFn: async () => (await api<Envelope<ResourceDefinition[]>>('/meta', { workspace: workspace!.id })).data, select: localizedResources });
}
