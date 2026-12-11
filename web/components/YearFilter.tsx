import Link from "next/link";
import { periodLabel } from "@/lib/period";

export default function YearFilter({
  label,
  options,
  value,
  onChange,
  hrefFor,
}: {
  label: string;
  options: string[];
  value: string;
  /** Client pages: local state. */
  onChange?: (v: string) => void;
  /** Server pages: each option is a link (e.g. `?period=2025`). */
  hrefFor?: (v: string) => string;
}) {
  const cls = (y: string) =>
    `rounded-md border px-2.5 py-1 ${
      value === y
        ? "border-accent bg-edge font-semibold text-tprimary"
        : "border-edge text-tmuted hover:text-tprimary"
    }`;
  return (
    <div className="flex items-center gap-1.5 text-xs">
      <span className="mr-1 text-tdim">{label}</span>
      {options.map((y) =>
        hrefFor ? (
          <Link key={y} href={hrefFor(y)} aria-current={value === y ? "page" : undefined} className={cls(y)}>
            {periodLabel(y)}
          </Link>
        ) : (
          <button key={y} type="button" aria-pressed={value === y} onClick={() => onChange?.(y)} className={cls(y)}>
            {periodLabel(y)}
          </button>
        ),
      )}
    </div>
  );
}
