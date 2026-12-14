-- Dedicated seat-profile credentials; never trust a selected student ID as authentication.
CREATE TABLE public.qlpm_seat_accounts (
 student_id uuid PRIMARY KEY REFERENCES public.students(id) ON DELETE CASCADE,
 password_hash text, setup_hash text, setup_expires timestamptz,
 token_hash text, token_expires timestamptz,
 attempts integer NOT NULL DEFAULT 0, locked_until timestamptz
);
ALTER TABLE public.qlpm_seat_accounts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.qlpm_seat_accounts FROM PUBLIC,anon,authenticated;
CREATE OR REPLACE FUNCTION public.qlpm_teacher_seat_accounts(p_class_id uuid)
RETURNS TABLE(student_id uuid,student_name text,has_password boolean,setup_pending boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF NOT public.qlpm_can_manage_seat_style(p_class_id) THEN RAISE EXCEPTION 'Không có quyền quản lý lớp này'; END IF;
 RETURN QUERY SELECT s.id,s.full_name::text,a.password_hash IS NOT NULL,coalesce(a.setup_expires>now(),false)
 FROM public.classes c JOIN public.students s ON s.school_id=c.school_id AND s.status='active'
 AND (s.class_id=c.id OR(s.class_id IS NULL AND s.class_name=c.class_name))
 LEFT JOIN public.qlpm_seat_accounts a ON a.student_id=s.id WHERE c.id=p_class_id ORDER BY s.full_name,s.id;
END $$;
CREATE OR REPLACE FUNCTION public.qlpm_teacher_issue_seat_code(p_class_id uuid,p_student_id uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE setup text;
BEGIN
 IF NOT public.qlpm_can_manage_seat_style(p_class_id) OR NOT EXISTS(
 SELECT 1 FROM public.classes c JOIN public.students s ON s.id=p_student_id AND s.school_id=c.school_id AND s.status='active'
 AND (s.class_id=c.id OR(s.class_id IS NULL AND s.class_name=c.class_name)) WHERE c.id=p_class_id)
 THEN RAISE EXCEPTION 'Không có quyền quản lý học sinh này'; END IF;
 setup:=upper(encode(extensions.gen_random_bytes(6),'hex'));
 INSERT INTO public.qlpm_seat_accounts(student_id,setup_hash,setup_expires) VALUES(p_student_id,extensions.crypt(setup,extensions.gen_salt('bf',10)),now()+interval '24 hours')
 ON CONFLICT(student_id) DO UPDATE SET password_hash=NULL,setup_hash=excluded.setup_hash,setup_expires=excluded.setup_expires,token_hash=NULL,token_expires=NULL,attempts=0,locked_until=NULL;
 RETURN setup;
END $$;
CREATE OR REPLACE FUNCTION public.qlpm_seat_login(p_code text,p_student_id uuid,p_password text,p_setup_code text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE a public.qlpm_seat_accounts%ROWTYPE; token text; valid boolean; setup_mode boolean;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.classes c JOIN public.students s ON s.id=p_student_id AND s.status='active' AND s.school_id=c.school_id
 AND (s.class_id=c.id OR(s.class_id IS NULL AND s.class_name=c.class_name)) WHERE c.registration_code=p_code AND c.archived_at IS NULL)
 THEN RETURN jsonb_build_object('status','error','message','Không tìm thấy học sinh trong lớp'); END IF;
 SELECT * INTO a FROM public.qlpm_seat_accounts WHERE student_id=p_student_id FOR UPDATE;
 IF NOT FOUND THEN RETURN jsonb_build_object('status','setup_required','message','Xin giáo viên cấp mã đặt mật khẩu lần đầu.'); END IF;
 IF a.locked_until>now() THEN RETURN jsonb_build_object('status','error','message','Thử sai quá nhiều. Thử lại sau 10 phút.'); END IF;
 IF a.locked_until IS NOT NULL THEN UPDATE public.qlpm_seat_accounts SET attempts=0,locked_until=NULL WHERE student_id=p_student_id; a.attempts:=0; END IF;
 setup_mode:=a.password_hash IS NULL;
 IF setup_mode AND (p_setup_code IS NULL OR p_setup_code='') THEN RETURN jsonb_build_object('status','setup_required','message','Nhập mã giáo viên cấp và mật khẩu mới.'); END IF;
 IF p_password IS NULL OR char_length(p_password)<8 OR octet_length(p_password)>64 THEN RETURN jsonb_build_object('status','error','message','Mật khẩu cần ít nhất 8 ký tự, tối đa 64 byte.'); END IF;
 IF setup_mode THEN
  valid:=a.setup_expires>now() AND length(p_setup_code)=12 AND a.setup_hash=extensions.crypt(upper(p_setup_code),a.setup_hash);
 ELSE
  valid:=a.password_hash=extensions.crypt(p_password,a.password_hash);
 END IF;
 IF NOT coalesce(valid,false) THEN
  UPDATE public.qlpm_seat_accounts SET attempts=a.attempts+1,locked_until=CASE WHEN a.attempts+1>=5 THEN now()+interval '10 minutes' ELSE NULL END WHERE student_id=p_student_id;
  RETURN jsonb_build_object('status','error','message','Mật khẩu hoặc mã thiết lập không đúng/hết hạn.');
 END IF;
 token:=encode(extensions.gen_random_bytes(32),'hex');
 UPDATE public.qlpm_seat_accounts SET password_hash=CASE WHEN setup_mode THEN extensions.crypt(p_password,extensions.gen_salt('bf',10)) ELSE password_hash END,
 setup_hash=NULL,setup_expires=NULL,token_hash=encode(extensions.digest(token,'sha256'),'hex'),token_expires=now()+interval '8 hours',attempts=0,locked_until=NULL WHERE student_id=p_student_id;
 RETURN jsonb_build_object('status','ok','token',token);
END $$;
CREATE OR REPLACE FUNCTION public.qlpm_seat_logout(p_student_id uuid,p_token text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
 UPDATE public.qlpm_seat_accounts SET token_hash=NULL,token_expires=NULL WHERE student_id=p_student_id AND length(p_token)=64 AND token_hash=encode(extensions.digest(p_token,'sha256'),'hex');
$$;
CREATE OR REPLACE FUNCTION public.qlpm_request_seat_style_authenticated(p_code text,p_student_id uuid,p_token text,p_kind text,p_choice text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF p_token IS NULL OR length(p_token)<>64 OR NOT EXISTS(SELECT 1 FROM public.qlpm_seat_accounts a WHERE a.student_id=p_student_id AND a.token_expires>now() AND a.token_hash=encode(extensions.digest(p_token,'sha256'),'hex')) THEN RAISE EXCEPTION 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.'; END IF;
 RETURN public.qlpm_request_seat_style(p_code,p_student_id,p_kind,p_choice);
END $$;
-- Close the original anonymous mutation entry point; only the token-checked wrapper can call it.
REVOKE ALL ON FUNCTION public.qlpm_request_seat_style(text,uuid,text,text) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.qlpm_teacher_seat_accounts(uuid),public.qlpm_teacher_issue_seat_code(uuid,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.qlpm_teacher_seat_accounts(uuid),public.qlpm_teacher_issue_seat_code(uuid,uuid) TO authenticated;
REVOKE ALL ON FUNCTION public.qlpm_seat_login(text,uuid,text,text),public.qlpm_seat_logout(uuid,text),public.qlpm_request_seat_style_authenticated(text,uuid,text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.qlpm_seat_login(text,uuid,text,text),public.qlpm_seat_logout(uuid,text),public.qlpm_request_seat_style_authenticated(text,uuid,text,text,text) TO anon,authenticated;
