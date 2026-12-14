import React,{useEffect,useMemo,useState} from 'react';
import {supabase} from './lib/supabase';
export const avatars={cat:'🐱',fox:'🦊',owl:'🦉',robot:'🤖',panda:'🐼',rocket:'🚀'};
export const backgrounds={ocean:'linear-gradient(135deg,#d6f3ff,#a6d9f4)',sunset:'linear-gradient(135deg,#fff0dc,#ffc7ce)',forest:'linear-gradient(135deg,#e2f9df,#b0e5cf)',space:'linear-gradient(135deg,#d9d9ff,#b9c2ef)',lavender:'linear-gradient(135deg,#f7e9ff,#ddc5f4)',gold:'linear-gradient(135deg,#fff9db,#f5d28b)'};
const names={cat:'Mèo',fox:'Cáo',owl:'Cú',robot:'Robot',panda:'Gấu trúc',rocket:'Tên lửa',ocean:'Đại dương',sunset:'Hoàng hôn',forest:'Rừng xanh',space:'Vũ trụ',lavender:'Oải hương',gold:'Ánh vàng'};
export function SeatStyleStudent({code,pupils,data,onLocate}){
 const [query,setQuery]=useState(''),[selected,setSelected]=useState(''),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const pupil=pupils.find(s=>s.student_id===selected);
 const match=useMemo(()=>pupils.filter(s=>String(s.student_name).normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().includes(query.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase())),[pupils,query]);
 useEffect(()=>{setSelected('');setQuery('');setMessage('');},[code]);
 async function request(kind,choice){
  if(!pupil||busy)return;setBusy(true);setMessage('');
  try{const {error}=await supabase.rpc('qlpm_request_seat_style',{p_code:code,p_student_id:pupil.student_id,p_kind:kind,p_choice:choice});if(error)throw error;setMessage('Đã gửi đề xuất. Giáo viên sẽ xác nhận trước khi thay đổi.');}catch(e){setMessage(e.message||'Không gửi được yêu cầu');}finally{setBusy(false);}
 }
 return <section className="panel"><h2>🎨 Góc máy của em</h2>
 <p className="muted">Tìm và chọn tên, không cần mật khẩu để xem vị trí máy. Đề xuất trang trí phải được giáo viên xác nhận đúng học sinh.</p>
 <label>Tìm họ tên<input type="search" value={query} onChange={e=>setQuery(e.target.value)} placeholder="Nhập tên của em"/></label>
 <div style={{display:'flex',gap:8,flexWrap:'wrap',maxHeight:200,overflow:'auto',margin:'12px 0'}}>{query&&match.slice(0,30).map(s=><button type="button" className={'btn '+(selected===s.student_id?'primary':'outline')} key={s.student_id} onClick={()=>{setSelected(s.student_id);setMessage('');onLocate(s.computer);}}>{s.student_name} · {s.computer||'Chưa xếp máy'}</button>)}</div>
 {query&&!match.length&&<p>Không tìm thấy học sinh.</p>}
 {pupil&&<><h3>{pupil.student_name} · {pupil.computer||'Chưa xếp máy'}</h3><p>⭐ {pupil.earned||0} tổng sao đã kiếm</p>
 {data?.enabled===false?<p>Giáo viên đã tạm khóa trang trí.</p>:!data?<p>Chưa tải được điều kiện trang trí.</p>:['avatar','background'].map(kind=>{
  const minimum=kind==='avatar'?data.avatar_min:data.background_min,unlocked=Number(pupil.earned||0)>=minimum,options=kind==='avatar'?avatars:backgrounds;
  return <div key={kind} style={{margin:'14px 0'}}><h4>{kind==='avatar'?'Ảnh đại diện':'Hình nền'} · {minimum} sao</h4>
   {!unlocked?<p>🔒 Còn {Math.max(0,minimum-Number(pupil.earned||0))} sao để mở khóa</p>:<div style={{display:'flex',gap:8,flexWrap:'wrap'}}>{Object.entries(options).map(([key,value])=><button key={key} type="button" className="btn outline" disabled={busy} style={kind==='background'?{background:value,color:'#173047'}:{}} onClick={()=>request(kind,key)}>{kind==='avatar'?value+' ':''}{names[key]}</button>)}</div>}
  </div>;})}
 {message&&<p role="status">{message}</p>}</>}
 </section>;
}
export function SeatStyleTeacher({schoolId}){
 const [data,setData]=useState(null),[classId,setClassId]=useState(''),[avatar,setAvatar]=useState(40),[bg,setBg]=useState(80),[enabled,setEnabled]=useState(true),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 async function load(){const {data,error}=await supabase.rpc('qlpm_teacher_seat_style_data',{p_school_id:schoolId});if(error){setMessage(error.message);return;}setData(data);}
 useEffect(()=>{setClassId('');setData(null);setMessage('');if(schoolId)load();},[schoolId]);
 function choose(id){setClassId(id);const c=data?.classes.find(x=>x.id===id);if(c){setAvatar(c.avatar_min);setBg(c.background_min);setEnabled(c.enabled);}}
 async function action(rpc,args){if(busy)return;setBusy(true);setMessage('');try{const {error}=await supabase.rpc(rpc,args);if(error)throw error;setMessage('Đã cập nhật.');await load();}catch(e){setMessage(e.message);}finally{setBusy(false);}}
 return <section className="panel"><h3>🎨 Quyền trang trí máy của học sinh</h3><p className="muted">Giáo viên xác nhận đúng học sinh trước khi duyệt. Không duyệt chỉ dựa vào tên gửi yêu cầu.</p>
 <label>Chọn lớp<select value={classId} onChange={e=>choose(e.target.value)}><option value="">Chọn lớp</option>{data?.classes.map(c=><option value={c.id} key={c.id}>{c.name}</option>)}</select></label>
 {classId&&<form className="form-stack" onSubmit={e=>{e.preventDefault();action('qlpm_teacher_seat_style_rules',{p_class_id:classId,p_avatar_min:Number(avatar),p_background_min:Number(bg),p_enabled:enabled});}}>
 <label>Mốc avatar (tổng sao)<input type="number" min="14" max="10000" required value={avatar} onChange={e=>setAvatar(e.target.value)}/></label>
 <label>Mốc hình nền (tổng sao)<input type="number" min={Math.max(14,Number(avatar))} max="10000" required value={bg} onChange={e=>setBg(e.target.value)}/></label>
 <label><input type="checkbox" checked={enabled} onChange={e=>setEnabled(e.target.checked)}/> Cho phép trang trí</label><button className="btn primary" disabled={busy}>Lưu điều kiện</button></form>}
 <h4>Yêu cầu chờ duyệt</h4>
 {data?.requests.map(q=><div className="task-row" key={q.id}><div><b>{q.name} · {q.class_name}</b><small>{q.kind==='avatar'?'Avatar':'Nền'}: {names[q.choice]||q.choice}</small></div><button className="mini-btn success" disabled={busy} onClick={()=>{if(window.confirm('Đã xác minh đúng học sinh '+q.name+' yêu cầu mẫu này?'))action('qlpm_teacher_review_seat_style',{p_id:q.id,p_approve:true});}}>Duyệt</button><button className="mini-btn danger" disabled={busy} onClick={()=>action('qlpm_teacher_review_seat_style',{p_id:q.id,p_approve:false})}>Từ chối</button></div>)}
 {!data?.requests.length&&<p className="muted">Không có yêu cầu chờ.</p>}
 <h4>Trang trí đã duyệt</h4>{data?.styles.map(s=><div className="task-row" key={s.student_id}><div><b>{s.name} · {s.class_name}</b><small>{names[s.avatar]||'Chưa có avatar'} · {names[s.background]||'Chưa có nền'}</small></div><button className="mini-btn danger" disabled={busy} onClick={()=>{if(window.confirm('Gỡ trang trí của '+s.name+'?'))action('qlpm_teacher_remove_seat_style',{p_class_id:s.class_id,p_student_id:s.student_id});}}>Gỡ</button></div>)}
 {message&&<p role="status">{message}</p>}<button className="btn outline" disabled={busy} onClick={load}>Làm mới yêu cầu</button></section>;
}
