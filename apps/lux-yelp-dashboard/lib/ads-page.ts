import {loginPath} from './return-path.mjs';
import html from './ads-html';
import {getUser} from './password-auth';
export async function adsPage(req:Request){if(!await getUser(req))return new Response(null,{status:302,headers:{Location:loginPath(req)}});return new Response(html,{headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','X-Frame-Options':'DENY','X-Content-Type-Options':'nosniff'}});}
