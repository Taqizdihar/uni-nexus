import { CalendarClock, ShieldAlert, ShieldX } from 'lucide-react';
import { Link, Navigate, useLocation } from 'react-router-dom';
import { AccountFrame } from '../components/public/account-frame';

type StatusState = { code?: string; message?: string; reason?: string } | null;

const presentation = {
  ACCOUNT_PENDING: {
    icon: CalendarClock,
    title: 'Menunggu Persetujuan',
    body: 'UNI-NEXUS adalah sistem internal Uni-Inside. Seorang eksekutif berwenang (CEO, COO, CTO, atau CVO) perlu meninjau dan menyetujui akun Anda sebelum Anda dapat masuk.',
  },
  ACCOUNT_REJECTED: {
    icon: ShieldX,
    title: 'Registrasi Tidak Disetujui',
    body: 'Pendaftaran akun Anda tidak disetujui oleh tim internal.',
  },
  ACCOUNT_SUSPENDED: {
    icon: ShieldAlert,
    title: 'Akun Nonaktif',
    body: 'Akun Anda saat ini Nonaktif. Hubungi eksekutif berwenang untuk mengaktifkan kembali akun Anda.',
  },
} as const;

export function AccountStatusPage() {
  const location = useLocation();
  const state = location.state as StatusState;
  const code = state?.code;
  if (!code || !(code in presentation)) return <Navigate to="/login" replace />;
  const info = presentation[code as keyof typeof presentation];
  const Icon = info.icon;
  return (
    <AccountFrame title={info.title} description={state?.message || info.body}>
      {(state?.reason || (code === 'ACCOUNT_PENDING' && state?.message)) && (
        <div className="account-status-note">
          <Icon size={20} aria-hidden />
          {state?.reason ? (
            <p>
              <strong>Alasan</strong> {state.reason}
            </p>
          ) : (
            <p>{info.body}</p>
          )}
        </div>
      )}
      <Link to="/login" className="nexus-auth-submit">
        Kembali ke Masuk
      </Link>
    </AccountFrame>
  );
}
