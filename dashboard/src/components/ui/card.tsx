import type { ComponentType, HTMLAttributes, ReactNode } from "react";
import { cn } from "../../lib/cn";

export type CardDensity = "compact" | "default" | "comfortable";
export type CardSurface = "base" | "muted" | "elevated" | "frame";

const densityClasses: Record<CardDensity, string> = {
  compact: "p-3",
  default: "p-4",
  comfortable: "p-5",
};

const surfaceClasses: Record<CardSurface, string> = {
  base: "card-solid",
  muted: "card-solid card-muted",
  /** A pane like any other; what truly floats sets `card-elevated` itself. */
  elevated: "card-solid",
  /** Structural frame for grouping cards without adding a second blur layer. */
  frame: "border border-[var(--inner-border)] bg-[var(--surface-1)] shadow-[var(--shadow-card)]",
};

export interface CardProps extends HTMLAttributes<HTMLDivElement> {
  density?: CardDensity;
  surface?: CardSurface;
}

export function Card({ className, density = "default", surface = "base", ...props }: CardProps) {
  return <div className={cn("overflow-hidden rounded-[var(--radius-card)]", surfaceClasses[surface], densityClasses[density], className)} {...props} />;
}

export interface CardHeaderProps {
  title: string;
  sub?: string;
  /** Optional leading icon — drawn plainly ahead of the title. */
  icon?: ComponentType<{ size?: number; strokeWidth?: number; className?: string; "aria-hidden"?: boolean }>;
  /** Kept for callers that still pass a tint; header icons follow the text color. */
  iconColor?: string;
  children?: ReactNode;
}

export function CardHeader({
  title,
  sub,
  icon: Icon,
  children,
}: CardHeaderProps) {
  return (
    // `flex-wrap` (not just `justify-between`) matters here: `Card` clips
    // overflow, and a long `sub` sentence next to action buttons (Edit/
    // Delete/Fetch, etc.) on a narrow viewport used to squeeze the button
    // cluster past its min-content width instead of ever wrapping \u2014 the
    // buttons rendered outside the card's width and were invisible, clipped
    // by `overflow-hidden`, not just visually cramped.
    <div className="mb-4 flex min-w-0 max-w-full flex-wrap items-start justify-between gap-2.5">
      <div className="flex w-full min-w-0 flex-1 items-start gap-2.5 sm:w-auto">
        {Icon && (
          <Icon size={18} strokeWidth={1.75} className="mt-px shrink-0 text-[var(--text-2)]" aria-hidden={true} />
        )}
        <div className="min-w-0">
          <div className="truncate text-[15px] font-semibold leading-tight tracking-tight">{title}</div>
          {sub && <div className="mt-1 text-[12.5px] sm:truncate text-[var(--text-2)]">{sub}</div>}
        </div>
      </div>
      {children && <div className="ml-auto flex w-full flex-wrap items-center justify-end gap-1.5 sm:w-auto">{children}</div>}
    </div>
  );
}
