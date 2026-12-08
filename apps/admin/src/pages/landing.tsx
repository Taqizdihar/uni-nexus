import { lazy, Suspense, useEffect } from 'react';
import { ArrowRight } from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import studioDarkLogo from '../assets/branding/logos/uni-inside-studio/Uni-Inside Studio Dark Mode.png';
import craftDarkLogo from '../assets/branding/logos/uni-inside-craft/Uni-Inside Craft Dark Mode 2.png';
import brandMark from '../assets/branding/logos/uni-nexus/UNI-NEXUS Single Logo.png';
import { AnimatedBrandText } from '../components/public/animated-brand-text';

const FloatingLines = lazy(() => import('../components/public/floating-lines'));
const lineColors = ['#FAD02C', '#FFF7CC', '#FFFFFF'];
const lineCounts = [10, 15, 20];
const lineDistances = [8, 6, 4];

export function Landing() {
  const navigate = useNavigate();
  useEffect(() => {
    const enter = (event: KeyboardEvent) => {
      if (event.key === 'Enter' && event.target === document.body) navigate('/login');
    };
    window.addEventListener('keydown', enter);
    return () => window.removeEventListener('keydown', enter);
  }, [navigate]);

  return (
    <div className="nexus-public public-workspace">
      <div className="public-workspace-motion" aria-hidden="true">
        <Suspense fallback={null}>
          <FloatingLines
            linesGradient={lineColors}
            lineCount={lineCounts}
            lineDistance={lineDistances}
          />
        </Suspense>
      </div>
      <header>
        <div className="public-brand-partners">
          <img src={studioDarkLogo} alt="Uni-Inside Studio" />
          <img src={craftDarkLogo} alt="Uni-Inside Craft" />
        </div>
        <Link to="/signup" className="public-signup">
          Daftar
        </Link>
      </header>
      <main>
        <img className="public-workspace-mark" src={brandMark} width="72" height="72" alt="" />
        <h1 aria-label="UNI-NEXUS">
          <AnimatedBrandText glow={false} />
        </h1>
        <p>Ruang kerja internal Uni-Inside untuk mengelola pesanan, produksi 3D, dan biaya.</p>
        <Link to="/login" className="button primary">
          Masuk ke Workspace
          <ArrowRight size={17} aria-hidden />
        </Link>
      </main>
      <footer>© {new Date().getFullYear()} Uni-Inside Studio</footer>
    </div>
  );
}
