-- Class-specific co-teaching: one canonical student and star ledger.
create table if not exists private.qlpm_class_shares (
 user_id uuid not null references public.profiles(id) on delete cascade,
 canonical_class_id uuid not null references public.classes(id) on delete cascade,
 local_class_id uuid not null references public.classes(id) on delete cascade,
 created_at timestamptz not null default now(),
 primary key(user_id,canonical_class_id),
 check(canonical_class_id<>local_class_id)
);
alter table private.qlpm_class_shares enable row level security;
revoke all on private.qlpm_class_shares from public, anon, authenticated;
-- This internal helper returns only grants for the authenticated active teacher.
create or replace function private.qlpm_active_class_shares()
returns table(canonical_class_id uuid,canonical_school_id uuid,local_class_id uuid,local_school_id uuid,class_name text)
language sql stable security definer set search_path=''
as $$
 select g.canonical_class_id,c.school_id,g.local_class_id,l.school_id,c.class_name
 from private.qlpm_class_shares g
 join public.profiles p on p.id=g.user_id and p.is_active and p.role in ('teacher','staff','admin')
 join public.classes c on c.id=g.canonical_class_id and c.archived_at is null and c.retired_at is null
 join public.classes l on l.id=g.local_class_id and l.archived_at is null and l.retired_at is null and l.class_name=c.class_name
 join public.school_members m on m.school_id=l.school_id and m.user_id=g.user_id
 where g.user_id=(select auth.uid()) and auth.uid() is not null
$$;
revoke all on function private.qlpm_active_class_shares() from public,anon,authenticated;
create or replace function public.qlpm_can_access_shared_class(p_school uuid,p_class uuid)
returns boolean language sql stable security definer set search_path=''
as $$ select exists(select 1 from private.qlpm_active_class_shares() g where g.canonical_school_id=p_school and g.canonical_class_id=p_class) $$;
create or replace function public.qlpm_can_access_shared_student(p_school uuid,p_student uuid)
returns boolean language sql stable security definer set search_path=''
as $$ select exists(select 1 from public.students s join private.qlpm_active_class_shares() g on g.canonical_class_id=s.class_id and g.canonical_school_id=s.school_id where s.school_id=p_school and s.id=p_student) $$;
create or replace function public.qlpm_my_shared_classes()
returns table(canonical_class_id uuid,canonical_school_id uuid,local_school_id uuid,class_name text,school_name text,violation_threshold integer)
language sql stable security definer set search_path=''
as $$ select g.canonical_class_id,g.canonical_school_id,g.local_school_id,g.class_name,s.name,s.violation_report_threshold::integer
 from private.qlpm_active_class_shares() g join public.schools s on s.id=g.canonical_school_id
 order by s.name,g.class_name $$;
revoke all on function public.qlpm_can_access_shared_class(uuid,uuid) from public,anon;
revoke all on function public.qlpm_can_access_shared_student(uuid,uuid) from public,anon;
revoke all on function public.qlpm_my_shared_classes() from public,anon;
grant execute on function public.qlpm_can_access_shared_class(uuid,uuid),public.qlpm_can_access_shared_student(uuid,uuid),public.qlpm_my_shared_classes() to authenticated;
-- No school membership is granted; every access is bounded by canonical class/student.
create policy qlpm_shared_class_read on public.classes for select to authenticated using (public.qlpm_can_access_shared_class(school_id,id));
create policy qlpm_shared_student_read on public.students for select to authenticated using (public.qlpm_can_access_shared_class(school_id,class_id));
-- Permit the row lock required by star validation, but no shared teacher roster UPDATE.
create policy qlpm_shared_student_lock on public.students for update to authenticated using (public.qlpm_can_access_shared_class(school_id,class_id)) with check (false);
create policy qlpm_shared_records_read on public.student_records for select to authenticated using (public.qlpm_can_access_shared_student(school_id,student_id));
create policy qlpm_shared_records_insert on public.student_records for insert to authenticated with check (created_by=(select auth.uid()) and public.qlpm_can_access_shared_student(school_id,student_id));
create policy qlpm_shared_stat_offsets_read on public.ic3_student_stat_offsets for select to authenticated using (public.qlpm_can_access_shared_student(school_id,student_id));
create policy qlpm_shared_stat_audit_read on public.ic3_student_stat_audit for select to authenticated using (public.qlpm_can_access_shared_student(school_id,student_id));
create policy qlpm_shared_incident_read on public.student_incident_reports for select to authenticated using (public.qlpm_can_access_shared_student(school_id,student_id));
CREATE OR REPLACE FUNCTION public.ic3_redeem_student_stars(p_student_id uuid, p_stars integer DEFAULT 2, p_note text DEFAULT 'Đổi quà'::text)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare v_school uuid;v_available numeric;
begin
 if auth.uid() is null then raise exception 'Bạn cần đăng nhập.'; end if;
 if p_stars is null or p_stars<2 then raise exception 'Cần ít nhất 2 sao để đổi quà.'; end if;
 select s.school_id into v_school from public.students s
 where s.id=p_student_id and s.status='active' for update;
 if v_school is null then raise exception 'Không tìm thấy học sinh đang học.'; end if;
 if not exists(select 1 from public.profiles p where p.id=auth.uid()
  and p.is_active=true and p.role in ('admin','teacher','staff'))
 or not (exists(select 1 from public.school_members m where m.user_id=auth.uid() and m.school_id=v_school)
   or exists(select 1 from public.profiles p where p.id=auth.uid() and p.school_id=v_school)
   or public.qlpm_can_access_shared_student(v_school,p_student_id))
 then raise exception 'Bạn không có quyền đổi thưởng tại trường này.'; end if;
 select coalesce((select w.available from public.ic3_star_wallets w
   where w.school_id=v_school and w.student_id=p_student_id),0)
 into v_available;
 if v_available<p_stars then raise exception 'Số sao khả dụng không đủ để đổi.'; end if;
 insert into public.student_records(school_id,student_id,record_type,title,points,note,created_by,record_date)
 values(v_school,p_student_id,'reward','Đã đổi quà',-p_stars,
  left(coalesce(nullif(trim(p_note),''),'Giáo viên đã xác nhận đổi quà'),500),
  auth.uid(),(now() at time zone 'Asia/Ho_Chi_Minh')::date);
 return floor(v_available-p_stars)::integer;
end;
$function$;

CREATE OR REPLACE FUNCTION public.confirm_student_incident(p_report_id uuid, p_notes text DEFAULT ''::text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE rec public.student_incident_reports%ROWTYPE;
BEGIN
 IF auth.uid() IS NULL OR NOT EXISTS
  (SELECT 1 FROM public.profiles WHERE id=auth.uid() AND is_active=true AND role IN ('admin','teacher','staff')) THEN
   RAISE EXCEPTION 'Không có quyền duyệt biên bản';
 END IF;
 SELECT * INTO rec FROM public.student_incident_reports WHERE id=p_report_id FOR UPDATE;
 IF NOT FOUND OR NOT (public.can_access_school(rec.school_id) OR public.qlpm_can_access_shared_student(rec.school_id,rec.student_id)) THEN
   RAISE EXCEPTION 'Không tìm thấy biên bản thuộc trường được quản lý';
 END IF;
 UPDATE public.student_incident_reports SET status='confirmed',
   notes=left(coalesce(p_notes,''),2000),confirmed_at=now(),confirmed_by=auth.uid()
 WHERE id=p_report_id AND status='draft';
 RETURN FOUND;
END;
$function$;

CREATE OR REPLACE FUNCTION public.ic3_correct_student_record(p_record_id uuid, p_student_id uuid, p_record_type text, p_title text, p_points numeric, p_record_date date, p_note text, p_reason text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
 v_actor uuid := auth.uid();
 v_old public.student_records%rowtype;
 v_new public.student_records%rowtype;
 v_before_old numeric;
 v_before_new numeric;
 v_after numeric;
 v_student uuid;
 v_count integer;
 v_threshold integer;
 v_reason text := trim(coalesce(p_reason,''));
 v_title text := trim(coalesce(p_title,''));
begin
 if v_actor is null then raise exception 'Bạn cần đăng nhập để sửa ghi nhận.'; end if;
 if not exists(
   select 1 from public.profiles p
   where p.id=v_actor and p.is_active=true and p.role in ('admin','teacher','staff')
 ) then raise exception 'Chỉ giáo viên hoặc quản trị viên được sửa ghi nhận.'; end if;
 if p_record_id is null or p_student_id is null then raise exception 'Thiếu mã ghi nhận hoặc học sinh.'; end if;
 if length(v_reason) not between 5 and 500 then raise exception 'Nhập lý do chỉnh sửa từ 5 đến 500 ký tự.'; end if;
 if length(v_title) not between 1 and 200 then raise exception 'Nội dung ghi nhận phải có 1–200 ký tự.'; end if;
 if p_record_date is null then raise exception 'Cần chọn ngày ghi nhận.'; end if;
 if p_record_type not in ('reward','violation','point') or p_record_type is null then
   raise exception 'Loại ghi nhận không hợp lệ.'; end if;
 if p_points is null or abs(p_points)>99999 then raise exception 'Số điểm/sao không hợp lệ.'; end if;
 if length(coalesce(p_note,''))>1500 then raise exception 'Ghi chú quá dài (tối đa 1500 ký tự).'; end if;

 select * into v_old
 from public.student_records
 where id=p_record_id for update;
 if not found then raise exception 'Ghi nhận không tồn tại.'; end if;
 if not (public.can_access_school(v_old.school_id) or (public.qlpm_can_access_shared_student(v_old.school_id,v_old.student_id) and public.qlpm_can_access_shared_student(v_old.school_id,p_student_id))) then
   raise exception 'Bạn không có quyền chỉnh sửa ghi nhận của trường này.'; end if;
 if not exists(
   select 1 from public.students s
   where s.id=p_student_id and s.school_id=v_old.school_id and s.status='active'
 ) then raise exception 'Học sinh đích không thuộc trường đang chọn hoặc đã ngừng học.'; end if;

 -- Lock both students in deterministic order for balance and race safety.
 perform 1 from public.students s
 where s.id in (v_old.student_id,p_student_id) and s.school_id=v_old.school_id
 order by s.id for update;

 if v_old.star_event='recovery' then
   raise exception 'Không thể sửa trực tiếp lượt khôi phục lửa; liên hệ quản trị viên để đối soát.'; end if;
 if v_old.star_event='penalty' then
   if p_record_type<>'reward' or p_points>-2 or trunc(p_points)<>p_points then
     raise exception 'Ghi nhận phạt phải giữ loại Trừ sao và ít nhất 2 sao nguyên.'; end if;
 elsif v_old.record_type='reward' and v_old.points<0 then
   if p_record_type<>'reward' or p_points>-2 or trunc(p_points)<>p_points then
     raise exception 'Đổi quà phải giữ mức trừ tối thiểu 2 sao nguyên.'; end if;
 elsif p_record_type='reward' then
   if p_points<1 or trunc(p_points)<>p_points then
     raise exception 'Sao thưởng phải là số nguyên dương.'; end if;
 end if;
 if p_record_type='violation' then
   if p_points<>0 or lower(v_title) in ('mất trật tự','lỗi mất trật tự') then
     raise exception 'Lỗi chính thức có 0 điểm; dùng ghi nhận phạt để trừ sao.'; end if;
 end if;

 -- Do not silently rewrite evidence used in a teacher-confirmed report.
 if (v_old.record_type='violation' or p_record_type='violation')
   and exists (
     select 1 from public.student_incident_reports ir
     where ir.school_id=v_old.school_id and ir.student_id in (v_old.student_id,p_student_id)
       and ir.status='confirmed'
   ) then raise exception 'Học sinh có biên bản đã xác nhận. Cần đối soát biên bản trước khi sửa lỗi.'; end if;

 select coalesce(sum(r.points),0) into v_before_old
 from public.student_records r where r.school_id=v_old.school_id
   and r.student_id=v_old.student_id and r.record_type='reward';
 if p_student_id<>v_old.student_id then
   select coalesce(sum(r.points),0) into v_before_new
   from public.student_records r where r.school_id=v_old.school_id
     and r.student_id=p_student_id and r.record_type='reward';
 end if;

 update public.student_records r
 set student_id=p_student_id,record_type=p_record_type,title=v_title,
   points=p_points,record_date=p_record_date,note=left(coalesce(p_note,''),1500)
 where r.id=p_record_id
 returning * into v_new;

 -- Avoid removing already-spent awards / creating an unbacked redemption.
 -- Genuine "Mất trật tự" penalties may legitimately take an account below 0.
 if v_old.star_event is distinct from 'penalty' then
   select coalesce(sum(r.points),0) into v_after
   from public.student_records r where r.school_id=v_old.school_id
     and r.student_id=v_old.student_id and r.record_type='reward';
   if v_after<least(0,v_before_old) then
     raise exception 'Không thể sửa: học sinh cũ đã dùng số sao này để đổi quà.'; end if;
   if p_student_id<>v_old.student_id then
     select coalesce(sum(r.points),0) into v_after
     from public.student_records r where r.school_id=v_old.school_id
       and r.student_id=p_student_id and r.record_type='reward';
     if v_after<least(0,v_before_new) then
       raise exception 'Không thể sửa: học sinh mới không đủ số sao khả dụng.'; end if;
   end if;
 end if;

 insert into public.student_record_corrections(
   school_id,record_id,previous_data,corrected_data,reason,corrected_by
 ) values (v_old.school_id,p_record_id,to_jsonb(v_old),to_jsonb(v_new),v_reason,v_actor);

 -- Rebuild draft incident milestones from the corrected violation ledger.
 -- Confirmed reports are never deleted or rewritten.
 if v_old.record_type='violation' or v_new.record_type='violation' then
   delete from public.student_incident_reports
   where school_id=v_old.school_id
     and student_id in (v_old.student_id,p_student_id) and status='draft';
   select violation_report_threshold into v_threshold
   from public.schools where id=v_old.school_id;
   v_threshold:=greatest(coalesce(v_threshold,3),1);
   for v_student in select distinct x.student_id from
     (values (v_old.student_id),(p_student_id)) as x(student_id) loop
     select greatest(0,count(*)::integer+coalesce((
       select o.violation_delta from public.ic3_student_stat_offsets o
       where o.school_id=v_old.school_id and o.student_id=v_student),0))
     into v_count
     from public.student_records r
     where r.school_id=v_old.school_id and r.student_id=v_student
       and r.record_type='violation'
       and lower(trim(r.title)) not in ('mất trật tự','lỗi mất trật tự');
     insert into public.student_incident_reports(
       school_id,student_id,milestone,violation_count
     )
     select v_old.school_id,v_student,g.milestone,v_threshold*g.milestone
     from generate_series(1,least(500,v_count/v_threshold)) as g(milestone)
     on conflict (student_id,milestone) do nothing;
   end loop;
 end if;
 return true;
end;
$function$;

CREATE OR REPLACE FUNCTION public.ic3_set_student_summary_totals(p_student_id uuid, p_available integer, p_earned integer, p_violations integer, p_expected_available integer, p_expected_earned integer, p_expected_violations integer, p_reason text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
 v_actor uuid := auth.uid();
 v_school uuid;
 v_raw_available integer;
 v_raw_earned integer;
 v_raw_violations integer;
 v_old_available integer;
 v_old_earned integer;
 v_old_violations integer;
 v_offset public.ic3_student_stat_offsets%rowtype;
 v_confirmed integer;
 v_threshold integer;
 v_reason text := trim(coalesce(p_reason,''));
begin
 if v_actor is null then raise exception 'Bạn cần đăng nhập.'; end if;
 if not exists (
   select 1 from public.profiles p
   where p.id=v_actor and p.is_active=true and p.role in ('admin','teacher','staff')
 ) then raise exception 'Chỉ giáo viên và quản trị viên được sửa tổng sao/lỗi.'; end if;
 if p_student_id is null then raise exception 'Chưa chọn học sinh.'; end if;
 if p_available is null or p_earned is null or p_violations is null
   or p_expected_available is null or p_expected_earned is null
   or p_expected_violations is null then
   raise exception 'Thiếu giá trị cần chỉnh sửa.'; end if;
 if p_available<0 or p_earned<0 or p_violations<0 or p_available>p_earned
   or p_available>1000000 or p_earned>1000000 or p_violations>500 then
   raise exception 'Sao phải không âm, sao hiện có không vượt tổng sao; lỗi từ 0 đến 500.'; end if;
 if length(v_reason) not between 5 and 500 then
   raise exception 'Vui lòng nhập lý do chỉnh sửa từ 5 đến 500 ký tự.'; end if;

 select s.school_id into v_school
 from public.students s
 where s.id=p_student_id and s.status='active'
 for update;
 if v_school is null or not (public.can_access_school(v_school) or public.qlpm_can_access_shared_student(v_school,p_student_id)) then
   raise exception 'Không có quyền tại trường của học sinh này.'; end if;

 select coalesce(sum(greatest(r.points,0)),0)::integer,
   coalesce(sum(r.points),0)::integer
 into v_raw_earned,v_raw_available
 from public.student_records r
 where r.school_id=v_school and r.student_id=p_student_id
   and r.record_type='reward';

 select count(*)::integer into v_raw_violations
 from public.student_records r
 where r.school_id=v_school and r.student_id=p_student_id
   and r.record_type='violation'
   and lower(trim(r.title)) not in ('mất trật tự','lỗi mất trật tự');

 select * into v_offset
 from public.ic3_student_stat_offsets o
 where o.school_id=v_school and o.student_id=p_student_id
 for update;

 v_old_earned:=v_raw_earned+coalesce(v_offset.earned_delta,0);
 v_old_available:=v_raw_available+coalesce(v_offset.available_delta,0);
 v_old_violations:=greatest(0,v_raw_violations+coalesce(v_offset.violation_delta,0));

 if p_expected_available<>v_old_available or p_expected_earned<>v_old_earned
    or p_expected_violations<>v_old_violations then
   raise exception 'Số liệu đã được giáo viên khác cập nhật. Hãy tải lại trước khi sửa.'; end if;

 if p_available=v_old_available and p_earned=v_old_earned
    and p_violations=v_old_violations then
   raise exception 'Chưa có giá trị nào thay đổi.'; end if;

 select coalesce(max(ir.violation_count),0) into v_confirmed
 from public.student_incident_reports ir
 where ir.school_id=v_school and ir.student_id=p_student_id and ir.status='confirmed';
 if p_violations<v_confirmed then
   raise exception 'Không thể giảm lỗi thấp hơn biên bản đã xác nhận (% lỗi).',v_confirmed; end if;

 insert into public.ic3_student_stat_offsets(
  school_id,student_id,earned_delta,available_delta,violation_delta,changed_by,changed_at)
 values(v_school,p_student_id,p_earned-v_raw_earned,p_available-v_raw_available,
  p_violations-v_raw_violations,v_actor,now())
 on conflict(school_id,student_id) do update
 set earned_delta=excluded.earned_delta,
   available_delta=excluded.available_delta,
   violation_delta=excluded.violation_delta,
   changed_by=excluded.changed_by,
   changed_at=excluded.changed_at;

 insert into public.ic3_student_stat_audit(
   school_id,student_id,before_totals,after_totals,reason,changed_by)
 values (v_school,p_student_id,
  jsonb_build_object('available',v_old_available,'earned',v_old_earned,'violations',v_old_violations),
  jsonb_build_object('available',p_available,'earned',p_earned,'violations',p_violations),
  v_reason,v_actor);

 -- Rebuild only UNCONFIRMED report drafts, never overwrite issued reports.
 if p_violations<>v_old_violations then
   delete from public.student_incident_reports
   where school_id=v_school and student_id=p_student_id and status='draft';

   select sc.violation_report_threshold into v_threshold
   from public.schools sc where sc.id=v_school;
   v_threshold:=greatest(coalesce(v_threshold,3),1);

   insert into public.student_incident_reports(school_id,student_id,milestone,violation_count)
   select v_school,p_student_id,g.milestone,g.milestone*v_threshold
   from generate_series(1,least(500,p_violations/v_threshold)) as g(milestone)
   on conflict(student_id,milestone) do nothing;
 end if;
 return true;
end;
$function$;