import { MapPin, Mail, ArrowRight } from 'lucide-react';
// @ts-ignore
import rezekifyLogo from '../../assets/icon_text_rezekify.webp';
// @ts-ignore
import vigrisLabsLogo from '../../assets/icon_text_vigrislabs.webp';

export default function FooterSection() {
  const navLinks = [
    { name: 'Beranda', href: '#beranda' },
    { name: 'Tentang', href: '#tentang' },
    { name: 'Fitur', href: '#fitur' },
    { name: 'Manfaat', href: '#manfaat' },
    { name: 'Cara Penggunaan', href: '#cara-penggunaan' },
    { name: 'FAQ', href: '#faq' },
  ];

  const socialLinks = [
    {
      name: 'Instagram',
      href: 'https://instagram.com',
      icon: (
        <svg className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" viewBox="0 0 24 24">
          <rect x="2" y="2" width="20" height="20" rx="5" ry="5" />
          <path d="M16 11.37A4 4 0 1 1 12.63 8 4 4 0 0 1 16 11.37z" />
          <line x1="17.5" y1="6.5" x2="17.51" y2="6.5" />
        </svg>
      ),
    },
    {
      name: 'LinkedIn',
      href: 'https://linkedin.com',
      icon: (
        <svg className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" viewBox="0 0 24 24">
          <path d="M16 8a6 6 0 0 1 6 6v7h-4v-7a2 2 0 0 0-2-2 2 2 0 0 0-2 2v7h-4v-7a6 6 0 0 1 6-6z" />
          <rect x="2" y="9" width="4" height="12" />
          <circle cx="4" cy="4" r="2" />
        </svg>
      ),
    },
    {
      name: 'GitHub',
      href: 'https://github.com',
      icon: (
        <svg className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" viewBox="0 0 24 24">
          <path d="M9 19c-5 1.5-5-2.5-7-3m14 6v-3.87a3.37 3.37 0 0 0-.94-2.61c3.14-.35 6.44-1.54 6.44-7A5.44 5.44 0 0 0 20 4.77 5.07 5.07 0 0 0 19.91 1S18.73.65 16 2.48a13.38 13.38 0 0 0-7 0C6.27.65 5.09 1 5.09 1A5.07 5.07 0 0 0 5 4.77a5.44 5.44 0 0 0-1.5 3.78c0 5.42 3.3 6.61 6.44 7A3.37 3.37 0 0 0 9 18.13V22" />
        </svg>
      ),
    },
    {
      name: 'X (Twitter)',
      href: 'https://x.com',
      icon: (
        <svg className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" viewBox="0 0 24 24">
          <path d="M4 4l11.733 16h4.267l-11.733 -16z" />
          <path d="M4 20l6.768 -6.768m2.46 -2.46l6.772 -6.772" />
        </svg>
      ),
    },
    {
      name: 'YouTube',
      href: 'https://youtube.com',
      icon: (
        <svg className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" viewBox="0 0 24 24">
          <path d="M22.54 6.42a2.78 2.78 0 0 0-1.94-2C18.88 4 12 4 12 4s-6.88 0-8.6.46a2.78 2.78 0 0 0-1.94 2A29 29 0 0 0 1 11.75a29 29 0 0 0 .46 5.33A2.78 2.78 0 0 0 3.4 19c1.72.46 8.6.46 8.6.46s6.88 0 8.6-.46a2.78 2.78 0 0 0 1.94-2 29 29 0 0 0 .46-5.25 29 29 0 0 0-.46-5.33z" />
          <polygon points="9.75 15.02 15.5 11.75 9.75 8.48 9.75 15.02" />
        </svg>
      ),
    },
  ];

  return (
    <footer className="relative pt-16 pb-12 overflow-hidden select-none bg-slate-100/60 dark:bg-[#0c0c0e] border-t border-slate-200/80 dark:border-zinc-800/80 transition-colors duration-300 text-left">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 relative z-10">

        <div className="flex flex-col lg:flex-row justify-between items-start gap-8 lg:gap-6 pb-12 border-b border-slate-900/10 dark:border-zinc-800/80">

          <div className="w-full lg:w-[28%] space-y-4">
            <div className="flex items-center">
              <img
                src={rezekifyLogo}
                alt="Rezekify Logo"
                width={160}
                height={48}
                className="h-11 sm:h-12 w-auto object-contain"
                onError={(e) => {
                  (e.target as HTMLElement).style.display = 'none';
                }}
              />
            </div>

            <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-300 leading-relaxed font-normal">
              Asisten keuangan pribadi berbasis AI untuk membantu Anda menjaga Batas Aman Harian dan Pos Dana dengan tenang.
            </p>

            <div className="p-3 rounded-2xl bg-white/80 dark:bg-[#141417] backdrop-blur-xl border border-slate-200/80 dark:border-zinc-800/80 shadow-md flex items-center gap-3">
              <div className="bg-white p-1.5 rounded-xl shrink-0 flex items-center justify-center border border-slate-200/80">
                <img
                  src={vigrisLabsLogo}
                  alt="Vigris Labs Logo"
                  width={112}
                  height={28}
                  className="h-7 w-auto object-contain"
                  onError={(e) => {
                    (e.target as HTMLElement).style.display = 'none';
                  }}
                />
              </div>

              <div className="space-y-0.5 border-l border-slate-200 dark:border-zinc-800/80 pl-2.5">
                <p className="text-[9px] uppercase font-bold text-teal-700 dark:text-[#10B981] tracking-wider">Dikembangkan Oleh</p>
                <p className="text-xs font-extrabold text-slate-900 dark:text-white leading-snug">Vigris Labs</p>
                <p className="text-[9px] text-slate-600 dark:text-slate-400">Solusi Perangkat Lunak &amp; AI</p>
              </div>
            </div>
          </div>

          <div className="w-full lg:w-[18%] space-y-4">
            <h3 className="text-xs sm:text-sm font-bold uppercase tracking-wider text-slate-900 dark:text-white">
              Navigasi
            </h3>
            <ul className="space-y-2 text-xs sm:text-sm font-medium">
              {navLinks.map((link, idx) => (
                <li key={idx}>
                  <a
                    href={link.href}
                    className="text-slate-600 dark:text-slate-300 hover:text-[#0F766E] dark:hover:text-[#34D399] transition-colors"
                  >
                    {link.name}
                  </a>
                </li>
              ))}
            </ul>
          </div>

          <div className="w-full lg:w-[24%] space-y-4">
            <h3 className="text-xs sm:text-sm font-bold uppercase tracking-wider text-slate-900 dark:text-white">
              Kontak
            </h3>
            <ul className="space-y-2.5 text-xs sm:text-sm text-slate-600 dark:text-slate-300 font-normal">
              <li className="flex items-start gap-2">
                <MapPin className="w-4 h-4 text-teal-700 dark:text-emerald-400 shrink-0 mt-0.5" />
                <span>Surabaya, Jawa Timur, Indonesia</span>
              </li>
              <li className="flex items-center gap-2">
                <Mail className="w-4 h-4 text-teal-700 dark:text-emerald-400 shrink-0 mt-0.5" />
                <a href="mailto:contact@vigrislabs.com" className="hover:text-teal-700 dark:hover:text-emerald-400 transition-colors break-all">
                  contact@vigrislabs.com
                </a>
              </li>
            </ul>
          </div>

          <div className="w-full lg:w-[26%] space-y-4">
            <h3 className="text-xs sm:text-sm font-bold uppercase tracking-wider text-slate-900 dark:text-white">
              Akses Akun
            </h3>
            <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed font-normal">
              Mulai catat pengeluaran dan pantau Batas Aman Harian Anda secara gratis.
            </p>
            <div className="flex flex-wrap items-center gap-2.5">
              <a
                href="/register"
                className="px-5 py-2.5 rounded-full text-xs font-bold text-white bg-teal-600 hover:bg-teal-500 active:bg-teal-700 shadow-sm transition-all inline-flex items-center gap-1.5 min-h-[40px]"
              >
                Buat Akun Gratis <ArrowRight className="w-3.5 h-3.5" />
              </a>
              <a
                href="/login"
                className="px-4 py-2.5 rounded-full text-xs font-semibold text-slate-800 dark:text-white border border-slate-300 dark:border-zinc-700 hover:border-teal-500 transition-all inline-flex items-center min-h-[40px]"
              >
                Masuk
              </a>
            </div>
          </div>

        </div>

        <div className="pt-8 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-slate-600 dark:text-slate-400">

          <p className="text-center sm:text-left">
            © {new Date().getFullYear()} <strong className="text-slate-800 dark:text-white">Rezekify</strong>. Seluruh hak cipta dilindungi. Dikembangkan oleh <span className="text-teal-700 dark:text-[#10B981] font-bold">Vigris Labs</span>.
          </p>

          <div className="flex items-center gap-3">
            {socialLinks.map((social, idx) => (
              <a
                key={idx}
                href={social.href}
                target="_blank"
                rel="noreferrer"
                aria-label={social.name}
                className="w-10 h-10 rounded-full bg-white/80 dark:bg-[#141417] border border-slate-200/80 dark:border-zinc-800/80 text-slate-600 dark:text-slate-300 hover:text-[#0F766E] dark:hover:text-[#34D399] hover:border-[#10B981] hover:scale-110 transition-all flex items-center justify-center shadow-sm"
              >
                {social.icon}
              </a>
            ))}
          </div>

        </div>

      </div>
    </footer>
  );
}
