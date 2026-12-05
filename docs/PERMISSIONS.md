# Permissions Matrix

## Roles
- System roles: `user`, `platform_admin` (legacy `admin` treated as platform admin during migration compatibility).
- Neighborhood membership roles: `neighbor`, `neighborhood_admin`.
- Group membership roles: `group_member`, `group_admin`.

## Scope Rules
- All domain data is neighborhood-scoped.
- Server-side checks are mandatory in services for both reads and mutations.
- Client-provided neighborhood identifiers are validated against actor permissions.
- Post reads honor the selected neighborhood even for platform admins: lists, totals, recent posts, and detail reads must not include another neighborhood's posts. Platform admins can still read across neighborhoods when no neighborhood context is selected.
- Resident neighborhood access is derived from active group membership in that neighborhood.
- A standalone active `neighbor` membership is not sufficient resident access if the user has no active groups in that neighborhood.

## Platform Admin
- Create/update/delete neighborhoods.
- Manage global users (profile, role, status).
- Full CRUD across groups, polls, fundraising, funds, events, posts.
- Full CRUD across resources, reservations, and administrative blocks.
- Full invite management across groups.
- Assign/revoke neighborhood admin memberships.

## Neighborhood Admin
- CRUD for groups, polls, fundraising campaigns, funds, resources, events, and posts only in authorized neighborhoods.
- Create and manage multiple named funds in their neighborhoods.
- Create charge templates and charge periods, confirm/reject fund payments, and record fund movements.
- Create and manage resource definitions, weekly availability, rules, and blackout windows in their neighborhoods.
- Manage group memberships and group roles in neighborhood groups.
- Manage group invites in neighborhood groups.
- Review (read, approve, reject) group access requests across all groups in their neighborhood, including the neighborhood-wide requests screen and its aggregate counts.
- Manage neighborhood membership role/status in their neighborhood.
- Cannot create neighborhoods.
- Cannot assign `platform_admin` role.
- May retain neighborhood access without belonging to any group in that neighborhood.

## Neighbor
- Read own neighborhood/group dashboard data only while holding at least one active group membership in that neighborhood.
- Submit group access requests for their own account while signed in.
- Read and cancel only their own access requests.
- Vote for own groups in active polls.
- Submit own group contributions while a campaign is open; delete only their own still-submitted contributions, with a concurrent confirmation preventing deletion.
- Read neighborhood fund balances, confirmed movements, and group-level paid/unpaid status in authorized neighborhoods.
- Read individual fund payment details only for their own active groups; the neighborhood-wide group dues board does not expose other groups' payment submissions.
- Submit fund payments only for their own active groups.
- Browse resources and create/cancel reservations only for their own active groups in authorized neighborhoods; shared calendars expose other groups' reservations as anonymous busy slots.
- Discover requestable groups by name before membership approval without receiving group street addresses.
- Update own profile.
- Cannot access `/admin/*` or `/platform/*`.
- A synchronized `neighbor` neighborhood membership may exist in storage, but it does not independently grant resident access.

## Group Admin
- Manage their own group details, members, and group roles.
- Create, resend, and cancel invites for their own group.
- Review, approve, and reject access requests for their own group.
- Can leave their own group if at least one other active `group_admin` remains.
- No elevated cross-neighborhood privileges.

## Group Member
- Read-only access for their own group.
- Can view and respond only to invites addressed to their own account email.
- Can leave their own active group membership.
- No group management privileges.

## Required Server Checks
- Membership validation before dashboard/group read.
- Neighborhood authorization before neighborhood-scoped mutations.
- Resident neighborhood checks must require an active group membership in the target neighborhood unless the actor is `neighborhood_admin` or `platform_admin`.
- Cross-neighborhood consistency checks:
  - vote: poll neighborhood must match group neighborhood
  - contribution: campaign neighborhood must match group neighborhood
  - fund charge template/period/movement: fund neighborhood must match the authorized neighborhood
  - fund payment: fund, group, charge period, and allocation rows must belong to the same neighborhood and fund; confirming a payment and waiving its charge are serialized, and a charge with credited payments cannot be waived
  - fund period read: a resident may see the neighborhood group dues board, but payment submission details must be filtered to the resident's own active groups
  - resource reservation: resource neighborhood must match group neighborhood, the actor must be an active group member, and the reservation must pass availability/quota/block validation, including configured turnover buffers; creation must be serialized per resource to prevent concurrent overbooking
  - resource calendar read: neighborhood/platform admins may see all reservation details; residents may see details for their own active groups and only anonymous busy slots for other groups
  - resource block: resource block neighborhood must match the resource neighborhood and only admins within scope may create, update, or remove it
  - invite: group invite neighborhood must match the target group neighborhood, invite acceptance must require an email match with an active signed-in user, and the user plus neighborhood must remain active when membership is finalized
  - access request create: target group must belong to an active neighborhood, requester must be authenticated, and request creation must not create access directly
  - access request discovery: pre-membership group lookup returns only the group identifier and name, not the group's street address
  - access request review: only group/neighborhood/platform managers within scope may approve or reject, and approval must activate group membership plus synchronized resident neighborhood membership only while the requester and neighborhood remain active
  - access request neighborhood read: the neighborhood-wide request listing and its aggregate counts require an active `neighborhood_admin` membership for that specific neighborhood (or platform admin)
  - leave group: the actor may only leave their own active membership, and the final active `group_admin` in a group cannot leave
  - platform admin removal: the final active platform admin (`platform_admin` or legacy `admin`) cannot be demoted to `user` or deactivated
  - neighborhood admin removal: the final active `neighborhood_admin` in a neighborhood cannot be demoted to `neighbor`, deactivated, or removed
- tRPC routers must map `ServiceError` only; never leak raw errors.
