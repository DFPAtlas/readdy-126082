import { test } from "node:test";
import { voworaDelivery } from "../supabase/functions/resend-delivery-relay/routing.ts";
const email_id = "571f1f42-1c2d-4b1f-8f8e-8b3b5b3b5b3b";
function assert(condition) { if (!condition) throw new Error("Relay assertion failed"); }
test("forwards only minimal Vowora delivery events", () => {
  for (const type of ["email.delivered", "email.bounced", "email.complained", "email.failed"]) {
    const output = voworaDelivery({ type, data: { from: "Couple <noreply@vowora.uk>", email_id, to: ["private@example.com"], subject: "private" } });
    assert(JSON.stringify(output) === JSON.stringify({ type, data: { email_id } }));
  }
});
test("rejects other projects and malformed or unsupported events", () => {
  for (const from of ["noreply@digital-footprint.uk", "noreply@vowora.uk.evil.test", "noreply@evil.test <noreply@vowora.uk> trailing", "noreply@sub.vowora.uk"]) {
    assert(voworaDelivery({ type: "email.delivered", data: { from, email_id } }) === null);
  }
  assert(voworaDelivery({ type: "email.received", data: { from: "noreply@vowora.uk", email_id } }) === null);
  assert(voworaDelivery({ type: "email.delivered", data: { from: "noreply@vowora.uk", email_id: "invalid" } }) === null);
  assert(voworaDelivery(null) === null);
});
