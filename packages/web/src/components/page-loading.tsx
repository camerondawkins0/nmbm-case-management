// What a page shows while its data is on the way: the outline of a title
// and a few rows, shimmering, instead of a bare "Loading…". It stays
// invisible for its first 150ms, so a fast answer never flashes it, and the
// page that replaces it rises in on its own (motion.css).
export function PageLoading() {
  return (
    <div className="ds-loading" role="status">
      <span className="nmbm-sr">Loading…</span>
      <span className="ds-skeleton ds-skeleton--title" />
      <span className="ds-skeleton ds-skeleton--line" />
      <span className="ds-skeleton ds-skeleton--block" />
      <span className="ds-skeleton ds-skeleton--block" />
      <span className="ds-skeleton ds-skeleton--block" />
    </div>
  );
}
