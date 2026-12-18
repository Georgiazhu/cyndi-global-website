// Records a prior offline approval only. No session delegation or purchase.
import { json } from '../../_lib/auth.js';
import { requireCyndiAdmin, authErrorResponse, CLIENT_NO_STORE } from '../../_lib/client-auth.js';
import { sameOriginOk } from '../../_lib/public-guard.js';
import { MOCKUP_RATE, mockupThrottle } from '../../_lib/mockup-http.js';
import { recordApproval } from '../../_lib/record-approval.js';
const reply=(data,status=200)=>json(data,status,CLIENT_NO_STORE);

export async function onRequestPost({request,env}) {
  let staff;
  try { staff=await requireCyndiAdmin(request,env); } catch(e){return authErrorResponse(e);}
  if(!request.headers.get('Origin') || !sameOriginOk(request))return reply({error:'Use the admin site.'},403);
  if(!/^multipart\/form-data\s*;/i.test(request.headers.get('Content-Type')||''))return reply({error:'Choose the files.'},415);
  const size=Number(request.headers.get('Content-Length'));
  if(!Number.isSafeInteger(size)||size<1||size>12*1024*1024)return reply({error:'Upload a package under 12 MB.'},413);
  const limited=await mockupThrottle(env,request,'mockup-admin-upload',MOCKUP_RATE.adminUpload,staff.username,CLIENT_NO_STORE);
  if(limited)return limited;
  let form, manifest;
  try {
    form=await request.formData();
    const raw=form.get('manifest');
    if(form.get('attested')!=='yes'||typeof raw!=='string'||raw.length>65536)throw new Error();
    manifest=JSON.parse(raw);
  } catch {return reply({error:'Include the selection file and confirm the prior approval.'},400);}
  try {return reply(await recordApproval(env,manifest,form,staff.username));}
  catch(e){
    if(e?.invalidApproval)return reply({error:e.message},409);
    const kind=/constraint/i.test(e?.message)?'Workflow validation failed':/no such table|no such column/i.test(e?.message)?'Schema unavailable':'Could not verify the import';
    return reply({error:kind+'. Review the project before retrying.'},409);
  }
}
