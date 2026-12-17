import { json } from '../../_lib/auth.js';
import { CLIENT_NO_STORE, authErrorResponse, requireCyndiAdmin } from '../../_lib/client-auth.js';
import { sameOriginOk } from '../../_lib/public-guard.js';
import { importPlacedOrder } from '../../_lib/offline-import.js';

export async function onRequestPost({request,env}){
  const reply=(data,status=200)=>json(data,status,CLIENT_NO_STORE);
  let staff;
  try {staff=await requireCyndiAdmin(request,env);} catch(e){return authErrorResponse(e);}
  if(!sameOriginOk(request)||!request.headers.get('Origin'))return reply({error:'Use the admin site.'},403);
  if(!request.headers.get('Content-Type')?.startsWith('application/json'))return reply({error:'Send JSON.'},415);
  const raw=await request.text();
  if(raw.length>128*1024)return reply({error:'Order too large.'},413);
  let body;try{body=JSON.parse(raw);}catch{return reply({error:'Invalid JSON.'},400);}
  try{return reply(await importPlacedOrder(env.DB,body,staff.username));}
  catch(e){
    if(e?.show)return reply({error:e.message},e.status);
    if(e?.code==='INVALID_FILES')return reply({error:'Recheck the files for this project.'},400);
    const kind=/batch_guard/.test(e.message)?'Project changed or no longer empty':/UNIQUE/.test(e.message)?'Number in use':/foreign key/i.test(e.message)?'Missing reference':/no such column/i.test(e.message)?'Column missing':/no such table/i.test(e.message)?'Table missing':'Record validation failed';
    return reply({error:kind+'. Review the project before retrying.'},409);
  }
}
