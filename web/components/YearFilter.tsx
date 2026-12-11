import { periodLabel } from "@/lib/period";

export default function YearFilter({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: string[];
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <div className="flex items-center gap-1.5 text-xs">
      <span className="mr-1 text-tdim">{label}</span>
      {options.map((y) => (
        <button
          key={y}
          type="button"
          aria-pressed={value === y}
          onClick={() => onChange(y)}
          className={`rounded-md border px-2.5 py-1 ${
            value === y
              ? "border-accent bg-edge font-semibold text-tprimary"
              : "border-edge text-tmuted hover:text-tprimary"
          }`}
        >
          {periodLabel(y)}
        </button>
      ))}
    </div>
  );
}
