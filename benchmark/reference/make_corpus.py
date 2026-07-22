#!/usr/bin/env python3
"""Generates 'Acme Analytics' — a realistic internal knowledge bundle (OKF-style)
with deliberate retrieval traps observed in real corpora:
  T1 pronoun-heavy chunks (subject named only in title/first section)
  T2 near-duplicate concepts (orders vs orders_legacy)
  T3 critical exclusions buried mid-document
  T4 answers split across two documents (multi-hop)
  T5 shared vocabulary across unrelated docs (SLA, retention, refunds)
Also writes evals.json: 36 questions tagged lookup/multihop/global with gold docs."""
import os, json, textwrap

C = {}  # path -> content

def doc(path, type_, title, desc, body, tags="", status=None, extra=""):
    fm = f"---\ntype: {type_}\ntitle: {title}\ndescription: {desc}\n"
    if tags: fm += f"tags: [{tags}]\n"
    if status: fm += f"status: {status}\n"
    fm += extra + "timestamp: 2026-06-20T00:00:00Z\n---\n\n"
    C[path] = fm + textwrap.dedent(body).strip() + "\n"

# ---------------- tables (8) ----------------
doc("tables/orders.md","BigQuery Table","Orders","One row per completed customer order across all channels.","""
# Overview
This is the canonical source for order data. It replaced the legacy pipeline in March 2026 and is the only table the analytics team should query for new work.

# Schema
| Column | Type | Description |
|---|---|---|
| order_id | STRING | Globally unique order identifier |
| customer_id | STRING | FK to [customers](/tables/customers.md) |
| total_usd | NUMERIC | Order total in USD, pre-refund |
| status | STRING | placed, shipped, cancelled |
| placed_at | TIMESTAMP | Submission time (UTC) |

# Freshness
It is loaded every 15 minutes by the ingestion job. It carries a 30-minute freshness SLA; when it lags beyond that, the on-call alert fires. See the [freshness runbook](/runbooks/freshness-alert.md).

# Joins
Join to [customers](/tables/customers.md) via customer_id. Refund adjustments live in [refunds](/tables/refunds.md) and are NOT reflected in total_usd.
""","sales, orders, core")

doc("tables/orders_legacy.md","BigQuery Table","Orders (Legacy)","Deprecated pre-2026 order table. Do not use for new work.","""
# Overview
This table served order data until March 2026. It remains readable for historical audits but receives no new rows and its totals use the old EUR-first currency convention.

# Why deprecated
Currency normalization bugs and a duplicate-row incident in Q4 2025. All dashboards were migrated to [orders](/tables/orders.md).

# Access
Read access requires the historical-audit role from [access control](/policies/access-control.md). It is scheduled for archival to cold storage in December 2026.
""","sales, deprecated",status="deprecated")

doc("tables/customers.md","BigQuery Table","Customers","Customer master data, one row per account.","""
# Schema
| Column | Type | Description |
|---|---|---|
| customer_id | STRING | Primary key |
| email | STRING | Primary email |
| segment | STRING | smb, mid, enterprise |
| created_at | TIMESTAMP | Account creation |

# PII handling
The email column is classified as PII. In non-production environments it is masked per the [PII policy](/policies/pii-handling.md). Access to unmasked values requires the pii-reader role.

# Joins
Most fact tables join here on customer_id, including [orders](/tables/orders.md) and [subscriptions](/tables/subscriptions.md).
""","core, identity")

doc("tables/subscriptions.md","BigQuery Table","Subscriptions","Active and historical subscription records for recurring plans.","""
# Schema
| Column | Type | Description |
|---|---|---|
| subscription_id | STRING | Primary key |
| customer_id | STRING | FK to [customers](/tables/customers.md) |
| mrr_usd | NUMERIC | Monthly recurring revenue at current term |
| started_at | TIMESTAMP | Term start |
| cancelled_at | TIMESTAMP | Null while active |

# Notes
Plan changes create a new row and close the previous one; the pair shares subscription_group_id. Downgrades therefore appear as a cancellation plus a new start — metric authors must collapse by group, not by row. This table feeds [NRR](/metrics/nrr.md) and [churn rate](/metrics/churn-rate.md).
""","revenue, core")

doc("tables/events_raw.md","BigQuery Table","Events Raw","Unprocessed product event stream landed from Kafka.","""
# Overview
Append-only landing zone for client and server events. Schema is loose by design; downstream models normalize it.

# Volume and cost
Roughly 40M rows/day. It is the single largest storage line item; see the [warehouse cost runbook](/runbooks/warehouse-cost-spike.md) before adding new event types.

# Retention
Rows older than 90 days are automatically deleted per the [data retention policy](/policies/data-retention.md). If you need history beyond that window, use the modeled sessions table instead.
""","events, raw")

doc("tables/payments.md","BigQuery Table","Payments","Settled payment transactions from the payment processor.","""
# Schema
| Column | Type | Description |
|---|---|---|
| payment_id | STRING | Processor transaction id |
| order_id | STRING | FK to [orders](/tables/orders.md) |
| amount_usd | NUMERIC | Captured amount |
| method | STRING | card, ach, wallet |
| settled_at | TIMESTAMP | Settlement time |

# Webhook dependency
Rows arrive via the processor webhook. If the webhook backlog grows, this table silently under-reports revenue; the symptom and fix are described in the [payment webhook outage runbook](/runbooks/payment-webhook-outage.md).
""","revenue, finance")

doc("tables/refunds.md","BigQuery Table","Refunds","Refund and chargeback events, one row per adjustment.","""
# Schema
| Column | Type | Description |
|---|---|---|
| refund_id | STRING | Primary key |
| order_id | STRING | FK to [orders](/tables/orders.md) |
| amount_usd | NUMERIC | Positive number, subtract from revenue |
| reason | STRING | requested, chargeback, fraud |
| refunded_at | TIMESTAMP | |

# Metric impact
Revenue metrics differ in how they treat these rows: [LTV](/metrics/ltv-90d.md) subtracts them, while [NRR](/metrics/nrr.md) ignores one-time refunds by definition. Always check the metric page before assuming.
""","finance")

doc("tables/sessions.md","BigQuery Table","Sessions","Modeled user sessions derived from the raw event stream.","""
# Overview
Built nightly from [events_raw](/tables/events_raw.md) with a 30-minute inactivity cutoff. Unlike the raw table, it is retained for 3 years, making it the correct source for long-range engagement analysis.

# Schema highlights
session_id, customer_id, started_at, duration_sec, pageviews, device_class.

# Feeds
Primary input to [MAU](/metrics/mau.md) and [activation rate](/metrics/activation-rate.md).
""","events, modeled")

# ---------------- metrics (6) ----------------
doc("metrics/nrr.md","Metric","Net Revenue Retention (NRR)","Revenue retained from an existing cohort including expansion, measured monthly.","""
# Definition
For a cohort of customers active 12 months ago: current MRR divided by MRR 12 months ago, expressed as a percentage. Computed from [subscriptions](/tables/subscriptions.md) collapsed by subscription_group_id.

# Exclusions
The calculation excludes one-time refunds and usage credits entirely, and customers flagged as test accounts. Enterprise pilot accounts under 90 days old are also excluded — a frequent source of confusion when reconciling with Finance's number, which includes them.

# Owner
Finance analytics guild. Canonical query lives in the metrics repo.
""","kpi, revenue")

doc("metrics/churn-rate.md","Metric","Churn Rate","Percentage of subscribed customers who cancel in a month.","""
# Definition
Customers whose last subscription in a group reaches cancelled_at within the month, divided by customers active at month start. Source: [subscriptions](/tables/subscriptions.md).

# Exclusions
Downgrades are not churn (the group survives). Payment-failure cancellations are counted only after the 14-day dunning window expires. Test accounts excluded.

# Gotcha
Because plan changes close rows, naive row-level queries overstate this figure by roughly 3x. Use the group-collapsed view.
""","kpi, revenue")

doc("metrics/ltv-90d.md","Metric","LTV 90d","Cumulative net revenue per customer over the first 90 days.","""
# Definition
Sum of order totals from [orders](/tables/orders.md) minus adjustments from [refunds](/tables/refunds.md), grouped by customer, windowed to 90 days from first order.

# Exclusions
Cancelled orders and fraud-reason refund reversals beyond the captured amount. Shipping charges are included; taxes are not.
""","kpi, growth")

doc("metrics/activation-rate.md","Metric","Activation Rate","Share of new signups reaching the activation milestone within 14 days.","""
# Definition
A signup counts as activated when it records three sessions and one core action within 14 days of account creation. Sources: [sessions](/tables/sessions.md) and [customers](/tables/customers.md).

# Notes
The milestone definition changed in April 2026 (previously 7 days); dashboards older than that are not comparable.
""","kpi, growth")

doc("metrics/mau.md","Metric","Monthly Active Users (MAU)","Distinct customers with a qualifying session in the calendar month.","""
# Definition
Distinct customer_id in [sessions](/tables/sessions.md) with duration over 10 seconds in the month. Bot-classified device_class values are excluded.

# Reporting
Board deck uses the calendar-month figure; product dashboards use rolling 30 days. The two intentionally differ — do not "fix" one to match the other.
""","kpi, engagement")

doc("metrics/cac.md","Metric","Customer Acquisition Cost (CAC)","Blended acquisition spend per new paying customer.","""
# Definition
Marketing plus sales spend in the month divided by new paying customers from [subscriptions](/tables/subscriptions.md). Spend figures come from the finance export, not the warehouse.

# Exclusions
Brand campaigns are excluded from the numerator per the CFO's 2026 guidance; self-serve and sales-led are reported separately in the appendix.
""","kpi, finance")

# ---------------- runbooks (6) ----------------
doc("runbooks/freshness-alert.md","Playbook","Freshness Alert — Orders Pipeline","Triage steps when the orders table breaches its freshness SLA.","""
# Trigger
Fires when [orders](/tables/orders.md) lags more than 30 minutes behind expected load time.

# Steps
1. Check the ingestion job dashboard for failed runs.
2. Verify the source system API is responding.
3. If it is a source-side failure, page the partner integrations team in #data-incidents and open a SEV-3 per the [severity policy](/policies/incident-severity.md).
4. If it is an internal transform failure, escalate through PagerDuty to the pipeline on-call and treat as SEV-2 during business hours.

# After
Backfill with the standard replay job; verify row counts against the processor's daily total.
""","oncall, incident")

doc("runbooks/payment-webhook-outage.md","Playbook","Payment Webhook Outage","What to do when processor webhooks back up and payments under-report.","""
# Symptom
[payments](/tables/payments.md) row volume drops while order volume holds. Finance dashboards show revenue dipping with no product cause.

# Steps
1. Check the webhook consumer lag metric.
2. If the processor status page shows degradation, this is external: post in #finance-data and set expectations; do not page.
3. If internal, restart the consumer, then run the reconciliation job which re-pulls missed transactions for the affected window.

# Severity
Treat as SEV-2 if the gap exceeds 4 hours before month-end close, otherwise SEV-3. See [incident severity](/policies/incident-severity.md).
""","oncall, finance")

doc("runbooks/gdpr-deletion.md","Playbook","GDPR Deletion Request","End-to-end handling of a right-to-erasure request.","""
# SLA
Requests must complete within 30 days of receipt. The clock starts at ticket creation, not verification.

# Steps
1. Verify requester identity via the support tooling.
2. Run the erasure job, which removes the customer row from [customers](/tables/customers.md) and tombstones foreign keys in fact tables.
3. Raw events in [events_raw](/tables/events_raw.md) age out automatically within the 90-day window and are certified as such in the response.
4. Record completion in the compliance log.
""","compliance, privacy")

doc("runbooks/oncall-escalation.md","Playbook","On-call Escalation Path","Who gets paged, in what order, for data platform incidents.","""
# Path
Primary on-call (PagerDuty) → secondary after 15 minutes unacknowledged → engineering manager after 30. Source-system failures go to the partner integrations team instead of the pipeline rotation.

# Channels
All incidents get a thread in #data-incidents. SEV-1 additionally opens a bridge call and notifies the VP of Data per the [severity policy](/policies/incident-severity.md).
""","oncall")

doc("runbooks/warehouse-cost-spike.md","Playbook","Warehouse Cost Spike","Diagnosing a sudden increase in BigQuery spend.","""
# First checks
1. The cost dashboard, broken down by project and table.
2. Nine times out of ten the culprit is an unpartitioned scan against [events_raw](/tables/events_raw.md) — check the top queries by bytes billed.

# Remediation
Add partition filters, or move the workload to the modeled [sessions](/tables/sessions.md) table. Recurring offenders get a slot reservation review. Escalate to the platform lead if daily spend exceeds twice the 30-day median.
""","cost, oncall")

doc("runbooks/schema-migration.md","Playbook","Schema Migration Checklist","Required steps before altering a production table schema.","""
# Steps
1. Open an RFC and tag downstream owners listed in the table's doc page.
2. Dual-write for at least one week; compare row counts and checksums.
3. Update the table's knowledge page and its metric dependents in the same PR — stale docs are treated as a launch blocker.
4. Announce the cutover date in #data-announce with a 5-business-day notice.
""","process")

# ---------------- apis (5) ----------------
doc("apis/auth-api.md","API Endpoint","Auth API","Token issuance and validation for internal service-to-service calls.","""
# Endpoints
POST /v2/token issues a JWT valid for 15 minutes. POST /v2/introspect validates one.

# Notes
Tokens are scoped; the data-read scope covers warehouse query proxies. Rotation of signing keys happens quarterly and is announced in #platform. Legacy /v1/token was removed in May 2026 — see [deprecations](/apis/deprecations.md).
""","platform")

doc("apis/orders-api.md","API Endpoint","Orders API","Public REST API for order creation and lookup.","""
# Endpoints
POST /orders creates; GET /orders/{id} retrieves; GET /orders lists with cursor pagination.

# Limits
Subject to the global [rate limits](/apis/rate-limits.md). Idempotency keys are required on POST and are honored for 24 hours.

# Data flow
Writes land in the operational store and reach the analytics [orders](/tables/orders.md) table within the 15-minute load cycle.
""","product, external")

doc("apis/webhooks.md","API Endpoint","Outbound Webhooks","Event notifications Acme sends to customer endpoints.","""
# Delivery
At-least-once with exponential backoff over 24 hours; consumers must be idempotent. Signatures use HMAC-SHA256 with the per-endpoint secret.

# Failure handling
After 24 hours of failures an endpoint is auto-disabled and the account owner is emailed. Re-enable from the dashboard; missed events are replayable for 7 days.
""","product, external")

doc("apis/rate-limits.md","API Endpoint","API Rate Limits","Global and per-endpoint request limits for the public API.","""
# Defaults
Standard plans: 100 requests/second sustained, burst 200. Enterprise plans: 1,000 rps sustained, negotiated burst. The orders list endpoint is additionally capped at 20 rps per token because of its query cost.

# Responses
Exceeding a limit returns 429 with a Retry-After header. Sustained abuse triggers a 15-minute token cooldown.
""","product, external")

doc("apis/deprecations.md","Reference","API Deprecation Schedule","Currently announced deprecations and removal dates.","""
# Active deprecations
| Surface | Replacement | Removal |
|---|---|---|
| /v1/token | /v2/token | Removed May 2026 |
| XML export | JSON export | November 2026 |
| orders_legacy table | [orders](/tables/orders.md) | Archive December 2026 |

Deprecation notices run for a minimum of 6 months and are announced in the changelog and #api-announce.
""","platform, process")

# ---------------- policies (5) ----------------
doc("policies/data-retention.md","Policy","Data Retention Policy","How long each class of data is kept, and why.","""
# Schedule
| Class | Retention | Notes |
|---|---|---|
| Raw events | 90 days | auto-delete, see [events_raw](/tables/events_raw.md) |
| Modeled analytics tables | 3 years | includes [sessions](/tables/sessions.md) |
| Financial records | 7 years | statutory requirement |
| Support transcripts | 2 years | |

# Rationale
The 90-day raw window balances replay needs against storage cost and GDPR minimization. Extensions require a DPO-approved exception recorded in the compliance log.
""","compliance")

doc("policies/pii-handling.md","Policy","PII Handling Standard","Classification and masking rules for personal data in the warehouse.","""
# Classification
Email, name, phone, and IP address are PII. They may exist unmasked only in production datasets tagged pii=true.

# Masking
Non-production environments receive deterministic masking so joins still work. The [customers](/tables/customers.md) email column is the canonical example.

# Access
Unmasked reads require the pii-reader role granted per [access control](/policies/access-control.md), reviewed quarterly.
""","compliance, privacy")

doc("policies/access-control.md","Policy","Warehouse Access Control","Roles and the process for requesting them.","""
# Roles
analyst (default, masked PII), pii-reader, historical-audit (covers deprecated tables such as [orders_legacy](/tables/orders_legacy.md)), admin.

# Requesting
File an access ticket with manager approval; pii-reader additionally requires DPO sign-off. Grants expire after 12 months unless renewed. Quarterly access reviews remove dormant grants automatically.
""","compliance, security")

doc("policies/incident-severity.md","Policy","Incident Severity Levels","Definitions of SEV-1 through SEV-4 for data incidents.","""
# Levels
SEV-1: customer-facing data loss or a compliance breach; page VP of Data, open a bridge. SEV-2: revenue-reporting impact or a core pipeline down in business hours. SEV-3: degraded freshness or a partner-side failure with a workaround. SEV-4: cosmetic.

# Review
Every SEV-1 and SEV-2 gets a written postmortem within 5 business days.
""","oncall, process")

doc("policies/vendor-approval.md","Policy","Vendor Data Approval","Gate for sending company data to third-party tools.","""
# Process
Security review plus DPO privacy assessment before any warehouse data leaves for a vendor. Approved vendors and their permitted data classes live in the vendor register. Sending PII to an unapproved vendor is a SEV-1 compliance incident per [incident severity](/policies/incident-severity.md).
""","compliance, security")

# ---------------- write files ----------------
os.makedirs("corpus", exist_ok=True)
for p, content in C.items():
    fp = os.path.join("corpus", p)
    os.makedirs(os.path.dirname(fp), exist_ok=True)
    with open(fp, "w") as f: f.write(content)

# ---------------- evals ----------------
E = []
def q(question, gold, cat): E.append({"q": question, "gold": gold, "cat": cat})

# lookup (24)
q("What is the freshness SLA on the orders table?", ["tables/orders.md"], "lookup")
q("Which column joins orders to customers?", ["tables/orders.md"], "lookup")
q("Why was the legacy orders table deprecated?", ["tables/orders_legacy.md"], "lookup")
q("How long are raw product events retained?", ["tables/events_raw.md"], "lookup")
q("Which table should I use for long-range engagement analysis beyond 90 days?", ["tables/sessions.md"], "lookup")
q("What happens to the payments table when processor webhooks back up?", ["tables/payments.md"], "lookup")
q("Are refunds reflected in the orders table total_usd column?", ["tables/orders.md"], "lookup")
q("What is excluded from the NRR calculation?", ["metrics/nrr.md"], "lookup")
q("Why do naive queries overstate churn by about 3x?", ["metrics/churn-rate.md"], "lookup")
q("Does LTV 90d include shipping charges?", ["metrics/ltv-90d.md"], "lookup")
q("What counts as an activated signup?", ["metrics/activation-rate.md"], "lookup")
q("Why do the board MAU number and the product dashboard MAU differ?", ["metrics/mau.md"], "lookup")
q("Are brand campaigns included in CAC?", ["metrics/cac.md"], "lookup")
q("Who gets paged when the freshness alert is caused by the source system?", ["runbooks/freshness-alert.md"], "lookup")
q("When does a payment webhook gap become a SEV-2?", ["runbooks/payment-webhook-outage.md"], "lookup")
q("How many days do we have to complete a GDPR erasure request?", ["runbooks/gdpr-deletion.md"], "lookup")
q("After how long does an unacknowledged page escalate to the secondary?", ["runbooks/oncall-escalation.md"], "lookup")
q("What is usually the culprit in a warehouse cost spike?", ["runbooks/warehouse-cost-spike.md"], "lookup")
q("How long must you dual-write before a schema cutover?", ["runbooks/schema-migration.md"], "lookup")
q("How long is a v2 auth token valid?", ["apis/auth-api.md"], "lookup")
q("How long are idempotency keys honored on order creation?", ["apis/orders-api.md"], "lookup")
q("What is the extra rate cap on the orders list endpoint?", ["apis/rate-limits.md"], "lookup")
q("When is the XML export being removed?", ["apis/deprecations.md"], "lookup")
q("How long are financial records retained?", ["policies/data-retention.md"], "lookup")

# multi-hop (9): answer requires BOTH docs
q("A freshness alert on orders turns out to be a source-system failure — what severity is it and who is paged?", ["runbooks/freshness-alert.md","policies/incident-severity.md"], "multihop")
q("I need unmasked customer emails in staging for a debug session — what role do I need and how do I get it?", ["policies/pii-handling.md","policies/access-control.md"], "multihop")
q("Which table feeds churn rate, and what row behavior there makes churn tricky to compute?", ["metrics/churn-rate.md","tables/subscriptions.md"], "multihop")
q("How do refunds flow into LTV 90d — which table and what direction?", ["metrics/ltv-90d.md","tables/refunds.md"], "multihop")
q("An order shows in the API but not in analytics — how fast should it appear and via what path?", ["apis/orders-api.md","tables/orders.md"], "multihop")
q("For a GDPR request, why don't we manually delete raw events, and what certifies their removal?", ["runbooks/gdpr-deletion.md","tables/events_raw.md"], "multihop")
q("A query against historical 2024 orders needs which table and which access role?", ["tables/orders_legacy.md","policies/access-control.md"], "multihop")
q("Sending customer PII to an unapproved vendor — what severity is that and who must be notified?", ["policies/vendor-approval.md","policies/incident-severity.md"], "multihop")
q("MAU looks flat but sessions volume grew — which exclusion in the metric could explain it and where do sessions come from?", ["metrics/mau.md","tables/sessions.md"], "multihop")

# global (3): requires synthesis across many docs — expected to strain top-5 retrieval
q("List everything currently deprecated or scheduled for removal.", ["tables/orders_legacy.md","apis/deprecations.md","apis/auth-api.md"], "global")
q("Summarize our full data retention posture across raw, modeled, and financial data.", ["policies/data-retention.md","tables/events_raw.md","tables/sessions.md"], "global")
q("In how many different ways do refunds affect our revenue metrics?", ["tables/refunds.md","metrics/ltv-90d.md","metrics/nrr.md"], "global")

with open("evals.json","w") as f: json.dump(E, f, indent=1)
print(f"Wrote {len(C)} docs, {len(E)} eval questions "
      f"({sum(1 for e in E if e['cat']=='lookup')} lookup / "
      f"{sum(1 for e in E if e['cat']=='multihop')} multihop / "
      f"{sum(1 for e in E if e['cat']=='global')} global)")
