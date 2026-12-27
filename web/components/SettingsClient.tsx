"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Pencil, Search } from "lucide-react";
import { SETTINGS, SETTING_GROUPS, type SettingDef } from "@folionix/lib";
import { saveSetting, resetSetting } from "@/app/actions";
import Modal from "@/components/Modal";
import { Field, Form, FormActions, SecondaryButton, inputCls, useAsyncAction } from "@/components/Form";
import { fmtAgo } from "@/lib/format";

export interface SettingRow {
  key: string;
  value: string;
  updated_at: string;
  updated_by: string | null;
}

const sectionId = (group: string) => `settings-${group.toLowerCase().replace(/[^a-z]+/g, "-")}`;

const show = (def: SettingDef, v: string) =>
  def.type === "bool" ? (v === "true" ? "On" : "Off") : `${v}${def.unit && /^[\d.,]+$/.test(v) ? ` ${def.unit}` : ""}`;

function Help({ def }: { def: SettingDef }) {
  return (
    <>
      <p className="text-sm text-tmuted">{def.help}</p>
      {def.example && <p className="mt-1 text-xs text-tdim">Example: {def.example}</p>}
    </>
  );
}

/** The effective value, set apart from the label: boxed, larger, mono (figures
 *  are always JetBrains Mono). A custom value sits on a raised tone with a
 *  stronger edge so overrides stand out from untouched defaults. */
function ValueChip({ def, value, custom }: { def: SettingDef; value: string; custom: boolean }) {
  const isPhrase = / /.test(value) && def.type !== "hours"; // e.g. "same as primary model"
  const numeric = def.type === "number" && !isPhrase;
  // Comma lists (personas, hours) get a space after each comma so they wrap
  // between items, and a smaller size so a long list doesn't dominate the row.
  const isList = !isPhrase && value.includes(",");
  const text = def.type === "bool" ? (value === "true" ? "On" : "Off") : isList ? value.split(",").join(", ") : value;
  return (
    <div
      className={`inline-flex max-w-full items-baseline gap-1.5 rounded-md border px-3 py-1.5 ${
        custom ? "border-tmuted bg-surface-container-high" : "border-edge bg-page"
      }`}
    >
      <span
        className={
          isPhrase
            ? "text-sm text-tsecondary"
            : isList
              ? "font-mono text-sm font-semibold leading-snug text-tprimary"
              : "break-all font-mono text-lg font-semibold tabular-nums leading-none text-tprimary"
        }
      >
        {text}
      </span>
      {numeric && def.unit && <span className="text-xs text-tdim">{def.unit}</span>}
    </div>
  );
}

export default function SettingsClient({ rows }: { rows: SettingRow[] }) {
  const router = useRouter();
  const byKey = new Map(rows.map((r) => [r.key, r]));
  const [editing, setEditing] = useState<SettingDef | null>(null);
  const [value, setValue] = useState("");
  const [query, setQuery] = useState("");
  const [changedOnly, setChangedOnly] = useState(false);
  const { busy, error, setError, run } = useAsyncAction<"save" | "reset">();
  const [active, setActive] = useState<string>(SETTING_GROUPS[0].name);

  function open(def: SettingDef) {
    setEditing(def);
    setValue(byKey.get(def.key)?.value ?? (/ /.test(def.default) ? "" : def.default));
    setError(null);
  }

  async function act(fn: () => Promise<{ error?: string }>) {
    const res = await fn();
    if (res.error) throw new Error(res.error);
    setEditing(null);
    router.refresh();
  }

  const override = editing ? byKey.get(editing.key) : undefined;
  const needle = query.trim().toLowerCase();
  const visible = SETTINGS.filter(
    (def) =>
      (!changedOnly || byKey.has(def.key)) &&
      (!needle || `${def.label} ${def.key} ${def.help} ${def.group}`.toLowerCase().includes(needle)),
  );

  const sections = SETTING_GROUPS.map((g) => ({ ...g, defs: visible.filter((d) => d.group === g.name) })).filter(
    (g) => g.defs.length > 0,
  );
  const sectionKey = sections.map((g) => g.name).join("|");

  // Highlight the section nearest the top of the viewport in the nav
  useEffect(() => {
    const els = sectionKey.split("|").filter(Boolean).map((g) => document.getElementById(sectionId(g)));
    const io = new IntersectionObserver(
      (entries) => {
        const top = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
        if (top) setActive(top.target.getAttribute("data-group") ?? "");
      },
      { rootMargin: "-60px 0px -60% 0px" },
    );
    els.forEach((el) => el && io.observe(el));
    return () => io.disconnect();
  }, [sectionKey]);

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <div>
        <h1 className="text-2xl font-medium text-tprimary">Settings</h1>
        <p className="mt-1 text-sm text-tmuted">
          Changes reach the running services within a minute. <span className="text-tprimary">Custom</span> values override
          .env; secrets and connection details stay in .env. Open a setting to read what it does.
        </p>
      </div>

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <div className="relative flex-1">
          <Search size={15} strokeWidth={1.5} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-tdim" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search settings…"
            aria-label="Search settings"
            className={`${inputCls} pl-9`}
          />
        </div>
        <label className="flex shrink-0 items-center gap-2 text-sm text-tsecondary">
          <input type="checkbox" checked={changedOnly} onChange={(e) => setChangedOnly(e.target.checked)} />
          Changed only ({SETTINGS.filter((d) => byKey.has(d.key)).length})
        </label>
      </div>

      {visible.length === 0 && (
        <p className="rounded-lg border border-edge bg-component p-6 text-center text-sm text-tmuted">
          No setting matches{needle ? ` "${query.trim()}"` : ""}.
        </p>
      )}

      <div className="lg:grid lg:grid-cols-[11rem_1fr] lg:gap-6">
        <nav aria-label="Settings sections" className="sticky top-0 z-10 -mx-1 mb-4 bg-page py-2 lg:top-6 lg:mb-0 lg:self-start lg:py-0">
          <ul className="flex gap-1 overflow-x-auto px-1 lg:flex-col lg:overflow-visible">
            {sections.map(({ name, defs }) => (
              <li key={name} className="shrink-0">
                <a
                  href={`#${sectionId(name)}`}
                  aria-current={active === name ? "true" : undefined}
                  className={`flex items-center justify-between gap-3 rounded-sm px-3 py-1.5 text-sm transition-colors duration-[120ms] ${
                    active === name ? "bg-surface-container-high text-tprimary" : "text-tmuted hover:text-tprimary"
                  }`}
                >
                  {name}
                  <span className="font-mono text-[11px] tabular-nums text-tdim">{defs.length}</span>
                </a>
              </li>
            ))}
          </ul>
        </nav>
        <div className="min-w-0 space-y-6">
      {sections.map(({ name, intro, defs }) => {
        return (
          <section
            key={name}
            id={sectionId(name)}
            data-group={name}
            className="scroll-mt-16 lg:scroll-mt-6 rounded-lg border border-edge bg-component"
          >
            <header className="border-b border-edge px-4 py-3">
              <h2 className="font-semibold text-tprimary">{name}</h2>
              <p className="mt-0.5 text-xs text-tdim">{intro}</p>
            </header>
            <ul className="divide-y divide-edge">
              {defs.map((def) => {
                const row = byKey.get(def.key);
                return (
                  <li key={def.key}>
                    <button
                      type="button"
                      onClick={() => open(def)}
                      aria-label={`Edit ${def.label}`}
                      className="flex w-full items-center gap-4 px-4 py-3 text-left transition-colors duration-[120ms] hover:bg-edge/40"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="font-medium text-tprimary">{def.label}</p>
                        <p className="mt-0.5 truncate text-[11px] text-tdim">
                          <span className="font-mono">{def.key}</span>
                          {row && (
                            <>
                              {" · "}
                              <span className="text-tsecondary">custom</span>, changed {fmtAgo(row.updated_at)}
                            </>
                          )}
                        </p>
                      </div>
                      <div className="max-w-[45%] shrink-0">
                        <ValueChip def={def} value={row?.value ?? def.default} custom={!!row} />
                      </div>
                      <Pencil size={14} strokeWidth={1.5} className="shrink-0 text-tdim" aria-hidden />
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}

        </div>
      </div>

      {editing && (
        <Modal title={editing.label} onClose={() => setEditing(null)}>
          <Form onSubmit={() => run("save", () => act(() => saveSetting(editing.key, value)))}>
            <div className="mb-3">
              <Help def={editing} />
            </div>
            <Field label={editing.unit ? `Value (${editing.unit})` : "Value"}>
              {editing.type === "bool" ? (
                <select value={value} onChange={(e) => setValue(e.target.value)} className={inputCls}>
                  <option value="true">On</option>
                  <option value="false">Off</option>
                </select>
              ) : (
                <input
                  value={value}
                  onChange={(e) => setValue(e.target.value)}
                  inputMode={editing.type === "number" ? "decimal" : undefined}
                  placeholder={editing.default}
                  className={`${inputCls} font-mono`}
                />
              )}
            </Field>
            <p className="mt-2 text-xs text-tdim">
              Default: {show(editing, editing.default)}
              {editing.min != null && editing.max != null && ` · allowed ${editing.min}–${editing.max}`}
            </p>
            <FormActions busy={busy !== null} saving={busy === "save"} error={error} onCancel={() => setEditing(null)}>
              {override && (
                <SecondaryButton
                  onClick={() => run("reset", () => act(() => resetSetting(editing.key)))}
                  disabled={busy !== null}
                  className="ml-auto"
                >
                  {busy === "reset" ? "Resetting…" : "Reset to default"}
                </SecondaryButton>
              )}
            </FormActions>
          </Form>
        </Modal>
      )}
    </div>
  );
}
