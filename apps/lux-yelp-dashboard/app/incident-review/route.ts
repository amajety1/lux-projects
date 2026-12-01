import {loginPath} from '../../lib/return-path.mjs';
import html from '../../lib/incident-review-html';
import {getUser} from '../../lib/password-auth';
export async function GET(req:Request){if(!await getUser(req))return new Response(null,{status:302,headers:{Location:loginPath(req)}});return new Response(html,{headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','X-Frame-Options':'DENY','X-Content-Type-Options':'nosniff'}});}
