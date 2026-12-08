import { env } from 'cloudflare:workers';
const encoder = new TextEncoder();
const cookieName = 'lux_session';
const config=()=>env as unknown as {LOGIN_USERNAME:string;LOGIN_PASSWORD_HASH:string;LOGIN_SALT:string};
export async function digest(value:string){return Buffer.from(await crypto.subtle.digest('SHA-256',encoder.encode(value))).toString('hex');}
export async function hashPassword(password:string,salt:string){const key=await crypto.subtle.importKey('raw',encoder.encode(password),'PBKDF2',false,['deriveBits']);return Buffer.from(await crypto.subtle.deriveBits({name:'PBKDF2',salt:encoder.encode(salt),iterations:100000,hash:'SHA-256'},key,256)).toString('hex');}
function constantEqual(a:string,b:string){let result=a.length^b.length;for(let i=0;i<Math.max(a.length,b.length);i++)result|=(a.charCodeAt(i)||0)^(b.charCodeAt(i)||0);return result===0;}
function token(req:Request){return req.headers.get('cookie')?.split(';').map(c=>c.trim()).find(c=>c.startsWith(cookieName+'='))?.slice(cookieName.length+1)||'';}
export async function sessionTokenHash(req:Request){const value=token(req);return value?digest(value):'';}
export function sameOrigin(req:Request){return req.headers.get('origin')===new URL(req.url).origin;}
export function sessionCookie(value:string,age:number,req:Request){return `${cookieName}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${new URL(req.url).protocol==='https:'?'; Secure':''}`;}
export async function getUser(req:Request){const value=token(req);if(!/^[a-f0-9]{64}$/.test(value))return null;const row=await env.DB!.prepare('SELECT username,expires,credential_version FROM sessions WHERE token_hash=?').bind(await digest(value)).first<{username:string;expires:string;credential_version:string}>();const c=config();if(!row||row.expires<=new Date().toISOString()||row.credential_version!==await digest(c.LOGIN_PASSWORD_HASH||'')||row.username!==c.LOGIN_USERNAME)return null;return {userId:row.username};}
export async function logout(req:Request){const value=token(req);if(value)await env.DB!.prepare('DELETE FROM sessions WHERE token_hash=?').bind(await digest(value)).run();}
export async function login(req:Request){
 if(!sameOrigin(req))return Response.json({error:'Request not allowed'},{status:403});
 if(!req.headers.get('content-type')?.startsWith('application/json'))return Response.json({error:'JSON required'},{status:415});
 const raw=await req.text();if(raw.length>4096)return Response.json({error:'Request too large'},{status:413});
 let input;try{input=JSON.parse(raw)}catch{return Response.json({error:'Invalid request'},{status:400});}
 const {username,password}=input;if(typeof username!=='string'||typeof password!=='string'||password.length>256)return Response.json({error:'Invalid username or password'},{status:401});
 const c=config();if(!c.LOGIN_USERNAME||!c.LOGIN_PASSWORD_HASH||!c.LOGIN_SALT)return Response.json({error:'Login is not configured'},{status:503});
 // Fixed 15-minute buckets; D1 updates are atomic across workers.
 const bucket=Math.floor(Date.now()/900000),ip=req.headers.get('cf-connecting-ip')||'unknown';
 const key=await digest(ip)+':'+bucket;
 const count=await env.DB!.prepare("INSERT INTO login_attempts(key,value) VALUES(?,'1') ON CONFLICT(key) DO UPDATE SET value=CAST(CAST(value AS INTEGER)+1 AS TEXT) RETURNING value").bind(key).first<{value:string}>();
 if(Number(count?.value)>10)return Response.json({error:'Too many attempts. Try again in 15 minutes.'},{status:429,headers:{'Retry-After':'900'}});
 const hash=await hashPassword(password,c.LOGIN_SALT);
 if(!constantEqual(hash,c.LOGIN_PASSWORD_HASH)||!constantEqual(username,c.LOGIN_USERNAME))return Response.json({error:'Invalid username or password'},{status:401});
 const value=Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('hex');
 await env.DB!.batch([env.DB!.prepare('INSERT INTO sessions(token_hash,username,expires,credential_version) VALUES(?,?,?,?)').bind(await digest(value),username,new Date(Date.now()+86400000).toISOString(),await digest(c.LOGIN_PASSWORD_HASH)),env.DB!.prepare('DELETE FROM sessions WHERE expires < ?').bind(new Date().toISOString())]);
 return Response.json({ok:true},{headers:{'Set-Cookie':sessionCookie(value,86400,req),'Cache-Control':'no-store'}});
}
