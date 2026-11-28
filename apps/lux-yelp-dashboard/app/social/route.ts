export function GET(req:Request){return new Response(null,{status:302,headers:{Location:"https://lux-social-studio.aniketmaj21.chatgpt.site"+'/'+new URL(req.url).search,'Cache-Control':'no-store'}})}
