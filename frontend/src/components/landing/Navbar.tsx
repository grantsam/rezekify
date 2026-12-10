import { useState, useEffect } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { motion } from 'framer-motion';
import { Menu, X } from 'lucide-react';
import { useTheme } from '../../hooks/useTheme';

// @ts-ignore
import logoRezekify from '../../assets/icon_text_rezekify.png';

export default function Navbar() {
  const { theme, toggleTheme } = useTheme();
  const navigate = useNavigate();
  const [isScrolled, setIsScrolled] = useState(false);
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);

  useEffect(() => {
    const handleScroll = () => {
      setIsScrolled(window.scrollY > 20);
    };
    window.addEventListener('scroll', handleScroll);
    return () => window.removeEventListener('scroll', handleScroll);
  }, []);

  const navLinks = [
    { name: 'Beranda', href: '#beranda' },
    { name: 'Tentang', href: '#tentang' },
    { name: 'Fitur', href: '#fitur' },
    { name: 'Manfaat', href: '#manfaat' },
    { name: 'Cara Penggunaan', href: '#cara-penggunaan' },
    { name: 'FAQ', href: '#faq' },
  ];

  const handleMobileNavigate = (path: string) => {
    setIsMobileMenuOpen(false);
    navigate(path);
  };

  return (
    <motion.header
      initial={{ opacity: 0, y: -20 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.5, ease: [0.16, 1, 0.3, 1] }}
      className="fixed top-4 left-0 right-0 z-50 px-4 sm:px-6 lg:px-8"
    >
      <div
        className={`max-w-7xl mx-auto rounded-full px-4 sm:px-6 py-2.5 sm:py-3 flex items-center justify-between transition-all duration-300 ${
          isScrolled
            ? 'bg-white/80 dark:bg-[#141417]/90 backdrop-blur-lg shadow-lg border border-white/40 dark:border-zinc-800/80'
            : 'bg-white/50 dark:bg-[#141417]/60 backdrop-blur-md border border-white/20 dark:border-zinc-800/80'
        }`}
      >
        <Link to="/" className="flex items-center group shrink-0">
          <img
            src={logoRezekify}
            alt="Rezekify Logo"
            className="h-8 sm:h-9 w-auto object-contain transition-transform group-hover:scale-105"
          />
        </Link>

        <nav aria-label="Navigasi Utama" className="hidden md:flex items-center gap-7">
          {navLinks.map((link) => (
            <a
              key={link.name}
              href={link.href}
              className="text-sm font-medium text-slate-700 hover:text-teal-700 dark:text-zinc-200 dark:hover:text-teal-400 transition-colors"
            >
              {link.name}
            </a>
          ))}
        </nav>

        <div className="flex items-center gap-1.5 sm:gap-3 shrink-0">
          <button
            type="button"
            onClick={toggleTheme}
            aria-label={theme === 'dark' ? 'Ubah ke mode terang' : 'Ubah ke mode gelap'}
            className="p-2 rounded-full bg-white/60 dark:bg-zinc-800/80 border border-slate-200 dark:border-zinc-700 text-slate-700 dark:text-slate-200 hover:border-teal-500 transition-all min-h-[40px] min-w-[40px] flex items-center justify-center"
          >
            {theme === 'dark' ? (
              <svg className="w-4 h-4 text-emerald-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 3v1m0 16v1m9-9h-1M4 12H3m15.364 6.364l-.707-.707M6.343 6.343l-.707-.707m12.728 0l-.707.707M6.343 17.657l-.707.707M16 12a4 4 0 11-8 0 4 4 0 018 0z" />
              </svg>
            ) : (
              <svg className="w-4 h-4 text-teal-700" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M20.354 15.354A9 9 0 018.646 3.646 9.003 9.003 0 0012 21a9.003 9.003 0 008.354-5.646z" />
              </svg>
            )}
          </button>

          <button
            type="button"
            onClick={() => navigate('/login')}
            className="hidden sm:flex px-4 py-2 rounded-full text-sm font-semibold text-slate-800 dark:text-white border border-slate-300 dark:border-zinc-700 hover:border-teal-500 transition-all min-h-[40px] items-center justify-center"
          >
            Masuk
          </button>

          <button
            type="button"
            onClick={() => navigate('/register')}
            className="hidden sm:flex px-5 py-2 rounded-full text-sm font-bold text-white bg-teal-600 hover:bg-teal-500 active:bg-teal-700 shadow-md shadow-teal-950/30 transition-all min-h-[40px] items-center justify-center"
          >
            Buat Akun Gratis
          </button>

          <button
            type="button"
            onClick={() => setIsMobileMenuOpen((prev) => !prev)}
            aria-expanded={isMobileMenuOpen}
            aria-controls="mobile-landing-nav"
            aria-label={isMobileMenuOpen ? 'Tutup menu navigasi' : 'Buka menu navigasi'}
            className="md:hidden p-2 rounded-full bg-white/70 dark:bg-zinc-800/80 border border-slate-200 dark:border-zinc-700 text-slate-800 dark:text-slate-100 hover:border-teal-500 transition-all min-h-[40px] min-w-[40px] flex items-center justify-center"
          >
            {isMobileMenuOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
          </button>
        </div>
      </div>

      {isMobileMenuOpen && (
        <div
          id="mobile-landing-nav"
          className="md:hidden max-w-7xl mx-auto mt-2 rounded-3xl bg-white/95 dark:bg-[#141417]/95 backdrop-blur-xl border border-slate-200/80 dark:border-zinc-800/80 shadow-xl p-4 space-y-2"
        >
          <nav aria-label="Navigasi Seluler" className="flex flex-col space-y-1">
            {navLinks.map((link) => (
              <a
                key={link.name}
                href={link.href}
                onClick={() => setIsMobileMenuOpen(false)}
                className="px-4 py-2.5 rounded-2xl text-sm font-semibold text-slate-700 hover:text-teal-700 hover:bg-slate-100/80 dark:text-zinc-200 dark:hover:text-teal-400 dark:hover:bg-zinc-800/60 transition-colors min-h-[44px] flex items-center"
              >
                {link.name}
              </a>
            ))}
          </nav>

          <div className="pt-2 border-t border-slate-200/80 dark:border-zinc-800/80 grid grid-cols-2 gap-2 sm:hidden">
            <button
              type="button"
              onClick={() => handleMobileNavigate('/login')}
              className="px-4 py-2.5 rounded-full text-sm font-semibold text-slate-800 dark:text-white border border-slate-300 dark:border-zinc-700 hover:border-teal-500 transition-all min-h-[44px] flex items-center justify-center"
            >
              Masuk
            </button>
            <button
              type="button"
              onClick={() => handleMobileNavigate('/register')}
              className="px-4 py-2.5 rounded-full text-sm font-bold text-white bg-teal-600 hover:bg-teal-500 active:bg-teal-700 shadow-md shadow-teal-950/30 transition-all min-h-[44px] flex items-center justify-center"
            >
              Buat Akun Gratis
            </button>
          </div>
        </div>
      )}
    </motion.header>
  );
}
