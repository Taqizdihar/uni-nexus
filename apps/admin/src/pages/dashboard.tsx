import { useQuery } from '@tanstack/react-query';
import {
  ArrowRight,
  CheckCircle2,
  ChevronRight,
  ClipboardList,
  Clock3,
  Layers3,
  MessageSquare,
  Plus,
  Printer,
  ReceiptText,
  type LucideIcon,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { api, type Envelope, type Row } from '../lib/api';
import { useAuth } from '../lib/auth';
import { display, money, recordName, titleCase } from '../lib/format';
import { Badge, EmptyState, ErrorState, PageHeader, SkeletonRows } from '../components/ui';
import { canOpenAudit } from '../components/workspace-navigation';

type DashboardData = {
  metrics: {
    openRequests: number;
    pendingQuotations: number;
    activeOrders: number;
    queuedProduction: number;
    activePrints: number;
    workflowCounts: Record<string, number>;
    materialUsageGram: string;
    estimatedHpp: string | null;
    actualHpp: string | null;
  };
  printers: { status: string; count: number }[];
  recentFailures: Row[];
  recentActivity: Row[];
};
const stages = [
  { key: 'REQUEST', label: 'Permintaan baru', icon: MessageSquare },
  { key: 'DESIGN', label: 'Desain', icon: Layers3 },
  { key: 'QUOTATION', label: 'Penawaran', icon: ReceiptText },
  { key: 'READY_FOR_PRODUCTION', label: 'Siap produksi', icon: ClipboardList },
  { key: 'PRODUCTION', label: 'Produksi', icon: Printer },
  { key: 'COMPLETION', label: 'QC dan pengemasan', icon: CheckCircle2 },
];
const countLabel = new Intl.NumberFormat('id-ID');
const timeField = { name: 'created_at', label: 'Waktu', type: 'datetime' } as const;

function Metric({
  label,
  value,
  icon: Icon,
  to,
  note,
}: {
  label: string;
  value: number;
  icon: LucideIcon;
  to: string;
  note: string;
}) {
  return (
    <Link className="dashboard-kpi" to={to}>
      <div className="dashboard-kpi-top">
        <span>{label}</span>
        <span className="dashboard-kpi-icon">
          <Icon size={16} aria-hidden />
        </span>
      </div>
      <strong>{countLabel.format(value)}</strong>
      <small>{note}</small>
    </Link>
  );
}

export function Dashboard() {
  const { workspace } = useAuth();
  const query = useQuery({
    queryKey: ['dashboard', workspace!.id],
    queryFn: async () =>
      (await api<Envelope<DashboardData>>('/dashboard', { workspace: workspace!.id })).data,
  });
  const header = (
    <PageHeader
      title="Ringkasan Operasional"
      description="Pantau pesanan, antrean produksi, dan ketersediaan printer."
      actions={
        <Link to="/app/requests/new" className="button primary">
          <Plus size={16} />
          Permintaan Baru
        </Link>
      }
    />
  );
  if (query.isPending)
    return (
      <>
        {header}
        <div className="panel">
          <SkeletonRows label="Memuat ringkasan operasional" />
        </div>
      </>
    );
  if (query.isError)
    return (
      <>
        {header}
        <ErrorState error={query.error} retry={() => void query.refetch()} />
      </>
    );

  const { metrics, printers, recentActivity, recentFailures } = query.data;
  const totalPrinters = printers.reduce((sum, item) => sum + Number(item.count), 0);
  const maxStage = Math.max(1, ...stages.map(({ key }) => metrics.workflowCounts[key] ?? 0));
  const hasCosts = metrics.estimatedHpp != null || metrics.actualHpp != null;
  return (
    <>
      {header}
      <div className="dashboard-summary">
        <section className="dashboard-kpis" aria-label="Indikator operasional">
          <Metric
            label="Pesanan aktif"
            value={metrics.activeOrders}
            icon={ClipboardList}
            to="/app/pesanan"
            note="Pesanan dalam proses"
          />
          <Metric
            label="Dalam antrean"
            value={metrics.queuedProduction}
            icon={Clock3}
            to="/app/produksi?tab=PRINT_QUEUE"
            note="Pekerjaan produksi"
          />
          <Metric
            label="Tugas cetak aktif"
            value={metrics.activePrints}
            icon={Printer}
            to="/app/produksi?tab=PRINTING"
            note="Antrean, cetak, atau jeda"
          />
          <Metric
            label="Pesanan selesai"
            value={metrics.workflowCounts.COMPLETED ?? 0}
            icon={CheckCircle2}
            to="/app/pesanan?stage=COMPLETED"
            note="Pesanan yang telah ditutup"
          />
        </section>
        <div className="dashboard-overview-grid">
          <section className="panel">
            <div className="panel-heading">
              <h2>Alur Pesanan</h2>
              <Link to="/app/pesanan">
                Lihat pesanan
                <ChevronRight size={15} />
              </Link>
            </div>
            <div className="dashboard-stages">
              {stages.map(({ key, label, icon: Icon }) => {
                const count = metrics.workflowCounts[key] ?? 0;
                return (
                  <Link key={key} className="dashboard-stage" to={'/app/pesanan?stage=' + key}>
                    <Icon size={16} aria-hidden />
                    <span>{label}</span>
                    <span className="dashboard-stage-meter" aria-hidden>
                      <span style={{ width: (count / maxStage) * 100 + '%' }} />
                    </span>
                    <strong>{countLabel.format(count)}</strong>
                    <ChevronRight size={14} aria-hidden />
                  </Link>
                );
              })}
            </div>
          </section>
          <section className="panel">
            <div className="panel-heading">
              <div>
                <h2>Status Printer</h2>
                <p>{countLabel.format(totalPrinters)} unit terdaftar</p>
              </div>
              <Link to="/app/printers">
                Buka printer
                <ChevronRight size={15} />
              </Link>
            </div>
            {totalPrinters ? (
              <div className="printer-status-list">
                {printers.map((item) => (
                  <Link
                    to={'/app/printers?' + new URLSearchParams({ status: item.status })}
                    key={item.status}
                  >
                    <Badge value={item.status} />
                    <strong>{countLabel.format(item.count)}</strong>
                  </Link>
                ))}
              </div>
            ) : (
              <EmptyState
                title="Belum ada printer"
                description="Tambahkan unit printer untuk memantau statusnya."
              />
            )}
          </section>
          <section className="panel">
            <div className="panel-heading">
              <h2>Aktivitas Terbaru</h2>
              {canOpenAudit(workspace!.role) && (
                <Link to="/app/audit">
                  Buka audit
                  <ChevronRight size={15} />
                </Link>
              )}
            </div>
            {recentActivity.length ? (
              <div className="activity-list">
                {recentActivity.slice(0, 6).map((item) => (
                  <div className="activity-item" key={item.id}>
                    <span className="activity-icon">
                      <Clock3 size={15} />
                    </span>
                    <div>
                      <strong>
                        {titleCase(String(item.action ?? 'Pembaruan'))} ·{' '}
                        {titleCase(String(item.entity_type ?? 'Catatan'))}
                      </strong>
                      <small>{display(item.created_at, timeField)}</small>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <EmptyState
                title="Belum ada aktivitas"
                description="Perubahan terbaru pada catatan workspace akan tampil di sini."
              />
            )}
          </section>
          <section className="panel">
            <div className="panel-heading">
              <h2>{hasCosts ? 'Biaya dan Material' : 'Material'}</h2>
              <Link to="/app/filament">
                Stok filamen
                <ChevronRight size={15} />
              </Link>
            </div>
            <dl className="dashboard-material">
              <div>
                <dt>Material terpakai</dt>
                <dd>
                  <strong>{countLabel.format(Number(metrics.materialUsageGram))} g</strong>
                </dd>
              </div>
              {metrics.estimatedHpp != null && (
                <div>
                  <dt>Estimasi HPP</dt>
                  <dd>
                    <strong>{money(metrics.estimatedHpp)}</strong>
                  </dd>
                </div>
              )}
              {metrics.actualHpp != null && (
                <div>
                  <dt>HPP aktual</dt>
                  <dd>
                    <strong>{money(metrics.actualHpp)}</strong>
                  </dd>
                </div>
              )}
            </dl>
            {hasCosts && (
              <Link className="text-link" to="/app/kalkulasi">
                Buka kalkulasi
                <ArrowRight size={15} />
              </Link>
            )}
          </section>
        </div>
        {recentFailures.length > 0 && (
          <section className="panel attention-panel">
            <div className="panel-heading">
              <h2>Kegagalan Cetak Terbaru</h2>
              <Link to="/app/produksi?tab=ATTENTION">
                Buka produksi
                <ChevronRight size={15} />
              </Link>
            </div>
            <div className="activity-list">
              {recentFailures.slice(0, 4).map((item) => (
                <Link className="activity-item" to="/app/produksi?tab=ATTENTION" key={item.id}>
                  <span className="activity-icon amber">
                    <Printer size={16} />
                  </span>
                  <div>
                    <strong>
                      {String(item.failure_type || item.description || recordName(item))}
                    </strong>
                    <small>{display(item.created_at, timeField)}</small>
                  </div>
                  <ChevronRight size={15} />
                </Link>
              ))}
            </div>
          </section>
        )}
      </div>
    </>
  );
}
