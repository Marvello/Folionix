-- 054: model columns varchar(50) → text.
-- Gateway model ids can be long (tower Magnitude:
-- "hf:magnitudedev/Qwen4-35B-A3B-GGUF/NVFP4/Qwen4-35B-A3B-NVFP4-00001-of-00002.gguf",
-- 82 chars, plus "consensus:" for deep runs), and every insert failed with
-- "value too long for type character varying(50)".
-- latest_analyses depends on llm_analyses.model, so it is dropped and recreated
-- (same definition as schema.sql) with folionix_web's grant restored.

drop view if exists public.latest_analyses;

alter table public.llm_analyses     alter column model type text;
alter table public.persona_analyses alter column model type text;
alter table public.weekly_reviews   alter column model type text;

create view public.latest_analyses with (security_invoker = true) as
select distinct on (ticker) *
from public.llm_analyses
order by ticker, analysed_at desc, id desc;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'folionix_web') then
    grant select, insert, update, delete on public.latest_analyses to folionix_web;
  end if;
end $$;

insert into public.schema_migrations (version, name) values ('054', '054_model_text') on conflict do nothing;
