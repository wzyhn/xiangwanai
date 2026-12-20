# Xiangwan administrator boundary

Cross-operator bound-media preview rechecks the exact parent Content: tenant,
original Content author, live private `wq-xiangwan` review, pinned revision and
absence of governance. A relation/File binding alone grants no graph access.
The uploader's independent private preview still follows its existing upload
ownership and File lifecycle contract.

This package owns the customer operator identity and authorization contracts
for the independently deployed Xiangwan Runtime. It is deliberately separate
from mini-program consumer JWTs and the platform governance API.

## Flow

1. `oidc.Client` performs Authorization Code + PKCE discovery, redirect and ID
   token verification. The provider access token is never persisted.
2. `postgres.SessionStore` consumes a five-minute encrypted login attempt,
   resolves an exact tenant/issuer/subject identity link, loads active Grants,
   and creates a hashed opaque session plus CSRF token in PostgreSQL.
3. HTTP middleware checks Secure session Cookie, trusted Origin/Referer and
   double-submit CSRF before protected routes.
4. Catalog and Checkin adapters recheck Principal, active identity link,
   tenant/Session Grant, active deployment generation and resource version at
   their PostgreSQL transaction boundary.

Capabilities are `super_admin`, `activity_operator`, `onsite_checkin`, and
tenant-scoped `finance` (migration 795).
Tenant activity operators can run both activity and Checkin operations; only
`onsite_checkin` can be Session scoped. Registration lists and the default
detail projection mask contact name/phone and never return Principal identity
or questionnaire answers. An activity operator may explicitly request a
purpose-bound contact reveal; the purpose and allow/deny result are audited.
An exact-Registration questionnaire answer read requires a separate explicit
purpose and commits a content-free audit event before returning values.
Consumer-user activity history supports bounded server-side kind/status/display-role
filters. Summary counts cover the entire tenant/user snapshot rather than the
filtered page: confirmed registrations, effective checked-in sessions, and current
display assignments remain separate facts. The user Coupon read reuses the complete
consumer ledger projection inside the same live activity-operator authorization and
audit transaction. It exposes only value, validity, applicability and consumer state;
no ledger evidence or financial transition is returned or performed.
Identity dates come from this user's latest membership/role transition between
immutable roster versions. Other users, descriptions, tags and sorting edits do
not move that date; removal uses the removal revision, and rejoining records
the new assignment date. Each Instance retains one latest identity row.
Onsite target reads contain only activity labels, schedule, venue and
aggregate counters visible within the operator's exact scope.
The audit-event list is restricted to a live tenant `super_admin` Grant,
omits event `details`, and audits each read before returning the page.
Host-application detail and People binding detail reads use one captured instant
for both audit timestamps, preserving the exact-time database constraint and
committing a separate audit for each successful read before returning data.
The Refund queue list requires a live tenant `finance` or `super_admin` Grant. It
returns case routing, status, reason, amount metadata and masked registration
contacts from the tenant/status-bound manual queue and commits a content-free read audit before
responding. An exact-case detail view adds only status/amount event metadata,
with a separate read audit; it omits provider references, evidence, notes,
actor identities, and idempotency keys. Neither read performs a financial
transition. `POST /refund-cases/:case_id/actions` records manual transitions
through the Refund processor: finance can start processing or record a channel
failure, while a tenant super administrator can reject with a reason or confirm
completed external repayment with exact cents, official refund ID and reference.
Completion requires a distinct prior processing actor. The live generation,
exact active identity and action-specific Grant are locked in the same
serializable transaction as the immutable Refund event. No provider refund
call is made by this endpoint; see
[`refund-sop.md`](../../../../apps/xiangwan-admin-web/docs/refund-sop.md).
The Order list accepts a live tenant `activity_operator`, `finance`, or
`super_admin` Grant. It uses an indexed tenant-wide keyset and a separate
read audit. It exposes immutable
price amounts and independent payment/Refund status with masked registration
contacts, without merchant/provider identifiers or consumer Principal IDs.
An exact-Order detail endpoint rechecks the same grant and audits its read
separately; both surfaces keep unknown payment distinct from confirmed paid.
Exact Order and Refund contact reads use separate `/contact` routes with the
explicit `activity_coordination` purpose. They lock active generation and live
identity/Grant before resolving the exact tenant-bound immutable Registration
snapshot, commit content-free audits, and return private/no-store responses.
Order contact access permits activity operators, finance and super administrators;
Refund access permits finance and super administrators. Admin history listing
opts into `all`, `refunded` and `rejected`; worker queue defaults remain actionable-only.
Admin Order and Refund pagination binds cursors to tenant/status and monotonic
case/order revisions. Changed facts or legacy unguarded cursors require a 409
refresh from page one; mutable status filters cannot silently skip newly matching
records behind the cursor. Refund reads recheck the revision even for empty pages.
These reads retain live authorization, content-free audits and no-store responses.

Single-session cancellation uses `POST /sessions/:session_id/cancellation-previews`
with `{}` and a separate `POST /sessions/:session_id/cancellation` containing
the exact preview, Session version and required reason. Only a tenant activity
operator or super administrator can perform either command. Live generation,
Principal, exact identity link and Grant are rechecked inside the Serializable
fact transaction. Preview creation and final cancellation each persist their
operation receipt and audit atomically. Final confirmation checks the full
participation/payment/refund/coupon snapshot; siblings and the parent Instance
remain unchanged. A revoked Grant or stale generation also denies receipt
replay. Notifications require explicit manual follow-up; this does not send
messages or call an external refund provider.

Super administrators can read `GET /registrations/:registration_id/checkin`
and submit `POST /registrations/:registration_id/checkin-revocations` with
the exact Checkin, expected version and required reason. Immutable scope is
resolved server-side; the client cannot supply actor, tenant or hierarchy.
The serializable revocation transaction locks generation before identity and
Grant, including receipt replay. It retains the original attendance and
appends one revocation event, attendance decrement, correction outbox task,
operator receipt and audit. Migration 827 permits a cancelled Session's
attendance decrement only when immutable revocation/outbox evidence exists;
content changes, count increases and revival remain rejected. Contribution
and Coupon corrections are composed in the dedicated reconciliation worker,
whose customer deployment must still be verified;
the endpoint does not claim those downstream effects have completed.

Super administrators can create a 24-hour People binding invitation only for
an exact approved public profile version, with required reason and OP-KEY.
Reissuing revokes the prior unused invitation; explicit invitation withdrawal
also retains history. Codes are purpose-separated HMAC outputs, held only in
browser memory and returned through no-store responses. Receipts and audits
retain no plaintext; a key rotation prevents regenerating an old pending code.
The authenticated Mini consumer privately previews the code, then explicitly
confirms the same profile version. The serializable transaction rechecks live
inviter authority, owner, generation, profile, expiry and one-use state before
creating the evidence-backed binding. Neither side accepts a caller-selected
consumer Principal or derives identity from a phone number. Exact retries
return the retained binding status, including revoked; they never reactivate it.
Binding withdrawal is separately reasoned, versioned and audited, preserving
original roles and historical ledger facts.

`POST /instances/:source_id/copies` creates a separate draft under the source
Series. The source's Instance and presentation versions, the parent Series
version, the live activity Grant and the operation key are checked in the same
write transaction. Migration 796 records an immutable source link; the target
owns independent editable fields and receives no Session, questionnaire,
Registration, Order, Checkin, cancellation, publication or review facts.
Published review photo curation uses an exact relation and activity-operator
identity/Grant. The list and detail reads audit access to original photos,
including hidden ones; the append-only write requires an operation key and
current curation version. This changes only presentation, while Content,
moderation and publication facts stay immutable.
The Coupon correction list is a tenant-super-admin-only, audited read of
append-only `correction_required` markers after a revoked Checkin. It returns
Coupon, Checkin-event and related Order/Registration routing IDs without
reason text, consumer contact or private evidence. An `as_of` boundary keeps
later pages and handling status stable. Migration 821 and
`POST /coupon-corrections/:entry_id/actions` add append-only start/resolution
events. A distinct live super administrator must verify full-face-value external
financial evidence for redeemed Coupons, or an already-invalidated ledger for
never-redeemed Coupons. Exact identity, generation, version, ledger, receipt and
audit are checked in one serializable transaction. Neither read nor write changes
original Coupon or Order facts; see [the SOP](../../../../apps/xiangwan-admin-web/docs/coupon-correction-sop.md).
The separate optional signed-policy and manual five-Coupon
replenishment routes do not resolve an already held or redeemed correction.
With a customer Ed25519 public key configured, the optional
`POST /coupon-grant-policies` route records a future-effective signed canonical
policy version. It rechecks the exact live super-admin identity, Grant and
runtime generation in the same transaction as the immutable policy row and
audit. A policy receipt is not a Coupon issuance receipt; the automatic grant
worker and manual replenishment endpoint are separate optional write paths.

Review-media upload intents (migration 799) are activity-operator-only and
bind a UUIDv4 operation/File ID to an exact target, actor, kind, MIME, byte
count and SHA-256. The same-origin binary route selects immutable local bytes;
confirmation re-inspects them and changes only the private File lifecycle.
An optional private, owner- and target-scoped review download rechecks the
confirmed File lifecycle and complete object checksum, audits the access
attempt and successful open separately, and serves a no-store, sandboxed
attachment. A separate optional Resource writer requires that opened evidence
plus explicit manual review, then pins the exact File in the same transaction
as Content and publication. The persisted filename is derived only from the
File ID and allowlisted MIME. Customer byte-content review policy and the
production route composition remain open, so the production Runtime does not
mount these routes.

When the complete OIDC configuration is absent, the runtime does not mount
protected administrator routes. There is no password, bootstrap HTTP endpoint,
development login, localStorage token, Redis session or fail-open fallback.

The activity editor stores an operator-supplied Instance name (1–200 trimmed
characters); it no longer generates that name from the immutable issue number.
The existing presentation PATCH also accepts `title`. Name and cover edits use
`expected_presentation_revision`, leave the operational version and registrations
unchanged, and retain the transaction's Grant, generation, receipt and audit checks.
For already-published Instances these presentation edits update the public read
projection; saving a draft does not publish it.

Migration 835 adds a nullable Series `activity_type` with the existing five-type
allowlist and performs no data backfill. New administrator Series creation
requires a type. The administrator projection includes `activity_type` and
`activity_type_locked`; these fields are read within the same authorized catalog
snapshot. New Instances inherit the parent type under the Series row/version
lock; an explicit mismatched type is rejected. A configured type cannot be
changed through Series management after an Instance exists. The Series name
and home visibility remain separately editable. Apply migration 835 before
deploying this backend revision; no application-start schema fallback is added.

Instance display leaders use the independent `InstanceLeaderCatalog` surface.
Tenant activity operators can search existing consumer users via a body-only
POST, receive masked phones, and read paged user registration/identity history;
both reads commit content-free audits before returning. PUT Instance leaders
uses its own expected version, append-only revisions, OP-KEY receipt and live
authorization. No People binding, benefit role or master profile is written.
See the admin app README for the UI and deployment contract (migration 836).

User search accepts nickname, registration contact name, complete phone and long-term tags.
Contact names are matched in existing tenant-scoped immutable Registration snapshots;
they do not overwrite the Auth nickname or create a second user master.

Scoped registration questionnaires (migration 838) use `ScopedQuestionnaireCatalog`.
GET `/instances/:id/questionnaire-settings` and `/series/:id/questionnaire-default`
return the assignment and Series default counters. PUT settings requires both
counters, explicit enabled/scope, trusted operator identity and an OP-KEY receipt.
`series` propagates to eligible Instances that inherit the default; explicit
`instance` assignments remain independent. Creating an Instance with `inherit`
checks the observed Series questionnaire counter and clones its immutable
fields without upgrading the effective Series definition. Disabled assignments
append a NULL public pointer, retaining only explicitly supplied editable fields.
No existing questionnaire, Registration snapshot, answer or user is rewritten.
Definitions are created as draft, populated, then published and assigned in one
transaction; published fields are immutable. The API role only receives the
four publication-column UPDATE grants required for that transition.

## Operator list projections

With managed reviews enabled, Instance lists batch the latest immutable review
state pointers in the same authorized transaction. `review.status` is
`not_started`, `draft`, `published`, or `unpublished_changes`; `updated_at`
comes from the latest state version. No draft body or resource URL is read by
this summary. A missing summary in an older runtime remains unknown to the UI.
Registration list/detail projections add the actual Session start/end instants;
masked contact and purpose-bound reveal rules remain unchanged.

`GET /registrations/answer-summaries` accepts optional `participation_status`
(`pending_payment`, `confirmed`, `cancelled`) alongside the required exact
Instance/Session/Registration scope. JSON and CSV use the same paged query and
content-free read audit, recording the chosen participation scope. The result
contains completion metadata and counts, never raw answers or contacts. This
is not a full Registration export and adds no write permission or migration.

Template assignment accepts optional `expected_template_version` and
`expected_assignment_version` alongside the Instance version. The operator UI
always sends all three observed versions. A stale template or questionnaire
assignment is rejected inside the write transaction; receipt replay precedes
those checks and still requires live authority. The saved-version publisher
creates fields while draft, publishes, then appends an enabled Instance-scoped
assignment; template changes never rewrite registration history.
Template command digests omit generated field IDs and transport request IDs;
create/update/archive/assignment replays return the original wrapped result.

## Masked registration export

`GET /registrations/export` is separate from paged answer summaries. It accepts
only exact Series/Instance/Session IDs and participation status, requires a live
tenant activity-operator identity, and uses the existing row predicates and
masked Registration projection. One repeatable-read transaction counts and
reads all matching rows, checks count equality, and commits a content-free
`registration.masked_export` audit before disclosure. The audit records identity,
filter IDs, status, purpose and row count, never contact or answer values.

The maximum is 10,000 rows; an oversized selection returns a client error rather
than a partial CSV. The CSV includes masked contacts, titles, actual session
instants and allowed payment/checkin states; no raw answers or contacts. It is
private/no-store, and operator-provided cells with spreadsheet formula prefixes
are escaped. Existing answer-summary labels use the same cell protection.
No schema migration, new package or runtime-role grant is needed. Restricted
issuer/tenant/generation and revoked-identity rules remain in force.

## Full questionnaire answer export and choice input

`GET /registrations/answer-export` is separate from the unchanged metadata-only
summary and masked-roster routes. It accepts Series/Instance/Session IDs,
participation status and an explicit activity-coordination or event-followup
purpose, never page or search parameters. A live tenant activity operator or
super administrator is required. Active generation, identity and Grant locks,
count, full answer snapshot and content-free audit share one repeatable-read
transaction. Limits are 10,000 registrations, 100,000 rows and 20 MiB of CSV;
oversized selections fail without a truncated download. No-question registrations
retain a blank answer row. Chinese CSV headers, UTF-8 BOM and formula escaping
are applied; names and complete answers are included, phone numbers are omitted.

Migration 845 adds optional boolean `allow_input` to questionnaire options. At
most one input option is allowed in single/multiple choices. Its value is encoded
as `<option_code>:<input>` in the existing immutable answer snapshot. Empty or
Unicode-whitespace-only input, more than 200 Unicode characters, an unknown
option or duplicate values for the same option are rejected by Go and PostgreSQL.
The exact Registration answer-detail projection also preserves `allow_input`
from the immutable option snapshot, so both drawer and detail decode its answer.
The shared editor adds a protected “其他” option to new choice questions; selecting
it in Mini reveals a TDesign text area, and deselecting it discards its input.

## Registration-success joining poster

The Instance presentation PATCH optionally accepts `group_join_image_url`.
Empty clears the poster, omission leaves it unchanged. Migration 841 adds the
default-empty column; the existing presentation revision, live authorization,
operation receipt and image GC locks apply. New Instances and copies start
without a group poster. Apply the migration and updated API column grants
before deploying the new runtime. Public activity DTOs do not expose this field.

Presentation updates use Read Committed with the existing operation lock,
generation/identity row locks, per-filename GC locks and locked Instance revision.
The deletion check runs after the filename lock using a fresh statement snapshot,
so a collector that committed while the update waited cannot be hidden by an
older Serializable snapshot. Receipt replay remains before the attachment check
and returns the original result without reattaching a later-deleted image.

Remaining managed operations (migrations 863–868): display-only presentation role catalogues; safe unused-draft tombstones; super-administrator versioned policy draft/publication/restoration; excellent-work CRUD; original media uploads and audited exact-file human review. These retain existing live Grant, operation recovery and immutable evidence boundaries. Automatic refund approvals use the existing refund execution store plus signed server-side funding evidence and default off; manual refund actions remain separately available. See the rollout document under deploy/xiangwan/releases/2026-11-02-managed-content.md for pending validation, required privileges and external dependencies.
