'use strict';
const $=s=>document.querySelector(s);
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let lang='AR',db,user=null,fb=null,fbErr='',fbBusy=true,authReady=false,view='dashboard',param=null,idb;
const L=(a,e)=>lang==='AR'?a:e;
const HOURS=Array.from({length:18},(_,i)=>String(i+6).padStart(2,'0')+':00');
const today=()=>{const d=new Date();return new Date(d-d.getTimezoneOffset()*60000).toISOString().slice(0,10)};
const RECEPTION=['dashboard','new_patient','appointments','settings','patients','file','edit','chat'];
const can=f=>user.role!=='Reception'||RECEPTION.includes(f);

/* ---------- firebase (stage 1: sign-in only) ---------- */
const FB_CONFIG={apiKey:"AIzaSyDqcPNmRZDUUW1qpAxmPnGSeT5kLe7mNYQ",authDomain:"dentaid-91a27.firebaseapp.com",projectId:"dentaid-91a27",
  storageBucket:"dentaid-91a27.firebasestorage.app",messagingSenderId:"1070504573586",appId:"1:1070504573586:web:ac5d6831528d4e4446844b"};
const DOCTOR_EMAIL='doctor@dentaid.com';
const FB_BASE='https://www.gstatic.com/firebasejs/11.6.0/';
const withTimeout=(p,ms)=>Promise.race([p,new Promise((_,no)=>setTimeout(()=>no(new Error('timeout')),ms))]);
async function fbInit(){
  const [{initializeApp},A]=await withTimeout(Promise.all([import(FB_BASE+'firebase-app.js'),import(FB_BASE+'firebase-auth.js')]),60000);
  const app=initializeApp(FB_CONFIG);fb={A,auth:A.getAuth(app),app};
  await withTimeout(fb.auth.authStateReady(),20000);
}
function authMsg(e){
  const c=e&&e.code||'';
  if(c==='auth/network-request-failed')return L('لا يوجد اتصال بالإنترنت.','No internet connection.');
  if(c==='auth/too-many-requests')return L('محاولات كثيرة. انتظر قليلاً ثم حاول مرة أخرى.','Too many attempts. Wait a bit and try again.');
  if(c==='auth/weak-password')return L('كلمة المرور ضعيفة.','Password is too weak.');
  return L('البريد الإلكتروني أو كلمة المرور غير صحيحة!','Invalid email or password!');
}

/* ---------- storage ---------- */
const hex=b=>[...new Uint8Array(b)].map(x=>x.toString(16).padStart(2,'0')).join('');
async function hash(pw,salt){
  salt=salt||hex(crypto.getRandomValues(new Uint8Array(16)));
  const k=await crypto.subtle.importKey('raw',new TextEncoder().encode(pw),'PBKDF2',false,['deriveBits']);
  const s=Uint8Array.from(salt.match(/../g),h=>parseInt(h,16));
  return salt+'$'+hex(await crypto.subtle.deriveBits({name:'PBKDF2',hash:'SHA-256',salt:s,iterations:200000},k,256));
}
const req=r=>new Promise((ok,no)=>{r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error)});
async function save(){
  pushChanges();
  const tx=idb.transaction('s','readwrite');tx.objectStore('s').put(db,'db');
  await new Promise((ok,no)=>{tx.oncomplete=ok;tx.onerror=tx.onabort=()=>{alert(L('تعذر الحفظ!','Could not save!'));no(tx.error)}});
}
async function load(){
  const o=indexedDB.open('dentaid',1);o.onupgradeneeded=()=>o.result.createObjectStore('s');
  idb=await req(o);
  db=await req(idb.transaction('s').objectStore('s').get('db'));
  if(!db){
    db={users:[{name:'admin',pw:await hash('1234'),role:'Doctor'},{name:'reception',pw:await hash('1234'),role:'Reception'}],
        patients:[],appointments:[],visits:[],treatments:[],payments:[],clinic:'',nextAppt:1};
    await save();
  }
  await loadSig();
  navigator.storage?.persist?.();
}

/* ---------- cloud sync (Firestore) + chat ---------- */
const SYNC_ALL=['patients','appointments','visits','treatments','expenses'];
const syncCols=()=>user&&user.role==='Doctor'?SYNC_ALL:['patients','appointments'];
const sj=o=>JSON.stringify(o,(k,v)=>v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.keys(v).sort().map(x=>[x,v[x]])):v);
const READY_KEY='dentaid_cloud_v1';
const cloudReady=()=>{try{return localStorage.getItem(READY_KEY)==='1'}catch{return false}};
const sig=new Map();let sigClinic='',sigTimer=0,saveTimer=0,rTimer=0,syncErrShown=false;
let cloud=null,chatMsgs=[],chatLoaded=false,connecting=false,syncDeclined=false,syncRetries=0;

function baseline(){for(const c of SYNC_ALL)sig.set(c,new Map((db[c]||[]).map(o=>[String(o.id),sj(o)])));sigClinic=db.clinic||''}
async function loadSig(){
  if(!cloudReady())return;
  const s=await req(idb.transaction('s').objectStore('s').get('sig')).catch(()=>null);
  if(s){for(const c of SYNC_ALL)sig.set(c,new Map(s[c]||[]));sigClinic=s.clinic||''}else baseline();
}
function persistSig(){clearTimeout(sigTimer);sigTimer=setTimeout(()=>{
  const o={clinic:sigClinic};for(const c of SYNC_ALL)o[c]=[...(sig.get(c)||new Map())];
  try{idb.transaction('s','readwrite').objectStore('s').put(o,'sig')}catch{}},400)}
function persist(){clearTimeout(saveTimer);saveTimer=setTimeout(()=>{try{idb.transaction('s','readwrite').objectStore('s').put(db,'db')}catch{}},300)}

function syncErr(e){
  console.warn('sync',e);if(cloud)cloud.err=(e&&e.code)||'error';paintSync();
  if(!syncErrShown&&e&&e.code==='permission-denied'){syncErrShown=true;alert(L('تعذرت المزامنة: الصلاحيات غير مسموحة. راجع قواعد Firebase.','Sync failed: permission denied. Check the Firebase rules.'))}
}

/* send local changes (diff against what the cloud is known to have) */
function pushChanges(){
  if(!cloud||!cloud.on||!user)return;
  const {FS,fs}=cloud;
  for(const c of syncCols()){
    const m=sig.get(c)||new Map();sig.set(c,m);const seen=new Set();
    for(const o of db[c]||[]){const id=String(o.id),j=sj(o);seen.add(id);
      if(m.get(id)!==j){m.set(id,j);FS.setDoc(FS.doc(fs,c,id),JSON.parse(j)).catch(syncErr)}}
    for(const id of [...m.keys()])if(!seen.has(id)){m.delete(id);FS.deleteDoc(FS.doc(fs,c,id)).catch(syncErr)}
  }
  if((db.clinic||'')!==sigClinic){sigClinic=db.clinic||'';FS.setDoc(FS.doc(fs,'meta','clinic'),{name:sigClinic}).catch(syncErr)}
  persistSig();
}

/* apply what the cloud sends */
function applySnap(c,snap){
  const m=sig.get(c)||new Map();sig.set(c,m);let changed=false;
  if(!cloud.first[c]&&!snap.metadata.fromCache){
    cloud.first[c]=true;
    const ids=new Set(snap.docs.map(d=>d.id)),keep=(db[c]||[]).filter(o=>ids.has(String(o.id)));
    if(keep.length!==(db[c]||[]).length){db[c]=keep;changed=true}
    for(const k of [...m.keys()])if(!ids.has(k))m.delete(k);
  }
  const arr=db[c]||(db[c]=[]);
  snap.docChanges().forEach(ch=>{
    const id=ch.doc.id,i=arr.findIndex(o=>String(o.id)===id);
    if(ch.type==='removed'){if(i>=0){arr.splice(i,1);changed=true}m.delete(id)}
    else{const o=ch.doc.data(),j=sj(o);
      if(i<0){arr.push(o);changed=true}else if(sj(arr[i])!==j){arr[i]=o;changed=true}
      m.set(id,j)}
  });
  persistSig();
  if(changed){persist();refreshView()}
}

function drawSlots(keep){
  const prev=keep&&$('#time')?$('#time').value:'',t=taken(val('date'));
  $('#time').innerHTML=HOURS.map(h=>`<option value="${h}" ${t.has(h)?'disabled':''}>${h}${t.has(h)?L(' ❌ محجوز',' ❌ Booked'):''}</option>`).join('');
  const now=val('date')===today()?new Date().getHours():0,free=HOURS.filter(h=>!t.has(h));
  $('#time').value=prev&&free.includes(prev)?prev:(free.find(h=>+h.slice(0,2)>=now)||free[0]||'');
}
function drawApptList(){const l=$('#appt_list');if(!l)return;l.innerHTML=apptCards([...db.appointments].sort(byTime),true);drawSlots(true)}
function refreshView(){clearTimeout(rTimer);rTimer=setTimeout(()=>{
  if(!user)return;
  const ae=document.activeElement,typing=ae&&/^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName);
  if(view==='patients'){const q=$('#q');if(q)q.dispatchEvent(new Event('input'))}
  else if(view==='appointments')drawApptList();
  else if(view==='accounts'){drawAccounts();drawYear()}
  else if((view==='dashboard'||view==='file')&&!typing)render();
  else if(view!=='chat')paintBadge();
},120)}

const conflict=a=>a.status!=='absent'&&db.appointments.some(x=>x.id!==a.id&&x.date===a.date&&x.time===a.time&&x.status!=='absent')
  ?`<br><b style="color:#c62828">${L('⚠️ تعارض: موعدان في نفس الوقت','⚠️ Conflict: two appointments at the same time')}</b>`:'';

async function nextPatientCode(){
  const local=db.patients.reduce((m,p)=>Math.max(m,+String(p.id).split('-')[1]||0),0);
  if(cloud&&cloud.on){
    try{
      const {FS,fs}=cloud,ref=FS.doc(fs,'meta','counters');
      const n=await withTimeout(FS.runTransaction(fs,async t=>{
        const s=await t.get(ref),cur=s.exists()?(s.data().patientSeq||0):0,nx=Math.max(cur,local)+1;
        t.set(ref,{patientSeq:nx},{merge:true});return nx}),6000);
      return 'P-'+String(n).padStart(6,'0');
    }catch(e){console.warn('code counter',e)}
  }
  return 'P-'+String(local+1).padStart(6,'0');
}

async function uploadAll(){
  const {FS,fs}=cloud,ops=[];
  for(const c of SYNC_ALL)for(const o of db[c]||[])ops.push([FS.doc(fs,c,String(o.id)),JSON.parse(sj(o))]);
  if(db.clinic)ops.push([FS.doc(fs,'meta','clinic'),{name:db.clinic}]);
  ops.push([FS.doc(fs,'meta','counters'),{patientSeq:db.patients.reduce((m,p)=>Math.max(m,+String(p.id).split('-')[1]||0),0)}]);
  for(let i=0;i<ops.length;i+=400){
    const b=FS.writeBatch(fs);ops.slice(i,i+400).forEach(([r,d])=>b.set(r,d));
    await withTimeout(b.commit(),90000);
  }
}

/* first time this device talks to the cloud */
async function firstConnect(){
  const {FS,fs}=cloud;
  try{await req(idb.transaction('s','readwrite').objectStore('s').put(JSON.parse(JSON.stringify(db)),'db_before_cloud'))}catch{}
  const n=c=>(db[c]||[]).length;
  if(user.role==='Doctor'&&SYNC_ALL.some(n)){
    const r=await withTimeout(FS.getDocsFromServer(FS.query(FS.collection(fs,'patients'),FS.limit(1))),20000);
    if(r.empty){
      const msg=L(`رفع بيانات هذا الجهاز إلى السحابة؟\nالمرضى: ${n('patients')} — المواعيد: ${n('appointments')} — الزيارات: ${n('visits')} — المصروفات: ${n('expenses')}\n\nموافق = رفع ومزامنة، إلغاء = تأجيل (يستمر العمل على الجهاز فقط).`,
        `Upload this device's data to the cloud?\nPatients: ${n('patients')} — Appointments: ${n('appointments')} — Visits: ${n('visits')} — Expenses: ${n('expenses')}\n\nOK = upload and sync, Cancel = later (keeps working on this device only).`);
      if(!confirm(msg))return false;
      await uploadAll();baseline();try{localStorage.setItem(READY_KEY,'1')}catch{}persistSig();return true;
    }
  }
  /* otherwise the cloud is the source of truth: a copy of this device's data stays saved as db_before_cloud */
  for(const c of SYNC_ALL)db[c]=[];db.clinic='';
  baseline();try{localStorage.setItem(READY_KEY,'1')}catch{}persistSig();persist();
  return true;
}

async function startSync(){
  if(cloud||!fb||!user||!fb.auth.currentUser)return;
  cloud={on:false,first:{},unsubs:[],err:''};
  const me=cloud;
  try{
    const FS=await withTimeout(import(FB_BASE+'firebase-firestore.js'),60000);
    let fs;
    try{fs=FS.initializeFirestore(fb.app,{localCache:FS.persistentLocalCache({tabManager:FS.persistentMultipleTabManager()})})}
    catch{fs=FS.getFirestore(fb.app)}
    Object.assign(me,{FS,fs});
    if(!cloudReady()&&!(await firstConnect())){if(cloud===me)cloud=null;syncDeclined=true;paintSync();return}
    if(cloud!==me)return;
    me.on=true;syncRetries=0;pushChanges();
    for(const c of syncCols())me.unsubs.push(FS.onSnapshot(FS.collection(fs,c),s=>applySnap(c,s),syncErr));
    me.unsubs.push(FS.onSnapshot(FS.doc(fs,'meta','clinic'),s=>{
      const nm=s.exists()?(s.data().name||''):'';
      if(nm!==(db.clinic||'')&&!(s.metadata&&s.metadata.hasPendingWrites)){db.clinic=nm;sigClinic=nm;persist();persistSig();
        const sm=document.querySelector('header small');if(sm)sm.firstChild.textContent=nm+' '}
    },syncErr));
    me.unsubs.push(FS.onSnapshot(FS.query(FS.collection(fs,'chat'),FS.orderBy('ts','desc'),FS.limit(100)),onChat,syncErr));
    paintSync();
  }catch(e){
    console.warn('startSync',e);if(cloud===me)cloud=null;paintSync();
    if(syncRetries++<6)setTimeout(()=>{if(user&&!cloud&&fb)startSync()},Math.min(30000,5000*syncRetries));
    if(!/timeout|network|unavailable|Failed to fetch|dynamically/i.test(String(e&&(e.message||e.code)||'')))alert(L('تعذر بدء المزامنة: ','Could not start sync: ')+(e&&(e.code||e.message)||e));
  }
}
function stopSync(){syncDeclined=false;if(cloud)cloud.unsubs.forEach(f=>{try{f()}catch{}});cloud=null;chatMsgs=[];chatLoaded=false;paintBadge();paintSync()}

/* chat */
const chatName=e=>e===DOCTOR_EMAIL?L('الدكتور','Doctor'):L('الأسيستانت','Assistant');
const readKey=()=>'dentaid_chat_read_'+(user?user.name:'');
const lastRead=()=>{try{return +localStorage.getItem(readKey())||0}catch{return 0}};
const markRead=()=>{try{localStorage.setItem(readKey(),String(Math.max(0,...chatMsgs.map(m=>m.ts||0))))}catch{}};
const unread=()=>user?chatMsgs.filter(m=>m.from!==user.name&&(m.ts||0)>lastRead()).length:0;
function onChat(snap){
  const known=new Set(chatMsgs.map(m=>m.id));
  chatMsgs=snap.docs.map(d=>({id:d.id,...d.data()})).sort((a,b)=>(a.ts||0)-(b.ts||0));
  const fresh=chatLoaded?chatMsgs.filter(m=>!known.has(m.id)&&m.from!==user.name):[];
  const firstLoad=!chatLoaded;chatLoaded=true;
  if(firstLoad&&view!=='chat'&&unread()>0)toast(L(`💬 عندك ${unread()} رسالة جديدة`,`💬 ${unread()} new message(s)`));
  if(view==='chat'){markRead();drawChat()}
  else if(fresh.length){const m=fresh[fresh.length-1];toast(`💬 ${chatName(m.from)}: ${m.text}`)}
  paintBadge();
}
function drawChat(){
  const box=$('#chat_box');if(!box)return;
  const atEnd=box.scrollHeight-box.scrollTop-box.clientHeight<80;
  box.innerHTML=chatMsgs.length?chatMsgs.map(m=>{
    const me=m.from===user.name,d=new Date(m.ts||0),t=(d.toDateString()===new Date().toDateString()?'':(d.getMonth()+1)+'/'+d.getDate()+' ')+d.toTimeString().slice(0,5);
    return `<div class="msg ${me?'me':'they'}"><small>${esc(chatName(m.from))} · <span dir="ltr">${t}</span></small><div>${esc(m.text).replace(/\n/g,'<br>')}</div>
    ${user.role==='Doctor'?`<button class="x" data-act="delMsg" data-id="${esc(m.id)}" aria-label="delete">✕</button>`:''}</div>`}).join('')
    :`<p style="text-align:center;opacity:.6">${cloud&&cloud.on?L('لا توجد رسائل بعد','No messages yet'):cloudWait()}</p>`;
  if(atEnd||!drawChat.done)box.scrollTop=box.scrollHeight;drawChat.done=true;
}
function toast(t){
  let el=$('#toast');if(!el){el=document.createElement('div');el.id='toast';el.dataset.act='toastGo';document.body.append(el)}
  el.textContent=t;el.hidden=false; /* stays until tapped or the chat is opened */
}
function paintBadge(){
  const n=unread(),d=$('#dot');if(d)d.textContent=n?' 🔴':'';
  const b=document.querySelector('nav [data-id=chat]');if(b)b.textContent=L('💬 الشات','💬 Chat')+(n?` (${n})`:'');
}
const syncIcon=()=>!user?'':cloud&&cloud.on?(cloud.err?'⚠️':navigator.onLine?'☁️':'📴'):syncDeclined?'💾':(fb||connecting)?'⏳':'⚠️';
const cloudWait=()=>fb||connecting?L('لسه بيتصل بالسحابة… استنى لحظات وحاول تاني.','Still connecting to the cloud… wait a moment and try again.')
  :L('مفيش اتصال بالخدمة حالياً. تأكد من النت، وبيحاول تلقائياً.','No connection to the service right now. Check your internet; it keeps retrying.');
function paintSync(){const s=$('#sync');if(s)s.textContent=syncIcon()}
addEventListener('online',paintSync);addEventListener('offline',paintSync);
document.head.insertAdjacentHTML('beforeend',`<style>
.chatbox{height:55vh;overflow-y:auto;padding:6px;border:1px solid #9ab;border-radius:10px;margin-bottom:8px}
.msg{max-width:82%;margin:6px 0;padding:8px 10px;border-radius:12px;position:relative;word-break:break-word}
.msg.me{background:#1565c0;color:#fff;margin-inline-start:auto}.msg.they{background:#e8eef6;color:#123;margin-inline-end:auto}
.msg small{opacity:.75;display:block}.msg .x{position:absolute;top:2px;inset-inline-end:4px;background:none;border:0;color:inherit;opacity:.6;padding:0 4px;min-width:0;width:auto}
#toast{position:fixed;bottom:16px;inset-inline:16px;background:#123;color:#fff;padding:12px 14px;border-radius:12px;z-index:50;box-shadow:0 2px 12px #0006}
</style>`);

/* ---------- helpers ---------- */
const normCode=c=>{c=String(c||'').trim().toUpperCase();const m=c.match(/^(?:P-)?(\d+)$/);return m?'P-'+m[1].padStart(6,'0'):c};
const patient=c=>db.patients.find(p=>p.id===normCode(c));
const taken=d=>new Set(db.appointments.filter(a=>a.date===d&&a.status!=='absent').map(a=>a.time));
const STATUS={upcoming:['قادم','Upcoming'],present:['حضر ✅','Present ✅'],absent:['لم يحضر ❌','Absent ❌']};

/* ---------- WhatsApp ---------- */
function whatsappNumber(raw){
  let n=String(raw||'').replace(/\D/g,'');

  if(n.startsWith('0020')) n=n.slice(4);
  else if(n.startsWith('20')) n=n.slice(2);

  if(n.startsWith('0')) n=n.slice(1);

  if(!/^1[0125]\d{8}$/.test(n)) return '';

  return '20'+n;
}

function openWhatsApp(p,a=null){
  if(!p || !p.phone){
    alert(L('لا يوجد رقم هاتف مسجل للمريض.','No phone number is saved for this patient.'));
    return;
  }

  const phone=whatsappNumber(p.phone);

  if(!phone){
    alert(L('رقم الهاتف غير صالح. راجع الرقم في ملف المريض.','Invalid phone number. Check the patient file.'));
    return;
  }

  const message=a
    ? L(
      `أهلاً يا ${p.name}، بنفكرك بموعدك في العيادة يوم ${a.date} الساعة ${a.time}. نتمنى نشوفك على خير.`,
      `Hello ${p.name}, this is a reminder of your clinic appointment on ${a.date} at ${a.time}. We look forward to seeing you.`
    )
    : L(
      `أهلاً يا ${p.name}، بنبعت لحضرتك رسالة من العيادة. نتمنى تكون بخير.`,
      `Hello ${p.name}, this is a message from the clinic. We hope you are doing well.`
    );

  window.open(
    `https://wa.me/${phone}?text=${encodeURIComponent(message)}`,
    '_blank'
  );
}

/* generic chat icon; uses whatsapp.png instead if that file is next to the app */
let waImage=false;
{const i=new Image();i.onload=()=>{waImage=true;if(user&&['dashboard','appointments','file'].includes(view))render()};i.src='whatsapp.png';}
const waLabel=()=>(waImage?'<img src="whatsapp.png" alt="" class="wa-ic">':
  '<svg class="wa-ic" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M4 3h16a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H9l-5 4v-4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z"/></svg>')+L('واتساب','WhatsApp');

/* ---------- tooth chart (FDI) ---------- */
document.head.insertAdjacentHTML('beforeend',`<style>
.wa-ic{width:18px;height:18px;vertical-align:middle;margin-inline-end:6px}
.chart{direction:ltr;overflow-x:auto;margin:8px 0}
.jaw{display:grid;grid-template-columns:repeat(8,1fr);gap:3px;margin-bottom:8px}
.chart button.tooth{min-width:0;width:100%;margin:0;padding:9px 0;font-size:13px;background:#fff;color:#123;border:1px solid #9ab;border-radius:6px}
.chart button.tooth.on{background:#1565c0;color:#fff;border-color:#1565c0}
</style>`);
const range=(a,b)=>Array.from({length:Math.abs(b-a)+1},(_,i)=>a<b?a+i:a-i);
/* each row is one quadrant, so the buttons stay large enough on a phone */
const quad=(a,b)=>`<div class="jaw">${range(a,b).map(n=>`<button type="button" class="tooth" data-act="tooth" data-id="${n}">${n}</button>`).join('')}</div>`;
const toothChart=()=>`<div class="chart">
  <small>${L('علوي يمين المريض / علوي شمال','Upper right / Upper left')}</small>${quad(18,11)}${quad(21,28)}
  <small>${L('سفلي يمين المريض / سفلي شمال','Lower right / Lower left')}</small>${quad(48,41)}${quad(31,38)}
  <details><summary>${L('الأسنان اللبني','Primary teeth')}</summary>${quad(55,51)}${quad(61,65)}${quad(85,81)}${quad(71,75)}</details></div>`;
const teethList=()=>{const x=$('#teeth').value.trim();return x.split(/^[\d\s,،]+$/.test(x)?/[\s,،]+/:/[,،]+/).map(t=>t.trim()).filter(Boolean)};
function markTeeth(){
  const sel=new Set(teethList());
  document.querySelectorAll('.tooth').forEach(b=>{const on=sel.has(b.dataset.id);b.classList.toggle('on',on);b.setAttribute('aria-pressed',on)});
}

function go(v,p){if(user&&!can(v))return;view=v;param=p??null;render();scrollTo(0,0)}
const field=(id,label,val='',type='text')=>`<label for="${id}">${label}</label><input id="${id}" type="${type}" value="${esc(val)}" autocomplete="off">`;
const area=(id,label,val='')=>`<label for="${id}">${label}</label><textarea id="${id}" rows="3">${esc(val)}</textarea>`;
const val=id=>$('#'+id).value.trim();

function apptCards(list,del){
  if(!list.length)return `<div class="card">${L('لا توجد مواعيد','No appointments')}</div>`;
  return list.map(a=>{const p=patient(a.pid)||{};return `<div class="card"><b>${esc(p.name)}</b> (${esc(a.pid)})<br>
  ${esc(a.date)} — ${esc(a.time)} — <span dir="ltr">${esc(p.phone)}</span><br>${esc(a.reason)}<br>${L(...STATUS[a.status])}${conflict(a)}
  <div class="row">
  <button class="green" data-act="whatsappAppt" data-id="${a.id}">${waLabel()}</button>
  <button class="green" data-act="present" data-id="${a.id}">${L('حضر','Present')}</button>
  <button class="gray" data-act="absent" data-id="${a.id}">${L('لم يحضر','Absent')}</button>
  ${del?`<button class="red" data-act="delAppt" data-id="${a.id}">${L('حذف','Delete')}</button>`:''}</div></div>`}).join('');
}

const byTime=(a,b)=>(a.date+a.time).localeCompare(b.date+b.time);

function patientForm(p={}){
  return `<div class="card">${field('name',L('اسم المريض','Patient name'),p.name)}${field('phone',L('رقم الهاتف','Phone'),p.phone,'tel')}
  ${field('age',L('السن / تاريخ الميلاد','Age / Date of birth'),p.age)}${field('address',L('العنوان','Address'),p.address)}
  ${area('notes',L('ملاحظات عامة','General notes'),p.notes)}${area('allergies',L('الحساسية والأدوية','Allergies & medications'),p.allergies)}
  <button class="green full" data-act="savePatient" data-id="${esc(p.id||'')}">${L('حفظ','Save')}</button></div>`;
}

/* ---------- visits & files ---------- */
const money=v=>Math.round((+v||0)*100)/100;
const fmt=v=>money(v).toLocaleString('en',{minimumFractionDigits:2});
const treatment=id=>db.treatments.find(t=>t.id===id);
const paidOn=(tid,skip)=>money(db.visits.filter(v=>v.tid===tid&&v.id!==skip).reduce((n,v)=>n+v.paid,0));
let lastId=0;const newId=()=>lastId=Math.max(lastId+1,Date.now()*1000+Math.floor(Math.random()*1000));
const nowStamp=()=>today()+'T'+new Date().toTimeString().slice(0,5);
const store=m=>idb.transaction('s',m).objectStore('s');
const fileRange=pid=>IDBKeyRange.bound('file:'+pid,'file:'+pid+'￿');
const fileKeys=pid=>req(store('readonly').getAllKeys(fileRange(pid||'')));

function saveVisit(pid,id,d){
  const v=id?db.visits.find(x=>x.id===id):null;
  const tid=v?v.tid:d.tid, t=tid?treatment(tid):null;
  const total=money(v||!t?d.total:t.total), paid=money(d.paid), others=t?paidOn(t.id,id):0;
  if(!(total>=0&&paid>=0))return L('أدخل أرقام صحيحة وغير سالبة.','Enter valid, non-negative numbers.');
  if(total<others)return L('الإجمالي أقل من المدفوع في باقي الزيارات: ','Total is below what other visits paid: ')+fmt(others);
  if(paid>money(total-others))return L('المدفوع أكبر من المتبقي: ','Paid exceeds the remaining: ')+fmt(total-others);
  if(t&&total===0&&db.visits.some(x=>x.tid===t.id&&x.id!==id))return L('العلاج مرتبط بزيارات أخرى.','Treatment has other visits.');
  let link=t?t.id:null;
  if(total>0){
    if(!t){link=newId();db.treatments.push({id:link,pid,desc:d.procedure,total,date:d.date})}
    else{t.total=total;if(v&&db.visits.filter(x=>x.tid===t.id).length===1){t.date=d.date;t.desc=d.procedure}}
  }else if(t){db.treatments=db.treatments.filter(x=>x!==t);link=null}
  const data={date:d.date,complaint:d.complaint,diagnosis:d.diagnosis,teeth:d.teeth,procedure:d.procedure,paid,tid:link};
  if(v)Object.assign(v,data);else db.visits.push({id:newId(),pid,...data});
  return '';
}

function visitCards(pid){
  const list=db.visits.filter(v=>v.pid===pid).sort((a,b)=>b.date.localeCompare(a.date)||b.id-a.id);
  if(!list.length)return `<div class="card">${L('لا توجد زيارات','No visits')}</div>`;
  return list.map(v=>{const t=treatment(v.tid);
    const upto=t?db.visits.filter(x=>x.tid===v.tid&&(x.date<v.date||(x.date===v.date&&x.id<=v.id))).reduce((n,x)=>n+x.paid,0):0;
    return `<div class="card"><b dir="ltr">${esc(v.date.replace('T',' '))}</b><br>
    ${[[L('الشكوى','Complaint'),v.complaint],[L('التشخيص','Diagnosis'),v.diagnosis],[L('الأسنان','Teeth'),v.teeth],[L('الإجراء','Procedure'),v.procedure]]
      .map(([k,x])=>`${k}: ${esc(x||'—')}<br>`).join('')}
    <b>${L('الإجمالي','Total')}: ${fmt(t?t.total:0)} | ${L('المدفوع','Paid')}: ${fmt(v.paid)} | ${L('المتبقي','Remaining')}: ${fmt(t?t.total-upto:0)}</b>
    <div class="row"><button data-act="editVisit" data-id="${v.id}">${L('تعديل الزيارة','Edit visit')}</button></div></div>`}).join('');
}

function visitForm(v){
  const t=v&&treatment(v.tid);
  const open=db.treatments.filter(x=>x.pid===(v?v.pid:param)&&x.total-paidOn(x.id)>0);
  return `<div class="card">${v?'':`<label for="tid">${L('العلاج','Treatment')}</label><select id="tid"><option value="">${L('➕ علاج جديد','➕ New treatment')}</option>
    ${open.map(x=>`<option value="${x.id}">${esc(x.desc||L('علاج','Treatment'))} — ${L('المتبقي','Remaining')} ${fmt(x.total-paidOn(x.id))}</option>`).join('')}</select>`}
  ${field('complaint',L('الشكوى','Complaint'),v?.complaint)}${field('diagnosis',L('التشخيص','Diagnosis'),v?.diagnosis)}
  ${field('teeth',L('السن المعني','Tooth'),v?.teeth)}${toothChart()}${field('procedure',L('الإجراء الطبي','Procedure'),v?.procedure)}
  ${field('total',L('الإجمالي (ج.م)','Total (EGP)'),t?t.total:v?0:'','number')}${field('paid',L('المدفوع (ج.م)','Paid (EGP)'),v?v.paid:'','number')}
  ${field('vdate',L('تاريخ ووقت الحضور','Visit date & time'),v?v.date:nowStamp(),'datetime-local')}
  <button class="green full" data-act="saveVisit" data-id="${v?v.id:''}">${L('حفظ الزيارة','Save visit')}</button></div>`;
}

async function drawFiles(pid){
  const keys=await fileKeys(pid), box=$('#files');
  const files=await Promise.all(keys.map(k=>req(store('readonly').get(k))));
  if(!box||!box.isConnected)return;
  box.innerHTML='';
  files.forEach((f,i)=>{
    const d=document.createElement('div');d.className='card';
    const url=URL.createObjectURL(f.blob);
    d.innerHTML=(f.blob.type.startsWith('image/')?`<img src="${url}" style="max-width:100%;border-radius:8px"><br>`:'')+
      `<a href="${url}" download="${esc(f.name)}">${esc(f.name)}</a>
      <div class="row"><button class="red" data-act="delFile" data-id="${esc(keys[i])}">${L('حذف','Delete')}</button></div>`;
    box.append(d);
  });
}

/* ---------- accounts ---------- */
const CATS={'المعمل':['المعمل','Lab'],'الخامات':['الخامات','Materials'],'عام':['عام','General']};
const ROWS=[['total_cost','إجمالي تكلفة العلاج','Total treatment cost'],['collected','الإيرادات المحصلة','Collected income'],
  ['lab','مصروفات المعمل','Lab expenses'],['materials','مصروفات الخامات','Material expenses'],['general','المصروفات العامة','General expenses'],
  ['expenses','إجمالي المصروفات','Total expenses'],['net','صافي الربح','Net profit'],['remaining','المتبقي على المرضى','Outstanding'],
  ['visits','عدد الزيارات','Visits'],['appts','عدد المواعيد','Appointments']];

function monthAccounts(ym){
  const inM=x=>x.date.startsWith(ym), sum=(a,f)=>money(a.reduce((n,x)=>n+f(x),0));
  const t=db.treatments.filter(inM), v=db.visits.filter(inM), e=(db.expenses||[]).filter(inM);
  const cat=c=>sum(e.filter(x=>x.cat===c),x=>x.amount);
  const collected=sum(v,x=>x.paid), expenses=sum(e,x=>x.amount);
  return {total_cost:sum(t,x=>x.total),collected,lab:cat('المعمل'),materials:cat('الخامات'),general:cat('عام'),expenses,
    net:money(collected-expenses),remaining:sum(t,x=>x.total-paidOn(x.id)),visits:v.length,appts:db.appointments.filter(inM).length};
}

const accCard=(title,d)=>`<div class="card"><b>${title}</b><br>${ROWS.map(([k,a,e])=>{
  const x=k==='visits'||k==='appts'?d[k]:fmt(d[k]);return `${L(a,e)}: ${k==='net'?`<b>${x}</b>`:x}<br>`}).join('')}</div>`;

function drawAccounts(){
  const ym=val('month');if(!/^\d{4}-\d{2}$/.test(ym))return;
  $('#month_out').innerHTML=accCard(L('💰 حسابات شهر ','💰 Month ')+ym,monthAccounts(ym))+expenseCards(ym);
}

function expenseCards(ym){
  const list=(db.expenses||[]).filter(x=>x.date.startsWith(ym)).sort((a,b)=>b.date.localeCompare(a.date)||b.id-a.id);
  return `<h3>${L('مصروفات الشهر','Month expenses')}</h3>`+(list.length?list.map(x=>`<div class="card"><b>${esc(x.title)}</b> — ${fmt(x.amount)}<br>
  ${esc(L(...(CATS[x.cat]||[x.cat,x.cat])))} — <span dir="ltr">${esc(x.date)}</span>${x.notes?'<br>'+esc(x.notes):''}
  <div class="row"><button data-act="editExpense" data-id="${x.id}">${L('تعديل','Edit')}</button>
  <button class="red" data-act="delExpense" data-id="${x.id}">${L('حذف','Delete')}</button></div></div>`).join('')
  :`<div class="card">${L('لا توجد مصروفات','No expenses')}</div>`);
}

function drawYear(){
  const y=val('year');if(!/^\d{4}$/.test(y))return;
  const months=Array.from({length:12},(_,i)=>String(i+1).padStart(2,'0')), data=months.map(m=>monthAccounts(y+'-'+m));
  const total=Object.fromEntries(ROWS.map(([k])=>[k,money(data.reduce((n,d)=>n+d[k],0))]));
  $('#year_out').innerHTML=accCard(L('إجمالي سنة ','Year total ')+y,total)+
    data.map((d,i)=>`<details><summary class="card">${months[i]}/${y} — ${L('صافي','Net')}: ${fmt(d.net)}</summary>${accCard(months[i]+'/'+y,d)}</details>`).join('');
}

/* ---------- screens ---------- */
const screens={
  dashboard(){
    const d=db.visits.filter(v=>v.date.startsWith(today()));
    const money_=can('accounts')?`<br>${L('دخل اليوم','Income today')}: <b>${fmt(d.reduce((n,v)=>n+v.paid,0))}</b><br>${L('المتأخرات','Outstanding')}: <b>${fmt(db.treatments.reduce((n,t)=>n+t.total-paidOn(t.id),0))}</b>`:'';
    return `<div class="card">${L('إجمالي المرضى','Total patients')}: <b>${db.patients.length}</b><br>${can('accounts')?`<br>${L('زيارات اليوم','Visits today')}: <b>${d.length}</b>`:''}${money_}</div>
    <h3>${L('مواعيد اليوم','Today\'s appointments')}</h3>${apptCards(db.appointments.filter(a=>a.date===today()).sort(byTime))}`;
  },
  new_patient:()=>patientForm(),
  edit:()=>patientForm(patient(param)),
  patients(){
    return `<input id="q" placeholder="${L('بحث بالاسم أو الهاتف أو الكود','Search name, phone or code')}"><div id="list" style="margin-top:10px"></div>`;
  },
  file(){
    const p=patient(param);
    const rows=[[L('الكود','Code'),p.id],[L('الاسم','Name'),p.name],[L('الهاتف','Phone'),p.phone],[L('السن','Age'),p.age],
      [L('العنوان','Address'),p.address],[L('أول زيارة','First visit'),p.first],[L('الحساسية والأدوية','Allergies'),p.allergies],[L('ملاحظات','Notes'),p.notes]];
    return `<div class="card">${rows.map(([k,v])=>`<p><b>${k}:</b> ${esc(v||'—')}</p>`).join('')}
    <div class="row">
    <button class="green" data-act="whatsappPatient" data-id="${p.id}">${waLabel()}</button>
    <button data-act="editPatient" data-id="${p.id}">${L('تعديل','Edit')}</button>
    ${can('visits')?`<button class="red" data-act="delPatient" data-id="${p.id}">${L('حذف الملف','Delete file')}</button>`:''}</div></div>
    ${can('visits')?`<button class="green full" data-act="newVisit" data-id="${p.id}">${L('➕ زيارة جديدة','➕ New visit')}</button>
    <h3>${L('سجل الزيارات','Visit history')}</h3>${visitCards(p.id)}
    <h3>${L('📁 الأشعة والصور والمستندات','📁 X-rays, photos & documents')}</h3>
    <input id="upload" type="file" accept="image/*,application/pdf" multiple><div id="files" style="margin-top:10px"></div>`:''}`;
  },
  visit:()=>visitForm(),
  editv:()=>visitForm(db.visits.find(v=>v.id===+param)),
  appointments(){
    return `<div class="card">${field('code',L('كود المريض','Patient code'))}<p id="who">—</p>
    ${field('date',L('التاريخ','Date'),param||today(),'date')}<label for="time">${L('الساعة','Time')}</label><select id="time"></select>
    ${field('reason',L('سبب الزيارة','Reason'))}<button class="green full" data-act="book">${L('حجز موعد','Book')}</button></div>
    <div id="appt_list">${apptCards([...db.appointments].sort(byTime),true)}</div>`;
  },
  accounts(){
    return `<div class="card">${field('month',L('الشهر','Month'),today().slice(0,7),'month')}</div><div id="month_out"></div>
    <div class="card"><b>${L('➕ تسجيل مصروف جديد للعيادة','➕ New clinic expense')}</b>
    ${field('etitle',L('عنوان المصروف','Title'))}${field('eamount',L('المبلغ (ج.م)','Amount (EGP)'),'','number')}
    <label for="ecat">${L('نوع المصروف','Category')}</label><select id="ecat">${Object.entries(CATS).map(([k,v])=>`<option value="${k}" ${k==='عام'?'selected':''}>${L(...v)}</option>`).join('')}</select>
    ${field('edate',L('تاريخ المصروف','Date'),today(),'date')}${field('enotes',L('ملاحظات','Notes'))}
    <button class="red full" data-act="saveExpense" id="esave" data-id="">${L('💾 حفظ المصروف','💾 Save expense')}</button>
    <button class="gray full" data-act="cancelExpense" id="ecancel" hidden>${L('إلغاء التعديل','Cancel edit')}</button></div>
    <div class="card">${field('year',L('📅 ملخص السنة','📅 Year summary'),today().slice(0,4),'number')}</div><div id="year_out"></div>`;
  },
  settings(){
    return `<div class="card"><b dir="ltr">${esc(user.name)}</b> — ${user.role==='Doctor'?L('الدكتور','Doctor'):L('الاستقبال','Reception')}
    ${field('old',L('كلمة المرور الحالية','Current password'),'','password')}
    ${field('np',L('كلمة المرور الجديدة','New password'),'','password')}${field('np2',L('تأكيد كلمة المرور','Confirm password'),'','password')}
    <button class="green full" data-act="saveUser">${L('تغيير كلمة المرور','Change password')}</button></div>
    ${can('clinic_name')?`<div class="card">${field('clinic',L('اسم العيادة','Clinic name'),db.clinic)}
    <button class="full" data-act="saveClinic">${L('حفظ اسم العيادة','Save clinic name')}</button></div>`:''}`;
  },
  chat(){
    return `<div id="chat_box" class="chatbox"></div><div class="card"><textarea id="msg" rows="2" placeholder="${L('اكتب رسالة…','Write a message…')}"></textarea>
    <button class="green full" data-act="sendMsg">${L('إرسال','Send')}</button></div>`;
  },
  backup(){
    return `<div class="card"><p>${L('احفظ نسخة بانتظام في مكان آمن. الملف فيه بيانات المرضى ومش مشفر.','Back up regularly to a safe place. The file holds patient data and is not encrypted.')}</p>
    <button class="full" data-act="export">${L('حفظ نسخة احتياطية','Save backup')}</button>
    <label>${L('استرجاع من نسخة','Restore from backup')}</label><input id="restore" type="file" accept=".json"></div>`;
  }
};

const MENU=[['dashboard','🏠 Dashboard','🏠 Dashboard'],['patients','👤 المرضى والبحث','👤 Patients'],['new_patient','➕ مريض جديد','➕ New Patient'],
  ['appointments','📅 إدارة المواعيد','📅 Appointments'],['accounts','💰 الحسابات والمصروفات','💰 Accounts & Expenses'],['chat','💬 الشات','💬 Chat'],['settings','⚙️ إعدادات الحساب','⚙️ Settings'],['backup','💾 نسخة احتياطية','💾 Backup']];
const TITLES={file:['ملف المريض','Patient File'],edit:['تعديل البيانات','Edit Patient'],visit:['زيارة جديدة','New Visit'],editv:['تعديل الزيارة','Edit Visit']};

function render(){
  document.documentElement.dir=lang==='AR'?'rtl':'ltr';document.documentElement.lang=lang.toLowerCase();
  const langBtn=`<button data-act="lang">${L('English','العربية')}</button>`;
  if(!user){
    const box=fbBusy?`<div class="card">${L('جارٍ التحميل…','Loading…')}</div>`
      :!fb?`<div class="card">${L('تعذر الاتصال بالخدمة. تأكد من الإنترنت ثم أعد المحاولة.','Could not reach the service. Check your internet and retry.')}
        <p dir="ltr"><small>${esc(fbErr)}</small></p><button class="full" data-act="reload">${L('إعادة المحاولة','Retry')}</button></div>`
      :`<form id="login" class="card">${field('u',L('البريد الإلكتروني','Email'),'','email')}${field('p',L('كلمة المرور','Password'),'','password')}
        <button class="green full">${L('دخول','Login')}</button></form>`;
    $('#app').innerHTML=`<main><h1 style="text-align:center">🦷 DentAid Pro</h1>${box}${langBtn}</main>`;
    if($('#login')){
      $('#u').autocapitalize='none';$('#u').dir='ltr';
      $('#login').onsubmit=async e=>{e.preventDefault();
        const btn=e.target.querySelector('button');btn.disabled=true;
        try{await fb.A.signInWithEmailAndPassword(fb.auth,val('u').toLowerCase(),$('#p').value)}
        catch(err){alert(authMsg(err));btn.disabled=false}};
    }
    return;
  }
  const title=TITLES[view]||MENU.find(m=>m[0]===view).slice(1);
  $('#app').innerHTML=`<header><button data-act="menu" aria-label="menu">☰<span id="dot"></span></button><div><b>${L(...title)}</b><small>${esc(db.clinic)} <span id="sync">${syncIcon()}</span></small></div></header>
  <div class="shade" data-act="menu" hidden></div><nav hidden><p style="color:#fff"><b>🦷 DentAid Pro</b><br>👤 ${esc(user.name)} | ${user.role}</p>
  ${MENU.filter(m=>can(m[0])).map(m=>`<button data-act="nav" data-id="${m[0]}">${L(m[1],m[2])}</button>`).join('')}
  ${langBtn}<button class="red" data-act="logout">${L('🚪 تبديل المستخدم','🚪 Switch User')}</button></nav><main>${screens[view]()}</main>`;
  if(view==='patients'){
    const draw=()=>{const q=val('q').toLowerCase();
      $('#list').innerHTML=db.patients.filter(p=>[p.name,p.phone,p.id].some(x=>x.toLowerCase().includes(q)))
      .sort((a,b)=>a.name.localeCompare(b.name)).map(p=>`<div class="card" data-act="open" data-id="${p.id}"><b>${esc(p.name)}</b><br>${p.id} — <span dir="ltr">${esc(p.phone)}</span></div>`).join('')};
    $('#q').oninput=draw;draw();
  }
  if(view==='appointments'){
    $('#date').onchange=()=>drawSlots(false);drawSlots(false);
    $('#code').oninput=()=>{const c=val('code'),p=patient(c),w=$('#who');
      w.className=p?'ok':c?'warn':'';w.textContent=p?`${p.name} — ${p.phone}`:c?L('⚠️ المريض غير مسجل','⚠️ Patient not registered'):'—';};
  }
  if(view==='file'&&can('visits')){
    const pid=param;drawFiles(pid);
    $('#upload').onchange=async e=>{
      try{let i=0;for(const f of e.target.files)await req(store('readwrite').put({pid,name:f.name,blob:f},`file:${pid}:${Date.now()}-${i++}`));}
      catch{alert(L('تعذر حفظ الملف!','Could not save the file!'))}
      e.target.value='';drawFiles(pid);
    };
  }
  if(view==='visit'||view==='editv'){
    $('#teeth').dir='ltr';$('#teeth').oninput=markTeeth;markTeeth();
    if($('.tooth.on[data-id^="5"],.tooth.on[data-id^="6"],.tooth.on[data-id^="7"],.tooth.on[data-id^="8"]'))$('.chart details').open=true;
  }
  if(view==='visit'){
    $('#tid').onchange=()=>{const t=treatment(+val('tid'));$('#total').value=t?t.total:'';$('#total').readOnly=!!t};
  }
  if(view==='accounts'){
    $('#month').onchange=drawAccounts;$('#year').oninput=drawYear;drawAccounts();drawYear();
  }
  if(view==='backup')$('#restore').onchange=restore;
  if(view==='chat'){drawChat.done=false;markRead();drawChat();const tt=$('#toast');if(tt)tt.hidden=true}
  paintBadge();
}

async function restore(e){
  try{
    const d=JSON.parse(await e.target.files[0].text());
    if(!['users','patients','appointments','visits','treatments','payments'].every(k=>Array.isArray(d[k]))||!d.users.length)throw 0;
    if(!confirm(L('هيتم استبدال كل البيانات الحالية (وبيانات السحابة وجهاز الأسيستانت كمان). متأكد؟','All current data will be replaced, including the cloud and the assistant\'s device. Continue?')))return;
    const files=[];
    for(const f of d.files||[])files.push([f.key,{pid:f.pid,name:f.name,blob:await(await fetch(f.data)).blob()}]);
    delete d.files;
    await req(store('readwrite').delete(fileRange('')));
    for(const [k,f] of files)await req(store('readwrite').put(f,k));
    db=d;await save();go('dashboard');
  }catch{alert(L('ملف غير صالح','Invalid file'))}
}

/* ---------- actions ---------- */
const acts={
  lang(){lang=lang==='AR'?'EN':'AR';render()},
  menu(){$('nav').hidden=!$('nav').hidden;$('.shade').hidden=$('nav').hidden},
  nav:id=>go(id),
  async logout(){
    if(!confirm(L('تسجيل الخروج؟','Log out?')))return;
    if(!fb){ /* no connection: log out on this device now; the cloud account is signed out as soon as the connection returns */
      try{localStorage.setItem('dentaid_signout','1');localStorage.removeItem('dentaid_email')}catch{}
      stopSync();user=null;render();return;
    }
    await fb.A.signOut(fb.auth);
  },
  open:id=>go('file',id),

  whatsappPatient:id=>openWhatsApp(patient(id)),

  whatsappAppt:id=>{
    const a=db.appointments.find(x=>x.id===+id);
    if(a)openWhatsApp(patient(a.pid),a);
  },

  editPatient:id=>go('edit',id),
  async savePatient(id){
    if(!val('name')||!val('phone'))return alert(L('اسم المريض ورقم الهاتف مطلوبان!','Name and phone are required!'));
    const data=Object.fromEntries(['name','phone','age','address','notes','allergies'].map(k=>[k,val(k)]));
    if(id){Object.assign(patient(id),data);await save();go('file',id)}
    else{
      const code=await nextPatientCode();
      db.patients.push({id:code,first:today(),...data});await save();
      alert(L('تم تسجيل المريض. الكود: ','Patient registered. Code: ')+code);go('dashboard');
    }
  },
  newVisit:id=>go('visit',id),
  editVisit:id=>go('editv',id),
  async saveVisit(id){
    const old=id?db.visits.find(v=>v.id===+id):null, pid=old?old.pid:param;
    if(!val('vdate'))return alert(L('اكتب التاريخ والوقت.','Enter date and time.'));
    const d=Object.fromEntries(['complaint','diagnosis','teeth','procedure','total','paid'].map(k=>[k,val(k)]));
    const err=saveVisit(pid,old?old.id:null,{...d,date:val('vdate'),tid:old?null:+val('tid')||null});
    if(err)return alert(err);
    await save();go('file',pid);
  },
  async delFile(key){
    if(!confirm(L('حذف الملف؟','Delete this file?')))return;
    await req(store('readwrite').delete(key));drawFiles(param);
  },
  async saveExpense(id){
    const title=val('etitle'),raw=val('eamount'),amount=+raw,date=val('edate');
    if(raw===''||!(amount>=0))return alert(L('أدخل مبلغ صحيح غير سالب.','Enter a valid, non-negative amount.'));
    if(!title||!date)return alert(L('اكتب عنوان المصروف والتاريخ.','Enter a title and date.'));
    const data={title,amount:money(amount),date,cat:val('ecat'),notes:val('enotes')};
    const old=id?(db.expenses||[]).find(x=>x.id===+id):null;
    if(old)Object.assign(old,data);else (db.expenses=db.expenses||[]).push({id:newId(),...data});
    await save();alert(old?L('تم تعديل المصروف','Expense updated'):L('تم تسجيل المصروف','Expense saved'));
    acts.cancelExpense();drawAccounts();drawYear();
  },
  editExpense(id){
    const x=db.expenses.find(e=>e.id===+id);if(!x)return;
    $('#etitle').value=x.title;$('#eamount').value=x.amount;$('#ecat').value=x.cat;$('#edate').value=x.date;$('#enotes').value=x.notes||'';
    $('#esave').dataset.id=x.id;$('#esave').textContent=L('💾 حفظ التعديل','💾 Save changes');$('#ecancel').hidden=false;
    $('#etitle').scrollIntoView({block:'center'});
  },
  cancelExpense(){
    $('#etitle').value=$('#eamount').value=$('#enotes').value='';$('#ecat').value='عام';$('#edate').value=today();
    $('#esave').dataset.id='';$('#esave').textContent=L('💾 حفظ المصروف','💾 Save expense');$('#ecancel').hidden=true;
  },
  async delExpense(id){
    if(!confirm(L('حذف المصروف؟','Delete this expense?')))return;
    db.expenses=db.expenses.filter(x=>x.id!==+id);await save();
    if($('#esave').dataset.id===id)acts.cancelExpense();
    drawAccounts();drawYear();
  },
  tooth(id){
    const list=teethList();
    $('#teeth').value=(list.includes(id)?list.filter(t=>t!==id):[...list,id]).join(', ');
    markTeeth();
  },
  async delPatient(id){
    if(!confirm(L('حذف ملف المريض وكل بياناته ومواعيده؟','Delete this patient and all their data?')))return;
    await req(store('readwrite').delete(fileRange(id+':')));
    db.patients=db.patients.filter(p=>p.id!==id);
    for(const k of ['appointments','visits','treatments','payments'])db[k]=db[k].filter(x=>x.pid!==id);
    await save();go('patients');
  },
  async book(){
    const p=patient(val('code')),date=val('date'),time=val('time');
    if(!p)return alert(L('كود المريض غير موجود، سجّل المريض أولاً.','Patient code not found. Register the patient first.'));
    if(!date||!time)return alert(L('التاريخ والساعة أساسيان.','Date and time are required.'));
    if(taken(date).has(time))return alert(L('الساعة دي محجوزة.','This time is booked.'));
    db.appointments.push({id:newId(),pid:p.id,date,time,reason:val('reason'),status:'upcoming'});
    await save();alert(L('تم حجز الموعد للمريض: ','Appointment booked for: ')+p.name);go('appointments');
  },
  present:id=>setStatus(id,'present'),
  absent:id=>setStatus(id,'absent'),
  async delAppt(id){
    if(!confirm(L('حذف الموعد؟','Delete appointment?')))return;
    db.appointments=db.appointments.filter(a=>a.id!==+id);await save();render();
  },
  async saveUser(){
    const old=$('#old').value,np=$('#np').value;
    if(!old||!np||!$('#np2').value)return alert(L('يجب إدخال جميع البيانات.','All fields are required.'));
    if(np!==$('#np2').value)return alert(L('كلمتا المرور غير متطابقتين.','Passwords do not match.'));
    if(np.length<8)return alert(L('كلمة المرور لازم تكون 8 حروف على الأقل.','Password must be at least 8 characters.'));
    try{
      const u=fb&&fb.auth.currentUser;
      if(!u)return alert(L('لازم تكون متصل بالإنترنت لتغيير كلمة المرور.','You need internet to change the password.'));
      await fb.A.reauthenticateWithCredential(u,fb.A.EmailAuthProvider.credential(u.email,old));
      await fb.A.updatePassword(u,np);
      alert(L('تم تغيير كلمة المرور','Password changed'));go('dashboard');
    }catch(err){alert(authMsg(err))}
  },
  reload:()=>location.reload(),
  sendMsg(){
    const t=$('#msg').value.trim();if(!t)return;
    if(!cloud||!cloud.on)return alert(cloudWait());
    const ts=Math.max(Date.now(),...chatMsgs.map(m=>(m.ts||0)+1));$('#msg').value='';
    cloud.FS.addDoc(cloud.FS.collection(cloud.fs,'chat'),{from:user.name,text:t.slice(0,2000),ts}).catch(syncErr);
  },
  delMsg(id){
    if(!cloud||!cloud.on||user.role!=='Doctor'||!confirm(L('حذف الرسالة؟','Delete this message?')))return;
    cloud.FS.deleteDoc(cloud.FS.doc(cloud.fs,'chat',id)).catch(syncErr);
  },
  toastGo(){const t=$('#toast');if(t)t.hidden=true;go('chat')},
  async saveClinic(){db.clinic=val('clinic');await save();alert(L('تم الحفظ','Saved'));render()},
  async export(){
    const files=[];
    for(const key of await fileKeys()){
      const f=await req(store('readonly').get(key));
      const data=await new Promise(ok=>{const r=new FileReader();r.onload=()=>ok(r.result);r.readAsDataURL(f.blob)});
      files.push({key,pid:f.pid,name:f.name,data});
    }
    const file=new File([JSON.stringify({...db,files})],`clinic_backup_${today()}.json`,{type:'application/json'});
    if(navigator.canShare?.({files:[file]})){try{await navigator.share({files:[file]})}catch{}return}
    const a=document.createElement('a');a.href=URL.createObjectURL(file);a.download=file.name;a.click();
  }
};

async function setStatus(id,s){db.appointments.find(a=>a.id===+id).status=s;await save();render()}

document.addEventListener('click',e=>{const el=e.target.closest('[data-act]');if(el)acts[el.dataset.act](el.dataset.id)});

/* appointment alert (only while the app is open) */
const alerted=new Set();
setInterval(()=>{if(!user)return;const now=new Date().toTimeString().slice(0,5);
  for(const a of db.appointments)if(a.date===today()&&a.time===now&&a.status==='upcoming'&&!alerted.has(a.id)){
    alerted.add(a.id);alert(L('🔔 حان الآن موعد: ','🔔 Appointment now: ')+(patient(a.pid)||{}).name)}},15000);

const mkUser=e=>({name:e,role:e===DOCTOR_EMAIL?'Doctor':'Reception'});
async function connectFb(){
  if(fb||connecting)return;connecting=true;paintSync();
  for(let i=0;i<8&&!fb;i++){
    try{await fbInit()}catch(e){fb=null;fbErr=String(e&&e.message||e);await new Promise(r=>setTimeout(r,Math.min(30000,4000*(i+1))))}
  }
  connecting=false;fbBusy=false;
  if(!fb){if(!user)render();paintSync();return}
  try{if(localStorage.getItem('dentaid_signout')==='1'){await fb.A.signOut(fb.auth);localStorage.removeItem('dentaid_signout')}}catch{}
  fb.A.onAuthStateChanged(fb.auth,u=>{
    const was=user&&user.name;
    try{u?localStorage.setItem('dentaid_email',u.email):localStorage.removeItem('dentaid_email')}catch{}
    user=u?mkUser(u.email):null;authReady=true;
    if(!u||was!==user.name){view='dashboard';param=null;render()}
    u?startSync():stopSync();
  });
}
addEventListener('online',()=>{if(!fb)connectFb();else if(user&&!cloud&&!syncDeclined)startSync()});
load().then(async()=>{
  /* start instantly from the remembered session; Firebase connects in the background (and keeps retrying) */
  let cached='';try{cached=localStorage.getItem('dentaid_email')||''}catch{}
  try{if(localStorage.getItem('dentaid_signout')==='1')cached=''}catch{}
  if(cached){user=mkUser(cached);authReady=true;fbBusy=false;view='dashboard'}
  render();
  connectFb();
}).catch(()=>{$('#app').textContent='تعذر فتح قاعدة البيانات / Could not open storage'});
if('serviceWorker' in navigator)navigator.serviceWorker.register('sw.js');