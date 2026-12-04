import p from "./index.js";
let cb; const calls=[];
await p.setup({event:{subscribe:f=>{cb=f}},session:{interrupt:async a=>calls.push(['int',a]),synthetic:async a=>calls.push(['syn',a.text.slice(0,20)])}});
const ev=(type,data)=>cb({type,data:{sessionID:'ses_T',assistantMessageID:'m',textID:'t1',reasoningID:'r1',...data}});
for(let i=0;i<80;i++) ev('session.next.reasoning.delta',{delta:'Emit.\nNow.\n'});
await new Promise(r=>setTimeout(r,1500));
console.log('reasoning spiral',calls.length>=2?'FIRED':'MISSED');
calls.length=0;
await new Promise(r=>setTimeout(r,1000));
for(let i=0;i<4;i++) ev('session.next.tool.called',{name:'read',input:{path:'/tmp/x'}});
await new Promise(r=>setTimeout(r,1500));
console.log('tool loop',calls.length>=2?'FIRED':'MISSED');
calls.length=0;
await new Promise(r=>setTimeout(r,1000));
for(let i=0;i<12;i++) ev('session.next.text.delta',{textID:'t2',delta:['Checked the nginx config and the upstream timeout was too low. ','I raised it to sixty seconds and reloaded the service. ','Logs now show clean responses from the backend pool. ','The certificate renews on Friday so nothing else is pending. ','Next I will confirm the firewall rules match staging. ','Disk usage on the volume sits at forty percent today. '][i%6]+(i<6?'':'Also '+['alpha','bravo','charlie','delta','echo','foxtrot'][i%6]+' done. ')});
await new Promise(r=>setTimeout(r,500));
console.log('normal text',calls.length===0?'QUIET':'FALSE POSITIVE');
process.exit(0)
