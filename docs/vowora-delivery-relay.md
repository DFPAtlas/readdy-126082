# ST-01: Vowora delivery relay activation
Central DFP endpoint: `https://zjqftnkrmqhmbrtkvafy.supabase.co/functions/v1/resend-delivery-relay`.
Vowora receiver: `https://fbtfomexfcwdwyxwcgot.supabase.co/functions/v1/vowora-delivery-relay`.
The central handler verifies the original Resend Svix signature and timestamp, filters the exact sending domain `vowora.uk`, forwards only the event kind and provider email ID with a fresh, separately signed envelope. It never forwards addresses, subjects, message content or invitation URLs. Vowora accepts only a matching sent direct invitation and invokes the existing idempotent service-only event handler. Existing email webhook and inbound support flows stay unchanged.

## Deployment gates
1. Review and pass CI in both repositories. Deploy receiver and relay with their handler signature authentication enabled (gateway JWT verification disabled only for these named functions). Do not route live traffic before configuration.
2. Generate a fresh, independent Svix-compatible signing secret (a `whsec_` prefix followed by base64 of at least 32 random bytes). Set `VOWORA_DELIVERY_RELAY_SECRET` identically in both Supabase projects’ Edge Function secrets using the dashboard or authorized secret tooling. Never paste secrets into Git or chat.
3. Configure one new Resend outbound delivery webhook at the central DFP endpoint for email.delivered, email.bounced, email.complained and email.failed only. Set its provider-issued signing secret as `DFP_RESEND_DELIVERY_WEBHOOK_SECRET` exclusively in the DFP project. Do not change existing webhooks or create unrestricted API keys.
4. Verify missing, invalid and stale signatures fail, unrelated domains do not forward, unknown/old/revoked message IDs never change invitations, duplicate events are idempotent, and the four supported statuses agree with the exact QA invitation. Test transport retries and provider bounce/complaint with test fixtures before enabling broader use.
5. Historical pending invitations need a separately authorized authoritative reconciliation (webhooks do not automatically backfill old delivery events); a delivery arriving before the invitation's provider ID is persisted may also need reconciliation. No resends to real guests without approval.

Scope: direct invitations only (ST-01). Campaign/design status handling is not changed. No provider credential is shared with the Vowora project. No paid service or database is created.
