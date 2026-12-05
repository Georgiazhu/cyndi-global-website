// Fixture for the steps 4-5 tests (tests/mockups.test.mjs and later the endpoint tests): a project of client A with a published
// Showcase and a CONFIRMED selection sheet, so every product of the sheet already has its `todo` mockup (made by confirmSheet).
// Needs Node >= 22.5 (node:sqlite). Every name and id below is made up.
import { capsForRole } from '../../functions/_lib/capabilities.js';
import {
  addLine, confirmSheet, createProject, ensureDraftSheet, getProjectSelection, publishShowcase, setShowcaseItems,
} from '../../functions/_lib/selection.js';
import { approveMockup, submitMockup, uploadMockupFile } from '../../functions/_lib/mockups.js';
import { A_ADMIN, B_ADMIN, CLIENT_A, CLIENT_B, CYNDI, selWorld } from './selection-fixture.mjs';

export { CLIENT_A, CLIENT_B, CYNDI };
// Accounts of tenancy-fixture: 6 admin-a, 7 designer-a, 8 viewer-a, 9 buyer-a (client 7); 10 admin-b, 11 viewer-b (client 8).
export const ADMIN_A = A_ADMIN;
export const DESIGNER_A = { kind: 'client_user', id: '7' };
export const VIEWER_A = { kind: 'client_user', id: '8' };
export const BUYER_A = { kind: 'client_user', id: '9' };
export const ADMIN_B = B_ADMIN;
export const VIEWER_B = { kind: 'client_user', id: '11' };
export const caps = (role) => capsForRole(role);

/** A client-tier call: who + what the membership allows + which client. Spread into the function arguments. */
export const asClient = (who, role, clientId = CLIENT_A) => ({ actor: who, caps: caps(role), clientId });
export const asAdminA = () => asClient(ADMIN_A, 'client_admin');
export const asDesignerA = () => asClient(DESIGNER_A, 'client_designer');
export const asViewerA = () => asClient(VIEWER_A, 'client_viewer');
export const asBuyerA = () => asClient(BUYER_A, 'client_buyer');
export const asAdminB = () => asClient(ADMIN_B, 'client_admin', CLIENT_B);
export const asCyndi = (extra = {}) => ({ actor: CYNDI, ...extra });

// ---- images (the leading bytes decide; the rest is filler that differs per `n` so every file has its own sha-256) ----------
const fill = (head, n, size) => {
  const out = new Uint8Array(size);
  out.set(head);
  for (let i = head.length; i < size; i += 1) out[i] = (i * 31 + n * 7) & 0xff;
  return out;
};
export const png = (n = 1, size = 64) => fill([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], n, size);
export const jpeg = (n = 1, size = 64) => fill([0xff, 0xd8, 0xff, 0xe0], n, size);
export const webp = (n = 1, size = 64) => {
  const out = fill([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50], n, size);
  return out;
};
export const bytesOf = (text) => new TextEncoder().encode(text);
export const SVG = bytesOf('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(1)</script></svg>');
export const GIF = bytesOf('GIF89a\u0001\u0000\u0001\u0000');
export const PDF = bytesOf('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n');
export const FAKE_PNG_TEXT = bytesOf('this is a text file that was named logo.png');

/** In-memory stand-in for the R2 binding (put / delete / get). `failPut` makes put() throw. */
export function fakeBucket({ failPut = false } = {}) {
  const store = new Map();
  return {
    store,
    async put(key, data, options) {
      if (failPut) throw new Error('R2 is down (test)');
      store.set(key, { bytes: new Uint8Array(data), options });
      return { key };
    },
    async delete(key) { store.delete(key); },
    async get(key) { return store.get(key) || null; },
    keys: () => [...store.keys()],
  };
}

/**
 * Client A, project with a published Showcase of p1, p2, p3, p5 (p6 has a colour without an id, p7 is not offered), the selection
 * CONFIRMED with: p1 black S x10, p3 x5, p5 red x3 and p5 blue x2 => three products => three `todo` mockups (made by confirmSheet).
 * `world` options go to selSqlite (D: false = no 0021b triggers, E: true = install 0021c).
 */
export async function mockupWorld({ world = {}, confirm = true, now } = {}) {
  const w = selWorld({ F: true, G: !!world.E, ...world }); // 0022 is installed like the owner pastes it; G (triggers) goes with 0021c
  const bucket = fakeBucket();
  const created = await createProject(w.db, { clientId: CLIENT_A, userId: '6', createdBy: 'Admin A', fields: { title: 'Autumn kit' } });
  const projectNo = created.projectNo;
  await setShowcaseItems(w.db, { projectNo, actor: CYNDI, items: ['p1', 'p2', 'p3', 'p5'].map((productId) => ({ productId })) });
  await publishShowcase(w.db, { projectNo, actor: CYNDI });
  const out = { ...w, projectNo, bucket };
  await ensureDraftSheet(w.db, { clientId: CLIENT_A, projectNo, actor: ADMIN_A });
  await addLine(w.db, { clientId: CLIENT_A, projectNo, actor: ADMIN_A, productId: 'p1', colorId: 'blk', size: 'S', qty: 10, note: 'for the team' });
  await addLine(w.db, { clientId: CLIENT_A, projectNo, actor: ADMIN_A, productId: 'p3', qty: 5 });
  await addLine(w.db, { clientId: CLIENT_A, projectNo, actor: ADMIN_A, productId: 'p5', colorId: 'red', qty: 3 });
  await addLine(w.db, { clientId: CLIENT_A, projectNo, actor: ADMIN_A, productId: 'p5', colorId: 'blu', qty: 2 });
  if (confirm) out.confirmed = await confirmNow(out, now ? { now } : {});
  return out;
}
export const sheetOf = async (w) => (await getProjectSelection(w.db, { clientId: CLIENT_A, projectNo: w.projectNo })).sheet;
/** Confirm the draft as client A's admin, with whatever the tab would send (the current revision and hash). */
export async function confirmNow(w, extra = {}) {
  const sheet = await sheetOf(w);
  return confirmSheet(w.db, { clientId: CLIENT_A, projectNo: w.projectNo, actor: ADMIN_A, expectedRevision: sheet.revision, expectedHash: sheet.contentHash, ...extra });
}
/** { productId: mockupId } of the LIVE (non-void) mockups of the project. */
export const mockupIds = (w) => Object.fromEntries(w.sqlite.prepare("SELECT product_id, id FROM mockups WHERE project_no = ? AND status <> 'void' ORDER BY product_id").all(w.projectNo)
  .map((r) => [r.product_id, Number(r.id)]));
export const mockupRow = (w, id) => w.sqlite.prepare('SELECT * FROM mockups WHERE id = ?').get(id);
export const phaseOf = (w) => w.sqlite.prepare('SELECT phase, stage FROM client_projects WHERE project_no = ?').get(w.projectNo).phase;

/** Cyndi uploads one file and submits: returns { round, contentHash }. */
export async function submitDesign(w, mockupId, { n = 1, files = 1, now } = {}) {
  for (let i = 0; i < files; i += 1) await uploadMockupFile(w.db, { ...asCyndi(), bucket: w.bucket, mockupId, bytes: png(n * 10 + i), label: `view ${i + 1}`, ...(now ? { now } : {}) });
  const done = await submitMockup(w.db, { ...asCyndi(), mockupId, ...(now ? { now } : {}) });
  return { round: done.mockup.round, contentHash: done.mockup.contentHash };
}
/** Submit and then approve as client A's admin. */
export async function designAndApprove(w, mockupId, opts = {}) {
  const { round, contentHash } = await submitDesign(w, mockupId, opts);
  return approveMockup(w.db, { ...asAdminA(), mockupId, round, contentHash, ...(opts.now ? { now: opts.now } : {}) });
}
export const count = (sqlite, table, where = '1=1', ...binds) => sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).get(...binds).n;
export const rows = (sqlite, sql, ...binds) => sqlite.prepare(sql).all(...binds).map((r) => ({ ...r }));
