import {useSchoolSync} from './lib/schoolData';
import React,{useEffect,useMemo,useState} from 'react';
import {flameEffect} from './lib/stars';
import {FlameBadge} from './FlameBadge';
import {SeatStyleStudent,SeatDecoration} from './SeatStyle';
import {supabase} from './lib/supabase';
const stateLabel={available:'Sẵn sàng',occupied:'Đang sử dụng',broken:'Hỏng',maintenance:'Bảo trì'};
const typeLabel={point:'Điểm',reward:'Thưởng',violation:'Vi phạm'};
const date=s=>s?s.split('-').reverse().join('/'):'';
const seatKey=s=>String(s||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLocaleLowerCase('vi').trim().replace(/\s+/g,' ');
export function StudentPortal({initialCode='',classOnly=false}){
  const [code,setCode]=useState(()=>initialCode||new URLSearchParams(window.location.search).get('code')||'');
  const [seat,setSeat]=useState('');
  const [desiredPc,setDesiredPc]=useState('');
  const [requestResult,setRequestResult]=useState('');
  async function requestMove(e){
    e.preventDefault();setBusy(true);
    try{
      const {error}=await supabase.rpc('request_seat_change',{p_code:code,p_secret:secret,p_pc:desiredPc});
      setRequestResult(error?.message||'Đã gửi yêu cầu. Chỗ ngồi sẽ đổi sau khi giáo viên duyệt.');
    }finally{setBusy(false);}
  }
  const [highlight,setHighlight]=useState('');
  const [seatMessage,setSeatMessage]=useState('');
  const [secret,setSecret]=useState('');
  const [payload,setPayload]=useState(null);
  const [violationBadges,setViolationBadges]=useState([]);
  const [starBoard,setStarBoard]=useState([]);
  const [seatStyles,setSeatStyles]=useState(null);
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const request=React.useRef(0);
  useSchoolSync(Boolean(payload&&!busy),async()=>{
    const seq=++request.current;
    const result=await supabase.rpc('ic3_class_stars',{p_code:code});
    if(seq!==request.current||result.error)return;
    setStarBoard(result.data||[]);
  });
  async function load(nextCode=code,nextSecret=secret){
    const seq=++request.current;
    setBusy(true);setError('');
    let normalizedCode=nextCode.trim().toUpperCase();
    const resolved=await supabase.rpc('ic3_resolve_class_code',{p_code:normalizedCode});
    if(seq!==request.current)return;
    if(resolved.error||!resolved.data){
      setPayload(null);setViolationBadges([]);setBusy(false);
      setError('Mã lớp chưa tồn tại hoặc đã ngừng đăng ký.');
      return;
    }
    normalizedCode=resolved.data;
    setCode(normalizedCode);
    const [main,badges,stars,decorations]=await Promise.all([
      supabase.rpc('get_student_class_portal',{
        p_code:normalizedCode,p_secret:nextSecret.trim()||null}),
      supabase.rpc('get_class_violation_badges',{p_code:normalizedCode}),
       supabase.rpc('ic3_class_stars',{p_code:normalizedCode}),
       supabase.rpc('qlpm_class_seat_styles',{p_code:normalizedCode})
    ]);
    if(seq!==request.current)return;
    setBusy(false);
    if(stars.error){setError(stars.error.message);return;}
    if(main.error){setPayload(null);setViolationBadges([]);setError(main.error.message);}
    else{setSeatStyles(decorations.error?null:decorations.data);setPayload(main.data);setViolationBadges(Array.isArray(badges.data)?badges.data:[]);
      setStarBoard(stars.data||[]);}

  }
  useEffect(()=>{if(code)load(code,'');},[]);
  const student=payload?.student;
  const scores=student?.scores?.scores||{};
  const machines=useMemo(()=> (payload?.computers||[]).map(machine=>{
    const occupants=starBoard.filter(s=>s.computer===machine.computer);
    return {...machine,occupied:occupants.length,students:occupants.map(s=>s.student_name)};
  }),[payload,starBoard]);
  const myWallet=starBoard.find(s=>s.student_id===student?.student_id);
  const styleByStudent=new Map((seatStyles?.styles||[]).map(st=>[st.student_id,st]));
  function locatePupil(pc){if(!pc)return;setHighlight(pc);document.getElementById('seat-'+pc)?.scrollIntoView({behavior:'smooth',block:'center'});}
  // The RPC returns equal-earned students by earliest milestone reached.
  // Keep that server order (stable sort) instead of re-ranking ties by available stars.
  const ranked=[...starBoard].sort((a,b)=>Number(b.earned||0)-Number(a.earned||0));
  const fireForMachine=c=>{
    const residents=starBoard.filter(st=>st.computer===c.computer);
    return residents.map(st=>flameEffect(st)).filter(fx=>fx.visible)
      .sort((a,b)=>a.tier-b.tier||(['gray','cooling','active'].indexOf(a.state)-['gray','cooling','active'].indexOf(b.state))).at(-1);
  };
  function locateSeat(e){
    e.preventDefault();
    const key=value=>seatKey(value).replace(/^(pc|máy|may)\s*/,'').replace(/^0+(?=\d)/,'');
    const matches=machines.filter(m=>key(m.computer)===key(seat));
    const machine=matches.length===1?matches[0]:null;
    setHighlight(machine?.computer||'');
    setSeatMessage(machine?(machine.students||[]).join(', ')||'Máy đang trống.':'Chưa tìm thấy máy trong lớp.');
    if(machine){
      const card=document.getElementById('seat-'+machine.computer);
      card?.focus({preventScroll:true});
      card?.scrollIntoView({behavior:'smooth',block:'center'});
    }
  }
  const counts=useMemo(()=>({
    total:machines.length,
    available:machines.filter(m=>m.status==='available'||m.status==='occupied').length,
    broken:machines.filter(m=>m.status==='broken'||m.status==='maintenance').length,
    occupied:machines.reduce((n,m)=>n+Number(m.occupied||0),0),
    waiting:machines.reduce((n,m)=>n+(m.cleaning||[]).filter(x=>x.status!=='done').length,0)
  }),[machines]);
  return <div className={"student-portal"+(classOnly?" student-portal--class-only":"")}>
    {!classOnly&&<header className="portal-header">
      {payload?.logo?<img className="portal-logo" src={payload.logo} alt="Logo trường"/>:<div className="brand-mark">IC3</div>}
      <div><b>IC3 GS6 · Lớp học của chúng mình</b><small>Máy tính • Lịch dạy • Vệ sinh • Điểm & phần thưởng</small></div>
      {payload&&<form className="portal-header-seat-search" onSubmit={locateSeat} role="search" aria-label="Tìm vị trí máy">
        <label className="portal-header-seat-label">
          <span className="sr-only">Tìm số máy trong lớp</span>
          <input type="search" required value={seat} onChange={e=>setSeat(e.target.value)} placeholder="🔎 Tìm máy: PC01, PC02…" aria-label="Số máy cần tìm"/>
        </label>
        <button type="submit" disabled={busy}>Tìm máy</button>
        {seatMessage&&<output role="status" className="portal-header-seat-result">{seatMessage}</output>}
      </form>}
      {payload&&<a className="portal-school-board-link" href={'/school?code='+encodeURIComponent(code)}>🏆 BXH toàn trường</a>}

      {payload&&<SeatStyleStudent code={code} pupils={starBoard} data={seatStyles} onLocate={locatePupil}/>}
    </header>}
    <main className="portal-content">
      {!classOnly&&<section className="portal-hero">
        <div><span className="portal-eyebrow">CỔNG THÔNG TIN HỌC SINH</span>
          <h1>{payload?`Xin chào lớp ${payload.class_name}! ✨`:'Chào mừng đến với lớp IC3 GS6! ✨'}</h1>
          <p>{payload?`Trường ${payload.school} · Cùng xem lớp mình hôm nay có gì mới nhé.`:'Nhập mã lớp giáo viên cấp để xem máy tính, bạn cùng lớp và lịch vệ sinh.'}</p>
          {payload&&<a className="portal-school-hero-link" href={'/school?code='+encodeURIComponent(code)}>
            🏆 Khám phá Top 5 toàn trường và các khối 8 · 7 · 6 <span aria-hidden="true">↗</span>
          </a>}
          <a className="portal-hero-register" href={code?'/register?code='+encodeURIComponent(code):'/register'}>
            <span className="portal-register-icon" aria-hidden="true">✍️</span>
            <span><strong>ĐĂNG KÝ LỚP</strong><small>Thêm bạn mới vào lớp ngay</small></span>
            <span className="portal-register-arrow" aria-hidden="true">→</span>
          </a>
        </div>
        <div className="portal-hero-art" aria-hidden="true">💻<span>🌟</span></div>
      </section>}
      {classOnly&&payload&&<form className="panel portal-class-search" role="search" aria-label="Tìm máy tính trong lớp" onSubmit={locateSeat}>
        <label>Tìm máy tính <input type="search" required value={seat} onChange={e=>setSeat(e.target.value)}
          placeholder="Nhập PC01, PC02..." aria-label="Mã máy cần tìm"/></label>
        <button type="submit" disabled={busy}>🔎 Tìm máy</button>
        {seatMessage&&<output role="status">{seatMessage}</output>}
      </form>}
      {classOnly&&!payload&&(busy?<p>Đang tải bảng xếp hạng và sơ đồ máy lớp…</p>:<p role="alert" className="notice-box">{error||'Chưa tìm thấy lớp của em.'}</p>)}
      {!classOnly&&!payload&&<section className="panel portal-search portal-search-compact">
        <div className="portal-search-heading">
          <div><h3>📍 Mở lớp học</h3><p className="muted">Nhập mã lớp được giáo viên cấp để bắt đầu.</p></div>
          {busy&&<span className="portal-search-spinner">Đang tải dữ liệu…</span>}
        </div>
        <form className="portal-form" onSubmit={e=>{e.preventDefault();load();}}>
          <label>Mã lớp<input required value={code} onChange={e=>setCode(e.target.value.toUpperCase())} placeholder="Nhập mã lớp" autoComplete="off"/></label>
          <button className="btn primary" disabled={busy}>{busy?'Đang mở…':'Mở lớp'}</button>
        </form>
        {error&&<p role="alert" className="notice-box">{error}</p>}
      </section>}
      {!classOnly&&payload&&<section className="panel portal-private-panel">
        {payload&&<details className="portal-private-lookup">
          <summary><span>🔐 Tra cứu kết quả cá nhân</span><small>Chỉ mở khi có mã xem điểm riêng</small></summary>
          <form className="portal-form portal-form--private" onSubmit={e=>{e.preventDefault();load();}}>
            <label>Mã xem điểm cá nhân<input type="text" inputMode="text" maxLength={48} autoComplete="off"
              value={secret} onChange={e=>setSecret(e.target.value.toUpperCase())} placeholder="Ví dụ: ABCD-EFGH-JKLM"/></label>
            <button className="btn primary" disabled={busy}>{busy?'Đang tra cứu…':'Xem kết quả cá nhân'}</button>
          </form>
          <p className="muted">Mã xem điểm chỉ dùng cho bản thân, không chia sẻ công khai.</p>
          {secret.trim()&&!student&&<p className="notice-box">Mã cá nhân chưa đúng hoặc chưa được giáo viên cấp.</p>}
        </details>}
        {error&&<p role="alert" className="notice-box">{error}</p>}
      </section>}
      {payload&&<>
        
        {!classOnly&&<div className="portal-metrics portal-overview">
          <div><small>Máy trong trường</small><b>{counts.total}</b><span>🖥️</span></div>
          <div><small>Máy sẵn sàng</small><b>{counts.available}</b><span>✅</span></div>
          <div><small>Máy cần sửa</small><b>{counts.broken}</b><span>🛠️</span></div>
          <div><small>Vị trí lớp mình</small><b>{counts.occupied}</b><span>👨‍🎓</span></div>
        </div>}
        <section className="panel portal-star-leaderboard portal-star-showcase" aria-label="Top 5 học sinh có nhiều sao nhất lớp">
          <div className="portal-rank-heading">
            <div><span className="portal-rank-eyebrow">🌟 BẢNG VÀNG LỚP MÌNH</span>
              <h2>🏆 TOP 5 SAO · Lớp {payload.class_name}</h2>
              <p className="muted">Xếp hạng theo tổng sao đã kiếm; sao hiện có dùng để đổi quà.</p></div>
            {ranked[0]&&Number(ranked[0].earned)>0&&<div className="portal-rank-champion">
              👑 Dẫn đầu: <strong>{ranked[0].student_name}</strong>
            </div>}
          </div>
          <div className="portal-star-grid">
            {ranked.filter(st=>Number(st.earned)>0).slice(0,5).map((st,i)=>{
              const fx=flameEffect(st);
              return <article key={st.student_id} style={fx.style}
                className={'portal-star-rank portal-star-rank--'+(i+1)+' '+(fx.visible?fx.className:'')}>
                <div className="portal-rank-position"><span>{i===0?'🥇':i===1?'🥈':i===2?'🥉':'#'+(i+1)}</span><small>HẠNG {i+1}</small></div>
                <div className="portal-rank-person">
                  <strong title={st.student_name}>{st.student_name}</strong>
                  <FlameBadge wallet={st} compact/>
                </div>
                <div className="portal-rank-stats">
                  <span>⭐ <b>{Number(st.earned).toLocaleString('vi-VN')}</b> sao đã kiếm</span>
                  <small>{Number(st.available).toLocaleString('vi-VN')} sao hiện có</small>
                </div>
              </article>;
            })}
            {!ranked.some(st=>Number(st.earned)>0)&&<p className="portal-rank-empty">✨ Chưa có sao thưởng. Cùng cố gắng để ghi tên lên bảng vàng!</p>}
          </div>
        </section>
        <section className="panel">
          <div className="portal-section-title"><div><h2>💻 Sơ đồ máy tính lớp {payload.class_name}</h2><p className="muted">Xem bạn nào đang ngồi máy nào và việc vệ sinh cần làm.</p></div><span className="portal-mini-pill">{counts.waiting} việc vệ sinh chưa xong</span></div>
          {starBoard.some(s=>!s.computer)&&<details><summary>Học sinh chưa xếp máy</summary><ul>{starBoard.filter(s=>!s.computer).map(s=><li key={s.student_id}>{s.student_name}</li>)}</ul></details>}
          <div className="portal-pcs">
            {machines.map(c=>{const fx=fireForMachine(c);const residents=starBoard.filter(st=>st.computer===c.computer);const decorations=residents.map(st=>({...styleByStudent.get(st.student_id),student_id:st.student_id,label:st.student_name}));return <article id={'seat-'+c.computer} tabIndex={-1}
              style={fx?.style} className={'portal-pc seat-decorated '+(highlight===c.computer?'seat-found ':'')+
                ((c.status==='broken'||c.status==='maintenance')?'pc-broken ':'')+(fx?.className||'')} key={c.computer}>
              <div className="seat-head">
                <b>{c.computer}</b>
                <span>{['broken','maintenance'].includes(c.status)?stateLabel[c.status]:residents.length?'Đang dùng':'Trống'}</span>
                <small>{residents.length}/{c.capacity}</small>
              </div>
              <SeatDecoration styles={decorations}/>
              <div className="seat-people">
               {residents.length?residents.map(st=><div key={st.student_id} className="seat-person">
                <span title={st.student_name}>{st.student_name}</span>
                <b title="Sao hiện có">⭐ {st.available}</b>
                <FlameBadge wallet={st} compact/>
               </div>):<span>Chưa có học sinh</span>}
              </div>
              <div className="seat-duty">
               {c.cleaning?.length?c.cleaning.slice(0,3).map((l,i)=>
                <div key={i}>🧹 {date(l.date).slice(0,5)} · {l.student} {l.status==='done'?'✓':'· Chưa làm'}</div>
               ):'Chưa phân công vệ sinh'}
               {violationBadges.filter(v=>v.computer===c.computer&&v.violations>0).map(v=>
                <span className="pc-violation-badge" key={v.computer}>{v.violations} lỗi {v.biên_bản?'· Đã có biên bản':''}</span>)}
              </div>
            </article>;})}
          </div>
        </section>
        {!classOnly&&<>
        <section className="panel">
          <div className="portal-section-title"><div><h2>📅 Lịch học sắp tới</h2><p className="muted">Ngày học, giờ vào lớp và số tiết của lớp mình.</p></div></div>
          <div className="table-wrap"><table><thead><tr><th>Ngày học</th><th>Giờ học</th><th>Số tiết</th></tr></thead><tbody>
          {(payload.schedule||[]).map((s,i)=><tr key={i}><td><b>{date(s.date)}</b></td><td>{String(s.start||'').slice(0,5)} – {String(s.end||'').slice(0,5)}</td><td>{s.periods}</td></tr>)}
          </tbody></table></div>
          {!payload.schedule?.length&&<p className="muted">Giáo viên chưa có lịch học được công bố.</p>}
        </section>
        {student&&<>
          <form className="panel seat-search" onSubmit={requestMove}><label>Yêu cầu đổi máy<select required value={desiredPc} onChange={e=>setDesiredPc(e.target.value)}>
            <option value="">Chọn máy muốn chuyển đến</option>
            {machines.filter(m=>!['broken','maintenance'].includes(m.status)&&m.occupied<m.capacity).map(m=><option key={m.computer}>{m.computer}</option>)}
          </select></label><button className="btn primary" disabled={busy}>Gửi giáo viên duyệt</button><output>{requestResult}</output></form>
          <section className="panel">
            <h2>🏅 Góc kết quả của {student.name}</h2>
            {myWallet&&<p>⭐ {myWallet.available} hiện có · {myWallet.earned} đã kiếm <FlameBadge wallet={myWallet} compact/></p>}
            <p className="muted">Mã học sinh: {student.student_code||'Chưa có'}</p>
            <div className="portal-metrics"><div><small>Xếp loại</small><b>{student.scores?.classification||'Chưa có'}</b></div><div><small>Kết quả thi</small><b>{student.scores?.exam_result||'Chưa có'}</b></div><div><small>Đạt chuẩn</small><b>{student.scores?.standard_met?'Đạt':'Chưa ghi nhận'}</b></div></div>
            <h3>Điểm kiểm tra</h3>
            <div className="portal-scores">{Object.entries(scores).map(([name,value])=><div key={name}><small>{name}</small><b>{value===''?'—':value}</b></div>)}</div>
            <p>{student.scores?.comment||'Chưa có nhận xét của giáo viên.'}</p>
          </section>
          <section className="panel">
            <h3>🎁 Điểm thưởng và ghi nhận</h3>
            {(student.records||[]).map((r,i)=><div className="portal-record" key={i}><div><b>{typeLabel[r.type]||r.type}: {r.title}</b><small>{date(r.date)}</small></div><strong>{r.points} điểm</strong></div>)}
            {!student.records?.length&&<p className="muted">Chưa có ghi nhận.</p>}
            <h3>Điểm danh của mình</h3>
            {(student.attendance||[]).map((r,i)=><p key={i}>{date(r.session_date)}: {r.status==='absent'?'Vắng':r.status==='late'?'Đi trễ':r.status==='excused'?'Có phép':'Có mặt'}</p>)}
          </section>
        </>}
        </>}
      </>}
      {!classOnly&&<div className="portal-floating-actions" role="group" aria-label="Điều hướng trang lớp">
        <button className="portal-float-action" type="button" aria-label="Tải lại dữ liệu lớp" title="Tải lại dữ liệu lớp"
          disabled={busy} onClick={()=>load()}>{busy?'…':'↻'}</button>
        <button className="portal-float-action" type="button" aria-label="Về đầu trang" title="Về đầu trang"
          onClick={()=>window.scrollTo({top:0,behavior:'smooth'})}>↑</button>
      </div>}
      {!classOnly&&<footer className="portal-footer">IC3 GS6 · Học Tin học thật vui 🌟</footer>}
    </main>
  </div>;
}
