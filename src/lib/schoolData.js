import {useEffect,useRef} from 'react';

// Only an invalidation signal crosses tabs. Never cache names or balances here.
const signal='qlpm:school-data-updated';
export function notifySchoolChange(){
 try { localStorage.setItem(signal,String(Date.now())); } catch { /* storage disabled */ }
}

export function useSchoolSync(enabled,refresh){
 const latest=useRef(refresh);
 latest.current=refresh;
 useEffect(()=>{
  if(!enabled)return;
  let timer;
  function update(){
   clearTimeout(timer);
   if(document.visibilityState==='hidden')return;
   timer=setTimeout(()=>latest.current(),120);
  }
  function changed(event){if(event.key===signal)update();}
  const interval=setInterval(update,45000);
  window.addEventListener('storage',changed);
  window.addEventListener('focus',update);
  document.addEventListener('visibilitychange',update);
  return ()=>{
   clearTimeout(timer);
   clearInterval(interval);
   window.removeEventListener('storage',changed);
   window.removeEventListener('focus',update);
   document.removeEventListener('visibilitychange',update);
  };
 },[enabled]);
}

export async function allRows(build,key='id'){
 const rows=[];
 for(let offset=0;;offset+=500){
  const {data,error}=await build().order(key).range(offset,offset+499);
  if(error)throw error;
  rows.push(...data);
  if(data.length<500)return rows;
 }
}

export function currentStudents(students,classes){
 const byId=new Map(classes.map(c=>[c.id,c]));
 const byName=new Map();
 const key=(c)=>c.school_id+'|'+String(c.class_name||'').trim().toLowerCase();
 for(const c of classes){
  if(c.archived_at||c.retired_at)continue;
  byName.set(key(c),byName.has(key(c))?null:c);
 }
 return students.flatMap(s=>{
  if(s.status!=='active')return [];
  const c=s.class_id?byId.get(s.class_id):byName.get(key(s));
  if(!c)return !s.class_id&&!classes.some(row=>key(row)===key(s))?[s]:[];
  if(c.school_id!==s.school_id||c.archived_at||c.retired_at)return [];
  return [{...s,class_id:c.id,class_name:c.class_name}];
 });
}
