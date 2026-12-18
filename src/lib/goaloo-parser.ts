export type GoalooFixture={id:string,url:string,home:string,away:string,league:string,kickoff:string,state:number,collectedAt:string,raw:any[],leagueId:string,homeId:string,awayId:string};

// Goaloo rotates numbered live hosts (for example live13 -> live14). Keep the
// host selection in one place and rediscover it automatically when a host stops
// serving valid pages. The requested path/query is preserved across host changes.
let activeHost = 'live14.goaloo28.com';
const numberedHost = (host:string) => /^live\d+\.goaloo28\.com$/i.test(host);
function candidateHosts(originalHost:string) {
 // Prefer the last known working host, then probe a small neighborhood around
 // the requested host. This recovers when an old host returns 403/5xx instead
 // of redirecting to the newly numbered live host.
 const match=originalHost.match(/^live(\d+)\.goaloo28\.com$/i);
 const center=Number(match?.[1]??14);
 const nearby=[center+1,center-1,center+2,center-2,center+3,center-3]
  .filter(n=>n>0).map(n=>`live${n}.goaloo28.com`);
 return [...new Set([activeHost,originalHost,...nearby,'live14.goaloo28.com','live13.goaloo28.com'])];
}
function validPayload(body:string,url:URL) {
 if(!body || /captcha|cf-chl-|Just a moment/i.test(body.slice(0,8000)))return false;
 if(url.pathname.toLowerCase()==='/ajax/soccerajax') {
  try {
   const envelope=JSON.parse(body);
   if(envelope?.ErrCode!==0)return false;
   // Schedule requests return serialized A[]/B[] data, while odds requests
   // return structured objects (mixodds for t=1, oddsList for t=7).
   if(typeof envelope.Data==='string')return true;
   if(!envelope.Data||typeof envelope.Data!=='object')return false;
   const type=url.searchParams.get('t');
   if(url.searchParams.get('type')==='14' && type==='1')return Array.isArray(envelope.Data.mixodds);
   if(url.searchParams.get('type')==='14' && type==='7')return Array.isArray(envelope.Data.oddsList);
   return false;
  } catch { return false; }
 }
 return body.length>80;
}
export async function readPublic(url:string){
 const original=new URL(url);
 if(!numberedHost(original.hostname)||!/^\/(?:football\/|ajax\/SoccerAjax$|robots\.txt)/i.test(original.pathname))throw new Error('Unsupported source.');
 const errors:string[]=[];
 for(const host of candidateHosts(original.hostname)){
  let u=new URL(original);u.hostname=host;
  try {
   for(let redirects=0;redirects<4;redirects++){
    const r=await fetch(u,{redirect:'manual',signal:AbortSignal.timeout(5000),headers:{'User-Agent':'EdgeBetResearch/1.0','Accept':'text/html,application/json,application/xml',...(u.pathname.toLowerCase()==='/ajax/soccerajax'&&u.searchParams.get('type')==='14'?{'Referer':`${u.origin}/football/match/oddscomp-${u.searchParams.get('id')}`}:{})}});
    if(r.status>=300&&r.status<400){
     const location=r.headers.get('location');if(!location)throw new Error('incomplete redirect');
     u=new URL(location,u);if(u.protocol!=='https:'||!numberedHost(u.hostname))throw new Error('unsupported redirect host');continue;
    }
    if(!r.ok)throw new Error(`HTTP ${r.status}`);
    const body=await r.text();if(body.length>6000000)throw new Error('page too large');
    if(!validPayload(body,u))throw new Error('response did not match the expected Goaloo page type');
    activeHost=u.hostname;
    if(host!==original.hostname)console.info('[Goaloo] switched live host automatically', {from:original.hostname,to:activeHost});
    return body;
   }
   throw new Error('too many redirects');
  } catch(error:any) { errors.push(`${host}: ${String(error?.message??error).slice(0,100)}`); }
 }
 throw new Error(`No working Goaloo live host found. Tried ${errors.length} hosts. ${errors.slice(0,3).join('; ')}`);
}
export const clean=(s:string)=>s.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,'').replace(/<[^>]+>/g,' ').replace(/&nbsp;|&#160;/g,' ').replace(/&amp;/g,'&').replace(/&#39;/g,"'").replace(/&quot;/g,'"').replace(/\s+/g,' ').trim();
export function scalarArray(source:string):any[]{
 const tokens=source.slice(1,-1).match(/'(?:\\.|[^'\\])*'|"(?:(?:\\.)|[^"\\])*"|-?\d+(?:\.\d+)?|null|true|false|,/g)??[];
 if(tokens.join('').replace(/\s/g,'')!==source.slice(1,-1).replace(/\s/g,''))throw new Error('Goaloo schedule format changed.');
 return tokens.filter(t=>t!==',').map(t=>t[0]==="'"?t.slice(1,-1).replace(/\\(?:u([0-9a-f]{4})|x([0-9a-f]{2})|(.))/gi,(_,u,x,c)=>u||x?String.fromCharCode(parseInt(u||x,16)):({n:'\n',r:'\r',t:'\t'} as any)[c]??c):JSON.parse(t));
}
export function parseSchedule(body:string,now=new Date().toISOString()):GoalooFixture[]{
 const envelope=JSON.parse(body);if(envelope.ErrCode!==0||typeof envelope.Data!=='string')throw new Error('Goaloo schedule was unavailable.');
 const source=envelope.Data,leagues=new Map<number,any[]>();
 for(const m of source.matchAll(/B\[(\d+)\]=(\[[^\r\n]*?\]);/g))leagues.set(Number(m[1]),scalarArray(m[2]));
 const fixtures:GoalooFixture[]=[];
 for(const m of source.matchAll(/A\[(\d+)\]=(\[[^\r\n]*?\]);/g)){
 const r=scalarArray(m[2]),date=String(r[6]).split(',').map(Number),league=leagues.get(r[1]);
 if(date.length!==6||date.some(n=>!Number.isFinite(n))||!league||!r[4]||!r[5])throw new Error('Goaloo schedule contains incomplete fixtures.');
 const kickoff=new Date(Date.UTC(date[0],date[1],date[2],date[3],date[4],date[5])).toISOString();
 fixtures.push({id:String(r[0]),url:`https://${activeHost}/football/match/h2h-${r[0]}`,home:clean(String(r[4])),away:clean(String(r[5])),league:clean(String(league[2])),kickoff,state:Number(r[7]),collectedAt:now,raw:r,leagueId:String(r[1]),homeId:String(r[2]),awayId:String(r[3])});
 }
 const expected=Number(source.match(/var matchcount=(\d+)/)?.[1]);if(!Number.isFinite(expected)||fixtures.length!==expected)throw new Error('Goaloo schedule was incomplete. Please refresh; no partial list was used.');
 return fixtures;
}
