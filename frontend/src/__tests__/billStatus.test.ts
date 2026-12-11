import { describe, it, expect } from 'vitest';
import { isPaidForCurrentPeriod } from '../utils/billStatus';

// Semantik: target_date = jatuh tempo berikutnya (sudah dimajukan backend
// setelah pembayaran). Lunas periode berjalan bila pembayaran jatuh di
// [target_date - 2 bulan, ...) DAN hari ini belum mencapai target_date.
describe('isPaidForCurrentPeriod', () => {
  it('true when paid 1 day before due date (target advanced to next month)', () => {
    // Jatuh tempo 11 Des, dibayar 10 Des, target berikutnya 11 Jan.
    expect(isPaidForCurrentPeriod('2026-12-10T10:00:00', '2027-01-11', '2026-12-10')).toBe(true);
  });

  it('true when paid exactly on due date (target advanced to next month)', () => {
    expect(isPaidForCurrentPeriod('2026-12-11T10:00:00', '2027-01-11', '2026-12-11')).toBe(true);
  });

  it('false once today reaches/passes the next target unpaid (stale badge)', () => {
    expect(isPaidForCurrentPeriod('2026-12-11T10:00:00', '2027-01-11', '2027-01-11')).toBe(false);
    expect(isPaidForCurrentPeriod('2026-12-11T10:00:00', '2027-01-11', '2027-01-20')).toBe(false);
  });

  it('false when payment is older than 2 months before target', () => {
    expect(isPaidForCurrentPeriod('2026-11-10T23:59:59', '2027-01-11', '2026-12-11')).toBe(false);
    expect(isPaidForCurrentPeriod('2026-09-10T10:00:00', '2026-12-11', '2026-12-01')).toBe(false);
  });

  it('true at exact boundary last_paid_at == target_date - 2 months', () => {
    expect(isPaidForCurrentPeriod('2026-11-11', '2027-01-11', '2026-12-11')).toBe(true);
    expect(isPaidForCurrentPeriod('2026-11-11T00:00:00', '2027-01-11', '2026-12-11')).toBe(true);
  });

  it('clamps month-end: target 30 Apr, period start is 28 Feb (non-leap)', () => {
    expect(isPaidForCurrentPeriod('2026-02-28', '2026-04-30', '2026-03-15')).toBe(true);
    expect(isPaidForCurrentPeriod('2026-02-27', '2026-04-30', '2026-03-15')).toBe(false);
  });

  it('clamps month-end in leap year: target 30 Apr 2028, start 29 Feb', () => {
    expect(isPaidForCurrentPeriod('2028-02-29', '2028-04-30', '2028-03-15')).toBe(true);
    expect(isPaidForCurrentPeriod('2028-02-28', '2028-04-30', '2028-03-15')).toBe(false);
  });

  it('accepts Date for today and defaults to now', () => {
    expect(isPaidForCurrentPeriod('2026-12-11', '2027-01-11', new Date(2026, 11, 11))).toBe(true);
    expect(isPaidForCurrentPeriod('2026-12-11', '2027-01-11', new Date(2027, 0, 11))).toBe(false);
    const inOneMonth = new Date();
    inOneMonth.setMonth(inOneMonth.getMonth() + 1);
    const iso = inOneMonth.toISOString().slice(0, 10);
    expect(isPaidForCurrentPeriod(new Date().toISOString(), iso)).toBe(true);
  });

  it('false for null/invalid inputs', () => {
    expect(isPaidForCurrentPeriod(null, '2027-01-11', '2026-12-11')).toBe(false);
    expect(isPaidForCurrentPeriod(undefined, '2027-01-11', '2026-12-11')).toBe(false);
    expect(isPaidForCurrentPeriod('2026-12-11', null, '2026-12-11')).toBe(false);
    expect(isPaidForCurrentPeriod('bukan-tanggal', '2027-01-11', '2026-12-11')).toBe(false);
    expect(isPaidForCurrentPeriod('2026-12-11', 'bukan-tanggal', '2026-12-11')).toBe(false);
    expect(isPaidForCurrentPeriod('2026-12-11', '2027-01-11', 'bukan-tanggal')).toBe(false);
  });
});
