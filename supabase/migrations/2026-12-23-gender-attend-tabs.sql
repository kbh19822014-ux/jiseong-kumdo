-- =====================================================================
-- 진성검도관 학부모 웹앱 · 성별(gender) 컬럼 + 관원 명부·오늘 출석 탭 분리 (2026-12-23)
-- 프로젝트: trrakwgrfysztxmblfqo (idempotent)
--   · students.gender / join_requests.gender  ('남' / '여' / null)
--   · 기존 관원(김도경·김도은·김병희) → '남'
--   · instructor_update_student / instructor_add_student /
--     submit_join_request / instructor_review_join_request : p_gender 파라미터 추가(기본 null)
--   · instructor_list_join_requests / my_join_requests : gender 반환 추가
-- =====================================================================

alter table public.students add column if not exists gender text;
alter table public.students drop constraint if exists students_gender_check;
alter table public.students add constraint students_gender_check
  check (gender is null or gender in ('남','여'));

alter table public.join_requests add column if not exists gender text;
alter table public.join_requests drop constraint if exists join_requests_gender_check;
alter table public.join_requests add constraint join_requests_gender_check
  check (gender is null or gender in ('남','여'));

update public.students set gender = '남'
 where name in ('김도경','김도은','김병희') and gender is null;


-- ---------------------------------------------------------------------
-- instructor_update_student (p_gender 추가 · 기존 3인자 호출과 호환)
-- ---------------------------------------------------------------------
drop function if exists public.instructor_update_student(text, uuid, jsonb);

CREATE OR REPLACE FUNCTION public.instructor_update_student(p_pin text, p_student_id uuid, p_patch jsonb, p_gender text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  rec public.students;
  v_new_pin text;
  v_dan_text text;
  v_dan_date date;
  v_ws integer;
  v_shuttle_time text;
  v_shuttle_days text[];
  v_shuttle_lat double precision;
  v_shuttle_lng double precision;
  v_gender text;
  v_gender_set boolean := false;
begin
  if not public._pin_ok(p_pin) then
    raise exception 'PIN이 올바르지 않습니다.' using errcode = '28000';
  end if;
  select * into rec from public.students where id = p_student_id;
  if not found then
    raise exception '관원을 찾을 수 없습니다.' using errcode = 'P0002';
  end if;

  if p_patch ? 'student_pin' then
    v_new_pin := btrim(coalesce(p_patch->>'student_pin', ''));
    if v_new_pin <> '' and v_new_pin !~ '^[0-9]{4}$' then
      raise exception '간편번호는 숫자 4자리로 입력해 주세요.';
    end if;
  end if;

  if p_gender is not null then
    v_gender := nullif(btrim(p_gender), '');
    v_gender_set := true;
  elsif p_patch ? 'gender' then
    v_gender := nullif(btrim(coalesce(p_patch->>'gender', '')), '');
    v_gender_set := true;
  end if;
  if v_gender_set and v_gender is not null and v_gender not in ('남','여') then
    raise exception '성별은 남 또는 여로 골라 주세요.';
  end if;

  if p_patch ? 'dan_acquired_at' then
    v_dan_text := nullif(btrim(coalesce(p_patch->>'dan_acquired_at', '')), '');
    if v_dan_text is not null then
      begin
        v_dan_date := v_dan_text::date;
      exception when others then
        raise exception '단증 취득일 형식이 올바르지 않습니다.';
      end;
      if v_dan_date > (now() at time zone 'Asia/Seoul')::date then
        raise exception '단증 취득일은 오늘 이후로 설정할 수 없습니다.';
      end if;
      if v_dan_date < date '1950-01-01' then
        raise exception '단증 취득일을 다시 확인해 주세요.';
      end if;
    end if;
  end if;

  if p_patch ? 'workshop_count' then
    begin
      v_ws := coalesce(nullif(btrim(coalesce(p_patch->>'workshop_count', '')), '')::int, 0);
    exception when others then
      raise exception '강습회 이수 횟수는 0~4회로 입력해 주세요.';
    end;
    if v_ws < 0 or v_ws > 4 then
      raise exception '강습회 이수 횟수는 0~4회로 입력해 주세요.';
    end if;
  end if;

  if p_patch ? 'shuttle_time' then
    v_shuttle_time := nullif(btrim(coalesce(p_patch->>'shuttle_time', '')), '');
    if v_shuttle_time is not null then
      if v_shuttle_time !~ '^([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9])?$' then
        raise exception '고정 탑승 시간은 HH:MM 형식(예: 15:40)으로 입력해 주세요.';
      end if;
      v_shuttle_time := left(v_shuttle_time, 5);
    end if;
  end if;

  if p_patch ? 'shuttle_days' then
    if jsonb_typeof(p_patch->'shuttle_days') <> 'array' then
      raise exception '탑승 요일은 월~금 중에서 골라 주세요.';
    end if;
    if exists (
      select 1 from jsonb_array_elements_text(p_patch->'shuttle_days') x
       where x not in ('월','화','수','목','금')
    ) then
      raise exception '탑승 요일은 월~금 중에서 골라 주세요.';
    end if;
    select coalesce(array_agg(v order by array_position(array['월','화','수','목','금'], v)), '{}'::text[])
      into v_shuttle_days
      from (select distinct value as v from jsonb_array_elements_text(p_patch->'shuttle_days')) t;
  end if;

  if p_patch ? 'shuttle_lat' or p_patch ? 'shuttle_lng' then
    begin
      v_shuttle_lat := nullif(btrim(coalesce(p_patch->>'shuttle_lat', '')), '')::double precision;
      v_shuttle_lng := nullif(btrim(coalesce(p_patch->>'shuttle_lng', '')), '')::double precision;
    exception when others then
      raise exception '픽업 장소 좌표가 올바르지 않습니다.';
    end;
    if v_shuttle_lat is not null and (v_shuttle_lat < 33 or v_shuttle_lat > 39.5) then
      raise exception '픽업 장소 좌표가 올바르지 않습니다.';
    end if;
    if v_shuttle_lng is not null and (v_shuttle_lng < 124 or v_shuttle_lng > 132) then
      raise exception '픽업 장소 좌표가 올바르지 않습니다.';
    end if;
  end if;

  update public.students s set
    name = coalesce(nullif(btrim(p_patch->>'name'), ''), s.name),
    grade = coalesce(p_patch->>'grade', s.grade),
    class_name = coalesce(p_patch->>'class_name', s.class_name),
    class_time = coalesce(p_patch->>'class_time', s.class_time),
    rank = coalesce(nullif(p_patch->>'rank', ''), s.rank),
    gender = case when v_gender_set then v_gender else s.gender end,
    parent_name = coalesce(p_patch->>'parent_name', s.parent_name),
    parent_phone = case
        when p_patch ? 'parent_phone' then nullif(regexp_replace(coalesce(p_patch->>'parent_phone', ''), '\D', '', 'g'), '')
        else s.parent_phone end,
    student_phone = case
        when p_patch ? 'student_phone' then nullif(regexp_replace(coalesce(p_patch->>'student_phone', ''), '\D', '', 'g'), '')
        else s.student_phone end,
    student_pin = case
        when p_patch ? 'student_pin' then nullif(btrim(coalesce(p_patch->>'student_pin', '')), '')
        else s.student_pin end,
    mission_points = coalesce((p_patch->>'mission_points')::int, s.mission_points),
    lifetime_points = coalesce((p_patch->>'lifetime_points')::int, s.lifetime_points),
    level = coalesce((p_patch->>'level')::int, s.level),
    stars = coalesce((p_patch->>'stars')::int, s.stars),
    unlocked_gear = case
        when p_patch ? 'unlocked_gear'
          then coalesce((select array_agg(v) from jsonb_array_elements_text(p_patch->'unlocked_gear') v), array['top']::text[])
        else s.unlocked_gear end,
    equipped_gear = coalesce(p_patch->'equipped_gear', s.equipped_gear),
    sticker_log = coalesce(p_patch->'sticker_log', s.sticker_log),
    level_log = coalesce(p_patch->'level_log', s.level_log),
    status = coalesce(nullif(p_patch->>'status', ''), s.status),
    shuttle_use = case
        when p_patch ? 'shuttle_use' then coalesce((p_patch->>'shuttle_use')::boolean, s.shuttle_use)
        else s.shuttle_use end,
    shuttle_route = case
        when p_patch ? 'shuttle_route' then nullif(btrim(coalesce(p_patch->>'shuttle_route', '')), '')
        else s.shuttle_route end,
    shuttle_stop = case
        when p_patch ? 'shuttle_stop' then nullif(btrim(coalesce(p_patch->>'shuttle_stop', '')), '')
        else s.shuttle_stop end,
    shuttle_time = case
        when p_patch ? 'shuttle_time' then v_shuttle_time
        else s.shuttle_time end,
    shuttle_days = case
        when p_patch ? 'shuttle_days' then v_shuttle_days
        else s.shuttle_days end,
    shuttle_lat = case
        when p_patch ? 'shuttle_lat' then v_shuttle_lat
        when p_patch ? 'shuttle_stop' or p_patch ? 'shuttle_route' then null
        else s.shuttle_lat end,
    shuttle_lng = case
        when p_patch ? 'shuttle_lng' then v_shuttle_lng
        when p_patch ? 'shuttle_stop' or p_patch ? 'shuttle_route' then null
        else s.shuttle_lng end,
    stop_lat = case
        when p_patch ? 'stop_lat' then (p_patch->>'stop_lat')::double precision
        when p_patch ? 'shuttle_stop' or p_patch ? 'shuttle_route' then null
        else s.stop_lat end,
    stop_lng = case
        when p_patch ? 'stop_lng' then (p_patch->>'stop_lng')::double precision
        when p_patch ? 'shuttle_stop' or p_patch ? 'shuttle_route' then null
        else s.stop_lng end,
    dan_acquired_at = case
        when p_patch ? 'dan_acquired_at' then v_dan_date
        else s.dan_acquired_at end,
    workshop_count = case
        when p_patch ? 'workshop_count' then v_ws
        else s.workshop_count end,
    workshop_notes = case
        when p_patch ? 'workshop_notes' then nullif(left(btrim(coalesce(p_patch->>'workshop_notes', '')), 200), '')
        else s.workshop_notes end,
    updated_at = now()
  where s.id = p_student_id;

  select * into rec from public.students where id = p_student_id;
  return to_jsonb(rec);
end;
$function$;

revoke all on function public.instructor_update_student(text, uuid, jsonb, text) from public;
grant execute on function public.instructor_update_student(text, uuid, jsonb, text) to anon, authenticated;


-- ---------------------------------------------------------------------
-- instructor_add_student (p_gender 추가)
-- ---------------------------------------------------------------------
drop function if exists public.instructor_add_student(text, jsonb);

CREATE OR REPLACE FUNCTION public.instructor_add_student(p_pin text, p_patch jsonb, p_gender text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  rec public.students;
  v_name text;
  v_pin text := '';
  v_slug text;
  i integer;
  v_dan_text text;
  v_dan_date date;
  v_ws integer := 0;
  v_shuttle_time text;
  v_shuttle_days text[] := array['월','화','수','목','금']::text[];
  v_shuttle_lat double precision;
  v_shuttle_lng double precision;
  v_gender text;
begin
  if not public._pin_ok(p_pin) then
    raise exception 'PIN이 올바르지 않습니다.' using errcode = '28000';
  end if;
  v_name := btrim(coalesce(p_patch->>'name', ''));
  if char_length(v_name) < 1 then
    raise exception '관원 이름을 입력해 주세요.';
  end if;

  if p_gender is not null then
    v_gender := nullif(btrim(p_gender), '');
  else
    v_gender := nullif(btrim(coalesce(p_patch->>'gender', '')), '');
  end if;
  if v_gender is not null and v_gender not in ('남','여') then
    raise exception '성별은 남 또는 여로 골라 주세요.';
  end if;

  v_pin := btrim(coalesce(p_patch->>'student_pin', ''));
  if v_pin = '' then
    for i in 1..200 loop
      v_pin := lpad(((random() * 9000)::int + 1000)::text, 4, '0');
      exit when not exists (
        select 1 from public.students s
        where s.status <> 'left' and btrim(s.name) = v_name and s.student_pin = v_pin
      );
      v_pin := '';
    end loop;
    if v_pin = '' then
      raise exception '간편번호를 자동으로 정하지 못했습니다. 4자리를 직접 입력해 주세요.';
    end if;
  else
    if v_pin !~ '^[0-9]{4}$' then
      raise exception '간편번호는 숫자 4자리로 입력해 주세요.';
    end if;
    if exists (
      select 1 from public.students s
      where s.status <> 'left' and btrim(s.name) = v_name and s.student_pin = v_pin
    ) then
      raise exception '같은 이름·같은 간편번호 관원이 이미 있습니다. 다른 번호를 정해 주세요.';
    end if;
  end if;

  v_slug := nullif(btrim(coalesce(p_patch->>'slug', '')), '');
  if v_slug is null then
    v_slug := 's' || substr(md5(random()::text || clock_timestamp()::text), 1, 8);
  end if;

  if p_patch ? 'dan_acquired_at' then
    v_dan_text := nullif(btrim(coalesce(p_patch->>'dan_acquired_at', '')), '');
    if v_dan_text is not null then
      begin
        v_dan_date := v_dan_text::date;
      exception when others then
        raise exception '단증 취득일 형식이 올바르지 않습니다.';
      end;
      if v_dan_date > (now() at time zone 'Asia/Seoul')::date then
        raise exception '단증 취득일은 오늘 이후로 설정할 수 없습니다.';
      end if;
      if v_dan_date < date '1950-01-01' then
        raise exception '단증 취득일을 다시 확인해 주세요.';
      end if;
    end if;
  end if;

  if p_patch ? 'workshop_count' then
    begin
      v_ws := coalesce(nullif(btrim(coalesce(p_patch->>'workshop_count', '')), '')::int, 0);
    exception when others then
      raise exception '강습회 이수 횟수는 0~4회로 입력해 주세요.';
    end;
    if v_ws < 0 or v_ws > 4 then
      raise exception '강습회 이수 횟수는 0~4회로 입력해 주세요.';
    end if;
  end if;

  if p_patch ? 'shuttle_time' then
    v_shuttle_time := nullif(btrim(coalesce(p_patch->>'shuttle_time', '')), '');
    if v_shuttle_time is not null then
      if v_shuttle_time !~ '^([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9])?$' then
        raise exception '고정 탑승 시간은 HH:MM 형식(예: 15:40)으로 입력해 주세요.';
      end if;
      v_shuttle_time := left(v_shuttle_time, 5);
    end if;
  end if;

  if p_patch ? 'shuttle_days' then
    if jsonb_typeof(p_patch->'shuttle_days') <> 'array' then
      raise exception '탑승 요일은 월~금 중에서 골라 주세요.';
    end if;
    if exists (
      select 1 from jsonb_array_elements_text(p_patch->'shuttle_days') x
       where x not in ('월','화','수','목','금')
    ) then
      raise exception '탑승 요일은 월~금 중에서 골라 주세요.';
    end if;
    select coalesce(array_agg(v order by array_position(array['월','화','수','목','금'], v)), '{}'::text[])
      into v_shuttle_days
      from (select distinct value as v from jsonb_array_elements_text(p_patch->'shuttle_days')) t;
  end if;

  if p_patch ? 'shuttle_lat' or p_patch ? 'shuttle_lng' then
    begin
      v_shuttle_lat := nullif(btrim(coalesce(p_patch->>'shuttle_lat', '')), '')::double precision;
      v_shuttle_lng := nullif(btrim(coalesce(p_patch->>'shuttle_lng', '')), '')::double precision;
    exception when others then
      raise exception '픽업 장소 좌표가 올바르지 않습니다.';
    end;
    if v_shuttle_lat is not null and (v_shuttle_lat < 33 or v_shuttle_lat > 39.5) then
      raise exception '픽업 장소 좌표가 올바르지 않습니다.';
    end if;
    if v_shuttle_lng is not null and (v_shuttle_lng < 124 or v_shuttle_lng > 132) then
      raise exception '픽업 장소 좌표가 올바르지 않습니다.';
    end if;
  end if;

  insert into public.students (
    slug, name, grade, class_name, class_time, rank, gender,
    parent_name, parent_phone, student_phone, student_pin,
    mission_points, lifetime_points, level, stars,
    unlocked_gear, equipped_gear, sticker_log, level_log, status,
    shuttle_use, shuttle_route, shuttle_stop, shuttle_time,
    shuttle_days, shuttle_lat, shuttle_lng,
    dan_acquired_at, workshop_count, workshop_notes
  ) values (
    v_slug, v_name,
    nullif(btrim(coalesce(p_patch->>'grade', '')), ''),
    nullif(btrim(coalesce(p_patch->>'class_name', '')), ''),
    nullif(btrim(coalesce(p_patch->>'class_time', '')), ''),
    coalesce(nullif(btrim(coalesce(p_patch->>'rank', '')), ''), '무급'),
    v_gender,
    nullif(btrim(coalesce(p_patch->>'parent_name', '')), ''),
    nullif(regexp_replace(coalesce(p_patch->>'parent_phone', ''), '\D', '', 'g'), ''),
    nullif(regexp_replace(coalesce(p_patch->>'student_phone', ''), '\D', '', 'g'), ''),
    v_pin,
    0, 0, 1, 0,
    array['top']::text[],
    '{"top":true,"hakama":false,"shinai":false,"gasang":false,"gap":false,"tenugui":false,"koteL":false,"koteR":false,"men":false}'::jsonb,
    '[]'::jsonb, '[]'::jsonb,
    coalesce(nullif(btrim(coalesce(p_patch->>'status', '')), ''), 'active'),
    coalesce((p_patch->>'shuttle_use')::boolean, false),
    nullif(btrim(coalesce(p_patch->>'shuttle_route', '')), ''),
    nullif(btrim(coalesce(p_patch->>'shuttle_stop', '')), ''),
    v_shuttle_time,
    v_shuttle_days,
    v_shuttle_lat,
    v_shuttle_lng,
    v_dan_date,
    v_ws,
    nullif(left(btrim(coalesce(p_patch->>'workshop_notes', '')), 200), '')
  )
  returning * into rec;

  return to_jsonb(rec);
end;
$function$;

revoke all on function public.instructor_add_student(text, jsonb, text) from public;
grant execute on function public.instructor_add_student(text, jsonb, text) to anon, authenticated;


-- ---------------------------------------------------------------------
-- submit_join_request (p_gender 추가)
-- ---------------------------------------------------------------------
drop function if exists public.submit_join_request(text, text, text, text, text, text, text, text);

CREATE OR REPLACE FUNCTION public.submit_join_request(p_name text, p_class_name text, p_phone text, p_grade text DEFAULT NULL::text, p_belt text DEFAULT NULL::text, p_class_time text DEFAULT NULL::text, p_desired_pin text DEFAULT NULL::text, p_memo text DEFAULT NULL::text, p_gender text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := auth.uid();
  v_name text := btrim(coalesce(p_name, ''));
  v_class text := btrim(coalesce(p_class_name, ''));
  v_phone text := regexp_replace(coalesce(p_phone, ''), '\D', '', 'g');
  v_grade text := nullif(left(btrim(coalesce(p_grade, '')), 40), '');
  v_belt text := coalesce(nullif(btrim(coalesce(p_belt, '')), ''), '무급');
  v_time text := nullif(left(btrim(coalesce(p_class_time, '')), 40), '');
  v_pin text := nullif(btrim(coalesce(p_desired_pin, '')), '');
  v_memo text := nullif(left(btrim(coalesce(p_memo, '')), 200), '');
  v_gender text := nullif(btrim(coalesce(p_gender, '')), '');
  rec public.join_requests;
begin
  if v_uid is null then
    raise exception '카카오 로그인이 필요합니다.' using errcode = '28000';
  end if;
  if char_length(v_name) < 1 or char_length(v_name) > 30 then
    raise exception '관원 이름을 입력해 주세요.' using errcode = '22023';
  end if;
  if v_class not in ('유초등부', '성인부') then
    raise exception '유초등부 또는 성인부를 골라 주세요.' using errcode = '22023';
  end if;
  if char_length(v_phone) < 9 or char_length(v_phone) > 11 then
    raise exception '연락처를 다시 확인해 주세요.' using errcode = '22023';
  end if;
  if v_class = '유초등부' and v_grade is null then
    raise exception '학교와 학년을 입력해 주세요(예: 일동초 4학년).' using errcode = '22023';
  end if;
  if v_class = '성인부' then
    v_grade := coalesce(v_grade, '성인부');
  end if;
  if v_belt not in ('무급','5급','4급','3급','2급','1급','초단','2단','3단','4단','5단','6단','7단','8단') then
    raise exception '단·급수를 확인해 주세요.' using errcode = '22023';
  end if;
  if v_gender is not null and v_gender not in ('남','여') then
    raise exception '성별은 남 또는 여로 골라 주세요.' using errcode = '22023';
  end if;
  if v_pin is not null then
    if v_pin !~ '^[0-9]{4}$' then
      raise exception '희망 출결번호는 숫자 4자리로 입력해 주세요.' using errcode = '22023';
    end if;
    if exists (
      select 1 from public.students s
       where s.status <> 'left' and s.student_pin = v_pin
    ) then
      raise exception '이미 다른 관원이 쓰는 출결번호예요. 다른 4자리를 입력하거나 비워 두세요.' using errcode = '23505';
    end if;
  end if;

  -- 이미 대기 중인 신청이 있으면 그 내용을 최신 입력으로 바꾼다 (중복 pending 방지)
  select * into rec from public.join_requests jr
   where jr.user_id = v_uid and jr.status = 'pending'
   order by jr.created_at desc
   limit 1
   for update;
  if found then
    update public.join_requests jr set
      name = v_name, class_name = v_class, phone = v_phone, grade = v_grade,
      belt = v_belt, class_time = v_time, desired_pin = v_pin, memo = v_memo, gender = v_gender,
      created_at = now()
    where jr.id = rec.id
    returning * into rec;
    return to_jsonb(rec) || jsonb_build_object('updated', true);
  end if;

  insert into public.join_requests (user_id, name, class_name, phone, grade, belt, class_time, desired_pin, memo, gender)
  values (v_uid, v_name, v_class, v_phone, v_grade, v_belt, v_time, v_pin, v_memo, v_gender)
  returning * into rec;
  return to_jsonb(rec) || jsonb_build_object('updated', false);
end;
$function$;

revoke all on function public.submit_join_request(text, text, text, text, text, text, text, text, text) from public, anon;
grant execute on function public.submit_join_request(text, text, text, text, text, text, text, text, text) to authenticated;


-- ---------------------------------------------------------------------
-- instructor_review_join_request (p_gender 추가)
-- ---------------------------------------------------------------------
drop function if exists public.instructor_review_join_request(text, uuid, text, text, text, boolean);

CREATE OR REPLACE FUNCTION public.instructor_review_join_request(p_pin text, p_id uuid, p_action text, p_belt text DEFAULT NULL::text, p_class_time text DEFAULT NULL::text, p_shuttle_use boolean DEFAULT false, p_gender text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  rec public.join_requests;
  rec2 public.join_requests;
  stu public.students;
  v_action text := lower(btrim(coalesce(p_action, '')));
  v_name text;
  v_belt text;
  v_time text;
  v_grade text;
  v_pin text := '';
  v_slug text;
  v_parent_phone text;
  v_student_phone text;
  v_shuttle boolean := false;
  v_gender text;
  i integer;
begin
  if not public._pin_ok(p_pin) then
    raise exception 'PIN이 올바르지 않습니다.' using errcode = '28000';
  end if;
  if v_action not in ('approve', 'reject') then
    raise exception '알 수 없는 처리입니다: %', p_action using errcode = '22023';
  end if;

  select * into rec from public.join_requests jr where jr.id = p_id for update;
  if not found then
    raise exception '가입 신청을 찾을 수 없습니다.' using errcode = 'P0002';
  end if;
  if rec.status <> 'pending' then
    raise exception '이미 처리된 신청입니다 (%: %)', rec.name, rec.status using errcode = '22023';
  end if;

  if v_action = 'reject' then
    update public.join_requests jr
       set status = 'rejected', reviewed_at = now()
     where jr.id = p_id
    returning * into rec2;
    return jsonb_build_object('ok', true, 'action', 'reject', 'request', to_jsonb(rec2));
  end if;

  -- ---------- approve ----------
  v_name := btrim(rec.name);
  if char_length(v_name) < 1 then
    raise exception '신청자 이름이 비어 있습니다.' using errcode = '22023';
  end if;

  v_belt := coalesce(nullif(btrim(coalesce(p_belt, '')), ''), nullif(btrim(coalesce(rec.belt, '')), ''), '무급');
  if v_belt not in ('무급','5급','4급','3급','2급','1급','초단','2단','3단','4단','5단','6단','7단','8단') then
    raise exception '단·급수를 확인해 주세요: %', v_belt using errcode = '22023';
  end if;

  v_time := coalesce(nullif(left(btrim(coalesce(p_class_time, '')), 40), ''), nullif(btrim(coalesce(rec.class_time, '')), ''));
  v_grade := nullif(btrim(coalesce(rec.grade, '')), '');
  if rec.class_name = '성인부' then
    v_grade := coalesce(v_grade, '성인부');
    v_student_phone := rec.phone;
    v_parent_phone := null;
    v_shuttle := false;
  else
    v_parent_phone := rec.phone;
    v_student_phone := null;
    v_shuttle := coalesce(p_shuttle_use, false);
  end if;

  v_gender := coalesce(nullif(btrim(coalesce(p_gender, '')), ''), nullif(btrim(coalesce(rec.gender, '')), ''));
  if v_gender is not null and v_gender not in ('남','여') then
    raise exception '성별은 남 또는 여로 골라 주세요.' using errcode = '22023';
  end if;

  -- 출결번호: 희망 번호가 4자리이고 다른 활성 관원이 쓰지 않으면 사용, 아니면 중복 없는 4자리 난수
  v_pin := btrim(coalesce(rec.desired_pin, ''));
  if v_pin ~ '^[0-9]{4}$' and not exists (
    select 1 from public.students s
     where s.status <> 'left' and coalesce(s.is_active, true) = true and s.student_pin = v_pin
  ) then
    -- 희망 번호 사용
  else
    v_pin := '';
    for i in 1..500 loop
      v_pin := lpad(((random() * 9000)::int + 1000)::text, 4, '0');
      exit when not exists (
        select 1 from public.students s
         where s.status <> 'left' and s.student_pin = v_pin
      );
      v_pin := '';
    end loop;
    if v_pin = '' then
      raise exception '출결번호를 자동으로 정하지 못했습니다. 관원 명부에서 직접 정해 주세요.' using errcode = 'P0001';
    end if;
  end if;

  v_slug := 's' || substr(md5(random()::text || clock_timestamp()::text), 1, 8);

  insert into public.students (
    slug, name, grade, class_name, class_time, rank, gender,
    parent_name, parent_phone, student_phone, student_pin, parent_user_id,
    mission_points, lifetime_points, level, stars,
    unlocked_gear, equipped_gear, sticker_log, level_log, status, is_active,
    shuttle_use
  ) values (
    v_slug, v_name, v_grade, rec.class_name, v_time, v_belt, v_gender,
    null, v_parent_phone, v_student_phone, v_pin, rec.user_id,
    0, 0, 1, 0,
    array['top']::text[],
    '{"top":true,"hakama":false,"shinai":false,"gasang":false,"gap":false,"tenugui":false,"koteL":false,"koteR":false,"men":false}'::jsonb,
    '[]'::jsonb, '[]'::jsonb, 'active', true,
    v_shuttle
  )
  returning * into stu;

  -- 신청자 카카오 계정 즉시 자동 연결 (첫 보호자 + 다중 보호자 테이블 모두)
  if rec.user_id is not null then
    insert into public.student_parents (student_id, user_id)
    values (stu.id, rec.user_id)
    on conflict (student_id, user_id) do nothing;
  end if;

  update public.join_requests jr
     set status = 'approved', created_student_id = stu.id, reviewed_at = now()
   where jr.id = p_id
  returning * into rec2;

  return jsonb_build_object(
    'ok', true, 'action', 'approve',
    'student', to_jsonb(stu),
    'request', to_jsonb(rec2)
  );
end;
$function$;

revoke all on function public.instructor_review_join_request(text, uuid, text, text, text, boolean, text) from public;
grant execute on function public.instructor_review_join_request(text, uuid, text, text, text, boolean, text) to anon, authenticated;


-- ---------------------------------------------------------------------
-- instructor_list_join_requests · my_join_requests (gender 반환)
-- ---------------------------------------------------------------------
grant execute on function public.instructor_list_join_requests(text) to anon, authenticated;

CREATE OR REPLACE FUNCTION public.instructor_list_join_requests(p_pin text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_pending jsonb;
  v_recent jsonb;
  v_pending_count integer;
begin
  if not public._pin_ok(p_pin) then
    raise exception 'PIN이 올바르지 않습니다.' using errcode = '28000';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
      'id', j.id, 'user_id', j.user_id, 'name', j.name, 'class_name', j.class_name,
      'phone', j.phone, 'grade', j.grade, 'belt', j.belt, 'class_time', j.class_time, 'gender', j.gender,
      'desired_pin', j.desired_pin, 'memo', j.memo, 'status', j.status,
      'created_student_id', j.created_student_id,
      'created_at', to_char(j.created_at at time zone 'Asia/Seoul', 'YYYY-MM-DD HH24:MI'),
      'reviewed_at', to_char(j.reviewed_at at time zone 'Asia/Seoul', 'YYYY-MM-DD HH24:MI')
    ) order by j.created_at asc), '[]'::jsonb),
    count(*)
    into v_pending, v_pending_count
  from public.join_requests j
  where j.status = 'pending';

  select coalesce(jsonb_agg(x.q order by x.rv desc nulls last), '[]'::jsonb) into v_recent
  from (
    select jsonb_build_object(
      'id', j.id, 'name', j.name, 'class_name', j.class_name, 'gender', j.gender, 'status', j.status,
      'created_student_id', j.created_student_id,
      'created_at', to_char(j.created_at at time zone 'Asia/Seoul', 'YYYY-MM-DD HH24:MI'),
      'reviewed_at', to_char(j.reviewed_at at time zone 'Asia/Seoul', 'YYYY-MM-DD HH24:MI')
    ) as q, j.reviewed_at as rv
    from public.join_requests j
    where j.status in ('approved', 'rejected')
    order by j.reviewed_at desc nulls last
    limit 10
  ) x;

  return jsonb_build_object(
    'pending_count', coalesce(v_pending_count, 0),
    'pending', coalesce(v_pending, '[]'::jsonb),
    'recent', v_recent
  );
end;
$function$;

grant execute on function public.instructor_list_join_requests(text) to anon, authenticated;

CREATE OR REPLACE FUNCTION public.my_join_requests()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  result jsonb;
begin
  if auth.uid() is null then
    return '[]'::jsonb;
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', j.id, 'name', j.name, 'class_name', j.class_name, 'phone', j.phone,
      'grade', j.grade, 'belt', j.belt, 'class_time', j.class_time, 'gender', j.gender,
      'desired_pin', j.desired_pin, 'memo', j.memo, 'status', j.status,
      'created_student_id', j.created_student_id,
      'created_at', to_char(j.created_at at time zone 'Asia/Seoul', 'YYYY-MM-DD HH24:MI'),
      'reviewed_at', to_char(j.reviewed_at at time zone 'Asia/Seoul', 'YYYY-MM-DD HH24:MI')
    ) order by j.created_at desc), '[]'::jsonb)
    into result
  from (
    select * from public.join_requests jr
     where jr.user_id = auth.uid()
     order by jr.created_at desc
     limit 20
  ) j;
  return result;
end;
$function$;

grant execute on function public.my_join_requests() to authenticated;


notify pgrst, 'reload schema';
