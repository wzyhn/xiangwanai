# Xiangwan refund

Refund is an independent state axis. A paid Order remains paid after
participation is cancelled; a single durable Refund case records how the funds
will be handled.

- V1 starts in `pending_manual` and never calls automatic refund APIs.
- Requested and successful values use integer cents and cannot exceed the
  trusted Order payment fact.
- `refunded` and `rejected` are terminal, immutable outcomes.
- A failed manual attempt can be started again without restoring Registration
  participation or Session capacity.
- PostgreSQL is the only coordination and persistence dependency.

The `postgres` repository creates, reads, locks, and advances Refund cases with
tenant-scoped queries and optimistic versions. It accepts both database and
transaction handles so a case can be committed atomically with the payment or
cancellation fact that requires it.

Migration 706 and `postgres.Processor` add the finance-operation boundary. A
state-changing processing, completion, failure, or rejection command updates
the current case and appends one immutable, tenant-scoped event in the same
serializable transaction. Reusing an operation key returns the original event;
changing its payload is a conflict. Completion locks the paid Order first and
requires the exact requested amount plus an external refund identifier or
evidence reference. The service records manual evidence only and never calls a
refund provider while holding database locks.

The administrator action endpoint wraps that processor with a live, exact
identity/Grant and active-generation check inside the same serializable write
transaction. It requires a current case version, allows finance to start or
record failure only after processing, and requires a separate super administrator
to confirm a completed external refund. Completion requires both the official
refund ID and a reference to the channel record; identical operation keys replay
the recorded event without changing its timestamp. The case is located inside
the authorized transaction before the paid Order and case are locked, so even
a one-connection database pool cannot deadlock on a second checkout.

Migration 720 composes full cash-refund completion with a redeemed Coupon. The
processor obtains `CONFIG-COUPON-REFUND-POLICY` only through an injected local
or PostgreSQL-backed evaluator, then appends exactly one `restored` or
`forfeited` Coupon entry carrying the signed policy version in the same
transaction as the Refund completion event. Missing or malformed policy fails
closed, released Coupons need no second adjustment, and exact replay reads the
persisted decision instead of re-evaluating current configuration.

Official behavior was rechecked on 2026-09-12 against WeChat Pay's
[refund query documentation](https://pay.wechatpay.cn/doc/v3/merchant/4012791904):
provider `PROCESSING` is not treated as success, and a completed observation
retains the provider refund identity, amount, success time, and evidence.

`Repository.ListQueue` exposes bounded, status-specific operator tabs for
`pending_manual`, `processing`, and `failed` cases. Every query is tenant scoped,
uses the existing PostgreSQL manual-queue index, joins the exact Series /
Instance / Session labels, and advances with an opaque cursor bound to both
tenant and status. Audited administrator history opts into all six filters and
binds its cursor to a tenant-wide count/version revision. Any inserted or changed
Case invalidates further pages with a refreshable conflict, including cases whose
immutable creation time is behind the cursor. Plain DB reads recheck the revision
after closing rows; worker queue semantics retain their existing cursor format.
`Repository.GetCaseDetail` returns the current case and its
event timeline capped at that case version, so a concurrent transition cannot
produce a timeline newer than the returned projection.

Cancelling a Session creates or reuses every required paid-participation Refund
case inside the same PostgreSQL transaction that revokes participation and
capacity. Each case remains on the normal manual queue and is identified by its
paid Order; ambiguous payment outcomes are resolved later by the trusted payment
confirmation path and never restore the cancelled Session.

Whole-Instance cancellation uses the same manual queue with the distinct
`instance_cancelled` reason, including payments confirmed after cancellation.

## WeChat V3 refund execution and operations

Finance can approve an automatic original-route refund when the runtime's
funding capability is enabled. The Runtime composes admin approval, signed
refund callbacks and a bounded polling loop. The deployment flag and funding
configuration determine whether new approvals are available. The manual
workflow remains available for eligible cases.

Migration 846 adds immutable approval/request/funding snapshots, an execution
lease and immutable provider observations. `admin/postgres.NewRefundExecutionStore`
reuses the manual operator's live generation, exact identity and finance Grant
checks. Approval checks authorization before and after reading trusted funding
data, rechecks the paid Order and untouched Case, and atomically starts the Case
with an event. Matching operation IDs replay; changed payloads conflict. Only an
untouched `pending_manual` version-1 Case is eligible, so an external manual
attempt cannot be silently repeated through the provider.

One Case receives one immutable automatic approval and one merchant refund
number. The approved amount may be the full request or a smaller positive
amount. A verified SUCCESS closes that approved amount, retaining the original
requested amount separately. This does **not** yet support a second partial
approval for the remaining amount on the same Order. Manual completion still
requires the complete requested amount. The database prevents manual evidence
from overriding an approved provider execution or creating an unapproved
partial completion.

`ExecutionService` verifies the paid provider transaction and a fresh funding
observation before submission, then commits a submission journal before any
refund HTTP call. Recovering a journaled submission queries the same immutable
merchant refund number first. Unknown queries defer work; an authenticated
not-found may resend only that same request. A previously accepted refund is
never resubmitted even if a later query reports absence. PROCESSING and ABNORMAL
retain their unresolved cash state; only matched SUCCESS completes the Case.
The store compares the lease owner and ignores late query results after
terminal callbacks. Verified cash completion and its event are durable. If
the Coupon policy write fails, an independently retryable marker records
remaining work. Coupon refund policy applies when the actual successful
cash equals the paid Order.

FundingPort supports WeChat's documented default funding account. This mode
records the selected funding source. WeChat verifies account balance and
settlement when accepting the refund. NOT_ENOUGH retains the same
refund number for later query and retry. The signed provider SUCCESS observation
remains the cash completion authority.

A merchant may additionally configure an order-bound, Ed25519-signed funding
source for advance balance checks or an explicit old-flow AVAILABLE account.
These optional facts must be fresh and match the merchant, order and credential
generation. A disabled approval flag permits existing exact approval receipts to
replay and permits accepted refunds to reconcile. New approvals follow the deployment flag.

The adapter uses the existing official SDK; no new dependency is introduced.
Refund callbacks verify the original signature before AES-GCM decryption,
match merchant/order/transaction/refund IDs and amounts, and retain a digest
without the received-account description. Domestic callback resources normally
omit currency, so their CNY-only API contract supplies it; a conflicting explicit
currency is rejected. SDK v0.2.21 returns non-2xx errors before verifying their
signature, so a refund query's RESOURCE_NOT_EXISTS is independently verified
before it can authorize retry. Unsigned absence remains unknown.

Official sources checked on 2026-10-08:
[application](https://pay.wechatpay.cn/doc/v3/merchant/4012791903),
[query](https://pay.wechatpay.cn/doc/v3/merchant/4012791904),
[callback](https://pay.wechatpay.cn/doc/v3/merchant/4012791906), and
[refund best practices](https://pay.wechatpay.cn/doc/v3/merchant/4014959631).

Production activation requires matching merchant credentials and a controlled original-route
refund acceptance. Before a merchant cutover, use the reconciliation tool's merchant
handoff check. Confirm any unfinished provider refunds can still be read and
reconciled using the original merchant credentials.

The operator workflow and activation evidence are defined in the
[refund SOP](../../../../apps/xiangwan-admin-web/docs/refund-sop.md).
A verified CLOSED execution is retained as terminal evidence and permits the
existing manual workflow to record a distinct successful channel receipt.
A trusted cash refund with a durable coupon-adjustment marker can commit
while its coupon work is retried locally. This retry only writes the coupon
ledger and can run after a merchant change.


## Manual cash completion and coupon recovery

Migration 875 adds a tenant/case-bound recovery task for manual full cash refunds.
The manual financial event commits after the existing amount, channel receipt,
live permission and distinct-handler checks. Coupon policy and ledger failures
roll back to a savepoint and retain a task in the same transaction. Processing,
failure and rejection do not require a coupon ledger read.

A runtime loop uses the active product generation and serializable order/case
locks to retry only the coupon write. The database prevents task deletion,
identity changes and completion without the actual coupon ledger fact. Replay
returns the same financial event and cannot append duplicate adjustments. The
administrator detail exposes pending coupon work independently of the cash state
and displays the original payment merchant suffix.
