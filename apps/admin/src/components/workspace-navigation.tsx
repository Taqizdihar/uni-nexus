import {
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
} from 'react';
import {
  Bell,
  Boxes,
  Calculator,
  ChevronRight,
  ClipboardList,
  FolderKanban,
  Gauge,
  Layers3,
  PanelLeftClose,
  PanelLeftOpen,
  Palette,
  Printer,
  SlidersHorizontal,
  Sparkles,
  Spool,
  Users,
  Wallet,
  X,
  type LucideIcon,
} from 'lucide-react';
import { Link, NavLink, useLocation } from 'react-router-dom';
import { PRODUCTION_WORKFLOW_TABS, SALES_WORKFLOW_TABS } from '@uni-nexus/shared';
import brandMark from '../assets/branding/logos/uni-nexus/UNI-NEXUS Single Logo.png';
import { titleCase } from '../lib/format';

type Branch = { parameter: string; tabs: ReadonlyArray<{ key: string; label: string }> };
type Item = { path: string; label: string; icon: LucideIcon; branch?: Branch };
const groups: ReadonlyArray<{ label: string; items: ReadonlyArray<Item> }> = [
  { label: 'Ringkasan', items: [{ path: 'dashboard', label: 'Ringkasan', icon: Gauge }] },
  {
    label: 'Penjualan',
    items: [
      {
        path: 'pesanan',
        label: 'Pesanan',
        icon: ClipboardList,
        branch: { parameter: 'stage', tabs: SALES_WORKFLOW_TABS },
      },
      { path: 'customers', label: 'Pelanggan', icon: Users },
      { path: 'products', label: 'Katalog Produk', icon: Boxes },
    ],
  },
  {
    label: 'Operasional',
    items: [
      {
        path: 'produksi',
        label: 'Produksi',
        icon: FolderKanban,
        branch: { parameter: 'tab', tabs: PRODUCTION_WORKFLOW_TABS },
      },
      { path: 'filament', label: 'Stok Filamen', icon: Spool },
      { path: 'printers', label: 'Printer', icon: Printer },
      { path: 'materials', label: 'Material', icon: Layers3 },
      { path: 'print-profiles', label: 'Profil Cetak', icon: SlidersHorizontal },
    ],
  },
  {
    label: 'Keuangan',
    items: [
      { path: 'kalkulasi', label: 'Kalkulasi', icon: Calculator },
      { path: 'pricing-rules', label: 'Aturan Harga', icon: Wallet },
    ],
  },
  {
    label: 'Desain & AI',
    items: [
      { path: 'design-tasks', label: 'Tugas Desain', icon: Palette },
      { path: 'generate-3d', label: 'Generate 3D Model', icon: Sparkles },
    ],
  },
  { label: 'Lainnya', items: [{ path: 'notifications', label: 'Notifikasi', icon: Bell }] },
];
const navigation = groups.flatMap(({ items }) => items);
const auditRoles = new Set(['OWNER', 'ADMIN', 'MANAGER', 'CEO', 'CTO', 'COO', 'CVO']);
export const canOpenAudit = (role: string) => auditRoles.has(role.toUpperCase());
const additionalLabels: Record<string, string> = {
  requests: 'Permintaan Pelanggan',
  orders: 'Pesanan',
  quotations: 'Penawaran',
  production: 'Pekerjaan Produksi',
  'print-queue': 'Antrean Cetak',
  qc: 'Kontrol Kualitas',
  packaging: 'Pengemasan',
  failures: 'Kegagalan Cetak',
  'production-costs': 'Rincian Biaya Produksi',
  'design-assets': 'Aset Desain',
  'workspace-settings': 'Pengaturan Ruang Kerja',
  'user-management': 'Manajemen Pengguna',
  settings: 'Pengaturan',
  profile: 'Profil Saya',
  audit: 'Audit',
};
const appPath = (path: string) => '/app/' + path;
const navigationParents: Record<string, string> = {
  requests: 'pesanan',
  orders: 'pesanan',
  quotations: 'pesanan',
  production: 'produksi',
  'print-queue': 'produksi',
  'slicing-results': 'produksi',
  qc: 'produksi',
  packaging: 'produksi',
  failures: 'produksi',
};
const collapsedWidth = 68;
const defaultWidth = 252;
const labelThreshold = 156;
const maximumWidth = 320;
const preferenceKey = 'uni-nexus.sidebar';
const clamp = (value: number) =>
  Math.min(maximumWidth, Math.max(collapsedWidth, Math.round(value)));
type SidebarPreference = { width: number; collapsed: boolean };

function readPreference(): SidebarPreference {
  try {
    const stored = JSON.parse(localStorage.getItem(preferenceKey) ?? 'null');
    if (stored && typeof stored.width === 'number' && Number.isFinite(stored.width))
      return {
        width: Math.max(labelThreshold, clamp(stored.width)),
        collapsed: stored.collapsed === true,
      };
  } catch {
    // Storage can be disabled or contain settings from an older session.
  }
  return { width: defaultWidth, collapsed: false };
}

export function useWorkspaceSidebar() {
  const [preference, setPreference] = useState(readPreference);
  const [dragWidth, setDragWidth] = useState<number>();
  const drag = useRef<{ x: number; start: number; width: number } | null>(null);
  const width = dragWidth ?? (preference.collapsed ? collapsedWidth : preference.width);
  const compact = width < labelThreshold;

  useEffect(() => {
    try {
      localStorage.setItem(preferenceKey, JSON.stringify(preference));
    } catch {
      /* Optional storage. */
    }
  }, [preference]);

  const toggle = () =>
    setPreference((previous) => ({ ...previous, collapsed: !previous.collapsed }));
  const commitWidth = (value: number) => {
    const next = clamp(value);
    setPreference((previous) =>
      next < labelThreshold ? { ...previous, collapsed: true } : { width: next, collapsed: false },
    );
  };
  const pointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !event.isPrimary) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { x: event.clientX, start: width, width };
    setDragWidth(width);
  };
  const pointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const current = drag.current;
    if (!current) return;
    current.width = clamp(current.start + event.clientX - current.x);
    setDragWidth(current.width);
  };
  const finishDrag = () => {
    const current = drag.current;
    if (!current) return;
    drag.current = null;
    setDragWidth(undefined);
    if (current.width !== current.start) commitWidth(current.width);
  };
  const keyboardResize = (event: KeyboardEvent<HTMLDivElement>) => {
    const values: Record<string, number> = {
      ArrowLeft: width - 16,
      ArrowRight: compact ? labelThreshold : width + 16,
      Home: collapsedWidth,
      End: maximumWidth,
    };
    const next = values[event.key];
    if (next === undefined) return;
    event.preventDefault();
    commitWidth(next);
  };
  return {
    width,
    compact,
    resizing: dragWidth !== undefined,
    toggle,
    pointerDown,
    pointerMove,
    finishDrag,
    keyboardResize,
  };
}

type Sidebar = ReturnType<typeof useWorkspaceSidebar>;
const tabUrl = (item: Item, key: string) =>
  appPath(item.path) +
  (key === 'ALL' ? '' : '?' + new URLSearchParams({ [item.branch!.parameter]: key }));

function SidebarItem({
  item,
  compact,
  unread,
  onNavigate,
}: {
  item: Item;
  compact: boolean;
  unread: number;
  onNavigate?: () => void;
}) {
  const { pathname, search } = useLocation();
  const id = useId();
  const [expanded, setExpanded] = useState(false);
  const active =
    pathname === appPath(item.path) ||
    pathname.startsWith(appPath(item.path) + '/') ||
    navigationParents[pathname.split('/')[2] ?? ''] === item.path;
  const selected = new URLSearchParams(search).get(item.branch?.parameter ?? '') ?? 'ALL';
  const tabContent = item.branch?.tabs.map((tab) => (
    <Link
      key={tab.key}
      to={tabUrl(item, tab.key)}
      aria-current={pathname === appPath(item.path) && selected === tab.key ? 'page' : undefined}
      onClick={(event) => {
        event.currentTarget.closest<HTMLElement>('[popover]')?.hidePopover();
        onNavigate?.();
      }}
    >
      {tab.label}
    </Link>
  ));
  const icon = <item.icon size={17} strokeWidth={1.8} aria-hidden />;
  if (compact && item.branch) {
    return (
      <div className="sidebar-item">
        <button
          type="button"
          className={'nav-item nav-flyout-trigger' + (active ? ' active' : '')}
          aria-label={item.label}
          title={item.label}
          popoverTarget={id}
          onClick={(event) => {
            const { right, top } = event.currentTarget.getBoundingClientRect();
            const panel = document.getElementById(id);
            if (panel) {
              panel.style.left = Math.max(right + 10, 78) + 'px';
              panel.style.top = Math.max(12, Math.min(top, window.innerHeight - 330)) + 'px';
            }
          }}
        >
          {icon}
        </button>
        <div id={id} popover="auto" className="sidebar-flyout" aria-label={item.label}>
          <strong>{item.label}</strong>
          <div className="sidebar-children">{tabContent}</div>
        </div>
      </div>
    );
  }
  return (
    <div className="sidebar-item">
      <div className="sidebar-item-row">
        <NavLink
          to={appPath(item.path)}
          onClick={onNavigate}
          className={({ isActive }) => 'nav-item' + (isActive || active ? ' active' : '')}
          aria-label={compact ? item.label : undefined}
          title={compact ? item.label : undefined}
        >
          {icon}
          {!compact && <span className="nav-label">{item.label}</span>}
          {item.path === 'notifications' &&
            unread > 0 &&
            (compact ? (
              <i className="nav-unread-dot" aria-hidden />
            ) : (
              <span className="nav-count">{unread}</span>
            ))}
        </NavLink>
        {!compact && item.branch && (
          <button
            type="button"
            className="nav-disclosure"
            aria-label={'Submenu ' + item.label}
            aria-expanded={expanded}
            aria-controls={id}
            onClick={() => setExpanded(!expanded)}
          >
            <ChevronRight size={14} aria-hidden />
          </button>
        )}
      </div>
      {!compact && item.branch && (
        <div id={id} className="sidebar-children" hidden={!expanded}>
          {tabContent}
        </div>
      )}
    </div>
  );
}

function SidebarContent({
  compact,
  unread,
  close,
}: {
  compact: boolean;
  unread: number;
  close?: () => void;
}) {
  return (
    <>
      <div className="workspace-brand-row">
        <Link
          to="/app/dashboard"
          className="workspace-brand"
          aria-label="UNI-NEXUS"
          onClick={close}
        >
          <img src={brandMark} width="30" height="30" alt="" />
          {!compact && <span>UNI-NEXUS</span>}
        </Link>
        {close && (
          <button
            type="button"
            className="nav-disclosure drawer-close"
            aria-label="Tutup navigasi"
            onClick={close}
          >
            <X size={20} />
          </button>
        )}
      </div>
      <nav className="sidebar-nav" aria-label="Navigasi utama">
        {groups.map((group) => (
          <section className="nav-group" aria-label={group.label} key={group.label}>
            {!compact && group.label !== 'Ringkasan' && <p>{group.label}</p>}
            {group.items.map((item) => (
              <SidebarItem
                key={item.path}
                item={item}
                compact={compact}
                unread={unread}
                onNavigate={close}
              />
            ))}
          </section>
        ))}
      </nav>
    </>
  );
}

export function WorkspaceSidebar({ sidebar, unread }: { sidebar: Sidebar; unread: number }) {
  return (
    <aside
      id="workspace-sidebar"
      className="sidebar workspace-sidebar"
      data-compact={sidebar.compact}
      data-resizing={sidebar.resizing}
      style={{ '--workspace-sidebar-width': sidebar.width + 'px' } as CSSProperties}
    >
      <SidebarContent compact={sidebar.compact} unread={unread} />
      <div
        className="sidebar-resizer"
        role="separator"
        tabIndex={0}
        aria-orientation="vertical"
        aria-label="Lebar navigasi"
        aria-controls="workspace-sidebar"
        aria-valuenow={sidebar.width}
        aria-valuemin={collapsedWidth}
        aria-valuemax={maximumWidth}
        aria-valuetext={sidebar.width + ' piksel'}
        onPointerDown={sidebar.pointerDown}
        onPointerMove={sidebar.pointerMove}
        onLostPointerCapture={sidebar.finishDrag}
        onKeyDown={sidebar.keyboardResize}
      />
    </aside>
  );
}

export function SidebarToggle({ sidebar }: { sidebar: Sidebar }) {
  const label = sidebar.compact ? 'Perluas navigasi' : 'Ciutkan navigasi';
  const Icon = sidebar.compact ? PanelLeftOpen : PanelLeftClose;
  return (
    <button
      type="button"
      className="icon-button sidebar-toggle"
      aria-label={label}
      title={label}
      aria-expanded={!sidebar.compact}
      aria-controls="workspace-sidebar"
      onClick={sidebar.toggle}
    >
      <Icon size={18} aria-hidden />
    </button>
  );
}

export function WorkspaceDrawer({ unread, close }: { unread: number; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    const previous = document.activeElement as HTMLElement | null;
    const overflow = document.body.style.overflow;
    element?.showModal();
    document.body.style.overflow = 'hidden';
    return () => {
      element?.close();
      document.body.style.overflow = overflow;
      previous?.focus();
    };
  }, []);
  const { key } = useLocation();
  const first = useRef(key);
  useEffect(() => {
    if (key !== first.current) close();
  }, [close, key]);
  useEffect(() => {
    const desktop = window.matchMedia('(min-width: 769px)');
    const onChange = () => {
      if (desktop.matches) close();
    };
    desktop.addEventListener('change', onChange);
    onChange();
    return () => desktop.removeEventListener('change', onChange);
  }, [close]);

  return (
    <dialog
      id="workspace-drawer"
      ref={dialog}
      className="workspace-drawer"
      aria-label="Navigasi workspace"
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <div className="sidebar workspace-sidebar drawer-sidebar">
        <SidebarContent compact={false} unread={unread} close={close} />
      </div>
    </dialog>
  );
}

export function WorkspaceBreadcrumbs() {
  const { pathname, search } = useLocation();
  const [, , segment = 'dashboard', record, operation] = pathname.split('/');
  const item = navigation.find(({ path }) => segment === path);
  const label = item?.label ?? additionalLabels[segment] ?? titleCase(segment.replaceAll('-', ' '));
  const tab = item?.branch?.tabs.find(
    ({ key }) => key !== 'ALL' && key === new URLSearchParams(search).get(item.branch!.parameter),
  );
  const detail = record
    ? operation === 'edit'
      ? 'Edit'
      : record === 'new'
        ? 'Tambah'
        : 'Detail'
    : tab?.label;
  return (
    <nav className="workspace-breadcrumbs" aria-label="Lokasi halaman">
      <ol>
        {segment !== 'dashboard' && (
          <li className="breadcrumb-home">
            <Link to="/app/dashboard">Ringkasan</Link>
            <ChevronRight size={13} aria-hidden />
          </li>
        )}
        <li>
          {detail ? (
            <Link to={appPath(segment)}>{label}</Link>
          ) : (
            <span aria-current="page">{label}</span>
          )}
        </li>
        {detail && (
          <li className="breadcrumb-detail">
            <ChevronRight size={13} aria-hidden />
            <span aria-current="page">{detail}</span>
          </li>
        )}
      </ol>
    </nav>
  );
}
