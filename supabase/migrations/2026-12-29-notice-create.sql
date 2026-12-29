-- =====================================================================
-- 진성검도관 웹앱 · 관장님 모드 '새 공지사항 등록' (2026-12-29)
-- 프로젝트: trrakwgrfysztxmblfqo (idempotent)
--   공지는 notices_schedules 테이블의 kind = 'notice' 행이다.
--     · title, body(jsonb 문단 배열), tag(필독/모집/일정/안내/휴관),
--       notice_date, pinned(상단 고정), is_published
--   · instructor_create_notice(p_pin, p_title, p_description, p_tag, p_notice_date, p_pinned)
--       - 권한은 기존과 동일하게 _pin_ok(p_pin) (관장님 PIN 0606 또는 바인딩된 관장님 카카오 세션)
--       - p_description 은 줄바꿈(\n)으로 문단을 나눠 body jsonb 배열로 저장
--       - p_notice_date 가 null 이면 오늘(Asia/Seoul)
--   · instructor_delete_notice(p_pin, p_id) — 잘못 올린 공지 삭제
-- =====================================================================

create or replace function public.instructor_create_notice(
  p_pin text,
  p_title text,
  p_description text default null,
  p_tag text default '안내',
  p_notice_date date default null,
  p_pinned boolean default false
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  rec public.notices_schedules;
  v_title text;
  v_tag text;
  v_body jsonb;
  v_date date;
begin
  if not public._pin_ok(p_pin) then
    raise exception 'PIN이 올바르지 않습니다.' using errcode = '28000';
  end if;
  v_title := btrim(coalesce(p_title, ''));
  if char_length(v_title) < 1 then
    raise exception '공지 제목을 입력해 주세요.';
  end if;
  if char_length(coalesce(p_description, '')) > 4000 then
    raise exception '공지 내용은 4,000자 이하로 입력해 주세요.';
  end if;
  select coalesce(jsonb_agg(btrim(x) order by ord), '[]'::jsonb)
    into v_body
    from regexp_split_to_table(coalesce(p_description, ''), E'\r?\n') with ordinality as t(x, ord)
   where btrim(x) <> '';
  if v_body is null or jsonb_array_length(v_body) = 0 then
    raise exception '공지 내용을 입력해 주세요.';
  end if;

  v_tag := coalesce(nullif(btrim(coalesce(p_tag, '')), ''), '안내');
  if v_tag not in ('필독','모집','일정','안내','휴관') then
    v_tag := '안내';
  end if;
  v_date := coalesce(p_notice_date, (now() at time zone 'Asia/Seoul')::date);

  insert into public.notices_schedules (
    kind, title, body, tag, notice_date, pinned, is_published
  ) values (
    'notice', left(v_title, 120), v_body, v_tag, v_date, coalesce(p_pinned, false), true
  )
  returning * into rec;

  return to_jsonb(rec);
end;
$$;
grant execute on function public.instructor_create_notice(text, text, text, text, date, boolean) to anon, authenticated;

create or replace function public.instructor_delete_notice(
  p_pin text,
  p_id bigint
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count integer := 0;
begin
  if not public._pin_ok(p_pin) then
    raise exception 'PIN이 올바르지 않습니다.' using errcode = '28000';
  end if;
  if p_id is null then
    raise exception '삭제할 공지를 선택해 주세요.';
  end if;
  delete from public.notices_schedules
   where id = p_id and kind = 'notice';
  get diagnostics v_count = row_count;
  if v_count = 0 then
    raise exception '공지사항을 찾을 수 없습니다.';
  end if;
  return jsonb_build_object('ok', true, 'deleted', v_count);
end;
$$;
grant execute on function public.instructor_delete_notice(text, bigint) to anon, authenticated;

notify pgrst, 'reload schema';
