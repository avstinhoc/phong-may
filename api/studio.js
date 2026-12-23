const {readFileSync}=require('node:fs');
const path=require('node:path');
const dbank=JSON.parse(readFileSync(path.join(process.cwd(),'private/bank.json'),'utf8'));
const finalScore=(correct,total,count)=>Math.max(0,Math.round(correct*1000/total)-20*count);
const E=process.env;
async function rpc(op,token='',v=null){
 const r=await fetch(E.DB_URL+'/rest/v1/rpc/ic3_studio_op',{method:'POST',headers:{apikey:E.DB_KEY,'Content-Type':'application/json'},body:JSON.stringify({secret:E.DB_TOKEN,op,token,v})});
 if(!r.ok)throw Error('db');return r.json();
}
module.exports=async(req,res)=>{
 res.setHeader('Cache-Control','no-store');
 const send=(v,s=200)=>res.status(s).json(v);
 try{
 const cfg=await rpc('config')||{school:'',classes:'',open:true,shuffle:true,choices:true,review:true};
 if(req.method==='GET')return send(cfg);
 if(req.method!=='POST'||!req.headers['content-type']?.startsWith('application/json'))return send({},400);
 const {op,d,key}=req.body;
 let code=String(d?.exam||'IC3TEST1').trim().toUpperCase().replace(/\s/g,'');
 if(op==='submit'&&code==='IC3TEST2')code='CK1LV1';
 if(!['IC3TEST1','CK1LV1','CK1LV2'].includes(code))return send({error:'Mã bài không đúng. Em kiểm tra lại mã giáo viên cung cấp.'},400);
 const bank=code==='CK1LV2'?dbank.third:code==='CK1LV1'?dbank.second:dbank,total=Object.keys(bank.keys).length;
 const admin=!!key&&key===E.TEACHER_KEY;
 if(op==='exam'||op==='submit'){

 if(!cfg.open)return send({error:'Giáo viên đã đóng bài.'},409);
 if(op==='exam')return send({images:bank.images,questions:bank.questions.map(([n,i,t,img,rows])=>[n,i,t,img,rows.map(([s,o,k])=>[s,o,Array(k.length).fill(-1)])])});
 if(!/^[a-f0-9]{32}$/.test(d.id)||[d.name,d.cls,d.school].some(x=>typeof x!=='string'||!x.trim()||x.length>120||/^[=+@-]/.test(x.trim())))return send({},400);
 if((cfg.school&&cfg.school!==d.school)||(cfg.classes&&!cfg.classes.split(',').includes(d.cls)))return send({error:'Kiểm tra lại lớp hoặc trường.'},409);
 let blank=0;const wrong=[];
 for(const [id,k] of Object.entries(bank.keys)){
 const a=d.answers[id];if(!Array.isArray(a)||a.length>12)return send({},400);
 if(!a.length)blank++;
 if(a.length!==k.length||!k.every(v=>a.includes(v)))wrong.push(id);
 }
 const score=total-wrong.length,count=d.departures??0;
 if(!Number.isSafeInteger(count)||count<0||count>1000000)return send({},400);
 const row=[new Date().toLocaleString('vi-VN',{timeZone:'Asia/Ho_Chi_Minh'}),d.name,d.cls,d.school,score,finalScore(score,total,count),finalScore(score,total,count)/1000,blank,d.id,'Chưa xem',wrong.join(',')||'OK',code,total,count];
 const correct=await rpc('submit',d.id,row),points=finalScore(correct,total,count);return send({score:correct,points,passed:points>800,review:cfg.review?bank.keys:null});
 }
 if(!admin)return send({},403);
 if(op==='settings'){
 const c={school:d.school.trim().slice(0,120),classes:[...new Set(d.classes.split(',').map(s=>s.trim()).filter(Boolean))].join(',')};
 if(c.classes.length>1500||[c.school,...c.classes.split(',')].some(x=>/^[=+@-]/.test(x)||x.length>120))return send({},400);
 for(const k of ['open','shuffle','choices','review'])c[k]=!!d[k];
 return send(await rpc('settings','',c));
 }
 if(op!=='list'||(d.id&&(!/^[a-f0-9]{32}$/.test(d.id)||!['Chưa xem','Cần ôn thêm','Đã xem','Lưu trữ'].includes(d.status))))return send({},400);
 const rows=await rpc('list',d.id||'',{status:d.status});for(const r of rows){r[11] ||= 'IC3TEST1';if(r[11]==='IC3TEST2')r[11]='CK1LV1';r[12] ||= 127;r[5]=finalScore(r[4],r[12],r[13]||0)}
 return send({rows,questions:[...dbank.questions,...dbank.second.questions,...dbank.third.questions],images:{...dbank.images,...dbank.second.images,...dbank.third.images}});
 }catch{return send({error:'Chưa kết nối được cơ sở dữ liệu.'},503)}
};
