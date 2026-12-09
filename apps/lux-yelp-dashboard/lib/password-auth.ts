import { env } from 'cloudflare:workers';
const encoder = new TextEncoder();
const cookieName = 'lux_session';
const config=()=>env as unknown as {LOGIN_USERNAME:string;LOGIN_PASSWORD_HASH:string;LOGIN_SALT:string};
export async function digest(value:string){return Buffer.from(await crypto.subtle.digest('SHA-256',encoder.encode(value))).toString('hex');}
export async function hashPassword(password:string,salt:string){const key=await crypto.subtle.importKey('raw',encoder.encode(password),'PBKDF2',false,['deriveBits']);return Buffer.from(await crypto.subtle.deriveBits({name:'PBKDF2',salt:encoder.encode(salt),iterations:100000,hash:'SHA-256'},key,256)).toString('hex');}
function constantEqual(a:string,b:string){let result=a.length^b.length;for(let i=0;i<Math.max(a.length,b.length);i++)result|=(a.charCodeAt(i)||0)^(b.charCodeAt(i)||0);return result===0;}
function token(req:Request){return req.headers.get('cookie')?.split(';').map(c=>c.trim()).find(c=>c.startsWith(cookieName+'='))?.slice(cookieName.length+1)||'';}
export async function sessionTokenHash(req:Request){const value=token(req);return value?digest(value):'';}
function requestURL(req:Request){try{return new URL(req.url);}catch{return null;}}
export function sameOrigin(req:Request){const url=requestURL(req);return !!url&&req.headers.get('origin')===url.origin;}
function httpsRequest(req:Request){const url=requestURL(req);if(url)return url.protocol==='https:';return (req.headers.get('x-forwarded-proto')||'https')==='https';}
export function sessionCookie(value:string,age:number,req:Request){return `${cookieName}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${httpsRequest(req)?'; Secure':''}`;}
function loginError(requestId:string,status:number,error:string,extra?:Record<string,string>){return Response.json({error,requestId},{status,headers:{'Cache-Control':'no-store',...extra}});}
function redactLogin(value:string){return value.replace(/("password"\s*:\s*")[^"]*/gi,'$1[redacted]').replace(/\bpassword\b\s*[:=]\s*\S+/gi,'password=[redacted]').replace(/lux_session=[^;\s]+/g,'lux_session=[redacted]').replace(/\b(token_hash|LOGIN_PASSWORD_HASH|LOGIN_SALT)\b\s*[:=]\s*\S+/g,'$1=[redacted]');}
function logLoginException(requestId:string,error:unknown){const name=error instanceof Error?error.name:'Error';const message=error instanceof Error?error.message:String(error);const stack=error instanceof Error?error.stack||'':'';console.error(JSON.stringify({scope:'login',requestId,name,message:redactLogin(message),stack:redactLogin(stack).split('\n').slice(0,8).join('\n')}));}
export async function getUser(req:Request){const value=token(req);if(!/^[a-f0-9]{64}$/.test(value))return null;const row=await env.DB!.prepare('SELECT username,expires,credential_version FROM sessions WHERE token_hash=?').bind(await digest(value)).first<{username:string;expires:string;credential_version:string}>();const c=config();if(!row||row.expires<=new Date().toISOString()||row.credential_version!==await digest(c.LOGIN_PASSWORD_HASH||'')||row.username!==c.LOGIN_USERNAME)return null;return {userId:row.username};}
export async function logout(req:Request){const value=token(req);if(value)await env.DB!.prepare('DELETE FROM sessions WHERE token_hash=?').bind(await digest(value)).run();}
export async function login(req:Request){
 const requestId=crypto.randomUUID();
 try{
  if(!sameOrigin(req))return loginError(requestId,403,'Request not allowed');
  if(!req.headers.get('content-type')?.startsWith('application/json'))return loginError(requestId,415,'JSON required');
  const raw=await req.text();if(raw.length>4096)return loginError(requestId,413,'Request too large');
  let input;try{input=JSON.parse(raw)}catch{return loginError(requestId,400,'Invalid request');}
  const {username,password}=input;if(typeof username!=='string'||typeof password!=='string'||password.length>256)return loginError(requestId,401,'Invalid username or password');
  const c=config();if(!c.LOGIN_USERNAME||!c.LOGIN_PASSWORD_HASH||!c.LOGIN_SALT)return loginError(requestId,503,'Login is not configured');
  // Fixed 15-minute buckets; D1 updates are atomic across workers.
  const bucket=Math.floor(Date.now()/900000),ip=req.headers.get('cf-connecting-ip')||'unknown';
  const key=await digest(ip)+':'+bucket;
  const count=await env.DB!.prepare("INSERT INTO login_attempts(key,value) VALUES(?,'1') ON CONFLICT(key) DO UPDATE SET value=CAST(CAST(value AS INTEGER)+1 AS TEXT) RETURNING value").bind(key).first<{value:string}>();
  if(Number(count?.value)>10)return loginError(requestId,429,'Too many attempts. Try again in 15 minutes.',{'Retry-After':'900'});
  const hash=await hashPassword(password,c.LOGIN_SALT);
  if(!constantEqual(hash,c.LOGIN_PASSWORD_HASH)||!constantEqual(username,c.LOGIN_USERNAME))return loginError(requestId,401,'Invalid username or password');
  const value=Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('hex');
  await env.DB!.batch([env.DB!.prepare('INSERT INTO sessions(token_hash,username,expires,credential_version) VALUES(?,?,?,?)').bind(await digest(value),username,new Date(Date.now()+86400000).toISOString(),await digest(c.LOGIN_PASSWORD_HASH)),env.DB!.prepare('DELETE FROM sessions WHERE expires < ?').bind(new Date().toISOString())]);
  return Response.json({ok:true},{headers:{'Set-Cookie':sessionCookie(value,86400,req),'Cache-Control':'no-store'}});
 }catch(error){logLoginException(requestId,error);return loginError(requestId,500,'Sign-in failed. Please try again.');}
}
