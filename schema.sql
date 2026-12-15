create table public.ic3_studio_v1(id text primary key, payload jsonb not null,status text not null default 'Chưa xem',created_at timestamptz default now());
alter table public.ic3_studio_v1 enable row level security;
revoke all on public.ic3_studio_v1 from anon,authenticated,public;
create function public.ic3_studio_op(secret text,op text,token text default '',v jsonb default null) returns jsonb language plpgsql security definer set search_path='' as $$
begin
if encode(sha256(convert_to(coalesce(secret,''),'UTF8')),'hex') <> 'SECRET_DIGEST' then raise exception 'Denied'; end if;
if op='config' then return (select payload from public.ic3_studio_v1 where id='settings');
elsif op='settings' then insert into public.ic3_studio_v1(id,payload) values ('settings',v) on conflict(id) do update set payload=excluded.payload;return v;
elsif op='submit' and token ~ '^[0-9a-f]{32}$' then insert into public.ic3_studio_v1(id,payload) values(token,v) on conflict do nothing; return (select payload->4 from public.ic3_studio_v1 where id=token);
elsif op='list' then
if token<>'' and token<>'settings' then update public.ic3_studio_v1 set status=v->>'status' where id=token;end if;
return (select coalesce(jsonb_agg(jsonb_set(payload,'{9}',to_jsonb(status)) order by created_at desc),'[]'::jsonb) from public.ic3_studio_v1 where id<>'settings');end if;
raise exception 'Invalid';
end;$$;
revoke all on function public.ic3_studio_op(text,text,text,jsonb) from public,authenticated;
grant execute on function public.ic3_studio_op(text,text,text,jsonb) to anon;