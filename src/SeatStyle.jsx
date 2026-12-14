import React,{useEffect,useMemo,useState} from 'react';
import {supabase} from './lib/supabase';
import {createPortal} from 'react-dom';
import './SeatStyle.css';
export const avatars={cat:'🐱',fox:'🦊',owl:'🦉',robot:'🤖',panda:'🐼',rocket:'🚀'};
export const backgrounds={ocean:'linear-gradient(135deg,#d6f3ff,#a6d9f4)',sunset:'linear-gradient(135deg,#fff0dc,#ffc7ce)',forest:'linear-gradient(135deg,#e2f9df,#b0e5cf)',space:'linear-gradient(135deg,#d9d9ff,#b9c2ef)',lavender:'linear-gradient(135deg,#f7e9ff,#ddc5f4)',gold:'linear-gradient(135deg,#fff9db,#f5d28b)'};
const names={cat:'Mèo',fox:'Cáo',owl:'Cú',robot:'Robot',panda:'Gấu trúc',rocket:'Tên lửa',ocean:'Đại dương',sunset:'Hoàng hôn',forest:'Rừng xanh',space:'Vũ trụ',lavender:'Oải hương',gold:'Ánh vàng'};
const isPhoto=value=>typeof value==='string'&&/^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]+={0,2}$/.test(value)&&value.length<=120000;
export const photoBackground=value=>isPhoto(value)?'url("'+value+'")':backgrounds[value]||undefined;
export function SeatAvatar({value,label='',size=64}){
 return <span className="seat-avatar" style={{width:size,height:size}}>{isPhoto(value)?<img src={value} alt={label?'Avatar '+label:'Ảnh đại diện'}/>:<span aria-hidden="true">{avatars[value]||'👤'}</span>}</span>;
}
export function SeatDecoration({styles=[]}){
 const photos=styles.map(s=>s?.background).filter(Boolean).map(photoBackground).filter(Boolean);
 const faces=styles.filter(s=>s?.avatar);
 if(!photos.length&&!faces.length)return null;
 return <><div aria-hidden="true" className="seat-card-backdrop">{photos.slice(0,2).map((bg,i)=><div key={i} style={{backgroundImage:bg}}/>)}</div>
 {faces.length>0&&<div className="seat-card-faces">{faces.map((s,i)=><div className="seat-card-face" key={s.student_id||i}><SeatAvatar value={s.avatar} label={s.label}/>{faces.length>1&&<small>{s.label}</small>}</div>)}</div>}</>;
}
async function resizePhoto(file,kind){
 if(!file||!['image/jpeg','image/png','image/webp'].includes(file.type)||file.size>8*1024*1024)throw Error('Chọn ảnh JPG, PNG hoặc WebP dưới 8 MB.');
 const bitmap=await createImageBitmap(file);
 try{
  const canvas=document.createElement('canvas');
  const max=kind==='avatar'?192:640,limit=kind==='avatar'?45000:120000;
  const scale=Math.min(1,max/Math.max(bitmap.width,bitmap.height));
  canvas.width=Math.max(1,Math.round(bitmap.width*scale));canvas.height=Math.max(1,Math.round(bitmap.height*scale));
  const ctx=canvas.getContext('2d');if(!ctx)throw Error('Trình duyệt không hỗ trợ xử lý ảnh.');
  ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);
  for(const quality of [.82,.7,.55,.4,.28,.16]){const result=canvas.toDataURL('image/jpeg',quality);if(result.length<=limit&&isPhoto(result))return result;}
  throw Error('Ảnh quá lớn sau khi nén. Hãy chọn ảnh khác.');
 }finally{bitmap.close();}
}
export function SeatStyleStudent({code,pupils,data,onLocate}){
 const [open,setOpen]=useState(false),[query,setQuery]=useState(''),[selected,setSelected]=useState(''),[busy,setBusy]=useState(false),[message,setMessage]=useState(''),[draft,setDraft]=useState({});
 const pupil=pupils.find(s=>s.student_id===selected);
 const ownStyle=data?.styles?.find(s=>s.student_id===selected);
 const normalize=v=>String(v||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/đ/g,'d').toLowerCase();
 const match=useMemo(()=>pupils.filter(s=>normalize(s.student_name).includes(normalize(query))),[pupils,query]);
 useEffect(()=>{let previous='';try{previous=sessionStorage.getItem('qlpm.seat.profile.'+code)||'';}catch{}setSelected(previous);setQuery('');setMessage('');setDraft({});setOpen(false);},[code]);
 useEffect(()=>{if(!open)return;const close=e=>{if(e.key==='Escape'&&!busy)setOpen(false);};window.addEventListener('keydown',close);return()=>window.removeEventListener('keydown',close);},[open,busy]);
 async function choosePhoto(kind,file){if(!file||busy)return;setBusy(true);setMessage('');try{const value=await resizePhoto(file,kind);setDraft(d=>({...d,[kind]:value}));}catch(e){setMessage(e.message);}finally{setBusy(false);}}
 async function request(kind){
  if(!pupil||busy||!draft[kind])return;setBusy(true);setMessage('');
  try{const {error}=await supabase.rpc('qlpm_request_seat_style',{p_code:code,p_student_id:pupil.student_id,p_kind:kind,p_choice:draft[kind]});if(error)throw error;setMessage('Đã gửi ảnh. Giáo viên sẽ kiểm tra trước khi hiển thị.');setDraft(d=>({...d,[kind]:undefined}));}catch(e){setMessage(e.message||'Không gửi được yêu cầu');}finally{setBusy(false);}
 }
 return <><button type="button" className="seat-profile-trigger" onClick={()=>setOpen(true)} aria-haspopup="dialog"><SeatAvatar value={ownStyle?.avatar} size={40}/><span><b>{pupil?.student_name||'Góc máy của em'}</b><small>{pupil?.computer||'Chọn tên · Trang trí máy'}</small></span></button>
 {open&&createPortal(<div className="seat-modal-overlay" onClick={()=>{if(!busy)setOpen(false);}}><section className="seat-modal" role="dialog" aria-modal="true" aria-label="Góc máy của em" onClick={e=>e.stopPropagation()}>
 <div className="seat-modal-heading"><div><h2>Góc máy của em</h2><p className="muted">Chọn tên để xem máy và trang trí.</p></div><button type="button" className="btn outline" disabled={busy} onClick={()=>setOpen(false)} aria-label="Đóng">✕</button></div>
 <label className="seat-field">Tìm họ tên<input type="search" value={query} onChange={e=>setQuery(e.target.value)} placeholder="Nhập tên của em" autoFocus/></label>
 {pupil&&<button type="button" className="btn outline" disabled={busy} onClick={()=>{setSelected('');setQuery('');setDraft({});setMessage('');try{sessionStorage.removeItem('qlpm.seat.profile.'+code);}catch{}}}>Đổi học sinh</button>}
 <div className="seat-name-results">{query&&match.slice(0,30).map(s=><button type="button" disabled={busy} className={'btn '+(selected===s.student_id?'primary':'outline')} key={s.student_id} onClick={()=>{setSelected(s.student_id);try{sessionStorage.setItem('qlpm.seat.profile.'+code,s.student_id);}catch{}setMessage('');setDraft({});}}>{s.student_name} · {s.computer||'Chưa xếp máy'}</button>)}</div>
 {query&&!match.length&&<p>Không tìm thấy học sinh.</p>}
 {pupil&&<><div className="seat-preview-card seat-decorated"><SeatDecoration styles={[{...ownStyle,...draft,student_id:pupil.student_id,label:pupil.student_name}]}/><b>{pupil.computer||'Chưa xếp máy'}</b><p>{pupil.student_name} · ⭐ {pupil.earned||0} sao</p><button type="button" className="btn outline" disabled={busy||!pupil.computer} onClick={()=>{setOpen(false);onLocate(pupil.computer);}}>Tìm máy của em</button></div>
 <p className="muted">Chỉ tải ảnh em có quyền sử dụng. Ảnh được duyệt sẽ hiển thị cho người xem trang lớp; không tải ảnh riêng tư hoặc ảnh của bạn khác.</p>
 {data?.enabled===false?<p>Giáo viên đã tạm khóa trang trí.</p>:!data?<p>Chưa tải được điều kiện trang trí.</p>:['avatar','background'].map(kind=>{
  const minimum=kind==='avatar'?data.avatar_min:data.background_min,unlocked=Number(pupil.earned||0)>=minimum;
  return <div className="seat-upload" key={kind}><h4>{kind==='avatar'?'Ảnh đại diện':'Hình nền'} · {minimum} sao</h4>
   {!unlocked?<p>🔒 Còn {Math.max(0,minimum-Number(pupil.earned||0))} sao để mở khóa</p>:<><label className="seat-field">Chọn ảnh JPG, PNG hoặc WebP<input type="file" accept="image/jpeg,image/png,image/webp" disabled={busy} onChange={e=>{choosePhoto(kind,e.target.files?.[0]);e.target.value='';}}/></label>
   {draft[kind]&&<button type="button" className="btn primary" disabled={busy} onClick={()=>request(kind)}>Gửi ảnh cho giáo viên duyệt</button>}</>}
  </div>;})}
 </>}
 {message&&<p className="notice-box" role="status">{message}</p>}
 </section></div>,document.body)}</>;
}
export function SeatStyleTeacher({schoolId}){
 const [data,setData]=useState(null),[classId,setClassId]=useState(''),[avatar,setAvatar]=useState(40),[bg,setBg]=useState(80),[enabled,setEnabled]=useState(true),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 async function load(){const {data,error}=await supabase.rpc('qlpm_teacher_seat_style_data',{p_school_id:schoolId});if(error){setMessage(error.message);return;}setData(data);}
 useEffect(()=>{setClassId('');setData(null);setMessage('');if(schoolId)load();},[schoolId]);
 function choose(id){setClassId(id);const c=data?.classes.find(x=>x.id===id);if(c){setAvatar(c.avatar_min);setBg(c.background_min);setEnabled(c.enabled);}}
 async function action(rpc,args){if(busy)return;setBusy(true);setMessage('');try{const {error}=await supabase.rpc(rpc,args);if(error)throw error;setMessage('Đã cập nhật.');await load();}catch(e){setMessage(e.message);}finally{setBusy(false);}}
 return <section className="panel seat-teacher"><h3>🎨 Quyền trang trí máy của học sinh</h3><p className="muted">Giáo viên xác nhận đúng học sinh trước khi duyệt. Không duyệt chỉ dựa vào tên gửi yêu cầu.</p>
 <label className="seat-field">Chọn lớp<select value={classId} onChange={e=>choose(e.target.value)}><option value="">Chọn lớp</option>{data?.classes.map(c=><option value={c.id} key={c.id}>{c.name}</option>)}</select></label>
 {classId&&<form className="form-stack" onSubmit={e=>{e.preventDefault();action('qlpm_teacher_seat_style_rules',{p_class_id:classId,p_avatar_min:Number(avatar),p_background_min:Number(bg),p_enabled:enabled});}}>
 <label>Mốc avatar (tổng sao)<input type="number" min="14" max="10000" required value={avatar} onChange={e=>setAvatar(e.target.value)}/></label>
 <label>Mốc hình nền (tổng sao)<input type="number" min={Math.max(14,Number(avatar))} max="10000" required value={bg} onChange={e=>setBg(e.target.value)}/></label>
 <label><input type="checkbox" checked={enabled} onChange={e=>setEnabled(e.target.checked)}/> Cho phép trang trí</label><button className="btn primary" disabled={busy}>Lưu điều kiện</button></form>}
 {data&&!data.classes.length&&<p className="notice-box">Chưa có lớp thuộc quyền quản lý ở trường đang chọn. Hãy kiểm tra trường và giáo viên phụ trách lớp.</p>}
 <h4>Yêu cầu chờ duyệt</h4>
 {data?.requests.map(q=><div className="task-row" key={q.id}><div><b>{q.name} · {q.class_name}</b><small>{q.kind==='avatar'?'Avatar':'Nền'}: {isPhoto(q.choice)?'Ảnh tải lên':names[q.choice]||q.choice}</small>{isPhoto(q.choice)&&<img className={'seat-review-image '+(q.kind==='avatar'?'seat-review-avatar':'')} src={q.choice} alt={'Ảnh chờ duyệt của '+q.name}/>}</div><button className="mini-btn success" disabled={busy} onClick={()=>{if(window.confirm('Đã xác minh đúng học sinh '+q.name+' yêu cầu mẫu này?'))action('qlpm_teacher_review_seat_style',{p_id:q.id,p_approve:true});}}>Duyệt</button><button className="mini-btn danger" disabled={busy} onClick={()=>action('qlpm_teacher_review_seat_style',{p_id:q.id,p_approve:false})}>Từ chối</button></div>)}
 {data&&!data.requests.length&&<p className="muted">Không có yêu cầu chờ.</p>}
 <h4>Trang trí đã duyệt</h4>{data?.styles.map(s=><div className="task-row" key={s.student_id}><div><b>{s.name} · {s.class_name}</b><small>{isPhoto(s.avatar)?'Ảnh đại diện':names[s.avatar]||'Chưa có avatar'} · {isPhoto(s.background)?'Ảnh nền':names[s.background]||'Chưa có nền'}</small>{isPhoto(s.avatar)&&<SeatAvatar value={s.avatar}/>}{isPhoto(s.background)&&<img className="seat-review-image" src={s.background} alt="Hình nền đã duyệt"/>}</div><button className="mini-btn danger" disabled={busy} onClick={()=>{if(window.confirm('Gỡ trang trí của '+s.name+'?'))action('qlpm_teacher_remove_seat_style',{p_class_id:s.class_id,p_student_id:s.student_id});}}>Gỡ</button></div>)}
 {message&&<p role="status">{message}</p>}<button className="btn outline" disabled={busy} onClick={load}>Làm mới yêu cầu</button></section>;
}
