'use strict';
const $=s=>document.querySelector(s);
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let lang='AR',db,user=null,fb=null,authReady=false,view='dashboard',param=null,idb;
const L=(a,e)=>lang==='AR'?a:e;
const HOURS=Array.from({length:18},(_,i)=>String(i+6).padStart(2,'0')+':00');
const today=()=>{const d=new Date();return new Date(d-d.getTimezoneOffset()*60000).toISOString().slice(0,10)};
const RECEPTION=['dashboard','new_patient','appointments','settings'];
const can=f=>user.role!=='Reception'||RECEPTION.includes(f);

/* ---------- firebase (stage 1: sign-in only) ---------- */
const FB_CONFIG={apiKey:"AIzaSyDqcPNmRZDUUW1qpAxmPnGSeT5kLe7mNYQ",authDomain:"dentaid-91a27.firebaseapp.com",projectId:"dentaid-91a27",
  storageBucket:"dentaid-91a27.firebasestorage.app",messagingSenderId:"1070504573586",appId:"1:1070504573586:web:ac5d6831528d4e4446844b"};
const DOCTOR_EMAIL='doctor@dentaid.com';
const FB_BASE='https://www.gstatic.com/firebasejs/11.6.0/';
async function fbInit(){
  const [{initializeApp},A]=await Promise.all([import(FB_BASE+'firebase-app.js'),import(FB_BASE+'firebase-auth.js')]);
  fb={A,auth:A.getAuth(initializeApp(FB_CONFIG))};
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

function go(v,p){view=v;param=p??null;render();scrollTo(0,0)}
const field=(id,label,val='',type='text')=>`<label for="${id}">${label}</label><input id="${id}" type="${type}" value="${esc(val)}" autocomplete="off">`;
const area=(id,label,val='')=>`<label for="${id}">${label}</label><textarea id="${id}" rows="3">${esc(val)}</textarea>`;
const val=id=>$('#'+id).value.trim();

function apptCards(list,del){
  if(!list.length)return `<div class="card">${L('لا توجد مواعيد','No appointments')}</div>`;
  return list.map(a=>{const p=patient(a.pid)||{};return `<div class="card"><b>${esc(p.name)}</b> (${esc(a.pid)})<br>
  ${esc(a.date)} — ${esc(a.time)} — <span dir="ltr">${esc(p.phone)}</span><br>${esc(a.reason)}<br>${L(...STATUS[a.status])}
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
const newId=()=>db.nextId=(db.nextId||0)+1;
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
    return `<div class="card">${L('إجمالي المرضى','Total patients')}: <b>${db.patients.length}</b><br>${L('زيارات اليوم','Visits today')}: <b>${d.length}</b>${money_}</div>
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
    <button class="red" data-act="delPatient" data-id="${p.id}">${L('حذف الملف','Delete file')}</button></div></div>
    <button class="green full" data-act="newVisit" data-id="${p.id}">${L('➕ زيارة جديدة','➕ New visit')}</button>
    <h3>${L('سجل الزيارات','Visit history')}</h3>${visitCards(p.id)}
    <h3>${L('📁 الأشعة والصور والمستندات','📁 X-rays, photos & documents')}</h3>
    <input id="upload" type="file" accept="image/*,application/pdf" multiple><div id="files" style="margin-top:10px"></div>`;
  },
  visit:()=>visitForm(),
  editv:()=>visitForm(db.visits.find(v=>v.id===+param)),
  appointments(){
    return `<div class="card">${field('code',L('كود المريض','Patient code'))}<p id="who">—</p>
    ${field('date',L('التاريخ','Date'),param||today(),'date')}<label for="time">${L('الساعة','Time')}</label><select id="time"></select>
    ${field('reason',L('سبب الزيارة','Reason'))}<button class="green full" data-act="book">${L('حجز موعد','Book')}</button></div>
    ${apptCards([...db.appointments].sort(byTime),true)}`;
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
  backup(){
    return `<div class="card"><p>${L('احفظ نسخة بانتظام في مكان آمن. الملف فيه بيانات المرضى ومش مشفر.','Back up regularly to a safe place. The file holds patient data and is not encrypted.')}</p>
    <button class="full" data-act="export">${L('حفظ نسخة احتياطية','Save backup')}</button>
    <label>${L('استرجاع من نسخة','Restore from backup')}</label><input id="restore" type="file" accept=".json"></div>`;
  }
};

const MENU=[['dashboard','🏠 Dashboard','🏠 Dashboard'],['patients','👤 المرضى والبحث','👤 Patients'],['new_patient','➕ مريض جديد','➕ New Patient'],
  ['appointments','📅 إدارة المواعيد','📅 Appointments'],['accounts','💰 الحسابات والمصروفات','💰 Accounts & Expenses'],['settings','⚙️ إعدادات الحساب','⚙️ Settings'],['backup','💾 نسخة احتياطية','💾 Backup']];
const TITLES={file:['ملف المريض','Patient File'],edit:['تعديل البيانات','Edit Patient'],visit:['زيارة جديدة','New Visit'],editv:['تعديل الزيارة','Edit Visit']};

function render(){
  document.documentElement.dir=lang==='AR'?'rtl':'ltr';document.documentElement.lang=lang.toLowerCase();
  const langBtn=`<button data-act="lang">${L('English','العربية')}</button>`;
  if(!user){
    const box=!authReady&&fb?`<div class="card">${L('جارٍ التحميل…','Loading…')}</div>`
      :!fb?`<div class="card">${L('تعذر الاتصال بالخدمة. تأكد من الإنترنت ثم أعد المحاولة.','Could not reach the service. Check your internet and retry.')}
        <button class="full" data-act="reload">${L('إعادة المحاولة','Retry')}</button></div>`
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
  if(view==='file'){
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
}

async function restore(e){
  try{
    const d=JSON.parse(await e.target.files[0].text());
    if(!['users','patients','appointments','visits','treatments','payments'].every(k=>Array.isArray(d[k]))||!d.users.length)throw 0;
    if(!confirm(L('هيتم استبدال كل البيانات الحالية. متأكد؟','All current data will be replaced. Continue?')))return;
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
  async logout(){if(!confirm(L('تسجيل الخروج؟','Log out?')))return;await fb.A.signOut(fb.auth)},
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
      const last=db.patients.at(-1),n=last?+last.id.split('-')[1]+1:1;
      const code='P-'+String(n).padStart(6,'0');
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
    const old=$('#old').value,np=$('#np').value;
    if(!old||!np||!$('#np2').value)return alert(L('يجب إدخال جميع البيانات.','All fields are required.'));
    if(np!==$('#np2').value)return alert(L('كلمتا المرور غير متطابقتين.','Passwords do not match.'));
    if(np.length<8)return alert(L('كلمة المرور لازم تكون 8 حروف على الأقل.','Password must be at least 8 characters.'));
    try{
      const u=fb.auth.currentUser;
      await fb.A.reauthenticateWithCredential(u,fb.A.EmailAuthProvider.credential(u.email,old));
      await fb.A.updatePassword(u,np);
      alert(L('تم تغيير كلمة المرور','Password changed'));go('dashboard');
    }catch(err){alert(authMsg(err))}
  },
  reload:()=>location.reload(),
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

load().then(async()=>{
  try{await fbInit()}catch{fb=null}
  if(!fb)return render();
  fb.A.onAuthStateChanged(fb.auth,u=>{
    user=u?{name:u.email,role:u.email===DOCTOR_EMAIL?'Doctor':'Reception',uid:u.uid}:null;
    authReady=true;view='dashboard';param=null;render();
  });
}).catch(()=>{$('#app').textContent='تعذر فتح قاعدة البيانات / Could not open storage'});
if('serviceWorker' in navigator)navigator.serviceWorker.register('sw.js');