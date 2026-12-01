const bytesFormat = new Intl.NumberFormat('ru', { maximumFractionDigits: 1 });
const dateFormat = new Intl.DateTimeFormat('ru', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
});
const byteUnits = ['Б', 'КиБ', 'МиБ', 'ГиБ', 'ТиБ'];

export function formatBytes(bytes: number): string {
  if (bytes === 0) {
    return '0 Б';
  }
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), byteUnits.length - 1);
  return `${bytesFormat.format(bytes / 1024 ** index)} ${byteUnits[index] ?? 'Б'}`;
}

export function formatDate(iso: string): string {
  return dateFormat.format(new Date(iso));
}
