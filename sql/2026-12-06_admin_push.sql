-- =====================================================================
-- แจ้งเตือนบนมือถือ (Web Push) ให้ Admin เมื่อมีออเดอร์ใหม่ / ลูกค้าแจ้งโอน
-- ทำงานแม้ปิดหน้าเว็บไปแล้ว: ฐานข้อมูล -> Edge Function "order-push" -> มือถือ Admin
-- รันใน Supabase > SQL Editor ได้หลายครั้ง (idempotent)
-- =====================================================================

create extension if not exists pg_net;

-- เครื่องที่ Admin กด "เปิดแจ้งเตือน" ไว้
create table if not exists public.shop_push_subscriptions (
  endpoint   text primary key,
  user_id    uuid not null references auth.users(id) on delete cascade,
  p256dh     text not null,
  auth       text not null,
  user_agent text,
  created_at timestamptz not null default now()
);
alter table public.shop_push_subscriptions enable row level security;
revoke all on public.shop_push_subscriptions from anon, authenticated;
-- อ่าน/เขียนผ่านฟังก์ชันด้านล่างและ Edge Function (service role) เท่านั้น

-- กันแจ้งเตือนซ้ำ: ออเดอร์ละครั้ง
alter table public.shop_orders
  add column if not exists push_new_at  timestamptz,
  add column if not exists push_paid_at timestamptz;

create or replace function public.shop_push_subscribe(p_endpoint text, p_p256dh text, p_auth text, p_user_agent text default null)
returns void
language plpgsql security definer set search_path = public
as $$
begin
  if not public.shop_is_admin() then raise exception 'ไม่มีสิทธิ์ผู้ดูแลระบบ'; end if;
  if p_endpoint !~ '^https://' or char_length(p_endpoint) > 1000
     or coalesce(p_p256dh, '') = '' or coalesce(p_auth, '') = '' then
    raise exception 'ข้อมูลการแจ้งเตือนไม่ถูกต้อง';
  end if;
  insert into public.shop_push_subscriptions (endpoint, user_id, p256dh, auth, user_agent)
  values (p_endpoint, auth.uid(), p_p256dh, p_auth, left(p_user_agent, 300))
  on conflict (endpoint) do update
    set user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth,
        user_agent = excluded.user_agent, created_at = now();
end $$;

create or replace function public.shop_push_unsubscribe(p_endpoint text)
returns void
language plpgsql security definer set search_path = public
as $$
begin
  delete from public.shop_push_subscriptions where endpoint = p_endpoint and user_id = auth.uid();
end $$;

revoke all on function public.shop_push_subscribe(text, text, text, text), public.shop_push_unsubscribe(text) from public, anon;
grant execute on function public.shop_push_subscribe(text, text, text, text), public.shop_push_unsubscribe(text) to authenticated;

-- ออเดอร์ใหม่ / ลูกค้ากด "จ่ายแล้ว" -> เรียก Edge Function (ส่งหลัง commit; ถ้าส่งไม่ได้ ออเดอร์ยังเข้าปกติ)
create or replace function public.shop_orders_push()
returns trigger
language plpgsql security definer set search_path = public
as $$
declare v_kind text;
begin
  if tg_op = 'INSERT' then
    v_kind := 'new';
  elsif new.payment_status = 'waiting' and old.payment_status is distinct from 'waiting' then
    v_kind := 'paid';
  end if;
  if v_kind is not null then
    begin
      perform net.http_post(
        url := 'https://optmecnjttttduazwiso.supabase.co/functions/v1/order-push',
        body := jsonb_build_object('order_id', new.id, 'kind', v_kind),
        headers := '{"Content-Type":"application/json"}'::jsonb
      );
    exception when others then
      raise warning 'order push failed: %', sqlerrm;
    end;
  end if;
  return new;
end $$;

revoke all on function public.shop_orders_push() from public, anon, authenticated;

drop trigger if exists shop_orders_push on public.shop_orders;
create trigger shop_orders_push
  after insert or update of payment_status on public.shop_orders
  for each row execute function public.shop_orders_push();
