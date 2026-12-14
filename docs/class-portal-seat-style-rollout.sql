-- QLPM: no calendar-based flame loss; teacher-approved seat decorations.
CREATE OR REPLACE FUNCTION public.ic3_flame_effect_score(p_earned integer,p_penalties integer,p_inactivity_days integer)
RETURNS integer LANGUAGE sql IMMUTABLE SET search_path TO 'public','pg_temp' AS $$
 WITH tiers AS (SELECT threshold,ordinality AS lvl FROM unnest(ARRAY[14,18,28,32,36,40,44,48,52,56,60,64,68,72,76,80,84,88,92,96,100,110,120,135,150,175,200]) WITH ORDINALITY t(threshold,ordinality)),
 base AS (SELECT coalesce(max(lvl),0) AS lvl FROM tiers WHERE threshold<=coalesce(p_earned,0))
 SELECT coalesce((SELECT t.threshold FROM tiers t,base b WHERE t.lvl=b.lvl-greatest(0,coalesce(p_penalties,0))),0);
$$;
CREATE OR REPLACE VIEW public.ic3_star_wallets WITH (security_invoker=true) AS
 WITH rewards AS (
 SELECT school_id,student_id,
 coalesce(sum(greatest(points,0)),0)::integer AS earned,
 coalesce(sum(points),0)::integer AS available,
 count(*) FILTER(WHERE star_event='penalty' OR (points<0 AND coalesce(star_event,'') NOT IN ('redeem','recovery') AND lower(trim(title)) IN ('mất trật tự','lỗi mất trật tự')))::integer AS penalties,
 count(*) FILTER(WHERE star_event='recovery')::integer AS used,
 max(record_date) FILTER(WHERE points>0) AS last_award_date
 FROM public.student_records WHERE record_type='reward' GROUP BY school_id,student_id
 ), adjusted AS (
 SELECT coalesce(r.school_id,o.school_id) AS school_id,coalesce(r.student_id,o.student_id) AS student_id,
 coalesce(r.earned,0)+coalesce(o.earned_delta,0) AS earned,
 coalesce(r.available,0)+coalesce(o.available_delta,0) AS available,
 coalesce(r.penalties,0) AS penalties,coalesce(r.used,0) AS used,r.last_award_date
 FROM rewards r FULL JOIN public.ic3_student_stat_offsets o ON o.school_id=r.school_id AND o.student_id=r.student_id
 ), scored AS (
 SELECT a.*,greatest(0,a.penalties+coalesce(v.violations,0)-a.used) AS effective_penalties
 FROM adjusted a LEFT JOIN public.ic3_student_violation_totals v ON v.school_id=a.school_id AND v.student_id=a.student_id
 ), effects AS (
 SELECT s.*,public.ic3_flame_effect_score(s.earned,s.effective_penalties,0) AS raw_score FROM scored s
 )
 SELECT school_id,student_id,earned,available,raw_score AS effect_score,
 greatest(0,3-used) AS chances,
 (earned>=14 AND used<3 AND effective_penalties>0 AND raw_score<14) AS can_restore,
 0::integer AS inactivity_days,
 CASE WHEN raw_score>=14 THEN 'active'::text ELSE 'off'::text END AS flame_state,last_award_date
 FROM effects;
CREATE TABLE IF NOT EXISTS public.qlpm_seat_style_rules (
 class_id uuid PRIMARY KEY REFERENCES public.classes(id) ON DELETE CASCADE,
 avatar_min integer NOT NULL DEFAULT 40 CHECK(avatar_min BETWEEN 14 AND 10000),
 background_min integer NOT NULL DEFAULT 80 CHECK(background_min BETWEEN 14 AND 10000),
 enabled boolean NOT NULL DEFAULT true,
 CHECK(background_min>=avatar_min)
);
CREATE TABLE IF NOT EXISTS public.qlpm_seat_styles (
 student_id uuid PRIMARY KEY REFERENCES public.students(id) ON DELETE CASCADE,
 avatar text CHECK(avatar IN ('cat','fox','owl','robot','panda','rocket')),
 background text CHECK(background IN ('ocean','sunset','forest','space','lavender','gold'))
);
CREATE TABLE IF NOT EXISTS public.qlpm_seat_style_requests (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),student_id uuid NOT NULL REFERENCES public.students(id) ON DELETE CASCADE,
 class_id uuid NOT NULL REFERENCES public.classes(id) ON DELETE CASCADE,
 kind text NOT NULL CHECK(kind IN ('avatar','background')),choice text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(student_id,kind)
);
ALTER TABLE public.qlpm_seat_style_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.qlpm_seat_styles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.qlpm_seat_style_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.qlpm_seat_style_rules,public.qlpm_seat_styles,public.qlpm_seat_style_requests FROM anon,authenticated;
-- Internal authorization helper: school access AND class ownership (or admin).
CREATE OR REPLACE FUNCTION public.qlpm_can_manage_seat_style(p_class_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT auth.uid() IS NOT NULL AND EXISTS(
 SELECT 1 FROM public.classes c JOIN public.profiles p ON p.id=auth.uid()
 WHERE c.id=p_class_id AND c.archived_at IS NULL AND p.is_active AND p.role IN ('teacher','admin','staff')
 AND public.can_access_school(c.school_id) AND (c.created_by=auth.uid() OR public.is_admin()));
$$;
REVOKE ALL ON FUNCTION public.qlpm_can_manage_seat_style(uuid) FROM PUBLIC,anon,authenticated;
CREATE OR REPLACE FUNCTION public.qlpm_class_seat_styles(p_code text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT jsonb_build_object('avatar_min',coalesce(r.avatar_min,40),'background_min',coalesce(r.background_min,80),'enabled',coalesce(r.enabled,true),
 'styles',coalesce((SELECT jsonb_agg(jsonb_build_object('student_id',s.id,
 'avatar',CASE WHEN coalesce(r.enabled,true) AND coalesce(w.earned,0)>=coalesce(r.avatar_min,40) THEN st.avatar END,
 'background',CASE WHEN coalesce(r.enabled,true) AND coalesce(w.earned,0)>=coalesce(r.background_min,80) THEN st.background END))
 FROM public.students s JOIN public.qlpm_seat_styles st ON st.student_id=s.id
 LEFT JOIN public.ic3_star_wallets w ON w.school_id=s.school_id AND w.student_id=s.id
 WHERE s.school_id=c.school_id AND s.status='active' AND (s.class_id=c.id OR(s.class_id IS NULL AND s.class_name=c.class_name))), '[]'::jsonb))
 FROM public.classes c LEFT JOIN public.qlpm_seat_style_rules r ON r.class_id=c.id
 WHERE c.registration_code=p_code AND c.archived_at IS NULL LIMIT 1;
$$;
REVOKE ALL ON FUNCTION public.qlpm_class_seat_styles(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.qlpm_class_seat_styles(text) TO anon,authenticated;
-- Name selection is NOT authentication: public endpoint only submits an untrusted proposal, never changes a style.
CREATE OR REPLACE FUNCTION public.qlpm_request_seat_style(p_code text,p_student_id uuid,p_kind text,p_choice text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE cid uuid; min_stars integer; enabled boolean; earned integer;
BEGIN
 IF NOT ((p_kind='avatar' AND p_choice IN ('cat','fox','owl','robot','panda','rocket')) OR (p_kind='background' AND p_choice IN ('ocean','sunset','forest','space','lavender','gold'))) THEN RAISE EXCEPTION 'Mẫu không hợp lệ'; END IF;
 SELECT c.id,coalesce(r.enabled,true),CASE WHEN p_kind='avatar' THEN coalesce(r.avatar_min,40) ELSE coalesce(r.background_min,80) END,coalesce(w.earned,0)
 INTO cid,enabled,min_stars,earned FROM public.classes c
 JOIN public.students s ON s.id=p_student_id AND s.status='active' AND s.school_id=c.school_id AND (s.class_id=c.id OR(s.class_id IS NULL AND s.class_name=c.class_name))
 LEFT JOIN public.qlpm_seat_style_rules r ON r.class_id=c.id LEFT JOIN public.ic3_star_wallets w ON w.student_id=s.id AND w.school_id=s.school_id
 WHERE c.registration_code=p_code AND c.archived_at IS NULL LIMIT 1;
 IF cid IS NULL OR NOT enabled OR earned<min_stars THEN RAISE EXCEPTION 'Chưa đủ điều kiện hoặc giáo viên đã khóa trang trí'; END IF;
 INSERT INTO public.qlpm_seat_style_requests(student_id,class_id,kind,choice) VALUES(p_student_id,cid,p_kind,p_choice) ON CONFLICT(student_id,kind) DO NOTHING;
 IF NOT FOUND THEN RAISE EXCEPTION 'Đã có yêu cầu chờ giáo viên kiểm tra'; END IF;
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.qlpm_request_seat_style(text,uuid,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.qlpm_request_seat_style(text,uuid,text,text) TO anon,authenticated;
CREATE OR REPLACE FUNCTION public.qlpm_teacher_seat_style_data(p_school_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT jsonb_build_object('classes',coalesce((SELECT jsonb_agg(jsonb_build_object('id',c.id,'name',c.class_name,'avatar_min',coalesce(r.avatar_min,40),'background_min',coalesce(r.background_min,80),'enabled',coalesce(r.enabled,true)) ORDER BY c.class_name)
 FROM public.classes c LEFT JOIN public.qlpm_seat_style_rules r ON r.class_id=c.id WHERE c.school_id=p_school_id AND public.qlpm_can_manage_seat_style(c.id)),'[]'::jsonb),
 'requests',coalesce((SELECT jsonb_agg(jsonb_build_object('id',q.id,'name',s.full_name,'class_name',c.class_name,'kind',q.kind,'choice',q.choice) ORDER BY q.created_at) FROM public.qlpm_seat_style_requests q JOIN public.classes c ON c.id=q.class_id JOIN public.students s ON s.id=q.student_id WHERE c.school_id=p_school_id AND public.qlpm_can_manage_seat_style(c.id)),'[]'::jsonb),
 'styles',coalesce((SELECT jsonb_agg(jsonb_build_object('student_id',s.id,'name',s.full_name,'class_id',c.id,'class_name',c.class_name,'avatar',st.avatar,'background',st.background)) FROM public.qlpm_seat_styles st JOIN public.students s ON s.id=st.student_id JOIN public.classes c ON c.school_id=s.school_id AND (s.class_id=c.id OR(s.class_id IS NULL AND s.class_name=c.class_name)) WHERE c.school_id=p_school_id AND public.qlpm_can_manage_seat_style(c.id)),'[]'::jsonb));
$$;
CREATE OR REPLACE FUNCTION public.qlpm_teacher_seat_style_rules(p_class_id uuid,p_avatar_min integer,p_background_min integer,p_enabled boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF NOT public.qlpm_can_manage_seat_style(p_class_id) THEN RAISE EXCEPTION 'Không có quyền'; END IF;
 INSERT INTO public.qlpm_seat_style_rules VALUES(p_class_id,p_avatar_min,p_background_min,p_enabled) ON CONFLICT(class_id) DO UPDATE SET avatar_min=excluded.avatar_min,background_min=excluded.background_min,enabled=excluded.enabled;
END $$;
CREATE OR REPLACE FUNCTION public.qlpm_teacher_review_seat_style(p_id uuid,p_approve boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE q public.qlpm_seat_style_requests%ROWTYPE;
BEGIN
 SELECT * INTO q FROM public.qlpm_seat_style_requests WHERE id=p_id FOR UPDATE;
 IF NOT FOUND OR NOT public.qlpm_can_manage_seat_style(q.class_id) THEN RAISE EXCEPTION 'Không có quyền'; END IF;
 IF p_approve THEN
 IF NOT EXISTS(SELECT 1 FROM public.classes c JOIN public.students s ON s.id=q.student_id AND s.status='active' AND s.school_id=c.school_id AND (s.class_id=c.id OR(s.class_id IS NULL AND s.class_name=c.class_name))
 LEFT JOIN public.qlpm_seat_style_rules r ON r.class_id=c.id LEFT JOIN public.ic3_star_wallets w ON w.student_id=s.id AND w.school_id=s.school_id
 WHERE c.id=q.class_id AND coalesce(r.enabled,true) AND coalesce(w.earned,0)>=CASE WHEN q.kind='avatar' THEN coalesce(r.avatar_min,40) ELSE coalesce(r.background_min,80) END) THEN RAISE EXCEPTION 'Học sinh không còn đủ điều kiện'; END IF;
 INSERT INTO public.qlpm_seat_styles(student_id,avatar,background) VALUES(q.student_id,CASE WHEN q.kind='avatar' THEN q.choice END,CASE WHEN q.kind='background' THEN q.choice END)
 ON CONFLICT(student_id) DO UPDATE SET avatar=CASE WHEN q.kind='avatar' THEN excluded.avatar ELSE qlpm_seat_styles.avatar END,background=CASE WHEN q.kind='background' THEN excluded.background ELSE qlpm_seat_styles.background END;
 END IF;
 DELETE FROM public.qlpm_seat_style_requests WHERE id=q.id;
END $$;
CREATE OR REPLACE FUNCTION public.qlpm_teacher_remove_seat_style(p_class_id uuid,p_student_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF NOT public.qlpm_can_manage_seat_style(p_class_id) OR NOT EXISTS(SELECT 1 FROM public.classes c JOIN public.students s ON s.school_id=c.school_id AND (s.class_id=c.id OR(s.class_id IS NULL AND s.class_name=c.class_name)) WHERE c.id=p_class_id AND s.id=p_student_id) THEN RAISE EXCEPTION 'Không có quyền'; END IF;
 DELETE FROM public.qlpm_seat_styles WHERE student_id=p_student_id;
END $$;
REVOKE ALL ON FUNCTION public.qlpm_teacher_seat_style_data(uuid),public.qlpm_teacher_seat_style_rules(uuid,integer,integer,boolean),public.qlpm_teacher_review_seat_style(uuid,boolean),public.qlpm_teacher_remove_seat_style(uuid,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.qlpm_teacher_seat_style_data(uuid),public.qlpm_teacher_seat_style_rules(uuid,integer,integer,boolean),public.qlpm_teacher_review_seat_style(uuid,boolean),public.qlpm_teacher_remove_seat_style(uuid,uuid) TO authenticated;
