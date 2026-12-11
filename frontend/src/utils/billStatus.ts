/**
 * D5: "lunas periode berjalan" didefinisikan eksplisit sebagai
 * last_paid_at >= (target_date dikurangi 2 bulan) DAN hari ini < target_date.
 * target_date adalah jatuh tempo berikutnya (sudah dimajukan backend
 * setelah pembayaran): pembayaran 1 hari sebelum / tepat jatuh tempo
 * jatuh di jendela itu, sedangkan badge tidak basi melewati target
 * berikutnya yang belum dibayar karena syarat hari ini < target_date.
 * Pengurangan bulan di-clamp ke akhir bulan tujuan
 * (30 Apr - 2 bulan = 28/29 Feb, bukan 2 Mar).
 */
function parseDate(value: string | Date | null | undefined): Date | null {
  if (!value) return null;
  if (value instanceof Date) return isNaN(value.getTime()) ? null : value;
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  const d = dateOnly
    ? new Date(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3]))
    : new Date(value);
  return isNaN(d.getTime()) ? null : d;
}

export function isPaidForCurrentPeriod(
  lastPaidAt: string | null | undefined,
  targetDate: string | null | undefined,
  today: string | Date = new Date()
): boolean {
  const paid = parseDate(lastPaidAt);
  const target = parseDate(targetDate);
  const now = parseDate(today);
  if (!paid || !target || !now) return false;
  if (now.getTime() >= target.getTime()) return false;
  const start = new Date(target.getFullYear(), target.getMonth() - 2, 1);
  const lastDayStartMonth = new Date(start.getFullYear(), start.getMonth() + 1, 0).getDate();
  const periodStart = new Date(
    start.getFullYear(),
    start.getMonth(),
    Math.min(target.getDate(), lastDayStartMonth)
  );
  return paid.getTime() >= periodStart.getTime();
}
