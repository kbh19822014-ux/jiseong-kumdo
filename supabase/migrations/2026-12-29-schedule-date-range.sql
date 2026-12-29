-- =====================================================================
-- 진성검도관 웹앱 · 기간 일정(시작일 ~ 종료일) 등록 (2026-12-29)
-- 프로젝트: trrakwgrfysztxmblfqo (idempotent)
--   · notices_schedules.event_end_date date (nullable) 추가
--       - null 또는 event_date 와 같으면 하루 일정(event_end_date = null)
--       - event_end_date < event_date 는 거부
--   · instructor_add_schedule 에 p_event_end_date date default null 추가
--   · apply_schedule(참가 신청)의 '지난 일정' 판정을 coalesce(event_end_date, event_date) 기준으로 변경
--       → 기간 일정은 종료일이 지나야 지난 일정이 된다.
--   · _pin_ok(관장님 PIN 0606 / 관장님 카카오 세션) 권한 로직은 그대로 둔다.
-- =====================================================================

-- 1) event_end_date 컬럼
alter table public.notices_schedules add column if not exists event_end_date date;

-- 시작일과 같은 종료일은 하루 일정과 동일하므로 null 로 정리
update public.notices_schedules
   set event_end_date = null
 where kind = 'schedule'
   and event_end_date is not null
   and event_date is not null
   and event_end_date <= event_date;

alter table public.notices_schedules drop constraint if exists notices_schedules_event_end_check;
alter table public.notices_schedules add constraint notices_schedules_event_end_check
  check (event_end_date is null or event_date is null or event_end_date >= event_date);

-- 2) 관장님 모드: 새 일정 등록 — 기간(종료일 선택) 추가
drop function if exists public.instructor_add_schedule(text, text, date, text, text, text, text, boolean, integer, boolean);

create or replace function public.instructor_add_schedule(
  p_pin text,
  p_title text,
  p_event_date date,
  p_event_type text default 'event',
  p_time_text text default null,
  p_place text default null,
  p_description text default null,
  p_allow_apply boolean default false,
  p_entry_fee integer default 0,
  p_lunch_option boolean default false,
  p_event_end_date date default null
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  rec public.notices_schedules;
  v_title text;
  v_type text;
  v_fee integer;
  v_apply boolean;
  v_end date;
begin
  if not public._pin_ok(p_pin) then
    raise exception 'PIN이 올바르지 않습니다.' using errcode = '28000';
  end if;
  v_title := btrim(coalesce(p_title, ''));
  if char_length(v_title) < 1 then
    raise exception '대회명(일정명)을 입력해 주세요.';
  end if;
  if p_event_date is null then
    raise exception '일정 날짜를 입력해 주세요.';
  end if;
  v_end := p_event_end_date;
  if v_end is not null then
    if v_end < p_event_date then
      raise exception '종료일은 시작일보다 빠를 수 없습니다' using errcode = '22023';
    end if;
    if v_end = p_event_date then
      v_end := null;  -- 하루 일정과 동일하게 저장
    end if;
  end if;
  v_type := coalesce(nullif(btrim(coalesce(p_event_type, '')), ''), 'event');
  if v_type not in ('exam','contest','workshop','event','closed') then
    raise exception '알 수 없는 일정 구분입니다: %', v_type;
  end if;
  v_fee := greatest(coalesce(p_entry_fee, 0), 0);
  if v_fee > 10000000 then
    raise exception '참가비는 1,000만원 이하로 입력해 주세요.';
  end if;
  v_apply := coalesce(p_allow_apply, false) and v_type <> 'closed';

  insert into public.notices_schedules (
    kind, title, event_date, event_end_date, event_type, time_text, place, description,
    allow_apply, entry_fee, lunch_option, is_published
  ) values (
    'schedule', left(v_title, 120), p_event_date, v_end, v_type,
    nullif(left(btrim(coalesce(p_time_text, '')), 60), ''),
    nullif(left(btrim(coalesce(p_place, '')), 80), ''),
    nullif(left(btrim(coalesce(p_description, '')), 500), ''),
    v_apply, v_fee, coalesce(p_lunch_option, false), true
  )
  returning * into rec;

  return to_jsonb(rec);
end;
$$;
grant execute on function public.instructor_add_schedule(text, text, date, text, text, text, text, boolean, integer, boolean, date) to anon, authenticated;

-- 3) 참가 신청: 기간 일정은 종료일까지 '지난 일정'으로 보지 않는다
create or replace function public.apply_schedule(
  p_schedule_id bigint,
  p_student_id uuid,
  p_note text default null,
  p_pin_name text default null,
  p_pin text default null,
  p_lunch_requested boolean default false
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  sch public.notices_schedules;
  rec public.schedule_applications;
  v_lunch boolean := false;
  v_note text;
begin
  if not public._student_auth_ok(p_student_id, p_pin_name, p_pin) then
    raise exception '이름 또는 간편번호가 올바르지 않습니다.' using errcode = '28000';
  end if;

  select * into sch from public.notices_schedules where id = p_schedule_id;
  if not found or sch.kind <> 'schedule' or not sch.is_published then
    raise exception '일정을 찾을 수 없습니다.';
  end if;
  if not coalesce(sch.allow_apply, false) then
    raise exception '참가 신청을 받지 않는 일정입니다.';
  end if;
  if coalesce(sch.event_end_date, sch.event_date) < (now() at time zone 'Asia/Seoul')::date then
    raise exception '이미 지난 일정입니다.';
  end if;

  v_lunch := coalesce(p_lunch_requested, false) and coalesce(sch.lunch_option, false);
  v_note := nullif(left(btrim(coalesce(p_note, '')), 200), '');

  insert into public.schedule_applications (schedule_id, student_id, note, lunch_requested, status, updated_at)
  values (p_schedule_id, p_student_id, v_note, v_lunch, 'applied', now())
  on conflict (schedule_id, student_id) do update
    set note = excluded.note,
        lunch_requested = excluded.lunch_requested,
        status = 'applied',
        updated_at = now();

  select * into rec from public.schedule_applications
   where schedule_id = p_schedule_id and student_id = p_student_id;

  return jsonb_build_object('ok', true, 'application', to_jsonb(rec));
end;
$$;
grant execute on function public.apply_schedule(bigint, uuid, text, text, text, boolean) to anon, authenticated;

notify pgrst, 'reload schema';
