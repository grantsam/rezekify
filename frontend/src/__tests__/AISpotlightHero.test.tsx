import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { AISpotlightHero } from '../components/AISpotlightHero';

describe('AISpotlightHero Component', () => {
  it('renders title, subtitle, and prompt chips', () => {
    const onOpenChat = vi.fn();
    render(<AISpotlightHero onOpenChat={onOpenChat} />);

    expect(screen.getByText('Asisten AI Rezekify')).toBeInTheDocument();
    expect(screen.getByText(/Catat transaksi sekejap/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Buka Asisten AI/i })).toBeInTheDocument();

    expect(screen.getByText('Makan siang 35rb Gopay')).toBeInTheDocument();
    expect(screen.getByText('Unggah struk kasir')).toBeInTheDocument();
    expect(screen.getByText('Catat via pesan suara')).toBeInTheDocument();
    expect(screen.getByText('Cek Batas Aman Harian')).toBeInTheDocument();
  });

  it('calls onOpenChat with prompt text when a chip is clicked', () => {
    const onOpenChat = vi.fn();
    render(<AISpotlightHero onOpenChat={onOpenChat} />);

    const foodChip = screen.getByRole('button', { name: /Makan siang 35rb Gopay/i });
    fireEvent.click(foodChip);
    expect(onOpenChat).toHaveBeenCalledWith('Makan siang 35rb Gopay');

    const ocrChip = screen.getByRole('button', { name: /Unggah struk kasir/i });
    fireEvent.click(ocrChip);
    expect(onOpenChat).toHaveBeenCalledWith('Unggah struk kasir');
  });

  it('calls onOpenChat without arguments when Buka Asisten AI button is clicked', () => {
    const onOpenChat = vi.fn();
    render(<AISpotlightHero onOpenChat={onOpenChat} />);

    const openChatBtn = screen.getByRole('button', { name: /Buka Asisten AI/i });
    fireEvent.click(openChatBtn);
    expect(onOpenChat).toHaveBeenCalledWith();
  });

  it('applies semantic teal button styling and minimum 38px touch target on Buka Asisten AI button', () => {
    render(<AISpotlightHero onOpenChat={vi.fn()} />);

    const ctaBtn = screen.getByRole('button', { name: /Buka Asisten AI/i });
    expect(ctaBtn).toHaveClass('bg-teal-600', 'hover:bg-teal-700', 'min-h-[38px]');
    expect(ctaBtn.className).not.toContain('#0F766E');
    expect(ctaBtn.className).not.toContain('#10B981');
  });

  it('renders sparkles icon with semantic emerald-to-teal gradient', () => {
    const { container } = render(<AISpotlightHero onOpenChat={vi.fn()} />);
    const iconContainer = container.querySelector('.rounded-2xl.bg-gradient-to-tr');
    expect(iconContainer).toHaveClass('from-emerald-600', 'to-teal-500');
  });

  it('action CTA uses Rezekify Teal action styling decoupled from financial status', () => {
    render(<AISpotlightHero onOpenChat={vi.fn()} />);
    const ctaButton = screen.getByRole('button', { name: /Buka (?:Asisten AI|AI Copilot)/i });
    expect(ctaButton.className).toContain('bg-teal-600');
    expect(ctaButton.className).not.toContain('bg-emerald-500');
  });
});
