/**
 * The Oh My Omop "Nodes" mark: two points joined by one right-angled route.
 *
 * @param size Rendered width and height in pixels.
 * @returns The mark as an inline SVG that inherits `currentColor` for the route.
 */
export function BrandMark({ size = 36 }: { readonly size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 100 100" aria-hidden="true" focusable="false">
      <path d="M30 42 V70 H56" fill="none" stroke="currentColor" strokeWidth="12" />
      <circle cx="30" cy="27" r="15" fill="none" stroke="currentColor" strokeWidth="12" />
      <circle cx="72" cy="70" r="17" fill="#FF5B1F" />
    </svg>
  );
}
