import React,{useEffect,useState} from 'react';
import {supabase} from './lib/supabase';
import {useSchoolSync} from './lib/schoolData';
import {searchName,compareStudentName} from './lib/students';

export function SharedRoster({schoolId,refresh,version}){
 const [groups,setGroups]=useState([]);
 const [filter,setFilter]=useState(''),[query,setQuery]=useState('');
 const [tick,setTick]=useState(0),[notice,setNotice]=useState('');
 const [webOnly,setWebOnly]=useState(false);
 const [open,setOpen]=useState(false),[busy,setBusy]=useState(false);
 useSchoolSync(open,()=>setTick(i=>i+1));
 useEffect(()=>{
  let live=true;
  if(!schoolId)return;
  setBusy(true);
  (async()=>{
   const {data,error}=await supabase.rpc('qlpm_shared_roster',{p_school:schoolId});
   if(!live)return;
   if(error)throw error;
   setGroups(data||[]);setNotice('');
   if(!open||webOnly||!data?.length)return;
   const {data:result,error:failed}=await supabase.functions.invoke('google-sheets-sync',
    {body:{action:'shared_names',school_id:schoolId}});
   if(!live)return;
   if(failed||!Array.isArray(result?.tabs)){
    setNotice('Chưa đọc được Google Sheets. Đang hiển thị danh sách trên Web.');
    return;
   }
   const byId=new Map(result.tabs.map(t=>[t.sheet_gid,t]));
   if(data.some(g=>byId.get(g.sheet_gid)?.sheet_title!==g.sheet_title))
    setNotice('Lớp chưa khớp tab Sheets được hiển thị theo dữ liệu Web.');
   setGroups(data.map(g=>{
    const sheet=byId.get(g.sheet_gid);
    return sheet?.sheet_title===g.sheet_title?{...g,sheet:sheet.names}:g;
   }));
  })().catch(()=>{if(live){setGroups([]);setNotice('Chưa tải được danh sách chung.');}})
    .finally(()=>{if(live)setBusy(false);});
  return()=>{live=false;};
 },[schoolId,refresh,version,open,tick,webOnly]);
 if(!groups.length&&!notice)return null;
 const visible=groups.filter(g=>!filter||String(g.sheet_gid)===filter);
 const term=searchName(query).trim();
 return <details className="notice-box" open={open} onToggle={e=>setOpen(e.currentTarget.open)}>
  <summary style={{cursor:'pointer',fontWeight:700}}>Danh sách chung toàn trường · {groups.length} lớp</summary>
  {open&&<>
   <p>Giáo viên dùng chung file có thể tra cứu tại đây. Để chỉnh sửa, mở lớp mình phụ trách bên dưới.</p>
   <div className="toolbar roster-toolbar">
    <select aria-label="Lọc lớp dùng chung" value={filter} onChange={e=>setFilter(e.target.value)}>
     <option value="">Tất cả lớp</option>
     {groups.map(g=><option key={g.sheet_gid} value={g.sheet_gid}>{g.class_name}</option>)}
    </select>
    <select aria-label="Nguồn danh sách" value={webOnly?'web':'sheets'} onChange={e=>setWebOnly(e.target.value==='web')}>
     <option value="sheets">Google Sheets</option><option value="web">Dữ liệu Web</option>
    </select>
    <input type="search" placeholder="Tìm học sinh toàn trường" value={query} onChange={e=>setQuery(e.target.value)}/>
    <button type="button" className="btn" disabled={busy} onClick={()=>setTick(i=>i+1)}>{busy?'Đang đọc…':'Cập nhật danh sách'}</button>
   </div>
   {notice&&<p role="status">{notice}</p>}
   {visible.map(g=>{
    const rows=(g.sheet??g.names).map(full_name=>({full_name})).filter(x=>searchName(x.full_name).includes(term)).sort(compareStudentName);
    if(term&&!rows.length)return null;
    return <details key={g.sheet_gid} open={!!term||!!filter} style={{margin:'10px 0'}}>
     <summary style={{cursor:'pointer'}}>Lớp {g.class_name} · {rows.length} học sinh · {g.sheet?'Google Sheets':'Web'}</summary>
     <ol>{rows.map((x,i)=><li key={i}>{x.full_name}</li>)}</ol>
    </details>;
   })}
   {term&&!visible.some(g=>(g.sheet??g.names).some(n=>searchName(n).includes(term)))&&<p>Không tìm thấy học sinh.</p>}
  </>}
 </details>;
}
