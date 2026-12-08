import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Boxes, ChevronLeft, ChevronRight } from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';
import { EmptyState, ErrorState, PageHeader, Spinner } from '../components/ui';
import { api, fetchAsset, type Page } from '../lib/api';
import { useAuth } from '../lib/auth';
import { money } from '../lib/format';

type CatalogProduct = {
  id: string;
  name: string;
  code: string | null;
  material: string | null;
  unit_cost: string | null;
  price: string | null;
  currency: string;
  quantity: number;
  latest_production_at: string;
  available: boolean;
  thumbnail_file: string | null;
  thumbnail_url: string | null;
};

function CatalogThumbnail({ product, workspace }: { product: CatalogProduct; workspace: string }) {
  const [localUrl, setLocalUrl] = useState<string>();
  const [broken, setBroken] = useState(false);
  const { thumbnail_file: file, thumbnail_url: publicUrl } = product;
  useEffect(() => {
    if (!file || publicUrl) return;
    const controller = new AbortController();
    let url: string | undefined;
    void fetchAsset('/files/product-images/' + file, workspace, controller.signal)
      .then((blob) => {
        if (controller.signal.aborted) return;
        url = URL.createObjectURL(blob);
        setLocalUrl(url);
      })
      .catch(() => undefined);
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [file, publicUrl, workspace]);
  const src = publicUrl ?? localUrl;
  return (
    <span className="catalog-thumbnail">
      {src && !broken ? (
        <img src={src} alt="" loading="lazy" onError={() => setBroken(true)} />
      ) : (
        <Boxes size={21} aria-hidden />
      )}
    </span>
  );
}

export function ProductCatalog() {
  const { workspace } = useAuth();
  const [params, setParams] = useSearchParams();
  const search = params.get('search') ?? '';
  const page = Math.max(1, Number.parseInt(params.get('page') || '1', 10) || 1);
  const query = useQuery({
    queryKey: ['production-catalog', workspace!.id, search, page],
    queryFn: () =>
      api<Page<CatalogProduct>>(
        '/workflows/catalog?' + new URLSearchParams({ search, page: String(page) }),
        { workspace: workspace!.id },
      ),
  });
  const changePage = (next: number) => setParams({ search, page: String(next) });
  return (
    <>
      <PageHeader
        eyebrow="PENJUALAN"
        title="Katalog Produk"
        description="Produk yang sudah selesai dibuat dan lulus QC."
      />
      <section className="panel workbench-panel">
        <label className="field catalog-search">
          <span>Cari Produk</span>
          <input
            type="search"
            maxLength={150}
            value={search}
            placeholder="Nama atau kode produk"
            onChange={(event) => setParams({ search: event.target.value }, { replace: true })}
          />
        </label>
        {query.isPending ? (
          <Spinner />
        ) : query.isError ? (
          <ErrorState error={query.error} retry={() => void query.refetch()} />
        ) : !query.data.data.length ? (
          <EmptyState
            title={search ? 'Produk tidak ditemukan' : 'Belum ada produk lulus QC'}
            description={
              search
                ? 'Coba nama atau kode produk lain.'
                : 'Produk muncul setelah pekerjaan produksi terkait selesai dan lulus QC.'
            }
          />
        ) : (
          <div className="workbench-table">
            <table>
              <thead>
                <tr>
                  {[
                    'Produk',
                    'Material',
                    'HPP Tercatat / Unit',
                    'Harga Jual',
                    'Unit Layak',
                    'Produksi Terakhir',
                    'Ketersediaan',
                    '',
                  ].map((heading) => (
                    <th key={heading} scope="col">
                      {heading}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {query.data.data.map((product) => (
                  <tr key={product.id}>
                    <td>
                      <div className="catalog-name">
                        <CatalogThumbnail
                          key={product.thumbnail_file ?? product.thumbnail_url}
                          product={product}
                          workspace={workspace!.id}
                        />
                        <div>
                          <strong>{product.name}</strong>
                          <small>{product.code ?? 'Tanpa kode'}</small>
                        </div>
                      </div>
                    </td>
                    <td>{product.material ?? '—'}</td>
                    <td>{product.unit_cost == null ? '—' : money(product.unit_cost)}</td>
                    <td>
                      {product.price == null
                        ? '—'
                        : product.currency === 'IDR'
                          ? money(product.price)
                          : product.currency + ' ' + product.price}
                    </td>
                    <td>{product.quantity.toLocaleString('id-ID')}</td>
                    <td>{new Date(product.latest_production_at).toLocaleDateString('id-ID')}</td>
                    <td>{product.available ? 'Tersedia' : 'Tidak tersedia'}</td>
                    <td>
                      <Link className="button secondary small" to={'/app/products/' + product.id}>
                        Lihat Detail
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {query.data && (query.data.meta.totalPages > 1 || page > 1) && (
          <div className="workbench-pagination">
            <button
              className="button secondary small"
              disabled={page <= 1}
              onClick={() => changePage(page - 1)}
            >
              <ChevronLeft size={16} />
              Sebelumnya
            </button>
            <span>
              Halaman {page} dari {query.data.meta.totalPages}
            </span>
            <button
              className="button secondary small"
              disabled={page >= query.data.meta.totalPages}
              onClick={() => changePage(page + 1)}
            >
              Berikutnya
              <ChevronRight size={16} />
            </button>
          </div>
        )}
      </section>
    </>
  );
}
