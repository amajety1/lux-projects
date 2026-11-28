import {logout,sameOrigin,sessionCookie} from '../../../lib/password-auth';
export async function POST(req:Request){if(!sameOrigin(req))return new Response('Forbidden',{status:403});await logout(req);return Response.json({ok:true},{headers:{'Set-Cookie':sessionCookie('',0,req),'Cache-Control':'no-store'}})}
