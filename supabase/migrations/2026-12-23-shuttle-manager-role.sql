-- =====================================================================
-- 진성검도관 웹앱 · 차량실장님 전용 권한 추가 (2026-12-23)
-- 프로젝트: trrakwgrfysztxmblfqo (idempotent)
--   · app_settings.shuttle_pin_hash — 차량실장님 전용 PIN 해시(초기 0707, 이미 있으면 유지)
--   · _shuttle_pin_ok / _any_pin_ok / _pin_role 내부 헬퍼
--   · staff_login(p_pin) → { ok: bool, role: 'director' | 'shuttle' | null }
--       (기존 instructor_login(p_pin) → boolean, 관장님 전용은 그대로 유지)
--   · 차량 관련 RPC 6개: 관장님 PIN + 차량실장님 PIN 모두 허용(_any_pin_ok)
--       instructor_shuttle_roster · instructor_update_shuttle_location ·
--       instructor_shuttle_requests · instructor_resolve_shuttle_request ·
--       instructor_save_shuttle_course · get_shuttle_live
--   · shuttle_roster(p_pin, p_ride_date) — 차량 운행에 필요한 최소 컬럼만 반환하는 전용 명부
--       (비차량·성인부·스티커·전투력·급수 등 제외)
--   · instructor_set_shuttle_pin(p_pin, p_new_pin) — 관장님만 차량실장님 PIN 변경(4자리 숫자)
--   · 비차량 RPC(instructor_roster · instructor_inquiries · instructor_update_student ·
--     instructor_attendance_set · instructor_checkin(kiosk) · 통계 · 공지/앨범 · 가입 승인 등)는
--     기존 _pin_ok(관장님 PIN 전용) 유지 → 차량실장님 PIN 거부
-- =====================================================================

-- 1) 차량실장님 PIN 해시 (초기 0707) — 이미 바뀐 PIN 이 있으면 덮어쓰지 않는다
insert into public.app_settings (key, value)
values ('shuttle_pin_hash', encode(extensions.digest('0707', 'sha256'), 'hex'))
on conflict (key) do nothing;

-- 2) 내부 헬퍼
create or replace function public._shuttle_pin_ok(p_pin text)
returns boolean
language sql
stable
security definer
set search_path = public, extensions
as $$
  select exists (
    select 1 from public.app_settings
    where key = 'shuttle_pin_hash'
      and value = encode(extensions.digest(coalesce(p_pin, ''), 'sha256'), 'hex')
  );
$$;
revoke execute on function public._shuttle_pin_ok(text) from public, anon, authenticated;

create or replace function public._any_pin_ok(p_pin text)
returns boolean
language sql
stable
security definer
set search_path = public, extensions
as $$
  select public._pin_ok(p_pin) or public._shuttle_pin_ok(p_pin);
$$;
revoke execute on function public._any_pin_ok(text) from public, anon, authenticated;

create or replace function public._pin_role(p_pin text)
returns text
language sql
stable
security definer
set search_path = public, extensions
as $$
  select case
    when public._pin_ok(p_pin) then 'director'
    when public._shuttle_pin_ok(p_pin) then 'shuttle'
    else null
  end;
$$;
revoke execute on function public._pin_role(text) from public, anon, authenticated;

-- 3) 로그인 — 역할 반환 (관장님 instructor_login(boolean) 호환 유지)
create or replace function public.staff_login(p_pin text)
returns jsonb
language sql
stable
security definer
set search_path = public, extensions
as $$
  select jsonb_build_object(
    'ok', public._pin_role(p_pin) is not null,
    'role', public._pin_role(p_pin)
  );
$$;
grant execute on function public.staff_login(text) to anon, authenticated;

-- 4) 차량실장님 전용 명부 — 차량 운행에 필요한 최소 컬럼만
create or replace function public.shuttle_roster(p_pin text, p_ride_date date default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  d date := coalesce(p_ride_date, (now() at time zone 'Asia/Seoul')::date);
  result jsonb;
begin
  if not public._any_pin_ok(p_pin) then
    raise exception 'PIN이 올바르지 않습니다.' using errcode = '28000';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'student_id', s.id,
           'name', s.name,
           'grade', s.grade,
           'class_name', s.class_name,
           'class_time', coalesce(sd.temp_class_time, s.class_time),
           'phone', s.parent_phone,
           'student_phone', s.student_phone,
           'shuttle_use', s.shuttle_use,
           'route', coalesce(sd.temp_route, s.shuttle_route),
           'stop', coalesce(sd.temp_stop, s.shuttle_stop),
           'shuttle_time', s.shuttle_time,
           'shuttle_days', coalesce(s.shuttle_days, array['월','화','수','목','금']::text[]),
           'shuttle_lat', s.shuttle_lat,
           'shuttle_lng', s.shuttle_lng,
           'base_route', s.shuttle_route,
           'base_stop', s.shuttle_stop,
           'base_class_time', s.class_time,
           'temp_route', sd.temp_route,
           'temp_stop', sd.temp_stop,
           'temp_class_time', sd.temp_class_time,
           'stop_lat', case when sd.temp_stop is not null then sd.temp_stop_lat else s.stop_lat end,
           'stop_lng', case when sd.temp_stop is not null then sd.temp_stop_lng else s.stop_lng end,
           'boarding', sd.boarding,
           'note', sd.note,
           'stop_order', sd.stop_order,
           'eta_time', sd.eta_time,
           'updated_at', sd.updated_at,
           'has_out', (so.id is not null),
           'out_boarding', so.boarding,
           'out_note', so.note,
           'out_stop_order', so.stop_order,
           'out_eta_time', so.eta_time,
           'out_updated_at', so.updated_at
         ) order by coalesce(sd.stop_order, 9999), s.shuttle_route nulls last, s.name), '[]'::jsonb) into result
    from public.students s
    left join public.shuttle_daily sd
      on sd.student_id = s.id and sd.ride_date = d and sd.direction = 'in'
    left join public.shuttle_daily so
      on so.student_id = s.id and so.ride_date = d and so.direction = 'out'
   where s.status <> 'left'
     and coalesce(s.is_active, true) = true
     and coalesce(s.shuttle_use, false) = true
     and coalesce(s.class_name, '') not like '%성인%'
     and coalesce(s.grade, '') not like '%성인%';

  return result;
end;
$$;
grant execute on function public.shuttle_roster(text, date) to anon, authenticated;

-- 5) 관장님만 차량실장님 PIN 변경 (4자리 숫자 · 관장님 PIN과 다른 번호)
create or replace function public.instructor_set_shuttle_pin(p_pin text, p_new_pin text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_new text := btrim(coalesce(p_new_pin, ''));
  v_hex text;
begin
  if not public._pin_ok(p_pin) then
    raise exception 'PIN이 올바르지 않습니다.' using errcode = '28000';
  end if;
  if v_new !~ '^[0-9]{4}$' then
    raise exception '차량실장님 PIN은 숫자 4자리로 입력해 주세요.' using errcode = '22023';
  end if;
  v_hex := encode(extensions.digest(v_new, 'sha256'), 'hex');
  if exists (select 1 from public.app_settings where key = 'instructor_pin_hash' and value = v_hex) then
    raise exception '관장님 PIN과 다른 번호로 정해 주세요.' using errcode = '22023';
  end if;
  insert into public.app_settings (key, value) values ('shuttle_pin_hash', v_hex)
  on conflict (key) do update set value = excluded.value;
  return jsonb_build_object('ok', true);
end;
$$;
grant execute on function public.instructor_set_shuttle_pin(text, text) to anon, authenticated;

-- 6) 차량 관련 RPC 6개 — 관장님 PIN 또는 차량실장님 PIN 모두 허용 (_any_pin_ok)

CREATE OR REPLACE FUNCTION public.get_shuttle_live(p_pin_name text DEFAULT NULL::text, p_pin text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  rec public.shuttle_locations;
  st public.students;
  ok boolean := false;
begin
  if coalesce(btrim(p_pin_name), '') <> '' and coalesce(btrim(p_pin), '') <> '' then
    st := public._student_by_pin(p_pin_name, p_pin);
    if st.id is null then
      raise exception '이름 또는 간편번호가 올바르지 않습니다.' using errcode = '28000';
    end if;
    ok := true;
  elsif p_pin is not null and public._any_pin_ok(p_pin) then
    ok := true;
  elsif auth.uid() is not null then
    ok := true;
  end if;

  if not ok then
    raise exception '로그인이 필요합니다.' using errcode = '28000';
  end if;

  select * into rec from public.shuttle_locations where id = 'main';
  if rec.id is null then
    return null;
  end if;
  return jsonb_build_object(
    'id', rec.id, 'is_running', rec.is_running, 'lat', rec.lat, 'lng', rec.lng,
    'route_label', rec.route_label, 'updated_at', rec.updated_at
  );
end;
$function$;

CREATE OR REPLACE FUNCTION public.instructor_resolve_shuttle_request(p_pin text, p_request_id uuid, p_approve boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  rq public.shuttle_change_requests;
  st public.students;
  d date := (now() at time zone 'Asia/Seoul')::date;
  v_ok boolean := coalesce(p_approve, false);
begin
  if not public._any_pin_ok(p_pin) then
    raise exception 'PIN이 올바르지 않습니다.' using errcode = '28000';
  end if;
  select * into rq from public.shuttle_change_requests where id = p_request_id for update;
  if not found then
    raise exception '변경 신청을 찾을 수 없습니다.' using errcode = 'P0002';
  end if;
  if rq.status <> 'pending' then
    raise exception '이미 처리된 신청입니다.' using errcode = '22023';
  end if;
  select * into st from public.students where id = rq.student_id;
  if not found then
    raise exception '관원을 찾을 수 없습니다.' using errcode = 'P0002';
  end if;

  if v_ok then
    if coalesce(rq.is_permanent, false) then
      update public.students s set
        shuttle_route = case when rq.req_type in ('stop','both') and rq.new_route is not null then rq.new_route else s.shuttle_route end,
        shuttle_stop = case when rq.req_type in ('stop','both') and rq.new_stop is not null then rq.new_stop else s.shuttle_stop end,
        shuttle_lat = case when rq.req_type in ('stop','both') and rq.new_stop is not null then rq.stop_lat
                           when rq.req_type in ('stop','both') and rq.new_route is not null then null
                           else s.shuttle_lat end,
        shuttle_lng = case when rq.req_type in ('stop','both') and rq.new_stop is not null then rq.stop_lng
                           when rq.req_type in ('stop','both') and rq.new_route is not null then null
                           else s.shuttle_lng end,
        stop_lat = case when rq.req_type in ('stop','both') and rq.new_stop is not null then rq.stop_lat
                        when rq.req_type in ('stop','both') and rq.new_route is not null then null else s.stop_lat end,
        stop_lng = case when rq.req_type in ('stop','both') and rq.new_stop is not null then rq.stop_lng
                        when rq.req_type in ('stop','both') and rq.new_route is not null then null else s.stop_lng end,
        shuttle_use = case when rq.req_type in ('stop','both') then true else s.shuttle_use end,
        class_time = case when rq.req_type in ('time','both') and rq.new_class_time is not null then rq.new_class_time else s.class_time end,
        updated_at = now()
      where s.id = rq.student_id;
      update public.shuttle_daily sd set
        temp_route = case when rq.req_type in ('stop','both') then null else sd.temp_route end,
        temp_stop = case when rq.req_type in ('stop','both') then null else sd.temp_stop end,
        temp_stop_lat = case when rq.req_type in ('stop','both') then null else sd.temp_stop_lat end,
        temp_stop_lng = case when rq.req_type in ('stop','both') then null else sd.temp_stop_lng end,
        temp_class_time = case when rq.req_type in ('time','both') then null else sd.temp_class_time end,
        updated_at = now()
      where sd.ride_date = d and sd.student_id = rq.student_id;
    else
      insert into public.shuttle_daily (ride_date, student_id, boarding, updated_at, direction)
      values (d, rq.student_id, 'ride', now(), 'in')
      on conflict (ride_date, student_id, direction) do nothing;

      update public.shuttle_daily sd set
        temp_route = case when rq.req_type in ('stop','both') and rq.new_route is not null then rq.new_route else sd.temp_route end,
        temp_stop = case when rq.req_type in ('stop','both') and rq.new_stop is not null then rq.new_stop else sd.temp_stop end,
        temp_stop_lat = case when rq.req_type in ('stop','both') and rq.new_stop is not null then rq.stop_lat else sd.temp_stop_lat end,
        temp_stop_lng = case when rq.req_type in ('stop','both') and rq.new_stop is not null then rq.stop_lng else sd.temp_stop_lng end,
        temp_class_time = case when rq.req_type in ('time','both') and rq.new_class_time is not null then rq.new_class_time else sd.temp_class_time end,
        updated_at = now()
      where sd.ride_date = d and sd.student_id = rq.student_id;
    end if;

    update public.shuttle_change_requests set status = 'approved', resolved_at = now() where id = rq.id;
  else
    update public.shuttle_change_requests set status = 'rejected', resolved_at = now() where id = rq.id;
  end if;

  select * into rq from public.shuttle_change_requests where id = p_request_id;
  select * into st from public.students where id = rq.student_id;
  return jsonb_build_object(
    'ok', true,
    'status', rq.status,
    'is_permanent', rq.is_permanent,
    'request', to_jsonb(rq),
    'student', to_jsonb(st) - 'student_pin' - 'parent_user_id' - 'parent_name'
  );
end;
$function$;

CREATE OR REPLACE FUNCTION public.instructor_save_shuttle_course(p_pin text, p_ride_date date, p_items jsonb, p_direction text DEFAULT 'in'::text, p_scope_ids uuid[] DEFAULT NULL::uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  d date := coalesce(p_ride_date, (now() at time zone 'Asia/Seoul')::date);
  v_dir text := coalesce(nullif(btrim(p_direction), ''), 'in');
  it jsonb;
  v_sid uuid;
  v_order integer;
  v_eta text;
  v_lat double precision;
  v_lng double precision;
  v_ids uuid[] := array[]::uuid[];
  v_count integer := 0;
  result jsonb;
begin
  if not public._any_pin_ok(p_pin) then
    raise exception 'PIN이 올바르지 않습니다.' using errcode = '28000';
  end if;
  if v_dir not in ('in', 'out') then
    raise exception '방향은 in 또는 out 이어야 합니다.' using errcode = '22023';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' then
    raise exception '코스 목록이 올바르지 않습니다.' using errcode = '22023';
  end if;

  -- 같은 날·같은 방향에서 이번 저장 범위(p_scope_ids, 없으면 전체) 밖의 행은 건드리지 않는다
  -- → 다른 부(수업 시간대)·다른 방향(등원/하원)의 순번·예정 시각이 지워지지 않음
  update public.shuttle_daily
     set stop_order = null, eta_time = null, updated_at = now()
   where ride_date = d
     and direction = v_dir
     and (p_scope_ids is null or student_id = any(p_scope_ids));

  for it in select * from jsonb_array_elements(p_items) loop
    begin
      v_sid := (it->>'student_id')::uuid;
    exception when others then
      raise exception '관원 id가 올바르지 않습니다.' using errcode = '22023';
    end;

    if v_sid = any(v_ids) then
      raise exception '같은 관원이 코스에 두 번 들어 있습니다.' using errcode = '22023';
    end if;
    if p_scope_ids is not null and not (v_sid = any(p_scope_ids)) then
      raise exception '이 부(코스 범위)에 속하지 않은 관원은 저장할 수 없습니다.' using errcode = '22023';
    end if;

    v_order := nullif(it->>'stop_order', '')::integer;
    v_eta := nullif(btrim(coalesce(it->>'eta_time', '')), '');
    if v_order is null or v_order < 1 or v_order > 99 then
      raise exception '순번은 1~99 사이로 입력해 주세요.' using errcode = '22023';
    end if;
    if v_eta is not null and v_eta !~ '^[0-9]{2}:[0-9]{2}$' then
      raise exception '예정 시각은 HH:MM 형식(예: 15:40)으로 입력해 주세요.' using errcode = '22023';
    end if;
    if not exists (select 1 from public.students s where s.id = v_sid and s.status <> 'left') then
      raise exception '관원을 찾을 수 없습니다.' using errcode = 'P0002';
    end if;

    v_lat := nullif(it->>'stop_lat', '')::double precision;
    v_lng := nullif(it->>'stop_lng', '')::double precision;

    insert into public.shuttle_daily (ride_date, student_id, boarding, stop_order, eta_time, updated_at, direction)
    values (d, v_sid, 'ride', v_order, v_eta, now(), v_dir)
    on conflict (ride_date, student_id, direction) do update
      set stop_order = excluded.stop_order,
          eta_time = excluded.eta_time,
          updated_at = now();

    if v_lat is not null and v_lng is not null then
      update public.students set stop_lat = v_lat, stop_lng = v_lng, updated_at = now() where id = v_sid;
    end if;

    v_ids := array_append(v_ids, v_sid);
    v_count := v_count + 1;
  end loop;

  select coalesce(jsonb_agg(jsonb_build_object(
           'student_id', sd.student_id, 'name', s.name,
           'stop_order', sd.stop_order, 'eta_time', sd.eta_time
         ) order by sd.stop_order nulls last), '[]'::jsonb) into result
    from public.shuttle_daily sd
    join public.students s on s.id = sd.student_id
   where sd.ride_date = d and sd.direction = v_dir and sd.stop_order is not null;

  return jsonb_build_object('ok', true, 'ride_date', d, 'direction', v_dir, 'count', v_count, 'course', result);
end;
$function$;

CREATE OR REPLACE FUNCTION public.instructor_shuttle_requests(p_pin text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  result jsonb;
begin
  if not public._any_pin_ok(p_pin) then
    raise exception 'PIN이 올바르지 않습니다.' using errcode = '28000';
  end if;

  select coalesce(jsonb_agg(t.x order by (t.x->>'status' = 'pending') desc, t.created_at desc), '[]'::jsonb) into result
    from (
      select r.created_at,
             jsonb_build_object(
               'id', r.id, 'student_id', r.student_id, 'student_name', s.name,
               'grade', s.grade, 'class_name', s.class_name,
               'req_type', r.req_type, 'new_route', r.new_route, 'new_stop', r.new_stop,
               'new_class_time', r.new_class_time, 'reason', r.reason, 'status', r.status,
               'is_permanent', r.is_permanent, 'created_at', r.created_at, 'resolved_at', r.resolved_at,
               'cur_route', s.shuttle_route, 'cur_stop', s.shuttle_stop, 'cur_class_time', s.class_time
             ) as x
        from public.shuttle_change_requests r
        join public.students s on s.id = r.student_id
       where r.status = 'pending'
          or (r.resolved_at is not null and r.resolved_at > now() - interval '3 days')
       order by (r.status = 'pending') desc, r.created_at desc
       limit 40
    ) t;

  return result;
end;
$function$;

CREATE OR REPLACE FUNCTION public.instructor_shuttle_roster(p_pin text, p_ride_date date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  d date := coalesce(p_ride_date, (now() at time zone 'Asia/Seoul')::date);
  result jsonb;
begin
  if not public._any_pin_ok(p_pin) then
    raise exception 'PIN이 올바르지 않습니다.' using errcode = '28000';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'student_id', s.id,
           'name', s.name,
           'grade', s.grade,
           'class_name', s.class_name,
           'class_time', coalesce(sd.temp_class_time, s.class_time),
           'rank', s.rank,
           'phone', s.parent_phone,
           'student_phone', s.student_phone,
           'parent_name', s.parent_name,
           'shuttle_use', s.shuttle_use,
           'route', coalesce(sd.temp_route, s.shuttle_route),
           'stop', coalesce(sd.temp_stop, s.shuttle_stop),
           'shuttle_time', s.shuttle_time,
           'shuttle_days', coalesce(s.shuttle_days, array['월','화','수','목','금']::text[]),
           'shuttle_lat', s.shuttle_lat,
           'shuttle_lng', s.shuttle_lng,
           'base_route', s.shuttle_route,
           'base_stop', s.shuttle_stop,
           'base_class_time', s.class_time,
           'temp_route', sd.temp_route,
           'temp_stop', sd.temp_stop,
           'temp_class_time', sd.temp_class_time,
           'stop_lat', case when sd.temp_stop is not null then sd.temp_stop_lat else s.stop_lat end,
           'stop_lng', case when sd.temp_stop is not null then sd.temp_stop_lng else s.stop_lng end,
           'boarding', sd.boarding,
           'note', sd.note,
           'stop_order', sd.stop_order,
           'eta_time', sd.eta_time,
           'updated_at', sd.updated_at,
           'has_out', (so.id is not null),
           'out_boarding', so.boarding,
           'out_note', so.note,
           'out_stop_order', so.stop_order,
           'out_eta_time', so.eta_time,
           'out_updated_at', so.updated_at
         ) order by coalesce(sd.stop_order, 9999), s.shuttle_route nulls last, s.name), '[]'::jsonb) into result
    from public.students s
    left join public.shuttle_daily sd
      on sd.student_id = s.id and sd.ride_date = d and sd.direction = 'in'
    left join public.shuttle_daily so
      on so.student_id = s.id and so.ride_date = d and so.direction = 'out'
   where s.status <> 'left'
     and coalesce(s.is_active, true) = true
     and coalesce(s.shuttle_use, false) = true;

  return result;
end;
$function$;

CREATE OR REPLACE FUNCTION public.instructor_update_shuttle_location(p_pin text, p_is_running boolean, p_lat double precision, p_lng double precision, p_route_label text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  rec public.shuttle_locations;
begin
  if not public._any_pin_ok(p_pin) then
    raise exception 'PIN이 올바르지 않습니다.' using errcode = '28000';
  end if;

  insert into public.shuttle_locations (id) values ('main') on conflict (id) do nothing;
  update public.shuttle_locations set
    is_running = coalesce(p_is_running, is_running),
    lat = coalesce(p_lat, lat),
    lng = coalesce(p_lng, lng),
    route_label = coalesce(nullif(btrim(coalesce(p_route_label, '')), ''), route_label),
    updated_at = now()
  where id = 'main';

  select * into rec from public.shuttle_locations where id = 'main';
  return jsonb_build_object(
    'id', rec.id, 'is_running', rec.is_running, 'lat', rec.lat, 'lng', rec.lng,
    'route_label', rec.route_label, 'updated_at', rec.updated_at
  );
end;
$function$;

notify pgrst, 'reload schema';
