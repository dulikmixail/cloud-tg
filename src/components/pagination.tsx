import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { JSX } from 'react';

export function Pagination({
  label,
  page,
  pageCount,
  onChange,
}: {
  readonly label: string;
  readonly page: number;
  readonly pageCount: number;
  readonly onChange: (page: number) => void;
}): JSX.Element {
  return (
    <nav className="pagination" aria-label={label}>
      <button
        type="button"
        className="icon-button"
        aria-label="Предыдущая страница"
        disabled={page === 0}
        onClick={() => {
          onChange(page - 1);
        }}
      >
        <ChevronLeft size={18} aria-hidden="true" />
      </button>
      <span aria-live="polite">
        {page + 1} из {pageCount}
      </span>
      <button
        type="button"
        className="icon-button"
        aria-label="Следующая страница"
        disabled={page + 1 === pageCount}
        onClick={() => {
          onChange(page + 1);
        }}
      >
        <ChevronRight size={18} aria-hidden="true" />
      </button>
    </nav>
  );
}
