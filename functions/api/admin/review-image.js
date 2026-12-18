import { authErrorResponse, requireCyndiAdmin } from '../../_lib/client-auth.js';
import { reviewImage } from '../../_lib/review-staging.js';
export async function onRequestGet({request,env}){
  try {await requireCyndiAdmin(request,env);}
  catch(e){return authErrorResponse(e);}
  return reviewImage(env,new URL(request.url),{admin:true});
}
