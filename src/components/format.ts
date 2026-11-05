export function formatBytes(bytes: number): string {
  if (bytes === 0) {
    return '0 Б';
  }
  const units = ['Б', 'КиБ', 'МиБ', 'ГиБ', 'ТиБ'];
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${new Intl.NumberFormat('ru', { maximumFractionDigits: index === 0 ? 0 : 1 }).format(bytes / 1024 ** index)} ${units[index] ?? 'Б'}`;
}

export function formatDate(iso: string): string {
  return new Intl.DateTimeFormat('ru', { day: 'numeric', month: 'short', year: 'numeric' }).format(
    new Date(iso),
  );
}

export function extension(name: string): string {
  return name.split('.').at(-1)?.toLowerCase() ?? '';
}
