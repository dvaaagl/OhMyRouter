const PETAL = "M21.86 159.14 A98 98 0 0 1 100 2 C114 2 127 4 141 8 L113 54.83 A47 47 0 0 0 58.65 122.35 Z";

/**
 * The Oh My Router mark: two petals and a point. Both colors follow the page through `--mark`
 * and `--mark-dot`, so the monochrome landing prints it in ink while other surfaces keep the
 * brand blue and teal.
 *
 * @param size Rendered width and height in pixels.
 * @returns The mark as an inline SVG.
 */
export function RouterMark({ size = 32 }: { readonly size?: number }) {
  return (
    <svg className="router-mark" width={size} height={size} viewBox="0 0 224 224" aria-hidden="true" focusable="false">
      <g transform="translate(12 12)">
        <g fill="var(--mark, #334BFF)">
          <path d={PETAL} />
          <path transform="matrix(0 -1 -1 0 200 200)" d={PETAL} />
        </g>
        <circle className="router-mark-dot" fill="var(--mark-dot, #00D6B0)" cx="166" cy="34" r="28" />
      </g>
    </svg>
  );
}
