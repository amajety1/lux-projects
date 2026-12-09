export function safeReturnPath(value){
 if(typeof value!=="string"||!value.startsWith("/")||value.startsWith("//")||/[\\\x00-\x20]/.test(value))return "/";
 try{const url=new URL(value,"https://lux.invalid");if(url.origin!=="https://lux.invalid"||!["/","/social","/explore","/reviews","/incident-review","/attention","/test-agent","/ads","/ads/google","/ads/meta","/ads/yelp"].includes(url.pathname))return "/";return url.pathname+url.search+url.hash}catch{return "/"}
}
export function loginPath(req){const u=new URL(req.url);return '/login?next='+encodeURIComponent(safeReturnPath(u.pathname+u.search));}
