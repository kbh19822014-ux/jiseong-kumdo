-- =====================================================================
-- 진성검도관 웹앱 · 관장님(이진성) 전용 대시보드 + 로그인 직행 (2026-12-29)
-- 프로젝트: trrakwgrfysztxmblfqo (idempotent)
--   · app_settings.director_name    = '이진성'
--   · app_settings.director_user_id = 이진성 관장님 카카오 계정(auth.uid)
--       - auth.users 실조회: 21b0fbc2-340a-4f65-bd5c-ce8425d64dd3
--         (kakao name '진성검도관' · email gumraider@naver.com · 2026-12-23 12:41 KST 가입)
--         → 이미 있으면 그 값 유지(덮어쓰지 않음, 다른 계정으로 옮기려면 직접 변경)
--   · _pin_ok(p_pin) — 기존 PIN 해시 일치에 더해 '바인딩된 관장님 카카오 세션(auth.uid)'도 true
--       → 관장님이 카카오로 로그인하면 PIN 없이 모든 관장님 RPC(instructor_*)가 열린다.
--       → 다른 계정(학부모·관원)은 종전과 똑같이 PIN 이 있어야만 true.
--   · director_pin_login(p_name, p_pin) — 이름 '이진성' + 관장님 PIN → { ok, role:'director' }
--   · director_session_login()          — 카카오 세션이 바인딩된 관장님인지 확인
--   · director_bind_account(p_pin)      — (미바인딩 시) 관장님 PIN 확인 후 이 카카오 계정을 관장님으로 연결
-- =====================================================================

-- 1) 관장님 이름 · 카카오 계정 바인딩 (이미 값이 있으면 유지)
insert into public.app_settings (key, value)
values ('director_name', '이진성')
on conflict (key) do nothing;

insert into public.app_settings (key, value)
values ('director_user_id', '21b0fbc2-340a-4f65-bd5c-ce8425d64dd3')
on conflict (key) do nothing;

-- 2) _pin_ok — 관장님 PIN 또는 바인딩된 관장님 카카오 세션
create or replace function public._pin_ok(p_pin text)
returns boolean
language sql
stable
security definer
set search_path = public, extensions
as $$
  select exists (
    select 1 from public.app_settings
    where key = 'instructor_pin_hash'
      and value = encode(extensions.digest(coalesce(p_pin, ''), 'sha256'), 'hex')
  )
  or (
    auth.uid() is not null
    and exists (
      select 1 from public.app_settings
      where key = 'director_user_id'
        and value = auth.uid()::text
    )
  );
$$;
revoke execute on function public._pin_ok(text) from public, anon, authenticated;

-- 3) 이름 + 4자리 번호 간편 로그인 중 '이진성' + 관장님 PIN → 관장님 모드
create or replace function public.director_pin_login(p_name text, p_pin text)
returns jsonb
language sql
stable
security definer
set search_path = public, extensions
as $$
  select case
    when regexp_replace(coalesce(p_name, ''), '[[:space:]]|관장님', '', 'g') = '이진성'
     and exists (
       select 1 from public.app_settings
       where key = 'instructor_pin_hash'
         and value = encode(extensions.digest(coalesce(p_pin, ''), 'sha256'), 'hex')
     )
    then jsonb_build_object('ok', true, 'role', 'director', 'name', '이진성')
    else jsonb_build_object('ok', false, 'role', null)
  end;
$$;
grant execute on function public.director_pin_login(text, text) to anon, authenticated;

-- 4) 카카오 세션이 바인딩된 관장님 계정인지 확인 (로그인 직후 자동 대시보드 진입용)
create or replace function public.director_session_login()
returns jsonb
language sql
stable
security definer
set search_path = public, extensions
as $$
  select jsonb_build_object(
    'ok', public._pin_ok(''),
    'role', case when public._pin_ok('') then 'director' else null end,
    'name', coalesce((select value from public.app_settings where key = 'director_name'), '이진성'),
    'bound', exists (
      select 1 from public.app_settings
      where key = 'director_user_id' and coalesce(value, '') <> ''
    )
  );
$$;
grant execute on function public.director_session_login() to anon, authenticated;

-- 5) (미바인딩 시) 관장님 PIN 확인 후 이 카카오 계정을 관장님 계정으로 연결
create or replace function public.director_bind_account(p_pin text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  uid text := auth.uid()::text;
  cur text;
begin
  if not exists (
    select 1 from public.app_settings
    where key = 'instructor_pin_hash'
      and value = encode(extensions.digest(coalesce(p_pin, ''), 'sha256'), 'hex')
  ) then
    raise exception '관장님 PIN이 올바르지 않습니다.' using errcode = '28000';
  end if;
  if uid is null or uid = '' then
    return jsonb_build_object('ok', false, 'reason', 'no_session');
  end if;
  select value into cur from public.app_settings where key = 'director_user_id';
  if cur is not null and cur <> '' and cur <> uid then
    return jsonb_build_object('ok', false, 'reason', 'already_bound');
  end if;
  insert into public.app_settings (key, value) values ('director_user_id', uid)
  on conflict (key) do update set value = excluded.value;
  insert into public.app_settings (key, value) values ('director_name', '이진성')
  on conflict (key) do nothing;
  return jsonb_build_object('ok', true, 'bound', true);
end;
$$;
grant execute on function public.director_bind_account(text) to authenticated;

notify pgrst, 'reload schema';
