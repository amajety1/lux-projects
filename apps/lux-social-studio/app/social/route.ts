export function GET(req:Request){return new Response(null,{status:302,headers:{Location:'/'+new URL(req.url).search,'Cache-Control':'no-store'}})}
