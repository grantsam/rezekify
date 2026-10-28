import { useState, useEffect } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { motion } from 'framer-motion';
import { useTheme } from '../../hooks/useTheme';

// @ts-ignore
import logoRezekify from '../../assets/icon_text_rezekify.png';

export default function Navbar() {
  const { theme, toggleTheme } = useTheme();
  const navigate = useNavigate();
  const [isScrolled, setIsScrolled] = useState(false);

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

  return (
    <motion.header
      initial={{ opacity: 0, y: -20 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.5, ease: [0.16, 1, 0.3, 1] }}
      className="fixed top-4 left-0 right-0 z-50 px-4 sm:px-6 lg:px-8"
    >
      <div
        className={`max-w-7xl mx-auto rounded-full px-6 py-3 flex items-center justify-between transition-all duration-300 ${
          isScrolled
            ? 'bg-white/70 dark:bg-[#141417]/90 backdrop-blur-lg shadow-lg border border-white/40 dark:border-zinc-800/80'
            : 'bg-white/40 dark:bg-[#141417]/60 backdrop-blur-md border border-white/20 dark:border-zinc-800/80'
        }`}
      >
        <Link to="/" className="flex items-center group">
          <img
            src={logoRezekify}
            alt="Rezekify Logo"
            className="h-9 w-auto object-contain transition-transform group-hover:scale-105"
          />
        </Link>

        <nav className="hidden md:flex items-center gap-7">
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
            onClick={toggleTheme}
            aria-label="Toggle Theme"
            className="p-2 rounded-full bg-white/60 dark:bg-zinc-800/80 border border-slate-200 dark:border-zinc-700 text-slate-700 dark:text-slate-200 hover:border-teal-500 transition-all min-h-[38px] min-w-[38px] flex items-center justify-center"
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
            onClick={() => navigate('/login')}
            className="px-3 sm:px-4 py-2 rounded-full text-xs sm:text-sm font-semibold text-slate-800 dark:text-white border border-slate-300 dark:border-zinc-700 hover:border-teal-500 transition-all min-h-[38px] flex items-center justify-center"
          >
            Masuk
          </button>

          <button
            onClick={() => navigate('/register')}
            className="px-3.5 sm:px-5 py-2 rounded-full text-xs sm:text-sm font-bold text-white bg-teal-600 hover:bg-teal-500 active:bg-teal-700 shadow-md shadow-teal-950/30 transition-all min-h-[38px] flex items-center justify-center"
          >
            Daftar
          </button>
        </div>
      </div>
    </motion.header>
  );
}