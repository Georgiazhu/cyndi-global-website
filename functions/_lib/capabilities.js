// Client-tier capabilities and the role -> capability table (user-permission-design.md §2.2).
//
// The server decides by capability, never by role name and never by what the page hides. Roles are
// constants in code (no per-user overrides). A customer account with no client_users row has NO role
// and therefore no capability. Cyndi admins do not use this table: they use the admin cookie and
// /api/admin/*, and cannot sign for a client (selection.confirm, mockup.approve, order.confirm).
export const CAPABILITIES = Object.freeze([
  'catalog.view',        // browse the client's product catalogue (no price, no stock)
  'catalog.download',    // product spec text download (/api/portal/download)
  'price.view',          // prices, tier prices, extra charges, order amounts
  'inventory.view',      // stock numbers (available, reserved, thresholds)
  'shortlist.view',      // projects, Showcase, selection sheets (read only, no price)
  'selection.edit',      // step 3 draft
  'selection.confirm',   // step 3 Gate 1
  'mockup.view',         // mockups, client assets, and reading their files
  'mockup.comment',
  'asset.upload',
  'mockup.approve',      // step 5 Gate 2
  'order.view',          // quotes, orders, receiving progress
  'order.place',         // Showcase cart orders
  'order.confirm',       // closes a project by hand; no client screen places orders any more (Cyndi creates them)
  'delivery.plan',       // M1 delivery orders
  'redemption.manage',   // M2/M3/M4 channels, recipient lists, invitations
  'redemption.approve',
  'reports.view',        // reports and exports
  'users.manage',        // invite, change role, deactivate, reset access
]);
export const ROLES = Object.freeze(['client_admin', 'client_buyer', 'client_designer', 'client_viewer', 'client_shared']);
// Roles an invitation or a client admin may hand out. client_shared exists only for the transitional
// shared HRT account (backfilled by migration 0020 C) and can never be granted through the UI or an invite.
export const ASSIGNABLE_ROLES = Object.freeze(['client_admin', 'client_buyer', 'client_designer', 'client_viewer']);
export const ROLE_LABELS = Object.freeze({
  client_admin: 'Client admin',
  client_buyer: 'Buyer',
  client_designer: 'Designer',
  client_viewer: 'Viewer',
  client_shared: 'Shared account (transitional)',
});
const BASE = ['catalog.view'];
export const ROLE_CAPS = Object.freeze({
  // Everything. The only role that signs documents, manages users and sees reports.
  client_admin: Object.freeze([...CAPABILITIES]),
  // Shopping-cart buyer: price and stock, no steps 1-6, no approvals.
  client_buyer: Object.freeze([...BASE, 'price.view', 'inventory.view', 'order.place']),
  // Designer: browses the project Showcase and edits the draft Shortlist (selection.edit), mockups, comments, assets. Submitting the
  // Shortlist (selection.confirm) stays with client_admin. No price, no stock.
  client_designer: Object.freeze([
    ...BASE, 'catalog.download', 'shortlist.view', 'selection.edit', 'mockup.view', 'mockup.comment', 'asset.upload',
  ]),
  // Viewer: only the shortlist (D23: no mockups). No price, no stock.
  client_viewer: Object.freeze([...BASE, 'shortlist.view']),
  // Transitional shared HRT account: exactly what it can do today (browse, price, stock, cart orders,
  // channels, approvals) plus the company projects and shortlist. No signing, no user management, no reports,
  // no mockups.
  client_shared: Object.freeze([
    ...BASE, 'price.view', 'inventory.view', 'shortlist.view', 'order.place', 'redemption.manage', 'redemption.approve',
  ]),
});
// Passed to requireClientCapability by endpoints that any active member may call (GET /api/client/me).
export const ANY_MEMBER = '*member';
const CAP_SET = new Set(CAPABILITIES);
export const isCapability = (cap) => typeof cap === 'string' && CAP_SET.has(cap);
export const isRole = (role) => typeof role === 'string' && Object.prototype.hasOwnProperty.call(ROLE_CAPS, role);
export const isAssignableRole = (role) => typeof role === 'string' && ASSIGNABLE_ROLES.includes(role);
/** Capabilities of a role as a Set. Unknown roles get an empty set (fail closed). */
export function capsForRole(role) {
  return new Set(isRole(role) ? ROLE_CAPS[role] : []);
}
/**
 * Portal tab -> capabilities of which at least one is required to show it. The page reads
 * GET /api/client/me and shows a tab when the member has one of these; the server forbids the same
 * data to everyone else (a hidden tab is a convenience, not the control). Order = navigation order
 * after the Showcase link (D25).
 */
export const TAB_CAPABILITIES = Object.freeze({
  projects: ['shortlist.view'],
  shortlist: ['shortlist.view'],
  mockups: ['mockup.view'],
  orders: ['order.view'],
  deliveries: ['redemption.manage', 'delivery.plan'],
  inventory: ['inventory.view'],
  team: ['users.manage'],
  reports: ['reports.view'],
});
/**
 * Endpoints that later slices add, with the capability each will demand (user-permission-design.md §6.4).
 * Written here so the static check and the capability tests already know them; the routes themselves
 * arrive with S3a/S3b. Format: 'METHOD /path' -> capability.
 */
export const PLANNED_ENDPOINT_CAPABILITIES = Object.freeze({
  'GET /api/client/me': ANY_MEMBER,
  'GET /api/client/shortlist': 'shortlist.view',
  'GET /api/client/picking': 'selection.edit', // the Showcase bar / project picker: draft projects whose list is published
  'PUT /api/client/projects/:no/selection': 'selection.edit',
  'GET /api/client/product-requests': 'selection.edit', // Catalog: open projects and pending "Ask Cyndi to add to a project" requests
  'POST /api/client/product-requests': 'selection.edit',
  'POST /api/client/projects/:no/selection/confirm': 'selection.confirm',
  'POST /api/client/projects/:no/selection/reopen': 'selection.edit',
  // S3a wiring: the project Showcase read also needs shortlist.view (checked in the handler). Projects are created by Cyndi only:
  // POST /api/client/projects answers 410 and needs no capability.
  'GET /api/client/projects/:no/showcase': 'catalog.view',
  'GET /api/client/projects': 'shortlist.view',
  'GET /api/client/projects/:no': 'shortlist.view',
  'GET /api/client/projects/:no/orders': 'shortlist.view', // status for every member; lines with order.view; amounts with order.view + price.view
  'GET /api/client/order-history': 'order.view', // the user menu Order history: legacy Catalog orders of the company; amounts also need price.view
  'GET /api/client/mockups': 'mockup.view',
  'GET /api/client/mockup-files/:id': 'mockup.view',
  'POST /api/client/mockups/:id/comments': 'mockup.comment',
  'POST /api/client/projects/:no/assets': 'asset.upload',
  'POST /api/client/mockups/:id/approve': 'mockup.approve',
  'POST /api/client/mockups/:id/return': 'mockup.approve',
  'GET /api/client/users': 'users.manage',
  'POST /api/client/users': 'users.manage',
});
