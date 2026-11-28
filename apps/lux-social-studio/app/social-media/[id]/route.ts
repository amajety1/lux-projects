import {socialMediaFile} from '../../../lib/social';
export async function GET(req:Request){return socialMediaFile(req,decodeURIComponent(new URL(req.url).pathname.split('/').at(-1)||''));}
