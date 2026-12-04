import p from "./index.js";
let cb; const calls=[];
await p.setup({event:{subscribe:f=>{if(typeof f==='function')cb=f;}},session:{interrupt:async a=>calls.push('int'),synthetic:async a=>calls.push('syn')}});
const ev=(t,d)=>cb({type:t,data:{sessionID:'ses_X',assistantMessageID:'m',textID:'t',reasoningID:'r',...d}});
for(const kind of ['text','reasoning']){ calls.length=0; globalThis.__antiSpiralV2.lastFire.clear(); globalThis.__antiSpiralV2.busy.clear();
 let n=0; for(let i=0;i<40&&!calls.length;i++){ev(`session.${kind}.delta`,{delta:'Let me emit. Let me go. Let me go over. '}); n++; await new Promise(r=>setTimeout(r,1));}
 await new Promise(r=>setTimeout(r,1200)); console.log(kind,'exact phrase',calls.length?'FIRED after '+n+' reps':'MISSED');}
// double-load dedupe
calls.length=0; globalThis.__antiSpiralV2.lastFire.clear(); globalThis.__antiSpiralV2.busy.clear();
process.exit(0)
