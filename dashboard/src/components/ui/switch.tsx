import * as SwitchPrimitive from "@radix-ui/react-switch";
import { cn } from "../../lib/cn";

export function Switch({
  checked,
  onChange,
  disabled,
  label,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  label?: string;
}) {
  return (
    <SwitchPrimitive.Root
      checked={checked}
      onCheckedChange={onChange}
      disabled={disabled}
      aria-label={label}
      className={cn(
        "relative h-[24px] w-[40px] shrink-0 rounded-full border transition-colors duration-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus-ring)] disabled:opacity-40",
        checked
          ? "border-transparent bg-[var(--accent-fill)]"
          : "border-[var(--inner-border)] bg-[var(--track)]"
      )}
    >
      <SwitchPrimitive.Thumb
        className={cn(
          "absolute left-[2px] top-[2px] block h-[18px] w-[18px] rounded-full bg-[#f8f8f8] shadow transition-transform duration-150 dark:bg-[#e8e8ea] dark:shadow-[0_1px_3px_rgba(0,0,0,0.4)]",
          checked ? "translate-x-[16px]" : "translate-x-0"
        )}
      />
    </SwitchPrimitive.Root>
  );
}
