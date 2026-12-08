import { lazy, Suspense, useEffect, useRef, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Box, Download, ImagePlus, Sparkles } from 'lucide-react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { EmptyState, ErrorState, PageHeader, Spinner, useToast } from '../components/ui';
import {
  ApiError,
  api,
  body,
  downloadBlob,
  fetchAsset,
  message,
  type Envelope,
  type Page,
} from '../lib/api';
import { useAuth } from '../lib/auth';

const ModelViewer = lazy(() =>
  import('../components/model-viewer').then(({ ModelViewer }) => ({ default: ModelViewer })),
);
type Provider = {
  provider: 'gemini';
  state: 'configured' | 'configuration_required' | 'authentication_required' | 'unavailable';
  model: string | null;
  detail?: string;
  maxImage: number;
  canPrepare: boolean;
  canDesign: boolean;
  canCalculate: boolean;
};
type Order = {
  id: string;
  order_number: string | null;
  customers: { full_name: string };
  order_items: Array<{ id: string; item_name: string }>;
};
type Mesh = {
  width: number;
  height: number;
  depth: number;
  vertices: number;
  faces: number;
  invalidFaces: number;
  boundaryEdges: number;
  nonManifoldEdges: number;
  reversedEdges: number;
  components: number;
  watertight: boolean;
  winding: 'outward' | 'inward' | 'undetermined';
  upAxis: 'Y';
};
type Job = {
  id: string;
  name: string;
  provider: 'gemini' | 'openai' | 'hunyuan' | 'tripo' | 'local' | 'tencent';
  status: string;
  order_id: string | null;
  product_id: string | null;
  design_asset_id: string | null;
  mesh_report: Mesh | null;
  error: string | null;
  canManage: boolean;
  retryable: boolean;
  created_at: string;
  users: { full_name: string } | null;
  orders: { order_number: string | null } | null;
};
const statusLabels: Record<string, string> = {
  WAITING: 'Menunggu',
  SUBMITTING: 'Sedang Diproses',
  QUEUED: 'Dalam Antrean',
  PROCESSING: 'Sedang Diproses',
  COMPLETED: 'Selesai',
  FAILED: 'Gagal',
};
const hasPendingStatus = (status: string) =>
  ['WAITING', 'SUBMITTING', 'QUEUED', 'PROCESSING'].includes(status);
const isPending = (job: Job | undefined) =>
  job?.provider === 'gemini' && hasPendingStatus(job.status);
const providerLabel: Record<Job['provider'], string> = {
  gemini: 'Gemini',
  openai: 'OpenAI',
  hunyuan: 'Hunyuan3D',
  tripo: 'Tripo AI',
  tencent: 'Tencent HY 3D Global',
  local: 'Hunyuan3D 2.1 Lokal',
};
const providerStatus: Record<Provider['state'], string> = {
  configuration_required: 'Pengelola perlu memasang kunci API Gemini.',
  authentication_required: 'Kunci Gemini ditolak atau proyek belum memiliki akses ke model ini.',
  unavailable: 'API Gemini belum dapat dihubungi.',
  configured: 'API Gemini terhubung.',
};
const axisLabels = { width: 'Lebar (X)', height: 'Tinggi (Y)', depth: 'Kedalaman (Z)' } as const;

function JobStatus({ job }: { job: Job }) {
  const color = job.status === 'COMPLETED' ? 'green' : job.status === 'FAILED' ? 'red' : 'amber';
  return (
    <span className={'badge ' + color}>
      <span className="badge-dot" />
      {job.provider !== 'gemini' && hasPendingStatus(job.status)
        ? 'Antrean provider lama'
        : (statusLabels[job.status] ?? job.status)}
    </span>
  );
}

function OrderPicker({
  workspace,
  value,
  onChange,
  linked,
}: {
  workspace: string;
  value: string;
  onChange: (value: string, order?: Order) => void;
  linked?: Job;
}) {
  const [search, setSearch] = useState('');
  const orders = useQuery({
    queryKey: ['generation-orders', workspace, search],
    queryFn: async () =>
      (
        await api<Envelope<Order[]>>(
          '/generation/order-options?' + new URLSearchParams({ search }),
          { workspace },
        )
      ).data,
  });
  return (
    <div className="workbench-grid">
      <label className="field">
        <span>Cari Pesanan</span>
        <input
          type="search"
          value={search}
          maxLength={150}
          placeholder="Nomor pesanan atau nama pelanggan"
          onChange={(event) => setSearch(event.target.value)}
        />
      </label>
      <label className="field">
        <span>Pesanan Terkait</span>
        <select
          value={value}
          onChange={(event) => {
            const id = event.target.value;
            onChange(
              id,
              orders.data?.find((row) => row.id === id),
            );
          }}
        >
          <option value="">Tanpa pesanan</option>
          {value && !orders.data?.some((order) => order.id === value) && (
            <option value={value}>{linked?.orders?.order_number ?? 'Pesanan #' + value}</option>
          )}
          {orders.data?.map((order) => (
            <option key={order.id} value={order.id}>
              {order.order_number ?? '#' + order.id} · {order.customers.full_name}
            </option>
          ))}
        </select>
      </label>
      {orders.isError && (
        <p className="field-error" role="alert">
          {message(orders.error)}
        </p>
      )}
    </div>
  );
}

function GenerationImageInput({
  file,
  maxSize,
  disabled,
  onChange,
}: {
  file: File | null;
  maxSize: number;
  disabled: boolean;
  onChange: (file: File | null) => void;
}) {
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState('');
  const preview = useRef<HTMLImageElement>(null);
  useEffect(() => {
    if (!file || !preview.current) return;
    const url = URL.createObjectURL(file);
    preview.current.src = url;
    return () => URL.revokeObjectURL(url);
  }, [file]);

  const maxMb = (maxSize / (1024 * 1024)).toLocaleString('id-ID', { maximumFractionDigits: 2 });
  const choose = (image: File | undefined) => {
    if (!image || disabled) return;
    const extension = image.name.match(/\.(png|jpe?g|webp)$/i)?.[1]?.toLowerCase();
    const mime = extension && (extension.startsWith('jp') ? 'image/jpeg' : 'image/' + extension);
    if (!mime || (image.type && image.type !== mime) || !image.size || image.size > maxSize) {
      onChange(null);
      setError('Pilih gambar PNG, JPG, atau WebP dengan ukuran maksimal ' + maxMb + ' MB.');
      return;
    }
    setError('');
    onChange(image.type ? image : new File([image], image.name, { type: mime }));
  };

  return (
    <div className="generation-image">
      <label
        className={'upload-drop generation-upload' + (dragging ? ' dragging' : '')}
        onDragOver={(event) => {
          if (!event.dataTransfer.types.includes('Files')) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = disabled ? 'none' : 'copy';
          setDragging(!disabled);
        }}
        onDragLeave={(event) => {
          if (
            !(event.relatedTarget instanceof Node) ||
            !event.currentTarget.contains(event.relatedTarget)
          )
            setDragging(false);
        }}
        onDrop={(event) => {
          event.preventDefault();
          setDragging(false);
          choose(event.dataTransfer.files[0]);
        }}
      >
        {file ? (
          <img ref={preview} alt="Pratinjau gambar referensi" draggable={false} />
        ) : (
          <ImagePlus size={28} />
        )}
        <strong>{file?.name ?? 'Tarik gambar ke sini atau pilih berkas'}</strong>
        <span>PNG, JPG, WebP · Maks. {maxMb} MB</span>
        <input
          type="file"
          accept="image/png,image/jpeg,image/webp"
          aria-label="Pilih gambar referensi"
          onChange={(event) => {
            choose(event.currentTarget.files?.[0]);
            event.currentTarget.value = '';
          }}
        />
      </label>
      {file && (
        <button
          type="button"
          className="button secondary small"
          onClick={() => {
            onChange(null);
            setError('');
          }}
        >
          Hapus Gambar
        </button>
      )}
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

function GenerationForm({
  workspace,
  provider,
  created,
}: {
  workspace: string;
  provider: Provider;
  created: (id: string) => void;
}) {
  const [name, setName] = useState('');
  const [prompt, setPrompt] = useState('');
  const [mode, setMode] = useState<'text' | 'image'>('text');
  const [image, setImage] = useState<File | null>(null);
  const [imageNotes, setImageNotes] = useState('');
  const [orderId, setOrderId] = useState('');
  const job = useMutation({
    mutationFn: (input: FormData | { name: string; prompt: string; orderId?: string }) =>
      api<Envelope<Job>>('/generation', {
        workspace,
        method: 'POST',
        body: input instanceof FormData ? input : body(input),
      }),
    onSuccess: ({ data }) => created(data.id),
  });
  const ready = provider.state === 'configured';
  const canSubmit =
    ready && !job.isPending && (mode === 'image' ? !!image : prompt.trim().length >= 3);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!canSubmit) return;
    if (mode === 'image' && image) {
      const form = new FormData();
      const filename = image.name
        .replace(/\.[^.]+$/, '')
        .replace(/\p{Cc}/gu, '')
        .trim()
        .slice(0, 90);
      form.set('name', name.trim() || filename || 'Model dari gambar');
      if (imageNotes.trim()) form.set('prompt', imageNotes.trim());
      if (orderId) form.set('orderId', orderId);
      form.set('image', image);
      job.mutate(form);
      return;
    }
    const description = prompt.trim();
    job.mutate({
      prompt: description,
      name: name.trim() || description.replace(/\s+/g, ' ').slice(0, 90),
      orderId: orderId || undefined,
    });
  };

  return (
    <form className="panel workbench-panel generation-form" onSubmit={submit}>
      <h2>Model Baru</h2>
      <fieldset disabled={job.isPending}>
        <label className="field">
          <span>Sumber Model</span>
          <select
            value={mode}
            onChange={(event) => {
              setMode(event.currentTarget.value === 'image' ? 'image' : 'text');
              job.reset();
            }}
          >
            <option value="text">Text to 3D</option>
            <option value="image">Image to 3D</option>
          </select>
        </label>
        {mode === 'image' ? (
          <>
            <GenerationImageInput
              file={image}
              maxSize={provider.maxImage}
              disabled={job.isPending}
              onChange={setImage}
            />
            <label className="field">
              <span>Catatan Model (Opsional)</span>
              <textarea
                rows={3}
                maxLength={1500}
                value={imageNotes}
                placeholder="Contoh: tinggi 20 cm, pertahankan warna dan bentuk utama."
                onChange={(event) => setImageNotes(event.currentTarget.value)}
              />
              <small>Gambar dikirim ke Gemini. Sisi yang tidak terlihat diperkirakan.</small>
            </label>
          </>
        ) : (
          <label className="field">
            <span>Deskripsi Model</span>
            <textarea
              required
              rows={5}
              minLength={3}
              maxLength={1500}
              value={prompt}
              placeholder="Contoh: bangku kayu rendah dengan dudukan bundar dan tiga kaki berwarna biru."
              onChange={(event) => setPrompt(event.target.value)}
            />
            <small>
              Jelaskan bentuk, warna, dan ukuran. Hasil berupa model dari bentuk-bentuk dasar.
            </small>
          </label>
        )}
        <label className="field">
          <span>Nama Model</span>
          <input
            maxLength={180}
            value={name}
            placeholder="Opsional"
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        {provider.canDesign && (
          <OrderPicker workspace={workspace} value={orderId} onChange={setOrderId} />
        )}
        <button className="button primary" disabled={!canSubmit}>
          <Sparkles size={16} />
          {job.isPending ? 'Mengirim…' : 'Generate 3D Model'}
        </button>
        {ready && <p className="helper-note">Setiap generasi memakai kuota API Gemini.</p>}
      </fieldset>
      {job.isError && (
        <p className="field-error" role="alert">
          {message(job.error)}
        </p>
      )}
    </form>
  );
}

function ModelOutput({ job, workspace }: { job: Job; workspace: string }) {
  const [format, setFormat] = useState<'glb' | 'obj' | 'stl'>('glb');
  const [axis, setAxis] = useState<keyof typeof axisLabels>('height');
  const [size, setSize] = useState('');
  const toast = useToast();
  const mesh = job.mesh_report;
  const canConvert = mesh && mesh.faces > 0 && mesh.invalidFaces === 0;
  const number = Number(size);
  const scale = size && mesh ? number / mesh[axis] : 1;
  const badSize =
    size !== '' && (!Number.isFinite(scale) || scale <= 0 || scale > 100_000 || number > 100_000);
  const file = useQuery({
    queryKey: ['generated-file', workspace, job.id],
    queryFn: ({ signal }) => fetchAsset('/generation/' + job.id + '/model', workspace, signal),
    staleTime: Infinity,
    gcTime: 10_000,
    retry: false,
  });
  const download = useMutation({
    mutationFn: async () => {
      const params = new URLSearchParams({ format });
      if (size && mesh) {
        params.set('axis', axis);
        params.set('size', size);
      }
      const blob =
        format === 'glb' && !size && file.data
          ? file.data
          : await fetchAsset('/generation/' + job.id + '/model?' + params, workspace);
      downloadBlob(blob, job.name.replace(/[\\/:*?"<>|]/g, '_') + '.' + format);
    },
    onError: (error) => toast(message(error), true),
  });
  return (
    <>
      {file.isPending ? (
        <Spinner label="Memuat berkas model…" />
      ) : file.isError ? (
        <ErrorState error={file.error} retry={() => void file.refetch()} />
      ) : (
        <Suspense fallback={<Spinner label="Memuat penampil 3D…" />}>
          <ModelViewer file={file.data} />
        </Suspense>
      )}
      {mesh && (
        <section className="mesh-report">
          <h3>Pemeriksaan Mesh</h3>
          <dl>
            {(Object.keys(axisLabels) as Array<keyof typeof axisLabels>).map((key) => (
              <div key={key}>
                <dt>{axisLabels[key]}</dt>
                <dd>
                  {(mesh[key] * (badSize ? 1 : scale)).toLocaleString('id-ID', {
                    maximumFractionDigits: 2,
                  })}{' '}
                  mm
                </dd>
              </div>
            ))}
            <div>
              <dt>Titik Simpul</dt>
              <dd>{mesh.vertices.toLocaleString('id-ID')}</dd>
            </div>
            <div>
              <dt>Jumlah Bidang</dt>
              <dd>{mesh.faces.toLocaleString('id-ID')}</dd>
            </div>
            <div>
              <dt>Bidang Tidak Valid</dt>
              <dd>{mesh.invalidFaces.toLocaleString('id-ID')}</dd>
            </div>
            <div>
              <dt>Tepi Terbuka</dt>
              <dd>{mesh.boundaryEdges.toLocaleString('id-ID')}</dd>
            </div>
            <div>
              <dt>Tepi Non-manifold</dt>
              <dd>{mesh.nonManifoldEdges.toLocaleString('id-ID')}</dd>
            </div>
            <div>
              <dt>Orientasi Tepi Tidak Konsisten</dt>
              <dd>{mesh.reversedEdges.toLocaleString('id-ID')}</dd>
            </div>
            <div>
              <dt>Komponen Terpisah</dt>
              <dd>{mesh.components.toLocaleString('id-ID')}</dd>
            </div>
            <div>
              <dt>Geometri Tertutup</dt>
              <dd>{mesh.watertight ? 'Ya' : 'Tidak'}</dd>
            </div>
            <div>
              <dt>Arah Permukaan</dt>
              <dd>
                {mesh.winding === 'outward'
                  ? 'Ke luar'
                  : mesh.winding === 'inward'
                    ? 'Ke dalam'
                    : 'Belum dapat dipastikan'}
              </dd>
            </div>
          </dl>
          <p className="helper-note">
            GLB menggunakan sumbu Y ke atas. Ekspor OBJ dan STL menggunakan sumbu Z ke atas untuk
            slicer. Periksa skala, orientasi, dan kerapatan mesh di slicer sebelum mencetak.
          </p>
          {(!mesh.watertight || mesh.winding === 'inward' || mesh.components > 1) && (
            <p className="field-error" role="status">
              Mesh memiliki bagian yang perlu diperiksa atau diperbaiki sebelum dicetak.
            </p>
          )}
        </section>
      )}
      <div className="workbench-grid">
        <label className="field">
          <span>Format Unduhan</span>
          <select
            value={format}
            onChange={(event) => setFormat(event.target.value as typeof format)}
          >
            <option value="glb">GLB</option>
            {canConvert && (
              <>
                <option value="obj">OBJ</option>
                <option value="stl">STL</option>
              </>
            )}
          </select>
        </label>
        {mesh && (
          <>
            <label className="field">
              <span>Dimensi Acuan</span>
              <select value={axis} onChange={(event) => setAxis(event.target.value as typeof axis)}>
                {Object.entries(axisLabels).map(([key, label]) => (
                  <option value={key} key={key}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Ukuran Target (mm)</span>
              <input
                type="number"
                min="0.01"
                max="100000"
                step="0.01"
                value={size}
                placeholder="Ukuran asli"
                onChange={(event) => setSize(event.target.value)}
              />
            </label>
          </>
        )}
        <button
          className="button secondary"
          disabled={badSize || download.isPending}
          onClick={() => download.mutate()}
        >
          <Download size={16} />
          Unduh Model
        </button>
      </div>
      {(format === 'obj' || format === 'stl') && (
        <p className="helper-note">
          Ekspor {format.toUpperCase()} memuat geometri. Gunakan GLB untuk menyimpan tekstur dan
          warna asli.
        </p>
      )}
      {badSize && (
        <p className="field-error" role="alert">
          Masukkan ukuran target positif untuk dimensi yang tersedia.
        </p>
      )}
    </>
  );
}

function JobDetails({
  job,
  workspace,
  provider,
}: {
  job: Job;
  workspace: string;
  provider?: Provider;
}) {
  const [orderId, setOrderId] = useState(job.order_id ?? '');
  const [order, setOrder] = useState<Order>();
  const [itemId, setItemId] = useState('');
  const navigate = useNavigate();
  const toast = useToast();
  const client = useQueryClient();
  const orderDetail = useQuery({
    queryKey: ['generation-order', workspace, orderId],
    enabled: !!provider?.canDesign && !!orderId && order?.id !== orderId,
    queryFn: async () =>
      (
        await api<Envelope<Order[]>>(
          '/generation/order-options?' + new URLSearchParams({ id: orderId }),
          { workspace },
        )
      ).data[0] ?? null,
  });
  const items = (order?.id === orderId ? order : orderDetail.data)?.order_items ?? [];
  const action = useMutation({
    mutationFn: ({
      operation,
      payload,
    }: {
      operation: 'retry' | 'order' | 'design' | 'product' | 'prepare';
      payload?: unknown;
    }) =>
      api<Envelope<{ id: string; productionJobId?: string | null }>>(
        '/generation/' + job.id + '/' + operation,
        { workspace, method: operation === 'order' ? 'PATCH' : 'POST', body: body(payload ?? {}) },
      ),
    onSuccess: async ({ data }, { operation }) => {
      await client.invalidateQueries({ queryKey: ['generation', workspace] });
      await client.invalidateQueries({ queryKey: ['generation-job', workspace, job.id] });
      await client.invalidateQueries({ queryKey: ['generation-provider', workspace] });
      if (operation === 'prepare') {
        navigate(
          data.productionJobId
            ? '/app/production/' + data.productionJobId
            : '/app/production/new?order_item_id=' + encodeURIComponent(data.id),
        );
      } else
        toast(
          {
            retry: 'Pekerjaan dimasukkan kembali ke antrean.',
            order: 'Tautan pesanan disimpan.',
            design: 'Model disimpan sebagai aset desain.',
            product: 'Draf produk dibuat dari model.',
          }[operation],
        );
    },
  });
  return (
    <section className="panel workbench-panel generation-details">
      <div className="panel-heading">
        <div>
          <h2>{job.name}</h2>
          <p>{providerLabel[job.provider] ?? job.provider}</p>
        </div>
        <JobStatus job={job} />
      </div>
      {job.error && (
        <p role="status" className={job.status === 'FAILED' ? 'field-error' : 'helper-note'}>
          {job.error}
        </p>
      )}
      {isPending(job) && <Spinner label="Status akan diperbarui otomatis." />}
      {job.status === 'FAILED' &&
        job.retryable &&
        job.canManage &&
        provider?.state === 'configured' &&
        provider.provider === job.provider && (
          <button
            className="button secondary"
            disabled={action.isPending}
            onClick={() => action.mutate({ operation: 'retry' })}
          >
            Kirim Ulang
          </button>
        )}
      {job.status === 'COMPLETED' && (
        <>
          <ModelOutput job={job} workspace={workspace} />
          {(provider?.canDesign || provider?.canCalculate) && (
            <div className="generation-related">
              <h3>Desain dan Produksi</h3>
              {provider.canDesign && job.canManage && (
                <>
                  <OrderPicker
                    workspace={workspace}
                    value={orderId}
                    linked={job}
                    onChange={(id, row) => {
                      setOrderId(id);
                      setOrder(row);
                      setItemId('');
                    }}
                  />
                  {orderId !== (job.order_id ?? '') && (
                    <button
                      className="button secondary small"
                      disabled={action.isPending}
                      onClick={() =>
                        action.mutate({ operation: 'order', payload: { orderId: orderId || null } })
                      }
                    >
                      Simpan Tautan Pesanan
                    </button>
                  )}
                </>
              )}
              <div className="button-row">
                {job.design_asset_id ? (
                  <Link
                    className="button secondary small"
                    to={'/app/design-assets/' + job.design_asset_id}
                  >
                    Buka Aset Desain
                  </Link>
                ) : (
                  provider.canDesign &&
                  job.canManage && (
                    <button
                      className="button secondary small"
                      disabled={action.isPending}
                      onClick={() => action.mutate({ operation: 'design' })}
                    >
                      Simpan Aset Desain
                    </button>
                  )
                )}
                {job.product_id ? (
                  <Link className="button secondary small" to={'/app/products/' + job.product_id}>
                    Buka Produk Terkait
                  </Link>
                ) : (
                  provider.canDesign &&
                  job.canManage && (
                    <button
                      className="button secondary small"
                      disabled={action.isPending}
                      onClick={() => action.mutate({ operation: 'product' })}
                    >
                      Buat Draf Produk
                    </button>
                  )
                )}
                {provider?.canCalculate && (
                  <Link className="button secondary small" to={'/app/kalkulasi?model=' + job.id}>
                    Buka Kalkulasi
                  </Link>
                )}
              </div>
              {provider?.canPrepare &&
                job.canManage &&
                orderId &&
                (!job.order_id || orderId === job.order_id) &&
                items.length > 0 && (
                  <div className="workbench-grid">
                    <label className="field">
                      <span>Item Pesanan</span>
                      <select value={itemId} onChange={(event) => setItemId(event.target.value)}>
                        <option value="">Pilih item</option>
                        {items.map((item) => (
                          <option key={item.id} value={item.id}>
                            {item.item_name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <button
                      className="button primary small"
                      disabled={!itemId || action.isPending}
                      onClick={() =>
                        action.mutate({ operation: 'prepare', payload: { orderItemId: itemId } })
                      }
                    >
                      Siapkan Produksi
                    </button>
                  </div>
                )}
            </div>
          )}
        </>
      )}
      {action.isError && (
        <p className="field-error" role="alert">
          {message(action.error)}
        </p>
      )}
    </section>
  );
}

export function Generate3d() {
  const { workspace } = useAuth();
  const workspaceId = workspace!.id;
  const [params, setParams] = useSearchParams();
  const selected = params.get('job');
  const [page, setPage] = useState(1);
  const client = useQueryClient();
  const provider = useQuery({
    queryKey: ['generation-provider', workspaceId],
    queryFn: async () =>
      (await api<Envelope<Provider>>('/generation/provider', { workspace: workspaceId })).data,
    refetchInterval: 30_000,
  });
  const history = useQuery({
    queryKey: ['generation', workspaceId, page],
    enabled: provider.isSuccess,
    queryFn: () => api<Page<Job>>('/generation?page=' + page, { workspace: workspaceId }),
    refetchInterval: (query) => (query.state.data?.data.some(isPending) ? 5000 : false),
  });
  const details = useQuery({
    queryKey: ['generation-job', workspaceId, selected],
    enabled: provider.isSuccess && Boolean(selected),
    queryFn: async () =>
      (
        await api<Envelope<Job>>('/generation/' + encodeURIComponent(selected!), {
          workspace: workspaceId,
        })
      ).data,
    refetchInterval: (query) => (isPending(query.state.data) ? 5000 : false),
  });
  const openJob = (id: string) => setParams({ job: id });
  const config = provider.data;
  const accessDenied = provider.error instanceof ApiError && provider.error.status === 403;
  return (
    <>
      <PageHeader
        eyebrow="DESAIN & AI"
        title="Generate 3D Model"
        description="Buat model 3D dari deskripsi atau gambar referensi untuk prototipe dan desain."
      />
      {accessDenied ? (
        <EmptyState
          title="Akses generasi 3D dibatasi"
          description="Hubungi pengelola workspace untuk memeriksa akses akun Anda."
        />
      ) : provider.isError ? (
        <ErrorState error={provider.error} retry={() => void provider.refetch()} />
      ) : provider.isPending ? (
        <Spinner label="Memeriksa provider model 3D…" />
      ) : (
        config && (
          <section className="panel workbench-panel provider-status">
            <div>
              <strong>{config.model ? 'Gemini · ' + config.model : 'Gemini'}</strong>
              <p>{config.detail ?? providerStatus[config.state]}</p>
            </div>
            {config.state !== 'configured' && (
              <button
                type="button"
                className="button secondary small"
                disabled={provider.isFetching}
                onClick={() => void provider.refetch()}
              >
                {provider.isFetching ? 'Memeriksa…' : 'Periksa Ulang'}
              </button>
            )}
          </section>
        )
      )}
      <div className="generation-layout">
        {config && (
          <GenerationForm
            workspace={workspaceId}
            provider={config}
            created={(id) => {
              void client.invalidateQueries({ queryKey: ['generation', workspaceId] });
              void client.invalidateQueries({ queryKey: ['generation-provider', workspaceId] });
              openJob(id);
            }}
          />
        )}
        {config &&
          selected &&
          (details.isPending ? (
            <Spinner label="Memuat pekerjaan model…" />
          ) : details.isError ? (
            <ErrorState error={details.error} retry={() => void details.refetch()} />
          ) : (
            <JobDetails
              key={details.data.id + ':' + details.data.order_id}
              job={details.data}
              workspace={workspaceId}
              provider={config}
            />
          ))}
      </div>
      {config && (
        <section className="panel workbench-panel">
          <h2>Riwayat Generasi</h2>
          {history.isPending ? (
            <Spinner />
          ) : history.isError ? (
            <ErrorState error={history.error} retry={() => void history.refetch()} />
          ) : !history.data.meta.total ? (
            <EmptyState
              title="Belum ada model"
              description="Pekerjaan yang dikirim akan muncul di sini."
            />
          ) : (
            <>
              <div className="workbench-table">
                <table>
                  <thead>
                    <tr>
                      {['Model', 'Provider', 'Pesanan', 'Status', 'Dibuat Oleh', 'Tanggal', ''].map(
                        (label) => (
                          <th key={label} scope="col">
                            {label}
                          </th>
                        ),
                      )}
                    </tr>
                  </thead>
                  <tbody>
                    {history.data.data.map((row) => (
                      <tr key={row.id}>
                        <td>
                          <strong>{row.name}</strong>
                        </td>
                        <td>{providerLabel[row.provider] ?? row.provider}</td>
                        <td>{row.orders?.order_number ?? '—'}</td>
                        <td>
                          <JobStatus job={row} />
                        </td>
                        <td>{row.users?.full_name ?? '—'}</td>
                        <td>{new Date(row.created_at).toLocaleDateString('id-ID')}</td>
                        <td>
                          <button
                            className="button secondary small"
                            onClick={() => openJob(row.id)}
                          >
                            <Box size={15} />
                            Buka
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {history.data.meta.totalPages > 1 && (
                <div className="workbench-pagination">
                  <button
                    className="button secondary small"
                    disabled={page === 1}
                    onClick={() => setPage(page - 1)}
                  >
                    Sebelumnya
                  </button>
                  <span>
                    Halaman {page} dari {history.data.meta.totalPages}
                  </span>
                  <button
                    className="button secondary small"
                    disabled={page >= history.data.meta.totalPages}
                    onClick={() => setPage(page + 1)}
                  >
                    Berikutnya
                  </button>
                </div>
              )}
            </>
          )}
        </section>
      )}
    </>
  );
}
