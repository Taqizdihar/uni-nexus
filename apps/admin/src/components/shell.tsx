import { useCallback, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  ArrowLeftRight,
  Bell,
  ChevronDown,
  LogOut,
  Menu,
  ScrollText,
  Settings2,
  UserCircle,
  UserCog,
} from 'lucide-react';
import { Link, Navigate, Outlet, useLocation } from 'react-router-dom';
import { REVIEWER_ROLE_CODES, ROLE_LABELS, type RoleCode } from '@uni-nexus/shared';
import craftLogo from '../assets/branding/logos/uni-inside-craft/Uni-Inside Craft Light Mode.png';
import { api, assetUrl, message, type Page } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useHeartbeat } from '../lib/presence';
import { titleCase } from '../lib/format';
import { AccountActionModal } from './account-action-modal';
import { OnlineUsers } from './online-users';
import { EmptyState, ErrorState, Spinner, useToast } from './ui';
import { WorkspaceUpdateModal } from './workspace-update-modal';
import {
  canOpenAudit,
  SidebarToggle,
  useWorkspaceSidebar,
  WorkspaceBreadcrumbs,
  WorkspaceDrawer,
  WorkspaceSidebar,
} from './workspace-navigation';

const reviewerRoles: ReadonlySet<string> = new Set(REVIEWER_ROLE_CODES);

export function Shell() {
  const { session, loading, error, workspace, logout, refresh } = useAuth();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [workspaceModalOpen, setWorkspaceModalOpen] = useState(false);
  const [userOpen, setUserOpen] = useState(false);
  const [confirmLogout, setConfirmLogout] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const userTrigger = useRef<HTMLButtonElement>(null);
  const sidebar = useWorkspaceSidebar();
  const location = useLocation();
  const toast = useToast();
  const closeDrawer = useCallback(() => setDrawerOpen(false), []);
  const closeWorkspaceModal = useCallback(() => setWorkspaceModalOpen(false), []);
  useHeartbeat();
  const unread = useQuery({
    queryKey: ['unread', workspace?.id],
    enabled: !!workspace,
    queryFn: () => api<Page>('/notifications?unread=true&pageSize=1', { workspace: workspace!.id }),
    refetchInterval: 15_000,
    refetchOnWindowFocus: true,
  });
  const confirmSignout = () => {
    setLoggingOut(true);
    void logout()
      .catch((err: unknown) => toast(message(err), true))
      .finally(() => {
        setLoggingOut(false);
        setConfirmLogout(false);
      });
  };
  if (loading)
    return (
      <div className="standalone-state">
        <Spinner label="Membuka workspace Anda…" />
      </div>
    );
  if (error)
    return (
      <div className="standalone-state">
        <ErrorState error={error} retry={() => void refresh()} />
      </div>
    );
  if (!session) return <Navigate to="/login" state={{ from: location.pathname }} replace />;
  const logoutModal = confirmLogout && (
    <AccountActionModal
      title="Keluar dari UNI-NEXUS"
      confirmLabel="Keluar"
      busy={loggingOut}
      showReason={false}
      onClose={() => setConfirmLogout(false)}
      onConfirm={confirmSignout}
    >
      <p>Anda masuk sebagai {session.user.email}.</p>
    </AccountActionModal>
  );
  if (!workspace)
    return (
      <div className="standalone-state">
        <div className="panel">
          <EmptyState
            title="Akun Anda sudah siap"
            description="Minta administrator menambahkan Anda ke workspace."
            action={
              <div className="button-row">
                <button className="button primary" onClick={() => void refresh()}>
                  Periksa akses
                </button>
                <button className="button secondary" onClick={() => setConfirmLogout(true)}>
                  Keluar
                </button>
              </div>
            }
          />
          <p className="pending-email">Masuk sebagai {session.user.email}</p>
        </div>
        {logoutModal}
      </div>
    );
  const role = workspace.role.toUpperCase();
  const roleLabel = ROLE_LABELS[role as RoleCode] ?? titleCase(workspace.role);
  const unreadCount = unread.data?.meta.total ?? 0;
  return (
    <div className="app-layout">
      <a className="workspace-skip" href="#workspace-content">
        Lewati ke konten
      </a>
      <WorkspaceSidebar sidebar={sidebar} unread={unreadCount} />
      <div className="app-main">
        <header className="topbar">
          <div className="topbar-left">
            <SidebarToggle sidebar={sidebar} />
            <button
              type="button"
              className="icon-button mobile-menu"
              aria-label="Buka navigasi"
              aria-expanded={drawerOpen}
              aria-haspopup="dialog"
              aria-controls={drawerOpen ? 'workspace-drawer' : undefined}
              onClick={() => setDrawerOpen(true)}
            >
              <Menu size={20} aria-hidden />
            </button>
            <WorkspaceBreadcrumbs />
          </div>
          <div className="topbar-right">
            <OnlineUsers />
            <button
              type="button"
              className="workspace-pill"
              onClick={() => setWorkspaceModalOpen(true)}
              aria-label={'Informasi workspace ' + workspace.name}
              aria-haspopup="dialog"
              title={workspace.name}
            >
              <ArrowLeftRight size={14} className="workspace-pill-icon" aria-hidden />
              <img src={craftLogo} alt="" className="workspace-pill-logo" />
              <strong>{workspace.name}</strong>
              <ChevronDown size={14} aria-hidden />
            </button>
            <Link
              className="icon-button notification-bell"
              to="/app/notifications"
              aria-label={
                unreadCount ? 'Notifikasi, ' + unreadCount + ' belum dibaca' : 'Notifikasi'
              }
            >
              <Bell size={18} aria-hidden />
              {unreadCount > 0 && <span />}
            </Link>
            <div
              className="user-menu"
              onBlur={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget)) setUserOpen(false);
              }}
              onKeyDown={(event) => {
                if (event.key === 'Escape' && userOpen) {
                  setUserOpen(false);
                  userTrigger.current?.focus();
                }
              }}
            >
              <button
                ref={userTrigger}
                type="button"
                className="user-trigger"
                onClick={() => setUserOpen(!userOpen)}
                aria-expanded={userOpen}
                aria-label="Menu pengguna"
              >
                <span className="avatar">
                  {session.user.photo_url ? (
                    <img src={assetUrl(session.user.photo_url)} alt="" />
                  ) : (
                    session.user.full_name
                      .split(' ')
                      .map((part) => part[0])
                      .slice(0, 2)
                      .join('')
                      .toUpperCase()
                  )}
                </span>
                <span className="user-info">
                  <strong>{session.user.full_name}</strong>
                  <small>{roleLabel}</small>
                </span>
                <ChevronDown size={14} aria-hidden />
              </button>
              {userOpen && (
                <div className="user-dropdown">
                  <p>{session.user.email}</p>
                  <Link to="/app/profile" onClick={() => setUserOpen(false)}>
                    <UserCircle size={16} />
                    Profil Saya
                  </Link>
                  <Link to="/app/settings?tab=account" onClick={() => setUserOpen(false)}>
                    <Settings2 size={16} />
                    Pengaturan Akun
                  </Link>
                  {session.workspaces.some((item) =>
                    reviewerRoles.has(item.role.toUpperCase()),
                  ) && (
                    <Link to="/app/user-management" onClick={() => setUserOpen(false)}>
                      <UserCog size={16} />
                      Manajemen Pengguna
                    </Link>
                  )}
                  {canOpenAudit(role) && (
                    <Link to="/app/audit" onClick={() => setUserOpen(false)}>
                      <ScrollText size={16} />
                      Audit
                    </Link>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setUserOpen(false);
                      setConfirmLogout(true);
                    }}
                  >
                    <LogOut size={16} />
                    Keluar
                  </button>
                </div>
              )}
            </div>
          </div>
        </header>
        <main id="workspace-content" className="page-content" tabIndex={-1} key={workspace.id}>
          <Outlet />
        </main>
      </div>
      {drawerOpen && <WorkspaceDrawer unread={unreadCount} close={closeDrawer} />}
      {logoutModal}
      {workspaceModalOpen && <WorkspaceUpdateModal onClose={closeWorkspaceModal} />}
    </div>
  );
}
