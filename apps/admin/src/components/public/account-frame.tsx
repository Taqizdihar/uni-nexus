import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import brandMark from '../../assets/branding/logos/uni-nexus/UNI-NEXUS Single Logo.png';

export function AccountFrame({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <main className="nexus-auth account-frame">
      <Link className="workspace-brand" to="/" aria-label="Beranda UNI-NEXUS">
        <img src={brandMark} width="36" height="36" alt="" />
        <span>UNI-NEXUS</span>
      </Link>
      <section className="account-frame-panel" aria-labelledby="account-frame-title">
        <header>
          <h1 id="account-frame-title">{title}</h1>
          <p>{description}</p>
        </header>
        {children}
      </section>
    </main>
  );
}
