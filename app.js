const $=s=>document.querySelector(s),$$=s=>[...document.querySelectorAll(s)];
const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const uid=()=>Math.random().toString(36).slice(2,9);
const SCOPE='https://www.googleapis.com/auth/drive.file',FILE='jarvis-data.json';
const blank=()=>({notes:[],tasks:[],research:[],settings:{wake:'jarvis',rate:1,voice:''},conversations:[]});
let db=blank(),token=null,fileId=null,tokenClient=null,saveT=null,editing=null,noteQ='';
let cfg={};try{cfg=JSON.parse(localStorage.getItem('mj_cfg')||'{}')}catch(e){}try{const s=JSON.parse(localStorage.getItem('mj_db')||'null');if(s)db=normalize(s)}catch(e){}

/* Google Drive memory */
async function api(url,opt={}){
  const r=await fetch(url,{...opt,headers:{Authorization:'Bearer '+token,...(opt.headers||{})}});
  if(r.status===401){token=null;setSync('Session expired. Connect again.',2);throw new Error('Session expired')}
  if(!r.ok)throw new Error('Drive error '+r.status);return r}
function normalize(d){const b=blank();d=d||{};return{...b,...d,settings:{...b.settings,...(d.settings||{})}}}
async function createFile(){
  const b='mj'+uid();
  const body=`--${b}\r\nContent-Type: application/json\r\n\r\n${JSON.stringify({name:FILE,mimeType:'application/json'})}\r\n--${b}\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(db)}\r\n--${b}--`;
  const r=await api('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id',{method:'POST',headers:{'Content-Type':'multipart/related; boundary='+b},body});
  fileId=(await r.json()).id}
async function loadMemory(){
  const q=encodeURIComponent(`name='${FILE}' and trashed=false`);
  const l=await(await api(`https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id)`)).json();
  if(l.files.length){fileId=l.files[0].id;db=normalize(await(await api(`https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`)).json())}
  else await createFile()}
async function flush(){
  if(!token)return; if(!fileId)return createFile();
  await api(`https://www.googleapis.com/upload/drive/v3/files/${fileId}?uploadType=media`,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify(db)})}
function saveMemory(){try{localStorage.setItem('mj_db',JSON.stringify(db))}catch(e){}
  render(); if(!token)return; clearTimeout(saveT); setSync('Saving…',0);
  saveT=setTimeout(()=>flush().then(()=>setSync('Synced with Drive',1)).catch(e=>setSync(e.message,2)),600)}
function addMemory(col,item){item.id=uid();item.created=Date.now();db[col].push(item);saveMemory();return item}
function editMemory(col,id,patch){const o=db[col].find(x=>x.id===id);if(o){Object.assign(o,patch,{updated:Date.now()});saveMemory()}return o}
function deleteMemory(col,id){const n=db[col].length;db[col]=db[col].filter(x=>x.id!==id);saveMemory();return n!==db[col].length}
function setSync(t,s){const e=$('#sync');$('#syncTxt').textContent=t;e.className=s===1?'ok':s===2?'err':''}

/* Google sign-in */
function initAuth(){
  if(!cfg.cid||!window.google||!google.accounts)return;
  tokenClient=google.accounts.oauth2.initTokenClient({client_id:cfg.cid,scope:SCOPE,callback:async r=>{
    if(r.error){setSync('Sign-in failed: '+r.error,2);return}
    token=r.access_token;setSync('Loading memory…',0);
    try{await loadMemory();setSync('Synced with Drive',1);render();loadSettingsUI();say('Drive connected. Memory loaded.')}catch(e){setSync(e.message,2)}}})}
(function(){const s=document.createElement('script');s.src='https://accounts.google.com/gsi/client';s.async=true;s.onload=initAuth;s.onerror=()=>setSync('Could not load Google sign-in',2);document.head.appendChild(s)})();
$('#saveCid').onclick=()=>{cfg.cid=$('#cid').value.trim();try{localStorage.setItem('mj_cfg',JSON.stringify(cfg))}catch(e){}initAuth();toast('Client ID saved')};
$('#connect').onclick=()=>{if(!cfg.cid)return toast('Add your Google client ID first');if(!tokenClient)initAuth();if(!tokenClient)return toast('Google sign-in is still loading');tokenClient.requestAccessToken({prompt:''})};
$('#disconnect').onclick=()=>{if(token&&window.google)google.accounts.oauth2.revoke(token);token=null;fileId=null;db=blank();setSync('Not connected to Drive',0);render();toast('Disconnected')};

/* Speech */
const SR=window.SpeechRecognition||window.webkitSpeechRecognition;
let rec=null,recOn=false,listening=false,muted=false,ptt=false,awakeUntil=0,speaking=false,hist=[];
if(!SR)$('#srHint').textContent='Speech recognition is not supported in this browser. Use Chrome or Edge, or type commands.';
function setOrb(){const o=$('#orb');let c='orb',t='Voice is off';
  if(muted){c+=' off';t='Muted'}else if(speaking){c+=' speaking';t='Speaking…'}
  else if(Date.now()<awakeUntil||ptt){c+=' awake';t='Listening for your command…'}
  else if(listening){c+=' listening';t='Listening for “'+db.settings.wake+'”'}else c+=' off';
  o.className=c;$('#state').textContent=t;
  $('#listenBtn').textContent=listening?'Stop listening':'Start listening';$('#listenBtn').classList.toggle('on',listening);
  $('#muteBtn').textContent=muted?'Unmute':'Mute';$('#muteBtn').classList.toggle('on',muted)}
function startRec(){
  if(!SR||recOn||muted)return;
  rec=new SR();rec.continuous=true;rec.interimResults=false;rec.lang='en-US';
  rec.onstart=()=>{recOn=true;setOrb()};
  rec.onend=()=>{recOn=false;if((listening||ptt)&&!muted)setTimeout(startRec,250);else setOrb()};
  rec.onerror=e=>{if(e.error==='not-allowed'||e.error==='service-not-allowed'){listening=false;ptt=false;toast('Microphone access was blocked. Allow it in your browser.')}};
  rec.onresult=e=>{for(let i=e.resultIndex;i<e.results.length;i++)if(e.results[i].isFinal&&!speaking)heard(e.results[i][0].transcript)};
  try{rec.start()}catch(e){}}
function stopRec(){if(rec){try{rec.stop()}catch(e){}}}
function heard(text){
  const t=text.trim().toLowerCase(),w=(db.settings.wake||'jarvis').toLowerCase();
  if(ptt){ptt=false;run(t);if(!listening)stopRec();return}
  const i=t.indexOf(w);
  if(i>=0){const cmd=t.slice(i+w.length).replace(/^[\s,.:]+/,'');
    if(cmd)run(cmd);else{awakeUntil=Date.now()+8000;setOrb();say('Yes?');setTimeout(setOrb,8100)}}
  else if(Date.now()<awakeUntil){awakeUntil=0;run(t)}}
function say(text){
  logConv('jarvis',text);
  if(muted||!window.speechSynthesis)return;
  const u=new SpeechSynthesisUtterance(text);u.rate=+db.settings.rate||1;u.lang='en-GB';u.pitch=0.85;(text);u.rate=+db.settings.rate||1;
  const v=speechSynthesis.getVoices().find(v=>v.name===db.settings.voice);if(v)u.voice=v;
  u.onstart=()=>{speaking=true;setOrb()};u.onend=u.onerror=()=>{speaking=false;setOrb()};
  speechSynthesis.speak(u)}
$('#listenBtn').onclick=()=>{if(!SR)return toast('Speech recognition is not supported here');listening=!listening;listening?startRec():stopRec();setOrb()};
$('#pttBtn').onclick=()=>{if(!SR)return toast('Speech recognition is not supported here');if(muted)return toast('Unmute first');ptt=true;startRec();setOrb()};
$('#muteBtn').onclick=()=>{muted=!muted;if(muted){stopRec();speechSynthesis.cancel();speaking=false}else if(listening)startRec();setOrb()};
$('#cmdBtn').onclick=submitCmd;$('#cmdIn').onkeydown=e=>{if(e.key==='Enter')submitCmd()};
function submitCmd(){const v=$('#cmdIn').value.trim();if(v){$('#cmdIn').value='';run(v)}}

/* Commands */
function logConv(who,text){db.conversations.push({id:uid(),t:Date.now(),who,text});if(db.conversations.length>200)db.conversations.splice(0,db.conversations.length-200);saveMemory()}
function run(raw){
  const cmd=raw.trim().replace(/[.!?]+$/,'');if(!cmd)return;
  hist.unshift(cmd);logConv('you',cmd);say(parse(cmd))}
const num=s=>{const w={one:1,two:2,three:3,four:4,five:5,six:6,seven:7,eight:8,nine:9,ten:10};return /^\d+$/.test(s)?+s:w[s]||0};
function findTask(k){const n=num(k);if(n)return db.tasks[n-1];k=k.toLowerCase();return db.tasks.find(x=>x.text.toLowerCase().includes(k))}
function parse(t){
  const l=t.toLowerCase();let m;const tail=g=>t.slice(l.length-g.length);
  if(m=l.match(/^(?:save|add|create|take|make|write)(?: a| new)? note(?: that| about| saying|:)?\s+(.+)/)){addMemory('notes',{text:tail(m[1])});return'I have saved your note.'}
  if(m=l.match(/^(?:search|find)(?: my)? notes?(?: for| about)?\s+(.+)/)){const r=db.notes.filter(n=>n.text.toLowerCase().includes(m[1]));go('memory');noteQ=m[1];$('#noteQ').value=m[1];render();return r.length?`I found ${r.length} note${r.length>1?'s':''} about ${m[1]}. ${r.slice(-2).reverse().map(n=>n.text).join('. ')}`:`I found no notes about ${m[1]}.`}
  if(m=l.match(/^delete (?:my )?(?:last|latest) note$/)){const n=db.notes[db.notes.length-1];if(!n)return'You have no notes.';deleteMemory('notes',n.id);return'Your latest note is deleted.'}
  if(m=l.match(/^(?:delete|remove) note (\w+)$/)){const n=[...db.notes].reverse()[num(m[1])-1];if(!n)return'I cannot find that note.';deleteMemory('notes',n.id);return`Note ${num(m[1])} is deleted.`}
  if(/^(?:show|list|read|open)(?: me)?(?: my| all)?(?: notes| memory)$/.test(l)){go('memory');noteQ='';$('#noteQ').value='';render();const r=[...db.notes].reverse();return r.length?`You have ${r.length} note${r.length>1?'s':''}. Latest: ${r.slice(0,3).map(n=>n.text).join('. ')}`:'You have no notes yet.'}
  if(m=l.match(/^(?:add|create|new)\s*(?:a |an )?(?:(high|medium|low)[ -]priority )?task(?: to| called| for)?\s+(.+)/)){
    let txt=tail(m[2]),p=m[1]||'medium',q=txt.match(/^(.*?)[, ]+(?:with )?(high|medium|low) priority$/i);if(q){txt=q[1];p=q[2].toLowerCase()}
    addMemory('tasks',{text:txt,done:false,priority:p});return`Task added with ${p} priority.`}
  if(m=l.match(/^(?:set )?(?:priority of )?task\s+(\w+)\s+(?:priority |to |as )?(high|medium|low)(?: priority)?$/)||l.match(/^(?:set|make) task\s+(\w+)\s+(?:to |as )?(high|medium|low)/)){const t2=findTask(m[1]);if(!t2)return'I cannot find that task.';editMemory('tasks',t2.id,{priority:m[2]});return`Task priority set to ${m[2]}.`}
  if(m=l.match(/^(?:complete|finish|done with)(?: task)?\s+(.+)/)){const t2=findTask(m[1]);if(!t2)return'I cannot find that task.';editMemory('tasks',t2.id,{done:true});return'Task completed. Nice work.'}
  if(m=l.match(/^(?:delete|remove) task\s+(.+)/)){const t2=findTask(m[1]);if(!t2)return'I cannot find that task.';deleteMemory('tasks',t2.id);return'Task deleted.'}
  if(/^(?:show|list|read)(?: me)?(?: my| all)?(?: open)? tasks$/.test(l)){go('tasks');const o=db.tasks.filter(x=>!x.done);return o.length?`You have ${o.length} open task${o.length>1?'s':''}. ${o.slice(0,4).map(x=>x.text+', '+x.priority).join('. ')}`:'You have no open tasks.'}
  if(/^(help|what can you do)/.test(l))return'Try: save note, show notes, search notes, add task, complete task, delete task, or set task priority.';
  return'Sorry, I did not understand that command.'}

/* Interface */
function go(v){$$('section').forEach(s=>s.classList.toggle('on',s.id===v));$$('#nav button').forEach(b=>b.classList.toggle('on',b.dataset.v===v))}
$('#nav').onclick=e=>{const b=e.target.closest('button');if(b)go(b.dataset.v)};
const fmt=ts=>new Date(ts).toLocaleString([],{dateStyle:'medium',timeStyle:'short'});
function toast(m){const t=$('#toast');t.textContent=m;t.hidden=false;clearTimeout(t._t);t._t=setTimeout(()=>t.hidden=true,3200)}
function render(){
  const open=db.tasks.filter(t=>!t.done).length;
  $('#stats').innerHTML=[['Notes',db.notes.length],['Open tasks',open],['Conversations',db.conversations.length],['Drive',token?'Connected':'Offline']].map(([a,b])=>`<div class="card glass"><small>${a}</small><strong>${b}</strong></div>`).join('');
  $('#recent').innerHTML=db.conversations.slice(-6).reverse().map(c=>`<div class="${c.who==='jarvis'?'j':''}">${c.who==='jarvis'?'Jarvis':'You'}: ${esc(c.text)}</div>`).join('')||'<div>Nothing yet.</div>';
  const ns=[...db.notes].reverse().filter(n=>n.text.toLowerCase().includes(noteQ.toLowerCase()));
  $('#notes').innerHTML=ns.map(n=>editing===n.id
    ?`<div class="item glass"><div style="flex:1"><textarea id="ed">${esc(n.text)}</textarea></div><div class="acts"><button class="btn sm pri" data-a="nsave" data-id="${n.id}">Save</button><button class="btn sm" data-a="ncancel">Cancel</button></div></div>`
    :`<div class="item glass"><div><p>${esc(n.text)}</p><div class="meta">${fmt(n.updated||n.created)}</div></div><div class="acts"><button class="btn sm" data-a="nedit" data-id="${n.id}">Edit</button><button class="btn sm" data-a="ndel" data-id="${n.id}">Delete</button></div></div>`).join('')
    ||`<div class="empty">${noteQ?'No notes match your search.':'No notes yet. Write one above or say “Jarvis save note …”.'}</div>`;
  $('#taskList').innerHTML=db.tasks.map((t,i)=>`<div class="item glass pr ${t.priority} ${t.done?'done':''}"><div><p>${i+1}. ${esc(t.text)}</p><div class="meta">${t.priority} priority</div></div><div class="acts"><select data-a="tpri" data-id="${t.id}" aria-label="Priority">${['high','medium','low'].map(p=>`<option ${p===t.priority?'selected':''}>${p}</option>`).join('')}</select><button class="btn sm" data-a="tdone" data-id="${t.id}">${t.done?'Reopen':'Complete'}</button><button class="btn sm" data-a="tdel" data-id="${t.id}">Delete</button></div></div>`).join('')||'<div class="empty">No tasks. Add one above or say “Jarvis add task …”.</div>';
  $('#hist').innerHTML=hist.map(h=>`<div>${esc(h)}</div>`).join('')||'<div>No commands yet.</div>';
  $('#conv').innerHTML=db.conversations.slice(-30).reverse().map(c=>`<div class="${c.who==='jarvis'?'j':''}">${esc(c.text)}</div>`).join('')||'<div>Silence so far.</div>';
  $('#wakeLbl').textContent=db.settings.wake;setOrb()}
document.addEventListener('click',e=>{const b=e.target.closest('[data-a]');if(!b||b.tagName==='SELECT')return;const id=b.dataset.id,a=b.dataset.a;
  if(a==='nedit'){editing=id;render()}else if(a==='ncancel'){editing=null;render()}
  else if(a==='nsave'){const v=$('#ed').value.trim();editing=null;v?editMemory('notes',id,{text:v}):render()}
  else if(a==='ndel')deleteMemory('notes',id);
  else if(a==='tdone'){const t=db.tasks.find(x=>x.id===id);editMemory('tasks',id,{done:!t.done})}
  else if(a==='tdel')deleteMemory('tasks',id)});
document.addEventListener('change',e=>{if(e.target.dataset.a==='tpri')editMemory('tasks',e.target.dataset.id,{priority:e.target.value})});
$('#addNote').onclick=()=>{const v=$('#noteIn').value.trim();if(v){addMemory('notes',{text:v});$('#noteIn').value=''}};
$('#noteQ').oninput=e=>{noteQ=e.target.value;render()};
function addTaskUI(){const v=$('#taskIn').value.trim();if(v){addMemory('tasks',{text:v,done:false,priority:$('#taskP').value});$('#taskIn').value=''}}
$('#addTask').onclick=addTaskUI;$('#taskIn').onkeydown=e=>{if(e.key==='Enter')addTaskUI()};
function loadSettingsUI(){$('#cid').value=cfg.cid||'';$('#wake').value=db.settings.wake;$('#rate').value=db.settings.rate;fillVoices()}
function fillVoices(){const vs=window.speechSynthesis?speechSynthesis.getVoices():[];$('#voiceSel').innerHTML='<option value="">Default voice</option>'+vs.map(v=>`<option ${v.name===db.settings.voice?'selected':''}>${esc(v.name)}</option>`).join('')}
if(window.speechSynthesis)speechSynthesis.onvoiceschanged=fillVoices;
$('#wake').onchange=e=>{db.settings.wake=e.target.value.trim().toLowerCase()||'jarvis';saveMemory()};
$('#voiceSel').onchange=e=>{db.settings.voice=e.target.value;saveMemory()};
$('#rate').onchange=e=>{db.settings.rate=+e.target.value;saveMemory()};
loadSettingsUI();render();(function(){const c=document.createElement('div');c.className='card glass';c.style.marginTop='14px';c.innerHTML='<label for="gkey" style="margin-top:0">Gemini API key</label><div class="row"><input id="gkey" type="password" placeholder="Paste your key"><button class="btn" id="saveG">Save</button></div>';$('#settings').appendChild(c);$('#gkey').value=localStorage.getItem('mj_gkey')||'';$('#saveG').onclick=()=>{localStorage.setItem('mj_gkey',$('#gkey').value.trim());toast('Key saved')}})();
let chat=[];
async function askAI(q){
  const key=localStorage.getItem('mj_gkey');
  if(!key)return'I need a Gemini key to chat. Add it in Settings.';
  chat.push({role:'user',parts:[{text:q}]});chat=chat.slice(-12);
  while(chat[0]&&chat[0].role!=='user')chat.shift();
  try{
    const r=await fetch('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent',{method:'POST',headers:{'content-type':'application/json','x-goog-api-key':key},body:JSON.stringify({systemInstruction:{parts:[{text:'You are Mars Jarvis, a calm, witty British personal assistant like Jarvis from Iron Man. Your answers are spoken aloud, so reply in one to three short sentences of plain text. No lists, no markdown.'}]},contents:chat})});
    const d=await r.json();
    if(!r.ok)throw new Error((d.error&&d.error.message)||r.status);
    const a=((d.candidates||[])[0]?.content?.parts||[]).map(p=>p.text||'').join('').trim()||'I have no answer for that.';
    chat.push({role:'model',parts:[{text:a}]});return a;
  }catch(e){chat.pop();return'Sorry, my brain did not answer. '+e.message}}
run=async function(raw){
  const cmd=raw.trim().replace(/[.!?]+$/,'');if(!cmd)return;
  hist.unshift(cmd);logConv('you',cmd);
  let r=parse(cmd);
  if(r.startsWith('Sorry, I did not understand'))r=await askAI(cmd);
  say(r)};(function(){const c=document.createElement('div');c.className='card glass';c.style.marginTop='14px';c.innerHTML='<label for="gkey" style="margin-top:0">Gemini API key</label><div class="row"><input id="gkey" type="password" placeholder="Paste your key"><button class="btn" id="saveG">Save</button></div>';$('#settings').appendChild(c);$('#gkey').value=localStorage.getItem('mj_gkey')||'';$('#saveG').onclick=()=>{localStorage.setItem('mj_gkey',$('#gkey').value.trim());toast('Key saved')}})();
 chat=[];
async function askAI(q){
  const key=localStorage.getItem('mj_gkey');
  if(!key)return'I need a Gemini key to chat. Add it in Settings.';
  chat.push({role:'user',parts:[{text:q}]});chat=chat.slice(-12);
  while(chat[0]&&chat[0].role!=='user')chat.shift();
  try{
    const r=await fetch('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent',{method:'POST',headers:{'content-type':'application/json','x-goog-api-key':key},body:JSON.stringify({systemInstruction:{parts:[{text:'You are Mars Jarvis, a calm, witty British personal assistant like Jarvis from Iron Man. Your answers are spoken aloud, so reply in one to three short sentences of plain text. No lists, no markdown.'}]},contents:chat})});
    const d=await r.json();
    if(!r.ok)throw new Error((d.error&&d.error.message)||r.status);
    const a=((d.candidates||[])[0]?.content?.parts||[]).map(p=>p.text||'').join('').trim()||'I have no answer for that.';
    chat.push({role:'model',parts:[{text:a}]});return a;
  }catch(e){chat.pop();return'Sorry, my brain did not answer. '+e.message}}
run=async function(raw){
  const cmd=raw.trim().replace(/[.!?]+$/,'');if(!cmd)return;
  hist.unshift(cmd);logConv('you',cmd);
  let r=parse(cmd);
  if(r.startsWith('Sorry, I did not understand'))r=await askAI(cmd);
  say(r)};const _h2=heard;
heard=function(text){
  const t=text.trim().toLowerCase();
  if(/wake up.{0,5}daddy'?s home/.test(t)){awakeUntil=Date.now()+8000;setOrb();say('Welcome home, sir. Jarvis is online.');return}
  _h2(text)};document.addEventListener('click',()=>say('Welcome home, sir. All systems are ready.'),{once:true});
