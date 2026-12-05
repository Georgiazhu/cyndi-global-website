// GET /api/portal/project — 当前登录客户读取自己的项目三阶段进度（只读）。
// P2：需要能力 shortlist.view（暂留，S6 删除）。portal_projects 是按账号（customer_id）一行的旧表，读的永远是调用者自己的行。
import { json } from '../../_lib/auth.js';
import { CLIENT_NO_STORE, authErrorResponse, requireClientCapability } from '../../_lib/client-auth.js';
import { getProjectForCustomer } from '../../_lib/portal.js';
import { withDbTiming } from '../../_lib/db-timing.js';
export async function onRequestGet(reqCtx) {
  return withDbTiming(reqCtx, async ({ request, env }) => {
  let ctx;
  try {
    ctx = await requireClientCapability(request, env, 'shortlist.view');
  } catch (e) {
    return authErrorResponse(e, CLIENT_NO_STORE);
  }
  const cors = CLIENT_NO_STORE;
  try {
    const project = await getProjectForCustomer(env.DB, ctx.customer.id);
    return json({ project }, 200, cors);
  } catch (e) {
    console.error('portal project:', e?.message);
    return json({ error: 'Could not load project' }, 500, cors);
  }
  });
}
