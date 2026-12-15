-- Compute policy-filtered violation totals once per statement, not once per wallet.
-- Keep existing grants, security_invoker and all reward calculations.
SET LOCAL lock_timeout = '4s';
CREATE OR REPLACE VIEW public.ic3_star_wallets WITH (security_invoker = true) AS
 WITH violation_rows AS MATERIALIZED (SELECT school_id,student_id,violations FROM public.ic3_student_violation_totals), rewards AS (
         SELECT student_records.school_id,
            student_records.student_id,
            (COALESCE(sum(GREATEST(student_records.points, (0)::numeric)), (0)::numeric))::integer AS earned,
            (COALESCE(sum(student_records.points), (0)::numeric))::integer AS available,
            (count(*) FILTER (WHERE ((student_records.star_event = 'penalty'::text) OR ((student_records.points < (0)::numeric) AND (COALESCE(student_records.star_event, ''::text) <> ALL (ARRAY['redeem'::text, 'recovery'::text])) AND (lower(TRIM(BOTH FROM public.student_records.title)) = ANY (ARRAY['mất trật tự'::text, 'lỗi mất trật tự'::text]))))))::integer AS penalties,
            (count(*) FILTER (WHERE (student_records.star_event = 'recovery'::text)))::integer AS used,
            max(student_records.record_date) FILTER (WHERE (student_records.points > (0)::numeric)) AS last_award_date
           FROM public.student_records
          WHERE (student_records.record_type = 'reward'::text)
          GROUP BY student_records.school_id, student_records.student_id
        ), adjusted AS (
         SELECT COALESCE(r.school_id, o.school_id) AS school_id,
            COALESCE(r.student_id, o.student_id) AS student_id,
            (COALESCE(r.earned, 0) + COALESCE(o.earned_delta, 0)) AS earned,
            (COALESCE(r.available, 0) + COALESCE(o.available_delta, 0)) AS available,
            COALESCE(r.penalties, 0) AS penalties,
            COALESCE(r.used, 0) AS used,
            r.last_award_date
           FROM (rewards r
             FULL JOIN public.ic3_student_stat_offsets o ON (((o.school_id = r.school_id) AND (o.student_id = r.student_id))))
        ), scored AS (
         SELECT a.school_id,
            a.student_id,
            a.earned,
            a.available,
            a.penalties,
            a.used,
            a.last_award_date,
            GREATEST(0, ((a.penalties + COALESCE(v.violations, 0)) - a.used)) AS effective_penalties
           FROM (adjusted a
             LEFT JOIN violation_rows v ON (((v.school_id = a.school_id) AND (v.student_id = a.student_id))))
        ), effects AS (
         SELECT s.school_id,
            s.student_id,
            s.earned,
            s.available,
            s.penalties,
            s.used,
            s.last_award_date,
            s.effective_penalties,
            public.ic3_flame_effect_score(s.earned, s.effective_penalties, 0) AS raw_score
           FROM scored s
        )
 SELECT school_id,
    student_id,
    earned,
    available,
    raw_score AS effect_score,
    GREATEST(0, (3 - used)) AS chances,
    ((earned >= 14) AND (used < 3) AND (effective_penalties > 0) AND (raw_score < 14)) AS can_restore,
    0 AS inactivity_days,
        CASE
            WHEN (raw_score >= 14) THEN 'active'::text
            ELSE 'off'::text
        END AS flame_state,
    last_award_date
   FROM effects;

