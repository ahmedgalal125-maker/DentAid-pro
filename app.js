'use strict';
const $=s=>document.querySelector(s);
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let lang='AR',db,user=null,view='dashboard',param=null,idb;
const L=(a,e)=>lang==='AR'?a:e;
const HOURS=Array.from({length:18},(_,i)=>String(i+6).padStart(2,'0')+':00');
const today=()=>{const d=new Date();return new Date(d-d.getTimezoneOffset()*60000).toISOString().slice(0,10)};
const RECEPTION=['dashboard','new_patient','appointments','settings'];
const can=f=>user.role!=='Reception'||RECEPTION.includes(f);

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
  navigator.storage?.persist?.();
}

/* ---------- helpers ---------- */
const normCode=c=>{c=String(c||'').trim().toUpperCase();const m=c.match(/^(?:P-)?(\d+)$/);return m?'P-'+m[1].padStart(6,'0'):c};
const patient=c=>db.patients.find(p=>p.id===normCode(c));
const taken=d=>new Set(db.appointments.filter(a=>a.date===d&&a.status!=='absent').map(a=>a.time));
const STATUS={upcoming:['قادم','Upcoming'],present:['حضر ✅','Present ✅'],absent:['لم يحضر ❌','Absent ❌']};
function go(v,p){view=v;param=p??null;render();scrollTo(0,0)}
const field=(id,label,val='',type='text')=>`<label for="${id}">${label}</label><input id="${id}" type="${type}" value="${esc(val)}" autocomplete="off">`;
const area=(id,label,val='')=>`<label for="${id}">${label}</label><textarea id="${id}" rows="3">${esc(val)}</textarea>`;
const val=id=>$('#'+id).value.trim();

function apptCards(list,del){
  if(!list.length)return `<div class="card">${L('لا توجد مواعيد','No appointments')}</div>`;
  return list.map(a=>{const p=patient(a.pid)||{};return `<div class="card"><b>${esc(p.name)}</b> (${esc(a.pid)})<br>
  ${esc(a.date)} — ${esc(a.time)} — <span dir="ltr">${esc(p.phone)}</span><br>${esc(a.reason)}<br>${L(...STATUS[a.status])}
  <div class="row"><button class="green" data-act="present" data-id="${a.id}">${L('حضر','Present')}</button>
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

/* ---------- screens ---------- */
const screens={
  dashboard(){
    return `<div class="card">${L('إجمالي المرضى','Total patients')}: <b>${db.patients.length}</b></div>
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
    <div class="row"><button data-act="editPatient" data-id="${p.id}">${L('تعديل','Edit')}</button>
    <button class="red" data-act="delPatient" data-id="${p.id}">${L('حذف الملف','Delete file')}</button></div></div>`;
  },
  appointments(){
    return `<div class="card">${field('code',L('كود المريض','Patient code'))}<p id="who">—</p>
    ${field('date',L('التاريخ','Date'),param||today(),'date')}<label for="time">${L('الساعة','Time')}</label><select id="time"></select>
    ${field('reason',L('سبب الزيارة','Reason'))}<button class="green full" data-act="book">${L('حجز موعد','Book')}</button></div>
    ${apptCards([...db.appointments].sort(byTime),true)}`;
  },
  settings(){
    return `<div class="card"><b>${esc(user.name)} — ${user.role}</b>
    ${field('old',L('كلمة المرور القديمة','Old password'),'','password')}${field('uname',L('اسم المستخدم الجديد','New username'),user.name)}
    ${field('np',L('كلمة المرور الجديدة','New password'),'','password')}${field('np2',L('تأكيد كلمة المرور','Confirm password'),'','password')}
    <button class="green full" data-act="saveUser">${L('حفظ بيانات الحساب','Save account')}</button></div>
    ${can('clinic_name')?`<div class="card">${field('clinic',L('اسم العيادة','Clinic name'),db.clinic)}
    <button class="full" data-act="saveClinic">${L('حفظ اسم العيادة','Save clinic name')}</button></div>`:''}`;
  },
  backup(){
    return `<div class="card"><p>${L('احفظ نسخة بانتظام في مكان آمن. الملف فيه بيانات المرضى ومش مشفر.','Back up regularly to a safe place. The file holds patient data and is not encrypted.')}</p>
    <button class="full" data-act="export">${L('حفظ نسخة احتياطية','Save backup')}</button>
    <label>${L('استرجاع من نسخة','Restore from backup')}</label><input id="restore" type="file" accept=".json"></div>`;
  }
};
const MENU=[['dashboard','🏠 Dashboard','🏠 Dashboard'],['patients','👤 المرضى والبحث','👤 Patients'],['new_patient','➕ مريض جديد','➕ New Patient'],
  ['appointments','📅 إدارة المواعيد','📅 Appointments'],['settings','⚙️ إعدادات الحساب','⚙️ Settings'],['backup','💾 نسخة احتياطية','💾 Backup']];
const TITLES={file:['ملف المريض','Patient File'],edit:['تعديل البيانات','Edit Patient']};

function render(){
  document.documentElement.dir=lang==='AR'?'rtl':'ltr';document.documentElement.lang=lang.toLowerCase();
  const langBtn=`<button data-act="lang">${L('English','العربية')}</button>`;
  if(!user){
    $('#app').innerHTML=`<main><h1 style="text-align:center">🦷 DentAid Pro</h1><form id="login" class="card">
    ${field('u',L('اسم المستخدم','Username'))}${field('p',L('كلمة المرور','Password'),'','password')}
    <button class="green full">${L('دخول','Login')}</button></form>${langBtn}</main>`;
    $('#u').autocapitalize='none';
    $('#login').onsubmit=async e=>{e.preventDefault();
      const u=db.users.find(x=>x.name===val('u'));
      if(u&&await hash(val('p'),u.pw.split('$')[0])===u.pw){user=u;go('dashboard')}
      else alert(L('اسم المستخدم أو كلمة المرور غير صحيحة!','Invalid username or password!'));};
    return;
  }
  const title=TITLES[view]||MENU.find(m=>m[0]===view).slice(1);
  $('#app').innerHTML=`<header><button data-act="menu" aria-label="menu">☰</button><div><b>${L(...title)}</b><small>${esc(db.clinic)}</small></div></header>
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
    const slots=()=>{const t=taken(val('date'));
      $('#time').innerHTML=HOURS.map(h=>`<option value="${h}" ${t.has(h)?'disabled':''}>${h}${t.has(h)?L(' ❌ محجوز',' ❌ Booked'):''}</option>`).join('');
      const now=val('date')===today()?new Date().getHours():0, free=HOURS.filter(h=>!t.has(h));
      $('#time').value=free.find(h=>+h.slice(0,2)>=now)||free[0]||'';};
    $('#date').onchange=slots;slots();
    $('#code').oninput=()=>{const c=val('code'),p=patient(c),w=$('#who');
      w.className=p?'ok':c?'warn':'';w.textContent=p?`${p.name} — ${p.phone}`:c?L('⚠️ المريض غير مسجل','⚠️ Patient not registered'):'—';};
  }
  if(view==='backup')$('#restore').onchange=restore;
}

async function restore(e){
  try{
    const d=JSON.parse(await e.target.files[0].text());
    if(!['users','patients','appointments','visits','treatments','payments'].every(k=>Array.isArray(d[k]))||!d.users.length)throw 0;
    if(!confirm(L('هيتم استبدال كل البيانات الحالية. متأكد؟','All current data will be replaced. Continue?')))return;
    db=d;await save();user=null;render();
  }catch{alert(L('ملف غير صالح','Invalid file'))}
}

/* ---------- actions ---------- */
const acts={
  lang(){lang=lang==='AR'?'EN':'AR';render()},
  menu(){$('nav').hidden=!$('nav').hidden;$('.shade').hidden=$('nav').hidden},
  nav:id=>go(id),
  logout(){if(confirm(L('تسجيل الخروج؟','Log out?'))){user=null;render()}},
  open:id=>go('file',id),
  editPatient:id=>go('edit',id),
  async savePatient(id){
    if(!val('name')||!val('phone'))return alert(L('اسم المريض ورقم الهاتف مطلوبان!','Name and phone are required!'));
    const data=Object.fromEntries(['name','phone','age','address','notes','allergies'].map(k=>[k,val(k)]));
    if(id){Object.assign(patient(id),data);await save();go('file',id)}
    else{
      const last=db.patients.at(-1),n=last?+last.id.split('-')[1]+1:1;
      const code='P-'+String(n).padStart(6,'0');
      db.patients.push({id:code,first:today(),...data});await save();
      alert(L('تم تسجيل المريض. الكود: ','Patient registered. Code: ')+code);go('dashboard');
    }
  },
  async delPatient(id){
    if(!confirm(L('حذف ملف المريض وكل بياناته ومواعيده؟','Delete this patient and all their data?')))return;
    db.patients=db.patients.filter(p=>p.id!==id);
    for(const k of ['appointments','visits','treatments','payments'])db[k]=db[k].filter(x=>x.pid!==id);
    await save();go('patients');
  },
  async book(){
    const p=patient(val('code')),date=val('date'),time=val('time');
    if(!p)return alert(L('كود المريض غير موجود، سجّل المريض أولاً.','Patient code not found. Register the patient first.'));
    if(!date||!time)return alert(L('التاريخ والساعة أساسيان.','Date and time are required.'));
    if(taken(date).has(time))return alert(L('الساعة دي محجوزة.','This time is booked.'));
    db.appointments.push({id:db.nextAppt++,pid:p.id,date,time,reason:val('reason'),status:'upcoming'});
    await save();alert(L('تم حجز الموعد للمريض: ','Appointment booked for: ')+p.name);go('appointments');
  },
  present:id=>setStatus(id,'present'),
  absent:id=>setStatus(id,'absent'),
  async delAppt(id){
    if(!confirm(L('حذف الموعد؟','Delete appointment?')))return;
    db.appointments=db.appointments.filter(a=>a.id!==+id);await save();render();
  },
  async saveUser(){
    const old=val('old'),name=val('uname'),np=val('np');
    if(!old||!name||!np||!val('np2'))return alert(L('يجب إدخال جميع البيانات.','All fields are required.'));
    if(np!==val('np2'))return alert(L('كلمتا المرور غير متطابقتين.','Passwords do not match.'));
    if(await hash(old,user.pw.split('$')[0])!==user.pw)return alert(L('كلمة المرور القديمة غير صحيحة!','Old password is incorrect!'));
    if(db.users.some(u=>u!==user&&u.name===name))return alert(L('اسم المستخدم مستخدم بالفعل.','Username already in use.'));
    user.name=name;user.pw=await hash(np);await save();alert(L('تم التحديث','Updated'));go('dashboard');
  },
  async saveClinic(){db.clinic=val('clinic');await save();alert(L('تم الحفظ','Saved'));render()},
  async export(){
    const file=new File([JSON.stringify(db)],`clinic_backup_${today()}.json`,{type:'application/json'});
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

load().then(render).catch(()=>{$('#app').textContent='تعذر فتح قاعدة البيانات / Could not open storage'});
if('serviceWorker' in navigator)navigator.serviceWorker.register('sw.js');
