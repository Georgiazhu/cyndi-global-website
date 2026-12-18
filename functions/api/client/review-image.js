import { authErrorResponse, requireClientCapability } from '../../_lib/client-auth.js';
import { reviewImage } from '../../_lib/review-staging.js';
export async function onRequestGet({request,env}){
  let ctx;
  try { ctx=await requireClientCapability(request,env,'mockup.view'); }
  catch(e){return authErrorResponse(e);}
  return reviewImage(env,new URL(request.url),{clientId:ctx.clientId,caps:ctx.caps});
}
