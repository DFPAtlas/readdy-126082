// No recipient, subject, content, tags or URLs cross the project boundary.
const allowed = new Set(["email.delivered", "email.bounced", "email.complained", "email.failed"]);
export function voworaDelivery(raw: unknown): { type: string; data: { email_id: string } } | null {
  if (!raw || typeof raw !== "object") return null;
  const e = raw as { type?: unknown; data?: { from?: unknown; email_id?: unknown } };
  if (typeof e.type !== "string" || !allowed.has(e.type) || typeof e.data?.from !== "string" || typeof e.data.email_id !== "string") return null;
  const from = e.data.from.trim();
  const address = from.match(/^[^<>\r\n]*<([^<>\s]+)>$/)?.[1] ?? from;
  if (!/^[a-z0-9.!#$%&'+\-/=?^_`{|}~]+@vowora\.uk$/i.test(address)) return null;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(e.data.email_id)) return null;
  return { type: e.type, data: { email_id: e.data.email_id } };
}
