import { render, screen } from '@testing-library/react';
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import FooterSection from '../components/landing/FooterSection';

describe('LandingPage Lighthouse, SEO, and Accessibility Optimizations', () => {
  it('robots.txt exists in public/ and allows crawling', () => {
    const robotsPath = path.resolve(__dirname, '../../public/robots.txt');
    expect(fs.existsSync(robotsPath)).toBe(true);
    const content = fs.readFileSync(robotsPath, 'utf-8');
    expect(content).toContain('User-agent: *');
    expect(content).toContain('Allow: /');
  });

  it('index.html contains meta description and non-blocking Google Fonts', () => {
    const indexPath = path.resolve(__dirname, '../../index.html');
    const content = fs.readFileSync(indexPath, 'utf-8');

    expect(content).toContain(
      '<meta name="description" content="Rezekify — Asisten keuangan pribadi berbasis AI dengan hitungan Batas Aman Harian. Pantau pengeluaran harian, Pos Dana, dan tagihan H-7 secara tenang dan terukur." />'
    );
    expect(content).toContain('fonts.googleapis.com');
    expect(content).toContain('fonts.gstatic.com');
  });

  it('FooterSection uses correct heading hierarchy and no h4 elements', () => {
    const { container } = render(<FooterSection />);

    // Logo badge should be a p tag, not an h4
    const h4Elements = container.querySelectorAll('h4');
    expect(h4Elements.length).toBe(0);

    // vigris labs badge should be paragraph
    const vigrisBadges = screen.getAllByText('Vigris Labs');
    const badgeParagraph = vigrisBadges.find((el) => el.tagName.toLowerCase() === 'p');
    expect(badgeParagraph).toBeDefined();
    expect(badgeParagraph?.className).toContain('text-xs font-extrabold');

    // Section headers should be h3
    const navigasiHeading = screen.getByRole('heading', { level: 3, name: /Navigasi/i });
    expect(navigasiHeading).toBeDefined();

    const kontakHeading = screen.getByRole('heading', { level: 3, name: /Kontak/i });
    expect(kontakHeading).toBeDefined();

    const accessHeading = screen.getByRole('heading', { level: 3, name: /Akses Akun/i });
    expect(accessHeading).toBeDefined();
  });
});
