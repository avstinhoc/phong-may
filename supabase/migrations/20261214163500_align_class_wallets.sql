-- Repair only unambiguous active memberships. Never move an existing class link.
WITH matches AS (
 SELECT s.id, (array_agg(c.id))[1] AS class_id
 FROM public.students s JOIN public.classes c
 ON c.school_id=s.school_id AND c.class_name=s.class_name
 WHERE s.class_id IS NULL AND s.status='active'
 AND c.archived_at IS NULL AND c.retired_at IS NULL
 GROUP BY s.id HAVING count(*)=1
)
UPDATE public.students s SET class_id=m.class_id FROM matches m
WHERE s.id=m.id AND s.class_id IS NULL AND s.status='active';

CREATE OR REPLACE FUNCTION public.ic3_class_stars(p_code text)
 RETURNS TABLE(student_id uuid, student_name text, earned integer, available integer, effect_score integer, computer text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 select s.id,s.full_name,coalesce(w.earned,0),coalesce(w.available,0),
   coalesce(w.effect_score,0),pc.computer_code::text
 from public.classes c
 join public.students s on s.school_id=c.school_id and s.status='active'
   and (s.class_id=c.id or (s.class_id is null and s.class_name=c.class_name))
 left join public.ic3_star_wallets w on w.student_id=s.id and w.school_id=s.school_id
 left join lateral (
  select m.computer_code from public.computer_assignments a
  join public.computers m on m.id=a.computer_id
  where a.student_id=s.id and a.active and a.school_id=s.school_id and m.school_id=s.school_id
  order by a.assigned_date desc nulls last,a.created_at desc,a.id limit 1
 ) pc on true
 where c.registration_code=p_code and c.archived_at is null
 order by coalesce(w.earned,0) desc,
   public.ic3_earned_threshold_at(s.id,coalesce(w.earned,0)) asc nulls last,
   coalesce(w.available,0) desc,s.full_name,s.id;
$function$
;

CREATE OR REPLACE FUNCTION public.get_student_class_portal(p_code text, p_secret text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE v_class public.classes%ROWTYPE; v_student public.students%ROWTYPE;
 v_seats jsonb;v_detail jsonb;v_scores jsonb;v_records jsonb;v_attendance jsonb;v_schedule jsonb;
 v_secret text:=regexp_replace(upper(coalesce(p_secret,'')),'[^A-Z0-9]','','g');
BEGIN
 IF p_code IS NULL OR length(p_code) NOT BETWEEN 4 AND 120 THEN RAISE EXCEPTION 'Mã lớp không hợp lệ'; END IF;
 SELECT * INTO v_class FROM public.classes WHERE (registration_code=upper(trim(p_code)) OR upper(trim(p_code))=ANY(legacy_registration_codes)) AND archived_at IS NULL ORDER BY CASE WHEN registration_code=upper(trim(p_code)) THEN 0 ELSE 1 END LIMIT 1;
 IF NOT FOUND THEN RAISE EXCEPTION 'Không tìm thấy mã lớp'; END IF;
 IF (length(v_secret)=12 AND v_secret ~ '^[A-HJ-NP-Z2-9]{12}$') OR
    (length(v_secret)=48 AND v_secret ~ '^[A-F0-9]{48}$') THEN
  SELECT s.* INTO v_student FROM public.students s
  JOIN public.student_portal_tokens t ON t.student_id=s.id
  WHERE s.school_id=v_class.school_id
   AND (s.class_id=v_class.id OR (s.class_id IS NULL AND s.class_name=v_class.class_name))
   AND t.token_hash=encode(extensions.digest(CASE WHEN length(v_secret)=48 THEN lower(v_secret) ELSE v_secret END,'sha256'),'hex')
   LIMIT 1;
 END IF;
 SELECT COALESCE(jsonb_agg(jsonb_build_object(
  'computer',c.computer_code,'status',c.status,'capacity',c.capacity,
  'occupied',(SELECT count(*) FROM public.computer_assignments a
    JOIN public.students s ON s.id=a.student_id WHERE a.computer_id=c.id AND a.active AND a.school_id=v_class.school_id AND s.school_id=v_class.school_id AND s.status='active'
    AND (s.class_id=v_class.id OR (s.class_id IS NULL AND s.class_name=v_class.class_name))),
  'students',(SELECT COALESCE(jsonb_agg(regexp_replace(trim(s.full_name),
    '^.*[[:space:]]([^[:space:]]+[[:space:]]+[^[:space:]]+)$','\1') ORDER BY s.full_name),'[]'::jsonb)
    FROM public.computer_assignments a JOIN public.students s ON s.id=a.student_id
    WHERE a.computer_id=c.id AND a.active AND a.school_id=v_class.school_id AND s.school_id=v_class.school_id AND s.status='active'
    AND (s.class_id=v_class.id OR (s.class_id IS NULL AND s.class_name=v_class.class_name))),
  'cleaning',(SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'date',x.cleaning_date,'status',x.status,'student',x.short_name) ORDER BY x.cleaning_date DESC),'[]'::jsonb)
    FROM (SELECT l.cleaning_date,l.status,regexp_replace(trim(s.full_name),
    '^.*[[:space:]]([^[:space:]]+[[:space:]]+[^[:space:]]+)$','\1') AS short_name
    FROM public.cleaning_logs l JOIN public.students s ON s.id=l.student_id
    WHERE s.school_id=v_class.school_id AND s.status='active' AND l.school_id=v_class.school_id AND l.computer_id=c.id
     AND (s.class_id=v_class.id OR (s.class_id IS NULL AND s.class_name=v_class.class_name))
     AND EXISTS(SELECT 1 FROM public.computer_assignments a
       WHERE a.computer_id=c.id AND a.student_id=s.id AND a.active)
    ORDER BY l.cleaning_date DESC LIMIT 5) x)
 ) ORDER BY NULLIF(regexp_replace(c.computer_code,'[^0-9]','','g'),'')::int NULLS LAST,c.computer_code),'[]'::jsonb)
 INTO v_seats FROM public.computers c WHERE c.school_id=v_class.school_id;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('date',s.session_date,'start',s.start_time,'end',s.end_time,'periods',s.period_count)
 ORDER BY s.session_date,s.start_time),'[]'::jsonb) INTO v_schedule FROM public.class_sessions s
 WHERE s.school_id=v_class.school_id
  AND (s.class_id=v_class.id OR (s.class_id IS NULL AND s.class_name=v_class.class_name))
  AND s.session_date>=current_date-14;
 IF v_student.id IS NOT NULL THEN
  SELECT COALESCE(jsonb_agg(jsonb_build_object('type',r.record_type,'title',r.title,
    'points',r.points,'date',r.record_date) ORDER BY r.record_date DESC),'[]'::jsonb)
    INTO v_records FROM public.student_records r WHERE r.student_id=v_student.id;
  SELECT to_jsonb(r)-'id'-'school_id'-'student_id'-'updated_at' INTO v_scores
    FROM public.student_results r WHERE r.student_id=v_student.id;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('status',a.status,'session_date',s.session_date)
    ORDER BY s.session_date DESC),'[]'::jsonb) INTO v_attendance
    FROM public.attendance a JOIN public.class_sessions s ON s.id=a.session_id
    WHERE a.student_id=v_student.id;
  v_detail:=jsonb_build_object('student_id',v_student.id,'name',v_student.full_name,'student_code',v_student.student_code,
     'scores',COALESCE(v_scores,'{}'::jsonb),'records',v_records,'attendance',v_attendance);
 END IF;
 RETURN jsonb_build_object('school',(SELECT name FROM public.schools WHERE id=v_class.school_id),
 'logo',(SELECT logo_data FROM public.schools WHERE id=v_class.school_id),
 'class_name',v_class.class_name,'computers',v_seats,'schedule',v_schedule,'student',v_detail);
END; $function$
;

CREATE OR REPLACE FUNCTION public.ic3_school_public_portal(p_class_code text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare v_school_id uuid;v_school_name text;v_result jsonb;v_shared_ids uuid[];
begin
 if p_class_code is null or length(trim(p_class_code)) not between 4 and 120 then return null; end if;
 select c.school_id into v_school_id
 from public.classes c
 where c.archived_at is null
   and (c.registration_code=upper(trim(p_class_code))
        or upper(trim(p_class_code))=any(c.legacy_registration_codes))
 order by case when c.registration_code=upper(trim(p_class_code)) then 0 else 1 end
 limit 1;
 if v_school_id is null then return null; end if;
 select sc.name into v_school_name from public.schools sc where sc.id=v_school_id;
 if v_school_name is null then return null; end if;
 -- Only verified links to the SAME private workbook and identical normalized
 -- school name form a shared public ranking. Same-looking school names alone
 -- are not evidence of the same institution.
 select array_agg(distinct peer.school_id) into v_shared_ids
 from public.school_sheet_links home
 join public.school_sheet_links peer
   on peer.spreadsheet_id=home.spreadsheet_id and peer.status='verified'
 join public.schools sc on sc.id=peer.school_id
 where home.school_id=v_school_id and home.status='verified'
   and lower(trim(sc.name))=lower(trim(v_school_name));
 v_shared_ids:=coalesce(v_shared_ids,array[v_school_id]);

 with open_classes as (
   select c.id,c.school_id,c.class_name,c.registration_code,
     substring(trim(c.class_name) from '^([1-9])(?=[^0-9]|$)') as grade
   from public.classes c where c.school_id=any(v_shared_ids) and c.archived_at is null and c.retired_at is null
 ),
 enrolled as (
   -- Include every active student at this school even if their class has not
   -- received an official registration code yet. Those students may rank,
   -- while the public class directory still lists ONLY active classes/codes.
   select s.id as student_id,s.school_id,s.full_name as student_name,
      match.id as class_id,coalesce(match.class_name,s.class_name,'Chưa phân lớp') as class_name,
      substring(trim(coalesce(match.class_name,s.class_name,'')) from '^([1-9])(?=[^0-9]|$)') as grade
   from public.students s
   left join lateral (
     select c.id,c.class_name from open_classes c
     where c.school_id=s.school_id and (c.id=s.class_id or (s.class_id is null and s.class_name=c.class_name))
     order by case when c.id=s.class_id then 0 else 1 end,c.id
     limit 1
   ) match on true
   where s.school_id=any(v_shared_ids) and s.status='active'
     and (s.class_id is null or match.id is not null)
 ),
 scores as (
   select e.student_id,e.school_id,e.student_name,e.class_id,e.class_name,e.grade,
      coalesce(w.earned,0)::integer as earned,
      coalesce(w.available,0)::integer as available,
      coalesce(w.effect_score,0)::integer as effect_score,
      coalesce(w.flame_state,'off')::text as flame_state,
      public.ic3_earned_threshold_at(e.student_id,coalesce(w.earned,0)) as reached_at
   from enrolled e
   left join public.ic3_star_wallets w on w.student_id=e.student_id and w.school_id=e.school_id
 ),
 ranked as (
   select s.*,
      row_number() over(order by earned desc,reached_at asc nulls last,available desc,student_name collate "default",class_name,student_id) as all_rank,
      row_number() over(partition by grade order by earned desc,reached_at asc nulls last,available desc,student_name collate "default",class_name,student_id) as grade_rank
   from scores s where earned>0
 ),
 class_rows as (
   select c.school_id,c.class_name,c.registration_code,c.grade,
     count(e.student_id)::integer as student_count,
     count(*) filter(where e.earned>0) as rewarded,
     count(*) filter(where exists(select 1 from public.computer_assignments a where a.student_id=e.student_id and a.school_id=c.school_id and a.active)) as seated,
     exists(
       select 1 from public.school_sheet_links sl
       join public.school_sheet_tabs st on st.link_id=sl.id
       where sl.school_id=c.school_id and sl.status='verified'
         and st.class_name=c.class_name
     ) as is_sheet_owner
   from open_classes c left join scores e on e.class_id=c.id
   group by c.id,c.school_id,c.class_name,c.registration_code,c.grade
 ),
 display_classes as (
   -- Duplicate class copies are not two separate real-world classes.
   -- Prefer the active roster with awards and seating over an empty worksheet copy;
   -- never modify/move any student's record or award.
   select distinct on (cr.class_name)
     cr.class_name,cr.registration_code,cr.grade,cr.student_count
   from class_rows cr
   order by cr.class_name,cr.rewarded desc,cr.seated desc,cr.student_count desc,cr.is_sheet_owner desc,
     case when cr.school_id=v_school_id then 0 else 1 end,cr.registration_code
 )
 select jsonb_build_object(
   'school_name',v_school_name,
   'student_count',(select coalesce(sum(student_count),0) from display_classes),
   'class_count',(select count(*) from display_classes),
   'top_school',coalesce((
      select jsonb_agg(jsonb_build_object(
         'rank',r.all_rank,'name',r.student_name,'class_name',r.class_name,
         'earned',r.earned,'available',r.available,'effect_score',r.effect_score,
         'flame_state',r.flame_state) order by r.all_rank)
      from ranked r where r.all_rank<=5
   ),'[]'::jsonb),
   'grades',coalesce((
     select jsonb_agg(g.grade order by g.grade::integer)
     from (
       select distinct grade from open_classes where grade is not null
       union select distinct grade from enrolled where grade is not null
     ) g
   ),'[]'::jsonb),
   'grade_boards',coalesce((
     select jsonb_object_agg(g.grade,coalesce((
       select jsonb_agg(jsonb_build_object(
         'rank',r.grade_rank,'name',r.student_name,'class_name',r.class_name,
         'earned',r.earned,'available',r.available,'effect_score',r.effect_score,
         'flame_state',r.flame_state
       ) order by r.grade_rank)
       from ranked r where r.grade=g.grade and r.grade_rank<=10
     ),'[]'::jsonb))
     from (
       select distinct grade from open_classes where grade is not null
       union select distinct grade from enrolled where grade is not null
     ) g
   ),'{}'::jsonb),
   'top_6',coalesce((
      select jsonb_agg(jsonb_build_object(
         'rank',r.grade_rank,'name',r.student_name,'class_name',r.class_name,
         'earned',r.earned,'available',r.available,'effect_score',r.effect_score,
         'flame_state',r.flame_state) order by r.grade_rank)
      from ranked r where r.grade='6' and r.grade_rank<=10
   ),'[]'::jsonb),
   'top_7',coalesce((
      select jsonb_agg(jsonb_build_object(
         'rank',r.grade_rank,'name',r.student_name,'class_name',r.class_name,
         'earned',r.earned,'available',r.available,'effect_score',r.effect_score,
         'flame_state',r.flame_state) order by r.grade_rank)
      from ranked r where r.grade='7' and r.grade_rank<=10
   ),'[]'::jsonb),
   'top_8',coalesce((
      select jsonb_agg(jsonb_build_object(
         'rank',r.grade_rank,'name',r.student_name,'class_name',r.class_name,
         'earned',r.earned,'available',r.available,'effect_score',r.effect_score,
         'flame_state',r.flame_state) order by r.grade_rank)
      from ranked r where r.grade='8' and r.grade_rank<=10
   ),'[]'::jsonb),
   'classes',coalesce((
     select jsonb_agg(jsonb_build_object(
       'class_name',c.class_name,'registration_code',c.registration_code,
       'grade',c.grade,'student_count',c.student_count)
       order by c.grade desc nulls last,c.class_name)
     from display_classes c
   ),'[]'::jsonb)
 ) into v_result;
 return v_result;
end
$function$
;
