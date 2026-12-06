// =====================================================================
// order-push — ส่งแจ้งเตือนบนมือถือ (Web Push) ไปหา Admin ทุกเครื่องที่เปิดแจ้งเตือนไว้
// เรียกโดย trigger ในฐานข้อมูล (ออเดอร์ใหม่ / ลูกค้าแจ้งโอน) หรือปุ่ม "ทดสอบ" ในหลังร้าน
// แต่ละออเดอร์แจ้งได้ครั้งเดียว และเฉพาะออเดอร์ที่เพิ่งเกิดภายใน 10 นาที
// Secrets: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY
// =====================================================================
import webpush from "npm:web-push@3.6.7";
import { createClient } from "npm:@supabase/supabase-js@2";

const SITE = "https://fir1000.github.io/iF/";
const sb = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  { auth: { persistSession: false } },
);
webpush.setVapidDetails(SITE, Deno.env.get("VAPID_PUBLIC_KEY")!, Deno.env.get("VAPID_PRIVATE_KEY")!);

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
const baht = (n: unknown) => "฿" + Number(n || 0).toLocaleString("th-TH", { maximumFractionDigits: 2 });

type Sub = { endpoint: string; p256dh: string; auth: string };

async function sendAll(subs: Sub[], payload: Record<string, unknown>) {
  let sent = 0;
  await Promise.all(subs.map(async (s) => {
    try {
      await webpush.sendNotification(
        { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
        JSON.stringify(payload),
        { TTL: 3600, urgency: "high" },
      );
      sent++;
    } catch (err) {
      const code = (err as { statusCode?: number }).statusCode;
      if (code === 404 || code === 410) {
        await sb.from("shop_push_subscriptions").delete().eq("endpoint", s.endpoint);   // เครื่องยกเลิกไปแล้ว
      } else {
        console.error("push failed", code, (err as Error).message);
      }
    }
  }));
  return sent;
}

async function adminSubs(userId?: string): Promise<Sub[]> {
  const { data: admins } = await sb.from("shop_admins").select("user_id");
  let ids = (admins || []).map((a) => a.user_id as string);
  if (userId) ids = ids.filter((id) => id === userId);
  if (!ids.length) return [];
  const { data } = await sb.from("shop_push_subscriptions").select("endpoint,p256dh,auth").in("user_id", ids);
  return (data || []) as Sub[];
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "method" }, 405);

  let body: { order_id?: string; kind?: string };
  try { body = await req.json(); } catch { return json({ error: "bad json" }, 400); }

  // ปุ่ม "ทดสอบแจ้งเตือน" — ส่งเฉพาะเครื่องของ Admin ที่กด
  if (body.kind === "test") {
    const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    const { data: { user } } = await sb.auth.getUser(token);
    if (!user) return json({ error: "auth" }, 401);
    const subs = await adminSubs(user.id);
    if (!subs.length) return json({ error: "not admin or no device" }, 403);
    const sent = await sendAll(subs, {
      title: "🔔 ทดสอบแจ้งเตือน iF",
      body: "แจ้งเตือนออเดอร์ใหม่ทำงานแล้ว 👍",
      url: "admin/orders.html",
      tag: "if-test",
    });
    return json({ sent });
  }

  if (!body.order_id || !UUID.test(body.order_id) || !["new", "paid"].includes(body.kind || "")) {
    return json({ error: "bad request" }, 400);
  }

  const since = new Date(Date.now() - 10 * 60 * 1000).toISOString();
  const now = new Date().toISOString();
  // จองสิทธิ์แจ้งเตือน (อัปเดตได้ครั้งเดียว = ไม่แจ้งซ้ำ)
  let q = sb.from("shop_orders").update(body.kind === "new" ? { push_new_at: now } : { push_paid_at: now })
    .eq("id", body.order_id);
  q = body.kind === "new"
    ? q.is("push_new_at", null).gt("created_at", since)
    : q.is("push_paid_at", null).eq("payment_status", "waiting").gt("paid_at", since);
  const { data: rows, error } = await q
    .select("id,order_number,store_name,customer_name,address,total_amount,shop_order_items(product_name,quantity)");
  if (error) { console.error(error); return json({ error: "db" }, 500); }
  const o = rows?.[0];
  if (!o) return json({ sent: 0, skipped: true });

  const items = (o.shop_order_items || []) as { product_name: string; quantity: number }[];
  const list = items.slice(0, 4).map((i) => `${i.product_name} ×${i.quantity}`).join(", ") +
    (items.length > 4 ? ` +อีก ${items.length - 4} รายการ` : "");

  const payload = body.kind === "new"
    ? {
      title: `🛒 ออเดอร์ใหม่! ${o.store_name} · ${baht(o.total_amount)}`,
      body: `${o.customer_name} · ${o.address}\n${list}`,
    }
    : {
      title: `💰 ลูกค้าแจ้งโอนแล้ว ${baht(o.total_amount)}`,
      body: `${o.order_number} · ${o.customer_name} — ตรวจยอดแล้วกดยืนยันออเดอร์`,
    };

  const sent = await sendAll(await adminSubs(), {
    ...payload,
    url: `admin/orders.html?open=${o.id}`,
    tag: `order-${o.id}`,
  });
  return json({ sent });
});
