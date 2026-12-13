// /api/admin/projects — Admin console for the customer-facing client_projects.
//  GET  -> { projects, customers, showcase:{categories,products} }
//  POST -> { action, ... } actions:
//     createProject         { customerId, title, brief, deliveryCity?, categories?, qtyEstimate?, neededBy?, budgetNote? }  the ONLY way a project is created
//                           (phase BRIEF, company of the account; 409 PROJECT_NO_CLIENT when the account has no company)
//     publishMockups        retired, always 410 USE_MOCKUPS_TAB (the Mockups tab replaces it)
//     createOrder           retired, always 410 USE_CLIENT_CONFIRM (the old free-form create stays impossible)
//     previewClientOrder    read-only: can the order be created now, and the approved Shortlist products with colours, sizes and tier prices
//     createOrderForClient  { projectNo, items:[{productId,colorId,size,qty,note?}], unitPrices?:[{productId,unitPrice}] }  Cyndi creates the order on behalf
//                           of the client under Gate 1 and Gate 2 (same path as the client's order); the amount is an estimate until a final price is accepted
//     updateOrderPricing    { orderNo, lines:[{index,setupFee,printFee,decoration}], expectedVersion? }  fees of the working copy, one guarded batch with an audit row
//                           (409 PRICE_ACCEPTED once accepted, 409 STALE_VERSION when the order changed meanwhile)
//     sendFinalPrice        { orderNo, shippingCharge, expectedVersion? }  freezes the fees and shipping as an offer for the client admin to accept
//                           (revise and resend until accepted; every offer is kept)
//     deleteProject         { projectNo }
// Everything published here is written to the same rows the client portal reads.
// S3a wiring (D30, D26): the old per-account showcase pool is retired, so the actions saveCustomerShowcase and resetCustomerShowcase are
// gone (400 Unknown action), as are publishShortlist and setStage (the project Showcase and the client's selection sheet replace them:
// /api/admin/projects/:no/showcase, /selection). `showcase` / `catalog` in GET list only the products of the selected customer's OWN
// company (never another company's); `pool` is always null. The table client_showcase_pools and its rows are not touched.
import { getAdminSecret, isAuthenticated, json, readSession } from '../../_lib/auth.js';
import {
  listAdminProjects, adminCreateProject,
  adminCreateOrder, adminCreateOrderForClient, adminCompleteProject, adminPreviewClientOrder, adminDeleteProject, adminUpdateProject, adminUpdateOrderPricing,
} from '../../_lib/dashboard.js';
import { clientIdOfMember } from '../../_lib/client-scope.js';
import { listOffers, sendFinalPrice } from '../../_lib/order-pricing.js';
import { withDbTiming } from '../../_lib/db-timing.js';
import { sameOriginOk } from '../../_lib/public-guard.js';

const NO_STORE = { 'Cache-Control': 'no-store', Vary: 'Cookie' };
const reply = (data, status = 200) => json(data, status, NO_STORE);

async function gate(request, env) {
  if (!env.DB) return { error: reply({ error: 'Database binding is not configured' }, 503) };
  const secret = await getAdminSecret(env);
  if (!await isAuthenticated(request, secret)) return { error: reply({ error: 'Unauthorized' }, 401) };
  return {};
}

async function customers(db) {
  const res = await db.prepare(
    `SELECT c.id, c.email, c.display_name, c.username, c.status, c.client_id, cl.name AS client_name
       FROM customers c LEFT JOIN clients cl ON c.client_id = cl.id
      ORDER BY c.id DESC LIMIT 500`
  ).all();
  return (res.results || []).map((c) => ({
    id: c.id, email: c.email, name: c.display_name || c.username || c.email,
    status: c.status, client: c.client_name || '', clientId: c.client_id == null ? null : Number(c.client_id), // clientId: the project page's "all projects of this client"
  }));
}

/**
 * The catalogue of ONE company: the company of the given customer account (membership row). Without a customer, or for an account
 * that has no company, the lists are empty: this endpoint no longer lists products of every company (D30). The product picker of a
 * project is its Showcase list (GET /api/admin/projects/:no/showcase).
 */
async function showcase(db, customerId) {
  let categories = [], products = [];
  const clientId = customerId ? await clientIdOfMember(db, customerId) : null;
  if (clientId == null) return { categories, products };
  try {
    const c = await db.prepare('SELECT id, name, sort FROM showcase_categories WHERE client_id = ?1 ORDER BY sort ASC, name ASC').bind(clientId).all();
    categories = (c.results || []).map((x) => ({ id: x.id, name: x.name }));
  } catch {}
  try {
    const p = await db.prepare(`SELECT id, category_id, sku, name, image, colors_json, sizes_json, pricing_json, sort
      FROM showcase_products WHERE client_id = ?1 ORDER BY sort ASC, name ASC`).bind(clientId).all();
    products = (p.results || []).map((x) => {
      let price = 0;
      let pricing = [];
      try {
        const arr = JSON.parse(x.pricing_json || '[]');
        if (Array.isArray(arr)) {
          pricing = arr;
          if (arr.length) price = Number(arr[0].price) || 0;
        }
      } catch {}
      let colors = [], sizes = [];
      try { colors = JSON.parse(x.colors_json || '[]'); } catch {}
      try { sizes = JSON.parse(x.sizes_json || '[]'); } catch {}
      return {
        id: x.id, categoryId: x.category_id, sku: x.sku || x.id, name: x.name,
        image: x.image || '', price, pricing,
        colors: Array.isArray(colors) ? colors : [],
        sizes: Array.isArray(sizes) ? sizes : [],
      };
    });
  } catch {}
  return { categories, products };
}

async function handleGet({ request, env }) {
  const g = await gate(request, env);
  if (g.error) return g.error;
  try {
    const customerId = new URL(request.url).searchParams.get('customerId') || '';
    const [projects, cust, sc] = await Promise.all([
      listAdminProjects(env.DB), customers(env.DB), showcase(env.DB, customerId),
    ]);
    return reply({ projects, customers: cust, showcase: sc, catalog: sc, pool: null, poolCustomerId: customerId });
  } catch (e) {
    console.error('admin projects GET:', e?.message);
    return reply({ error: 'Could not load projects' }, 500);
  }
}

async function handlePost({ request, env }) {
  const g = await gate(request, env);
  if (g.error) return g.error;
  if (!sameOriginOk(request)) return reply({ error: 'Cross-origin request refused', code: 'CROSS_ORIGIN' }, 403);
  let body;
  try { body = await request.json(); } catch { return reply({ error: 'Invalid JSON body' }, 400); }
  const action = String(body?.action || '');
  try {
    const sessionUser = (await readSession(request, await getAdminSecret(env)))?.username || 'admin';
    // Customer-visible activity should identify the company, never an internal login.
    const who = 'Cyndi Global';
    let out;
    switch (action) {
      case 'createProject': {
        const cust = await env.DB.prepare('SELECT id, email FROM customers WHERE id = ?1').bind(Number(body.customerId) || 0).first();
        if (!cust) return reply({ error: 'Customer not found' }, 404);
        out = await adminCreateProject(env.DB, cust, body, who, sessionUser);
        break;
      }
      case 'publishMockups': {
        // Retired: designs are uploaded and submitted in the Mockups tab (/api/admin/mockups/:id/files, /submit); the client approves there.
        return reply({ error: 'Designs are uploaded in the Mockups tab now', code: 'USE_MOCKUPS_TAB' }, 410);
      }
      case 'updateProject': {
        if (!body.projectNo) return reply({ error: 'projectNo is required' }, 400);
        out = await adminUpdateProject(env.DB, body.projectNo, body, who);
        break;
      }
      case 'createOrder': {
        if (!body.projectNo) return reply({ error: 'projectNo is required' }, 400);
        out = await adminCreateOrder(env.DB, body.projectNo, body.items, who, body.channel);
        break;
      }
      case 'previewClientOrder': {
        // Read-only: the checks of the order step (Gate 1, Gate 2, phase) and the lines of the confirmed selection for the admin dialog.
        if (!body.projectNo) return reply({ error: 'projectNo is required' }, 400);
        out = await adminPreviewClientOrder(env.DB, body.projectNo);
        break;
      }
      case 'createOrderForClient': {
        // Cyndi creates the order on behalf of the client: the same gated path as the client's confirmOrder. Only projectNo and the unit prices are read.
        if (!body.projectNo) return reply({ error: 'projectNo is required' }, 400);
        out = await adminCreateOrderForClient(env.DB, body.projectNo, body.unitPrices, sessionUser, body.items);
        break;
      }
      case 'completeProject': {
        // Cyndi closes the project by hand (same rules as the client admin's "Mark project as completed").
        if (!body.projectNo) return reply({ error: 'projectNo is required' }, 400);
        out = await adminCompleteProject(env.DB, body.projectNo, sessionUser);
        break;
      }
      case 'updateOrderPricing': {
        if (!body.orderNo) return reply({ error: 'orderNo is required' }, 400);
        out = await adminUpdateOrderPricing(env.DB, body.orderNo, body.lines, who, { actorId: sessionUser, expectedVersion: body.expectedVersion });
        break;
      }
      case 'sendFinalPrice': {
        if (!body.orderNo) return reply({ error: 'orderNo is required' }, 400);
        out = await sendFinalPrice(env.DB, { orderNo: String(body.orderNo), shippingCharge: body.shippingCharge, expectedVersion: body.expectedVersion,
          actor: { kind: 'cyndi_admin', id: sessionUser }, actorName: who });
        break;
      }
      case 'orderOffers': {
        if (!body.orderNo) return reply({ error: 'orderNo is required' }, 400);
        out = { offers: await listOffers(env.DB, String(body.orderNo)) };
        break;
      }
      case 'deleteProject': {
        if (!body.projectNo) return reply({ error: 'projectNo is required' }, 400);
        out = await adminDeleteProject(env.DB, body.projectNo, who, sessionUser);
        break;
      }
      default:
        return reply({ error: 'Unknown action' }, 400);
    }
    console.log(`admin projects: ${action} by ${sessionUser}`);
    return reply({ ok: true, ...out });
  } catch (e) {
    const status = Number(e?.status) || 500;
    if (status >= 500) console.error('admin projects POST:', e?.message);
    return reply({ error: e?.message || 'Could not save change', code: e?.code || undefined, ...(typeof (e?.details?.field ?? e?.field) === 'string' ? { field: String(e.details?.field ?? e.field).slice(0, 40) } : {}) }, status);
  }
}

export const onRequestGet = (ctx) => withDbTiming(ctx, handleGet);
export const onRequestPost = (ctx) => withDbTiming(ctx, handlePost);
