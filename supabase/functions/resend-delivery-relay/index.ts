import { Webhook } from "npm:svix@1.99.1";
import { voworaDelivery } from "./routing.ts";

const endpoint = "https://fbtfomexfcwdwyxwcgot.supabase.co/functions/v1/vowora-delivery-relay";
Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  const sourceSecret = Deno.env.get("DFP_RESEND_DELIVERY_WEBHOOK_SECRET");
  const relaySecret = Deno.env.get("VOWORA_DELIVERY_RELAY_SECRET");
  if (!sourceSecret || !relaySecret) return new Response("Not configured", { status: 503 });
  const id = req.headers.get("svix-id") || "";
  if (!/^msg_[A-Za-z0-9_-]{1,120}$/.test(id)) return new Response("Invalid event", { status: 400 });
  const body = await req.text();
  if (body.length > 131072) return new Response("Payload too large", { status: 413 });
  let verified: unknown;
  try {
    verified = new Webhook(sourceSecret).verify(body, {
      "svix-id": id, "svix-timestamp": req.headers.get("svix-timestamp") || "",
      "svix-signature": req.headers.get("svix-signature") || "",
    });
  } catch {
    return new Response("Invalid signature", { status: 401 });
  }
  const payload = voworaDelivery(verified);
  if (!payload) return new Response(null, { status: 204 });
  try {
    const timestamp = new Date();
    const relayId = "dfp_" + id;
    const data = JSON.stringify(payload);
    const signature = new Webhook(relaySecret).sign(relayId, timestamp, data);
    const result = await fetch(endpoint, { method: "POST", redirect: "error", signal: AbortSignal.timeout(8000),
      headers: { "Content-Type": "application/json", "svix-id": relayId,
        "svix-timestamp": String(Math.floor(timestamp.getTime() / 1000)), "svix-signature": signature },
      body: data });
    // Non-success triggers the provider's retry schedule. Never log bodies or secrets.
    return new Response(null, { status: result.ok ? 204 : 503 });
  } catch {
    return new Response("Retry later", { status: 503 });
  }
});
