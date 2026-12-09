-- Allow the 5-sales quality check rows (kind 'qc') in cs_product_flags
alter table public.cs_product_flags drop constraint if exists cs_product_flags_kind_check;
alter table public.cs_product_flags add constraint cs_product_flags_kind_check check (kind in ('quality','risky','price','qc'));
