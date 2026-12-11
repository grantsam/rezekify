/**
 * Unified currency formatting utility for Rezekify.
 * Formats monetary amounts in Indonesian Rupiah (IDR) without trailing zero decimals.
 */
export interface FormatRupiahOptions {
  showPrefix?: boolean;
}

export function formatRupiah(amount: number, options: FormatRupiahOptions = {}): string {
  const { showPrefix = true } = options;
  const isNegative = amount < 0;
  const absoluteValue = Math.abs(amount);

  const formatted = new Intl.NumberFormat('id-ID', {
    style: 'decimal',
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(absoluteValue);

  if (showPrefix) {
    return isNegative ? `-Rp ${formatted}` : `Rp ${formatted}`;
  }
  return isNegative ? `-${formatted}` : formatted;
}

/**
 * Formats a data-freshness timestamp as a short Indonesian relative label,
 * e.g. "baru saja", "5 mnt lalu", "2 jam lalu".
 */
export function formatRelativeUpdatedAt(
  timestamp: number | null | undefined,
  now: number = Date.now()
): string {
  if (!timestamp) return '';
  const diffSeconds = Math.max(0, Math.round((now - timestamp) / 1000));
  if (diffSeconds < 60) return 'baru saja';
  const minutes = Math.floor(diffSeconds / 60);
  if (minutes < 60) return `${minutes} mnt lalu`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} jam lalu`;
  return `${Math.floor(hours / 24)} hr lalu`;
}

/** Formats a date/datetime string as "11 Des 2026" (id-ID); invalid input returned as-is. */
export function formatDateId(value: string | null | undefined): string {
  if (!value) return '';
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  const d = dateOnly
    ? new Date(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3]))
    : new Date(value);
  if (isNaN(d.getTime())) return value;
  return d.toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' });
}
