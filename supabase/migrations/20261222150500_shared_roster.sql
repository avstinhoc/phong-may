-- Pin existing verified associations. A new profile cannot gain read access
-- by guessing a school name or pasting a workbook URL.
create schema if not exists private;
create table if not exists private.roster_workbooks (
 link_id uuid primary key references public.school_sheet_links(id) on delete cascade,
 school_id uuid not null, workbook text not null, owner_id uuid not null
);
revoke all on private.roster_workbooks from public, anon, authenticated;
insert into private.roster_workbooks
select l.id,l.school_id,l.spreadsheet_id,l.owner_id
from public.school_sheet_links l
join public.school_members m on m.school_id=l.school_id and m.user_id=l.owner_id
where l.status='verified' and exists (
 select 1 from public.school_sheet_links b where b.spreadsheet_id=l.spreadsheet_id
 and b.school_id<>l.school_id and b.status='verified'
) on conflict do nothing;

create or replace function public.qlpm_shared_roster(p_school uuid)
returns table(class_name text, sheet_title text, sheet_gid integer, synced_at timestamptz, names text[])
language sql stable security definer set search_path='' as $$
 with links as materialized (
   select l.id,l.school_id,l.spreadsheet_id,lower(btrim(s.name)) label
   from public.school_sheet_links l
   join private.roster_workbooks a on (a.link_id,a.school_id,a.workbook,a.owner_id) =
    (l.id,l.school_id,l.spreadsheet_id,l.owner_id)
   join public.schools s on s.id=l.school_id
   join public.school_members m on m.school_id=l.school_id and m.user_id=l.owner_id
   join public.profiles p on p.id=m.user_id and p.is_active and p.role in ('admin','teacher','staff')
   where l.status='verified'
 ), sources as (
   select distinct on (t.sheet_gid) c.class_name,t.sheet_title,t.sheet_gid,t.last_synced_at,c.id,b.school_id
   from links a join links b on b.spreadsheet_id=a.spreadsheet_id and b.label=a.label
   join public.school_sheet_tabs t on t.link_id=b.id
   join public.classes c on c.school_id=b.school_id and c.class_name=t.class_name
   where a.school_id=p_school and public.can_access_school(p_school)
    and exists(select 1 from public.school_members m where m.school_id=p_school and m.user_id=auth.uid())
    and exists(select 1 from links x where x.spreadsheet_id=a.spreadsheet_id and x.label=a.label and x.id<>a.id)
    and c.archived_at is null and c.retired_at is null and t.sheet_gid is not null
    and t.sheet_title ~ '^[0-9]{1,2}([A-Za-z]|[.／/-])[0-9]{1,3}$'
   order by t.sheet_gid,exists(select 1 from public.students st where st.class_id=c.id and st.status='active') desc,
     t.last_synced_at desc nulls last,c.id
 )
 select c.class_name,c.sheet_title,c.sheet_gid,c.last_synced_at,
 array(select s.full_name::text from public.students s where s.school_id=c.school_id
       and s.class_id=c.id and s.status='active' order by s.full_name,s.id)
 from sources c order by c.class_name
$$;
revoke all on function public.qlpm_shared_roster(uuid) from public,anon;
grant execute on function public.qlpm_shared_roster(uuid) to authenticated;
