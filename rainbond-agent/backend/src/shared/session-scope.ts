/**
 * Shared identifier used as `tenant_id` for every persisted session, run,
 * event and approval, regardless of which Rainbond team the calling user
 * is currently viewing.
 *
 * Rationale: copilot conversations follow the user, not the team. The
 * UNIQUE(tenant_id, user_id) constraint in copilot_session still applies,
 * so this constant collapses session uniqueness down to UNIQUE(user_id)
 * in practice — exactly the "one shared session per user across all
 * teams" model agreed at the product level.
 *
 * Real team affinity remains available via:
 *  - actor.tenantName / actor.regionName (display, audit, debug logs)
 *  - the Authorization / Cookie / x-team-name headers forwarded to MCP
 *  - the per-request `context` payload (team_name, region_name, ...)
 *    which the LLM sees as "## Current Session Context"
 *
 * Do NOT introduce code paths that derive session scope from team again
 * without first migrating existing rows.
 */
export const SHARED_SESSION_TENANT_ID = "shared";
