-- Allow only bounded JPEG image data, not URLs or SVG. Legacy presets remain valid for old clients.
CREATE OR REPLACE FUNCTION public.qlpm_valid_seat_photo(p_kind text,p_choice text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path='' AS $$
 SELECT CASE WHEN p_kind='avatar' AND p_choice IN ('cat','fox','owl','robot','panda','rocket') THEN true
 WHEN p_kind='background' AND p_choice IN ('ocean','sunset','forest','space','lavender','gold') THEN true
 WHEN p_kind IN ('avatar','background') AND length(p_choice) BETWEEN 80 AND CASE WHEN p_kind='avatar' THEN 45000 ELSE 120000 END
 THEN p_choice ~ '^data:image/jpeg;base64,/9j/[A-Za-z0-9+/]+={0,2}$' AND (length(p_choice)-23)%4=0
 ELSE false END;
$$;
REVOKE ALL ON FUNCTION public.qlpm_valid_seat_photo(text,text) FROM PUBLIC,anon,authenticated;
ALTER TABLE public.qlpm_seat_styles DROP CONSTRAINT IF EXISTS qlpm_seat_styles_avatar_check;
ALTER TABLE public.qlpm_seat_styles DROP CONSTRAINT IF EXISTS qlpm_seat_styles_background_check;
ALTER TABLE public.qlpm_seat_styles ADD CONSTRAINT qlpm_seat_styles_avatar_check CHECK(avatar IS NULL OR public.qlpm_valid_seat_photo('avatar',avatar));
ALTER TABLE public.qlpm_seat_styles ADD CONSTRAINT qlpm_seat_styles_background_check CHECK(background IS NULL OR public.qlpm_valid_seat_photo('background',background));
ALTER TABLE public.qlpm_seat_style_requests ADD CONSTRAINT qlpm_seat_style_requests_choice_check CHECK(public.qlpm_valid_seat_photo(kind,choice));
CREATE OR REPLACE FUNCTION public.qlpm_request_seat_style(p_code text,p_student_id uuid,p_kind text,p_choice text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE cid uuid; min_stars integer; enabled boolean; earned integer;
BEGIN
 IF NOT coalesce(public.qlpm_valid_seat_photo(p_kind,p_choice),false) THEN RAISE EXCEPTION 'Mẫu không hợp lệ'; END IF;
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

