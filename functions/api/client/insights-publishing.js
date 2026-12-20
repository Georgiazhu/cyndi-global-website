// Deployment-time validation of fixed sealed files. Never accepts a path, cookie or key,
// and returns only a readiness result, never any research content.
import { envelope } from '../../_lib/insights-release.js';
const unbase64 = text => Uint8Array.from(atob(text), char => char.charCodeAt(0));
async function openKey(db) {
  const encoded = await db.prepare('SELECT private_pkcs8 FROM portal_insights_keys WHERE id=1').first('private_pkcs8');
  const recipient = await crypto.subtle.importKey(
    'pkcs8', unbase64(encoded), {name:'RSA-OAEP', hash:'SHA-256'}, false, ['unwrapKey']
  );
  return crypto.subtle.unwrapKey('raw', unbase64(envelope), recipient, 'RSA-OAEP', 'AES-GCM', false, ['decrypt']);
}


export async function onRequestGet({request,env}){
 const headers={'Cache-Control':'no-store','Content-Type':'text/plain; charset=utf-8'};
 const check = async () => {
   const key=await openKey(env.DB);
   for (const asset of ['gallery.json','voices.json','p-0.webp','img-1507.webp']) {
     const r=await env.ASSETS.fetch(new Request(new URL('/portal/research/'+asset+'.bin',request.url)));
     if(!r.ok)return false;
     const box=new Uint8Array(await r.arrayBuffer());
     const plain=await crypto.subtle.decrypt({name:'AES-GCM',iv:box.subarray(0,12),additionalData:new TextEncoder().encode('HRT/'+asset)},key,box.subarray(12));
     if (asset.endsWith('json')) {
       const data=JSON.parse(new TextDecoder().decode(plain));
       if(!(data.items||data).length)return false;
     } else if (new TextDecoder().decode(plain.slice(8,12))!=='WEBP')return false;
   }
   return true;
 };
 return new Response((await check().catch(()=>false))?'Swag Insights deployment verified':'Deployment check incomplete',{headers});
}
