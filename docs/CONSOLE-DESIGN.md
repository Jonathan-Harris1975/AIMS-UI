# One workspace design contract

The shared baseline is [Headend design contract](HEADEND-DESIGN.md), maintained
identically in HIVE-UI and AIMS-UI. This document records AIMS-specific ownership.

The console is an operator workspace, not a collection of dashboards. Its existing
AIMS tokens match HIVE: restrained navy surfaces, cyan for interaction and focus,
warm amber/red/green for attention and verified outcomes. Use the shared 4px
spacing scale, 6–8px surfaces, sans-serif text and monospace for numerical data.
The studio-console three-lens indicator uses a fixed red–amber–green order:
red for failure/critical priority, amber for attention/high or medium priority,
green only for actual positive outcomes. An unlit indicator means informational,
ordinary/deferred or unknown; its text gives the exact state. Configuration
is not evidence of operational health. Keep color-independent visible captions.

## Page ownership

| Surface | Authoritative content |
| --- | --- |
| Overview | Compact current queue exception roll-up and links into the actual work. No per-channel settings detail. |
| Unified inbox | All conversation records and shared filter controls. DMs / Comments are scoped views of that same queue, not separate copies. |
| Conversation | Selected thread, evidence, approvals and applicable actions. |
| Mail | Manual mailboxes outside automation. |
| Outreach | Guest Article and Book Feature configuration, guardrails and delivery evidence. |
| Approvals | Actionable approval records and decisions. |
| Workflows | Workflow inventory and execution controls. |
| Analytics | Measured window, response/outcome counters and reported worker health. |
| Intelligence | Learning evidence, competence, safety controls and shadow governance. |
| Settings | Identity, access and channel configuration. |

Overview counts and scoped queue views are intentional navigational summaries:
the source record stays authoritative on its own page. Embedded navigation in
HIVE keeps the same hierarchy; do not mirror HIVE ecosystem-wide controls in AIMS.

## Exception-first layout and density

Overview puts the loaded overdue and pending-review counts first, then the
highest-priority unresolved queue exceptions. Resolved and archived records
are not current exceptions. Blocked and quarantined records take priority;
configuration monitoring remains explicitly a configuration snapshot.
Workflows puts failure, pending and unknown states before routine states.
Only positive terminal evidence goes into expandable completed records.
Analytics shows the observed worker status before historical drilldowns;
non-healthy or unknown evidence is expanded and historical reports stay accessible.
Intelligence starts with governed safety controls rather than historical counts.
Page actions share the compact header pattern and a minimum 44px touch target
on phones. Two-column KPI cells wrap at 320px without reducing text size.
