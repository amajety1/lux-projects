export const platforms=['instagram','facebook','google','tiktok','youtube'];
export const limits={instagram:2200,facebook:63206,google:1500,tiktok:2200,youtube:5000};
export function validateDraft(input){
 const str=(x,max,required=false)=>{if(typeof x!=='string'||x.length>max||(required&&!x.trim()))throw Error('Missing or overlong post text.');return x.trim()};
 const p={title:str(input.title,100,true),description:str(input.description,10000),audience:str(input.audience,1000),mediaIds:input.mediaIds,targets:input.targets,variants:{},scheduleDate:input.scheduleDate||null,youtubePrivacy:input.youtubePrivacy||'private',tiktokPrivacy:input.tiktokPrivacy||'SELF_ONLY',promotional:input.promotional===true};
 if(!Array.isArray(p.mediaIds)||p.mediaIds.length>10||p.mediaIds.some(x=>typeof x!=='string')||new Set(p.mediaIds).size!==p.mediaIds.length)throw Error('Choose up to 10 media files.');
 if(!Array.isArray(p.targets)||!p.targets.length||p.targets.length>5||new Set(p.targets).size!==p.targets.length||p.targets.some(x=>!platforms.includes(x)))throw Error('Choose at least one supported platform.');
 if(p.scheduleDate&&!Number.isFinite(Date.parse(p.scheduleDate)))throw Error('Choose a valid schedule time.');
 if(p.scheduleDate)p.scheduleDate=new Date(p.scheduleDate).toISOString();
 if(!['public','private','unlisted'].includes(p.youtubePrivacy)||!['SELF_ONLY','PUBLIC_TO_EVERYONE','MUTUAL_FOLLOW_FRIENDS'].includes(p.tiktokPrivacy))throw Error('Invalid audience visibility.');
 for(const key of platforms)p.variants[key]=str(input.variants?.[key]||'',limits[key]);
 return p;
}
export function validateTarget(post,platform,media,account,now=Date.now()){
 if(!account||account.platform!==platform||account.isExpired||account.active===false)throw Error('Connect an active '+platform+' account first.');
 if(post.scheduleDate&&Date.parse(post.scheduleDate)<now+60000)throw Error('Schedule at least one minute in the future.');
 const caption=post.variants[platform];if(!caption?.trim())throw Error('Add a caption for '+platform+'.');
 const videos=media.filter(m=>m.type==='video/mp4');
 if(platform==='youtube'&&(media.length!==1||videos.length!==1))throw Error('YouTube requires exactly one MP4 video.');
 if(platform==='tiktok'&&(media.length!==1||videos.length!==1))throw Error('This TikTok composer supports one MP4 video per post.');
 if(platform==='instagram'&&(!media.length||media.length>10||(videos.length&&media.length!==1)))throw Error('Instagram requires images or one MP4 video.');
 if(platform==='google'&&(videos.length||media.length>1))throw Error('Google Business posts support one photo in this composer.');
 if(videos.length&&(videos.length!==1||media.length!==1))throw Error('Choose one video or a set of photos, not both.');
 if(platform==='tiktok'&&post.promotional&&post.tiktokPrivacy==='SELF_ONLY')throw Error('Promotional TikTok posts cannot use private visibility.');
}
export function buildPayload(post,platform,accountId,media){
 const video=media.some(m=>m.type==='video/mp4');const payload={accountIds:[accountId],summary:post.variants[platform],media:media.map(m=>({url:m.url,type:m.type})),status:post.scheduleDate?'scheduled':'in_progress',type:video&&['instagram','tiktok'].includes(platform)?'reel':'post',...(post.scheduleDate?{scheduleDate:post.scheduleDate}:{})};
 if(platform==='instagram')payload.instagramPostDetails={type:video?'reel':'post',...(video?{showOnFeed:true}:{})};
 if(platform==='facebook')payload.facebookPostDetails={type:'post'};
 if(platform==='google')payload.gmbPostDetails={gmbEventType:'STANDARD',actionType:'none'};
 if(platform==='youtube')payload.youtubePostDetails={title:post.title,type:'video',privacyLevel:post.youtubePrivacy};
 if(platform==='tiktok')payload.tiktokPostDetails={privacyLevel:post.tiktokPrivacy,enableComment:false,enableDuet:false,enableStitch:false,videoDisclosure:post.promotional,promoteYourBrand:post.promotional,promoteOtherBrand:false};
 return payload;
}
export function suggestions(description,audience){
 const text=(description+' '+audience).toLowerCase();const tags=['LuxGarage','DMVCars'];for(const [pattern,tag] of [[/wrap|vinyl/,'VinylWrap'],[/tint/,'WindowTint'],[/ceramic|coating/,'CeramicCoating'],[/detail/,'AutoDetailing'],[/paint|ppf/,'PaintProtection'],[/virginia|nova/,'NorthernVirginia'],[/maryland/,'MarylandCars'],[/washington|\bdc\b/,'DCCars'],[/roof/,'RoofWrap'],[/tuning|ecu/,'CarTuning']])if(pattern.test(text))tags.push(tag);
 const hashtags=tags.map(t=>'#'+t).join(' ');return {method:'rules-based',hashtags,captions:Object.fromEntries(platforms.map(k=>[k,k==='google'?description.trim():description.trim()+'\n\n'+hashtags]))};
}
