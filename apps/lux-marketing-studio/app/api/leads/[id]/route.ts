import {capture} from '../../../../lib/marketing';export async function POST(req:Request){return capture(req,new URL(req.url).pathname.split('/').pop()!)}
