export const PAGE_SIZE = 20;

export function Pager({ page, total, href }: { page: number; total: number; href: (p: number) => string }) {
  if (total <= PAGE_SIZE) return null;
  const last = Math.ceil(total / PAGE_SIZE);
  return (
    <nav class="pager" aria-label="ページ">
      {page > 1 && <a class="secondary" href={href(Math.min(page - 1, last))}>前の{PAGE_SIZE}件</a>}
      <span>{page} / {last}</span>
      {page < last && <a class="secondary" href={href(page + 1)}>次の{PAGE_SIZE}件</a>}
    </nav>
  );
}
