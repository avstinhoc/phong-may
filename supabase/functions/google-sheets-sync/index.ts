import { createClient } from "npm:@supabase/supabase-js@2.119.0";
import { importPKCS8, SignJWT } from "npm:jose@5.10.0";
import { headerSafeMoves, recoverRoster, verifyRecalculatedRows, canReconcileMissingRows, studentSheetSortPlan, verifiedCodeMatch, matchedStudentBatches, verifiedRowMapping, uniqueArchivedStudentRow } from "./nameSort.js";

type Dict = Record<string, any>;
const ORIGIN="https://phong-may.vercel.app";
const SCORE_KEYS=["QT1","QT2","HK1","QT3","QT4","HK2",...Array.from({length:5},(_,i)=>"TEST "+(i+1)),...Array.from({length:5},(_,i)=>"Mô phỏng lần "+(i+1))];
const cache:{token:string;expires:number}={token:"",expires:0};
const cors=(origin:string)=>({
 "Content-Type":"application/json; charset=utf-8",
 "Cache-Control":"no-store","Access-Control-Allow-Origin":origin,
 "Access-Control-Allow-Methods":"POST, OPTIONS",
 "Access-Control-Allow-Headers":"authorization,apikey,x-client-info,content-type",
 "Vary":"Origin",
});
const respond=(status:number,body:Dict,origin:string)=>new Response(JSON.stringify(body),{status,headers:cors(origin)});
const fail=(message:string,code=400)=>Object.assign(new Error(message),{status:code});
// Teacher Google Sheets sync is a web-only feature; no native WebView origin.
// Each POST still validates the teacher JWT and authorized school membership.
const permitted=(s:string)=>s===ORIGIN||s==="https://phong-may-avstinhoc.vercel.app"||/^http:\/\/localhost:\d{2,5}$/.test(s)||/^http:\/\/127\.0\.0\.1:\d{2,5}$/.test(s);
const clean=(v:unknown)=>String(v??"").trim();
const normalize=(s:unknown)=>clean(s).normalize("NFC").replace(/\s+/g," ").toLocaleLowerCase("vi");
const sheetName=(s:string)=>"'"+s.replaceAll("'","''")+"'";
const a1=(title:string,range:string)=>encodeURIComponent(sheetName(title)+"!"+range);
// Keep exact classroom identifiers; a Google tab cannot contain ASCII slash.
const validClass=(v:string)=>/^[\p{L}\p{N}][\p{L}\p{N} ._\/-]{0,59}$/u.test(v)&&v!=="Gốc";
const classTabTitle=(v:string)=>v.replaceAll("/","／");
const asDate=(s:unknown)=>{
 // Google Sheets date formatted cells may return serial day numbers.
 if(typeof s==="number"&&Number.isFinite(s)&&s>20000&&s<100000){
  const timestamp=Date.UTC(1899,11,30)+Math.floor(s)*86400000;
  return new Date(timestamp).toISOString().slice(0,10);
 }
 const str=clean(s);
 if(/^\d{4}-\d{2}-\d{2}$/.test(str))return str;
 const m=/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(str);
 if(m)return m[3]+"-"+m[2].padStart(2,"0")+"-"+m[1].padStart(2,"0");
 return null;
};
const api=async(url:string,token:string,options:RequestInit={})=>{
 const response=await fetch(url,{...options,headers:{Authorization:"Bearer "+token,...(options.body?{"Content-Type":"application/json"}:{}),...(options.headers||{})}});
 if(!response.ok){
  let error="";try{const e=await response.json();error=String(e?.error?.message||e?.error||"");}catch{}
  throw Object.assign(fail(response.status===403?"Tài khoản Google đang kết nối chưa có quyền với file Sheets này. Hãy dùng đúng Google Account hoặc chia sẻ file cho tài khoản đó.":
    response.status===404?"Google không tìm thấy file Sheets này hoặc chưa được chia sẻ.":
    "Google Sheets API: "+(error||response.status),response.status===429?429:502),{googleStatus:response.status});
 }
 return response;
};
async function googleToken(){
 if(cache.token && Date.now()+120000<cache.expires)return cache.token;
 const raw=Deno.env.get("GOOGLE_SHEETS_SERVICE_ACCOUNT_JSON");
 if(!raw)throw fail("Chưa cấu hình kết nối Google Sheets bảo mật. Admin cần tạo Service Account và thêm GOOGLE_SHEETS_SERVICE_ACCOUNT_JSON vào Supabase Edge Secrets.",503);
 let credentials:Dict;
 try{credentials=JSON.parse(raw);}catch{throw fail("Google Service Account JSON trên máy chủ không hợp lệ.",503);}
 if(!/^[^@]+@[^@]+\.iam\.gserviceaccount\.com$/.test(credentials.client_email||"")||!credentials.private_key)
  throw fail("Google Service Account thiếu email hoặc khóa ký.",503);
 const privateKey=await importPKCS8(credentials.private_key,"RS256");
 const assertion=await new SignJWT({scope:"https://www.googleapis.com/auth/spreadsheets https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/drive.file"})
   .setProtectedHeader({alg:"RS256",typ:"JWT"})
   .setIssuer(credentials.client_email).setAudience("https://oauth2.googleapis.com/token")
   .setIssuedAt().setExpirationTime("50m").sign(privateKey);
 const r=await fetch("https://oauth2.googleapis.com/token",{
   method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},
   body:new URLSearchParams({grant_type:"urn:ietf:params:oauth:grant-type:jwt-bearer",assertion})
 });
 if(!r.ok)throw fail("Google không cấp access token. Kiểm tra Google Cloud Service Account và bật Google Sheets API.",503);
 const data=await r.json();
 cache.token=data.access_token;cache.expires=Date.now()+Number(data.expires_in||3600)*1000;
 return cache.token;
}
const idSafe=(id:string)=>/^[A-Za-z0-9_-]{25,160}$/.test(id);
// School UUIDs belong to teacher-specific school profiles, so two different
// UUIDs can legitimately describe the same physical school. Verify names on
// the server, never by a browser-provided string. Different school names remain isolated.
const workbookSchoolKey=(v:unknown)=>clean(v).normalize("NFC").replace(/\s+/g," ").toLocaleUpperCase("vi");
async function assertSameSchoolWorkbook(admin:any,schoolId:string,otherSchoolIds:string[]){
 const unique=[...new Set([schoolId,...otherSchoolIds])];
 if(unique.length===1)return;
 const {data:schools,error}=await admin.from("schools").select("id,name").in("id",unique);
 if(error||!schools||schools.length!==unique.length)
   throw fail("Không xác minh được các trường đang dùng chung file Google Sheets.",503);
 const current=schools.find((s:Dict)=>s.id===schoolId);
 const key=workbookSchoolKey(current?.name);
 if(!key||schools.some((s:Dict)=>workbookSchoolKey(s.name)!==key))
   throw fail("File Sheets đã liên kết cho trường KHÁC tên. Chỉ hồ sơ cùng trường mới được dùng chung file.",409);
}
async function assertExclusiveWorkbook(url:string,link:Dict){
 const secret=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
 if(!secret)throw fail("Thiếu cấu hình xác thực Google Sheets trên máy chủ.",503);
 const admin=createClient(url,secret,{auth:{persistSession:false,autoRefreshToken:false}});
 const {data,error}=await admin.from("school_sheet_links").select("school_id")
   .eq("spreadsheet_id",link.spreadsheet_id).neq("school_id",link.school_id).limit(200);
 if(error)throw fail("Không kiểm tra được quyền liên kết Google Sheets.",503);
 await assertSameSchoolWorkbook(admin,link.school_id,(data||[]).map((row:Dict)=>row.school_id));
}
const FOLDER_MIME="application/vnd.google-apps.folder";
const SHEET_MIME="application/vnd.google-apps.spreadsheet";
async function driveFileInfo(id:string,token:string){
 const fields="id,name,mimeType,parents,trashed,capabilities(canEdit,canAddChildren),permissions(type,role)";
 const response=await api("https://www.googleapis.com/drive/v3/files/"+encodeURIComponent(id)+
  "?fields="+encodeURIComponent(fields)+"&supportsAllDrives=true",token);
 return await response.json();
}
function ensurePrivateRoot(info:Dict){
 // Permission metadata may be omitted by Drive when the caller cannot list ACLs.
 // When permissions are visible, reject public links before making new copies.
 if(Array.isArray(info.permissions)&&info.permissions.some((p:Dict)=>p.type==="anyone"))
  throw fail("Thư mục QLPM đang được chia sẻ công khai. Hãy đặt Quyền truy cập chung → Hạn chế trước khi tạo Sheets để bảo vệ dữ liệu học sinh.",409);
}
function ensureDriveFolder(info:Dict){
 if(info.mimeType!==FOLDER_MIME||info.trashed)throw fail("Liên kết không phải thư mục Google Drive hợp lệ.",400);
 if(info.capabilities?.canEdit!==true && info.capabilities?.canAddChildren!==true)
  throw fail("Service Account chưa có quyền Editor với thư mục. Chia sẻ thư mục cho ic3-sheets-sync@qlpm-ic3.iam.gserviceaccount.com ở quyền Người chỉnh sửa rồi thử lại.",403);
}
const QLPM_TEMPLATE_ID="1zxht2Ft4mr6DEkycI--wXqZJbXLRJ-8iHtVc64horpM";
const QLPM_TEMPLATE_NAME="DS ĐIỂM DANH";
const QLPM_ROOT_ID="1d8ZiM9q2xyxKNZwTSD5mN77fpVma-Nti";
function schoolWorkbookTitle(name:string){
 const school=clean(name).normalize("NFC").replace(/\s+/g," ").toLocaleUpperCase("vi");
 if(!school||school.length>130)throw fail("Tên trường không hợp lệ.",400);
 return ("DS ĐIỂM DANH "+school).slice(0,110);
}
async function findSchoolFiles(rootId:string,title:string,token:string){
 const safeName=title.replace(/\\/g,"\\\\").replace(/'/g,"\\'");
 const q="'"+rootId+"' in parents and name = '"+safeName+
   "' and mimeType = 'application/vnd.google-apps.spreadsheet' and trashed = false";
 const query=new URLSearchParams({q,fields:"nextPageToken,files(id,name,mimeType,parents,capabilities(canEdit),trashed)",pageSize:"100"});
 const response=await api("https://www.googleapis.com/drive/v3/files?"+query,token);
 const data=await response.json();
 return data.files||[];
}
async function callOwnerCopyScript(schoolId:string,title:string,rootId:string){
 const endpoint=clean(Deno.env.get("QLPM_APPS_SCRIPT_WEB_APP_URL"));
 const key=clean(Deno.env.get("QLPM_APPS_SCRIPT_SIGNING_KEY"));
 if(!endpoint||!key)throw fail(
  "Chưa thiết lập Apps Script tạo Google Sheets tự động. Kiểm tra 2 Secrets trong Supabase Edge Functions.",503);
 if(!/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]{20,}\/exec$/.test(endpoint))
  throw fail("QLPM_APPS_SCRIPT_WEB_APP_URL chưa đúng dạng URL /exec của Google Apps Script.",503);
 // setupQlpmCopy() creates four 32-character UUID fragments, always 128 hex characters.
 // Catch copied labels, quotes, or a different secret early without disclosing key material.
 if(!/^[0-9a-f]{128}$/i.test(key))
  throw fail("QLPM_APPS_SCRIPT_SIGNING_KEY sai định dạng. Secret phải có đúng 128 ký tự 0–9/a–f, chỉ lấy phần SAU dấu = từ Execution log của setupQlpmCopy (không dán cả tên Secret).",503);
 const ts=Date.now(),nonce=crypto.randomUUID().replaceAll("-","");
 const messageParts=[ts,nonce,schoolId,title,rootId,QLPM_TEMPLATE_ID];
 const hashKey=await crypto.subtle.importKey("raw",new TextEncoder().encode(key),
   {name:"HMAC",hash:"SHA-256"},false,["sign"]);
 const signatureFor=async(separator:string)=>{
  const message=messageParts.join(separator);
  const signed=new Uint8Array(await crypto.subtle.sign("HMAC",hashKey,new TextEncoder().encode(message)));
  return btoa(String.fromCharCode(...signed)).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/g,"");
 };
 const send=async(signature:string):Promise<Dict>=>{
  let response:Response;
  try{
   response=await fetch(endpoint,{method:"POST",headers:{"Content-Type":"text/plain;charset=utf-8"},
    body:JSON.stringify({action:"copy_school_template",school_id:schoolId,
     root_id:rootId,template_id:QLPM_TEMPLATE_ID,filename:title,ts,nonce,signature}),
    redirect:"follow",signal:AbortSignal.timeout(45000)});
  }catch{throw fail("Không kết nối được Google Apps Script. Kiểm tra URL /exec và quyền triển khai Web app.",502);}
  if(!response.ok)throw fail("Apps Script không phản hồi thành công: HTTP "+response.status,502);
  try{return await response.json();}catch{
   throw fail("Apps Script chưa trả về JSON. Kiểm tra URL /exec và phiên bản triển khai Web app.",502);
  }
 };
 // First try the current canonical HMAC message (fields separated by '|').
 // A previously deployed Apps Script can still use the legacy newline-separated
 // message even after the code in its editor was updated. Retry ONLY after a
 // signature rejection (which never creates a file), with the same signed fields.
 let result=await send(await signatureFor("|"));
 if(result?.ok!==true && clean(result?.error).includes("Chữ ký xác thực không hợp lệ")){
  result=await send(await signatureFor("\n"));
 }
 if(result?.ok!==true){
  const message=clean(result?.error||"Chưa tạo được bản sao.").slice(0,220);
  if(message.includes("Chữ ký xác thực không hợp lệ")){
   // Privacy-preserving diagnostic: truncated, domain-separated HMAC with a
   // public fixed message. This is NOT the key, the request signature, nor
   // a value that can authorize any operation. Keep it in server-side logs.
   const check=new Uint8Array(await crypto.subtle.sign(
     "HMAC",hashKey,new TextEncoder().encode("QLPM-KEY-CHECK-V1")));
   const fingerprint=btoa(String.fromCharCode(...check))
     .split("+").join("-").split("/").join("_").replace(/=+$/g,"").slice(0,16);
   console.warn("QLPM_KEY_FINGERPRINT_V1="+fingerprint+"; reason=apps_script_signature_rejected");
   throw fail("Apps Script không xác thực được yêu cầu. Mã máy chủ đã lưu dấu vân tay khóa để đối chiếu an toàn với Script Properties. Không gửi khóa vào chat.",502);
  }
  throw fail("Apps Script: "+message,502);
 }
 if(!idSafe(clean(result.spreadsheet_id)))
  throw fail("Apps Script trả về mã Google Sheets không hợp lệ.",502);
 return result;
}
async function metadata(id:string,token:string){
 const url="https://sheets.googleapis.com/v4/spreadsheets/"+id+"?fields=spreadsheetId,properties(title),sheets(properties(sheetId,title,gridProperties),merges)";
 return await (await api(url,token)).json();
}
async function readTab(id:string,title:string,token:string){
 const url="https://sheets.googleapis.com/v4/spreadsheets/"+id+"/values/"+a1(title,"A5:CT70")+"?valueRenderOption=UNFORMATTED_VALUE";
 const data=await (await api(url,token)).json();
 return data.values||[];
}
async function batchValues(id:string,values:Dict[],token:string){
 if(!values.length)return;
 const url="https://sheets.googleapis.com/v4/spreadsheets/"+id+"/values:batchUpdate";
 for(let i=0;i<values.length;i+=350){
  await api(url,token,{method:"POST",body:JSON.stringify({valueInputOption:"RAW",data:values.slice(i,i+350)})});
 }
}
const col=(number:number)=>{let s="";for(let n=number;n;n=Math.floor((n-1)/26))s=String.fromCharCode(65+(n-1)%26)+s;return s;};
const statusAbsent=(v:unknown)=>v===true||clean(v).toUpperCase()==="TRUE";
const nonblank=(v:unknown)=>v!==undefined&&v!==null&&clean(v)!=="";
async function getMap(db:any,linkId:string,className:string){
 const {data,error}=await db.from("school_sheet_tabs").select("*")
   .eq("link_id",linkId).eq("class_name",className).maybeSingle();
 if(error)throw fail("Lỗi đọc liên kết lớp: "+error.message,500);
 return data;
}
async function studentsFromDB(db:any,schoolId:string,className:string){
 const klass=await db.from("classes").select("id").eq("school_id",schoolId).eq("class_name",className).is("archived_at",null).maybeSingle();
 if(klass.error||!klass.data)throw fail("Không xác định được lớp đang hoạt động.",409);
 const students=[];
 for(let start=0;;start+=300){
  const {data,error}=await db.from("students").select("id,school_id,full_name,student_code,class_name,date_of_birth,phone,status,school_name")
   .eq("school_id",schoolId).eq("class_name",className).eq("status","active")
   .or("class_id.is.null,class_id.eq."+klass.data.id).order("id").range(start,start+299);
  if(error)throw fail("Không đọc được danh sách học sinh.",500);
  students.push(...data);
  if(data.length<300)return students;
 }
}
async function sessionsFromDB(db:any,schoolId:string,className:string){
 const {data,error}=await db.from("class_sessions").select("id,school_id,class_name,session_date,start_time,period_count")
   .eq("school_id",schoolId).eq("class_name",className).eq("is_cancelled",false).order("session_date").order("start_time").limit(300);
 if(error)throw fail("Không đọc được các buổi học.",500);
 return data||[];
}
async function ensureClass(db:any,schoolId:string,className:string,ownerId:string,schoolName:string){
 let {data:existing,error}=await db.from("classes").select("id,school_id,class_name,created_by")
   .eq("school_id",schoolId).eq("class_name",className).is("archived_at",null).limit(1);
 if(error)throw fail("Không kiểm tra được lớp trên web.",500);
 if(existing?.length)return existing[0].id;
 const slug=schoolName.normalize("NFD").replace(/[\u0300-\u036f]/g,"").replace(/[đĐ]/g,"D")
   .toUpperCase().replace(/[^A-Z0-9]/g,"").slice(0,25)||"TRUONG";
 const normalizedClass=className.toUpperCase().normalize("NFD").replace(/[\u0300-\u036f]/g,"").replace(/[^A-Z0-9.]/g,"").slice(0,24);
 const code=("IC3-"+slug+"-"+normalizedClass).toUpperCase();
 let res=await db.from("classes").insert({school_id:schoolId,class_name:className,
    registration_code:code,created_by:ownerId}).select("id").single();
 if(res.error?.code==="23505"){
  res=await db.from("classes").insert({school_id:schoolId,class_name:className,
    registration_code:code+"-"+ownerId.slice(0,6),created_by:ownerId}).select("id").single();
 }
 if(res.error)throw fail("Không tạo được lớp trên web: "+res.error.message,409);
 return res.data.id;
}
async function upsertMapping(db:any,link:Dict,title:string,gid:number,ownerId:string,schoolName:string,tabTitle=classTabTitle(title)){
 if(!validClass(title))throw fail("Tên tab lớp không hợp lệ.");
 const classId=await ensureClass(db,link.school_id,title,ownerId,schoolName);
 const {data,error}=await db.from("school_sheet_tabs").upsert({
   link_id:link.id,class_name:title,sheet_title:tabTitle,sheet_gid:gid
 },{onConflict:"link_id,class_name"}).select("id,link_id,class_name,sheet_title,sheet_gid,lesson_columns,student_rows").single();
 if(error)throw fail("Không lưu được liên kết tab lớp: "+error.message,409);
 if(tabTitle!=="Gốc"&&tabTitle!==link.template_tab){
  const {admin}=await workbookPeerLinks(link);
  const {error:pinError}=await admin.from("class_tab_identity").upsert({
   class_id:classId,school_id:link.school_id,link_id:link.id,workbook:link.spreadsheet_id,gid,class_name:title
  },{onConflict:"class_id",ignoreDuplicates:true});
  if(pinError)throw fail("Không lưu được ID lớp và tab.",503);
 }
 return data;
}
const scoreValues=(row:any[])=>Object.fromEntries(SCORE_KEYS.map((k,i)=>[k,row[79+i]]).filter(([,v])=>nonblank(v)));
function checkedSessionIds(row:any[],lessonMap:Dict){
 return Object.entries(lessonMap).filter(([,n])=>Number(n)>=1&&Number(n)<=70&&statusAbsent(row[8+Number(n)])).map(([id])=>id);
}
async function syncClass(db:any,link:Dict,map:Dict,token:string,actorId:string,mode:string){
 const rows=await readTab(link.spreadsheet_id,map.sheet_title,token);
 const heads=rows[0]||[];
 if(normalize(heads[2]).replace(/\*/g,"").trim()!=="họ & tên")
   throw fail("Mẫu tab không đúng: ô C5 cần tiêu đề HỌ & TÊN.");
 if(clean(heads[9]).toUpperCase()!=="B1"||clean(heads[78]).toUpperCase()!=="B70")
   throw fail("Mẫu thiếu dãy checkbox B1–B70 từ J5:CA5.");
 const students=await studentsFromDB(db,link.school_id,map.class_name);
 const taughtSessionIds=new Set((await sessionsFromDB(db,link.school_id,map.class_name)).map(s=>s.id));
 const conflicts:string[]=[];
 const originalRows=map.student_rows||{};
 if(mode==="pull_names"||mode==="pull"){
  const recovered=recoverRoster(rows,students,asDate);
  if(recovered&&Object.keys(originalRows).every(id=>recovered[id])){
   // Repair a permutation before treating any row as a rename or deletion.
   map={...map,student_rows:recovered};
  }
 }
 let retiredOnWeb=0,retiredOnSheet=0;
 if(mode==="pull_names"||mode==="pull"){
  const mapped={...(map.student_rows||{})};
  // A Web deletion is a soft delete. Restore a lost row mapping only by a
  // unique exact match inside this class; preserve a complete archive copy.
  const retired=await db.from("students").select("id,full_name,student_code,date_of_birth")
    .eq("school_id",link.school_id).eq("class_name",map.class_name)
    .eq("status","inactive").order("id").limit(500);
  if(retired.error)throw fail("Không đọc được hồ sơ đã xóa.",503);
  const rowNames=rows.slice(3).map((r:any[])=>normalize(r?.[2]));
  const removed:number[]=[];
  for(const st of retired.data||[]){
   const name=normalize(st.full_name),mappedRow=Number(mapped[st.id]);
   const fallback=uniqueArchivedStudentRow(st,rowNames,students,retired.data||[],mapped);
   const r=Number.isInteger(mappedRow)&&mappedRow>=8&&mappedRow<=70&&rowNames[mappedRow-8]===name
     ?mappedRow:fallback;
   if(!Number.isInteger(r)||r<8||r>70)continue;
   if(!rowNames.includes(name)){delete mapped[st.id];continue;}
   if(rowNames[r-8]!==name||removed.includes(r))continue;
   const raw=rows[r-5]||[],code=clean(st.student_code);
   // A mismatch in reliable code/birth-date fields is never safe to clean.
   if(code&&clean(raw[0])&&clean(raw[0])!==code)continue;
   if(st.date_of_birth&&nonblank(raw[3])&&asDate(raw[3])!==st.date_of_birth)continue;
   const unique=rowNames.filter((v:string)=>v===name).length===1&&
     !students.some(s=>normalize(s.full_name)===name)&&
     (retired.data||[]).filter((other:Dict)=>normalize(other.full_name)===name).length===1;
   const coded=code&&clean(raw[0])===code&&rows.slice(3).filter((v:any[])=>clean(v[0])===code).length===1;
   if((unique||coded)&&Object.entries(mapped).every(([id,row])=>id===st.id||Number(row)!==r)){
    removed.push(r);delete mapped[st.id];
   }
  }
  if(removed.length){
   // Archive the complete original rows below the grid before clearing roster inputs.
   const meta=await metadata(link.spreadsheet_id,token);
   const tab=meta.sheets.find((t:Dict)=>t.properties.sheetId===map.sheet_gid&&t.properties.title===map.sheet_title);
   if(!tab)throw fail("Tab lớp đã đổi trước khi cập nhật danh sách.",409);
   const bottom=tab.properties.gridProperties.rowCount;
   const requests:Dict[]=[{appendDimension:{sheetId:map.sheet_gid,dimension:"ROWS",length:removed.length}}];
   const params=new URLSearchParams({valueRenderOption:"FORMULA"});
   for(const r of removed)params.append("ranges",sheetName(map.sheet_title)+"!A"+r+":CT"+r);
   const raw=await api("https://sheets.googleapis.com/v4/spreadsheets/"+link.spreadsheet_id+"/values:batchGet?"+params,token);
   const ranges=(await raw.json()).valueRanges;
   for(const [i,r] of removed.entries()){
    const source={sheetId:map.sheet_gid,startRowIndex:r-1,endRowIndex:r};
    const dest={...source,startRowIndex:bottom+i,endRowIndex:bottom+i+1};
    const cells=ranges[i].values?.[0]||[];
    if(normalize(cells[2])!==rowNames[r-8])throw fail("Dòng Sheets vừa thay đổi, hãy đồng bộ lại.",409);
    requests.push({copyPaste:{source,destination:dest,pasteType:"PASTE_NORMAL"}});
    for(const [column,value] of cells.entries()){
     if(column===1||!nonblank(value)||String(value).startsWith("="))continue;
     requests.push({repeatCell:{range:{...source,startColumnIndex:column,endColumnIndex:column+1},
      cell:column>=9&&column<79?{userEnteredValue:{boolValue:false}}:{},fields:"userEnteredValue"}});
    }
   }
   await sheetBatch(link.spreadsheet_id,requests,token);
   retiredOnSheet=removed.length;
   for(const r of removed){rows[r-5]=[];rowNames[r-8]="";}
  }
  // An existing mapped pupil can disappear from Sheets. Rebase surviving rows
  // only when all visible names still identify one known pupil in this class.
  const activeByName=new Map<string,Dict[]>();
  for(const st of students){const n=normalize(st.full_name);activeByName.set(n,[...(activeByName.get(n)||[]),st]);}
  const visible=rowNames.filter(Boolean);
  const reliable=canReconcileMissingRows(visible,activeByName,mapped,students);
  if(reliable){
   const absent=students.filter(st=>mapped[st.id]&&!visible.includes(normalize(st.full_name)));
   const safe=absent.filter(st=>activeByName.get(normalize(st.full_name))?.length===1&&
     (!rowNames[Number(mapped[st.id])-8]||students.some(peer=>mapped[peer.id]&&normalize(peer.full_name)===rowNames[Number(mapped[st.id])-8])));
   if(safe.length){
    const meta=await metadata(link.spreadsheet_id,token);
    if(!meta.sheets.some((t:Dict)=>t.properties.sheetId===map.sheet_gid&&t.properties.title===map.sheet_title))
     throw fail("Tab lớp đã thay đổi. Dừng cập nhật hồ sơ.",409);
    const check=await readTab(link.spreadsheet_id,map.sheet_title,token);
    if(Array.from({length:63},(_,i)=>normalize(check[i+3]?.[2])!==(rowNames[i]||"")).some(Boolean))
     throw fail("Danh sách Sheets vừa thay đổi. Vui lòng đồng bộ lại.",409);
    const updated=await db.from("students").update({status:"inactive"}).eq("school_id",link.school_id)
      .eq("class_name",map.class_name).eq("status","active").in("id",safe.map(st=>st.id)).select("id");
    if(updated.error||updated.data?.length!==safe.length)throw fail("Chưa cập nhật đủ hồ sơ đã xóa trên Sheets.",409);
    retiredOnWeb=safe.length;
    for(const st of safe){delete mapped[st.id];students.splice(students.indexOf(st),1);}
    for(const [i,n] of rowNames.entries()){const st=activeByName.get(n)?.[0];if(st&&mapped[st.id])mapped[st.id]=i+8;}
   }
  }
  map={...map,student_rows:mapped};
 }
 const byName=new Map<string,any[]>();
 for(const s of students){const k=normalize(s.full_name);byName.set(k,[...(byName.get(k)||[]),s]);}
 // Duplicate names on an unlinked sheet may represent different students.
 // Do not silently attach both rows to one website ID or create twins.
 const codeCount=new Map<string,number>();
 const rowNameCount=new Map<string,number>();
 for(let r=8;r<=rows.length+4;r++){
  const name=normalize((rows[r-5]||[])[2]);
  const code=clean(rows[r-5]?.[0]);
  if(name&&code)codeCount.set(code,(codeCount.get(code)||0)+1);
  if(name)rowNameCount.set(name,(rowNameCount.get(name)||0)+1);
 }
 const pairs:Dict[]=[];const sheetNonempty=new Set<number>();
 for(let r=8;r<=rows.length+4;r++){
  const a=rows[r-5]||[],name=clean(a[2]);
  if(!name)continue;
  sheetNonempty.add(r);
  const linked=Object.entries(map.student_rows||{}).find(([,rowNo])=>Number(rowNo)===r);
  const mappedStudent=linked?students.find(s=>s.id===linked[0]):null;
  const names=byName.get(normalize(name))||[];
  const renamedRow=Boolean(mappedStudent&&normalize(mappedStudent.full_name)!==normalize(name));
  const duplicatedOnSheet=(rowNameCount.get(normalize(name))||0)>1;
  const coded=verifiedCodeMatch(a[0],names,codeCount.get(clean(a[0]))===1);
  const codeConflict=Boolean(mappedStudent&&coded&&coded.id!==mappedStudent.id);
  const chosen=renamedRow||codeConflict?null:(mappedStudent||coded||(names.length===1&&!duplicatedOnSheet?names[0]:null));
  pairs.push({rowNo:r,raw:a,name,student:chosen,
    ambiguous:Boolean(linked&&!mappedStudent)||Boolean(chosen&&chosen.date_of_birth&&nonblank(a[3])&&asDate(a[3])!==chosen.date_of_birth)||renamedRow||codeConflict||(!chosen&&duplicatedOnSheet)||(names.length>1&&!chosen),
    matchedId:chosen?.id||null,proposedScores:scoreValues(a)});
 }
 const counts={sheetStudents:pairs.length,websiteStudents:students.length,
   matched:pairs.filter(p=>p.matchedId).length,
   missingOnWeb:pairs.filter(p=>!p.matchedId&&!p.ambiguous).length,
   ambiguous:pairs.filter(p=>p.ambiguous).length,
   absentCheckboxes:pairs.reduce((n,p)=>n+checkedSessionIds(p.raw,map.lesson_columns||{}).length,0),
   lessonsMapped:Object.keys(map.lesson_columns||{}).length,
   availableBlankRows:63-sheetNonempty.size};
 if(mode==="preview")return {counts,tab:map.sheet_title,lessons:await sessionsFromDB(db,link.school_id,map.class_name)};
 const newRows:Dict[]=[];
 const newStudentRows={...(map.student_rows||{})};
 const attendanceSnapshot:Dict={...(map.attendance_snapshot||{})};
 if(mode==="pull"||mode==="pull_names"){
  const {data:sourceSchool}=await db.from("schools").select("name").eq("id",link.school_id).maybeSingle();
  const schoolDisplayName=sourceSchool?.name||"";
  const klass=await db.from("classes").select("id").eq("school_id",link.school_id).eq("class_name",map.class_name).is("archived_at",null).limit(1);
  const classId=klass.data?.[0]?.id||null;
  const {data:inactive,error:inactiveError}=await db.from("students").select("full_name")
    .eq("school_id",link.school_id).eq("class_name",map.class_name).eq("status","inactive");
  if(inactiveError)throw fail("Không kiểm tra được học sinh đã ẩn.",500);
  const archivedNames=new Set((inactive||[]).map(x=>normalize(x.full_name)));
  const priorByStudent=new Map<string,Dict>();
  for(const ids of matchedStudentBatches(pairs)){
   const {data,error}=await db.from("student_results").select("student_id,scores,classification,comment,gender,standard_met,exam_result")
     .in("student_id",ids);
   if(error)throw fail("Không đọc được điểm hiện tại của lớp.",503);
   for(const row of data||[])priorByStudent.set(row.student_id,row);
  }
  for(const p of pairs){
   if(p.ambiguous){conflicts.push("Tên trùng hoặc đã đổi ở dòng "+p.rowNo+": "+p.name+" (cần rà soát trước).");continue;}
   let s=p.student;
   if(!s&&archivedNames.has(normalize(p.name))){
     // A student archived on Web must not be silently re-created by auto-pull.
     conflicts.push("Học sinh đã xóa khỏi danh sách Web: "+p.name+" (dòng "+p.rowNo+").");
     continue;
   }
   if(!s){
    const dob=asDate(p.raw[3]);
    if(!classId||!/^\p{L}[\p{L}\p{M} .'’-]{0,149}$/u.test(p.name)||(nonblank(p.raw[3])&&!dob)){
      conflicts.push("Dòng "+p.rowNo+": kiểm tra lớp, họ tên hoặc ngày sinh.");continue;
    }
    const {data:id,error}=await db.rpc("ic3_import_sheet_student",{p_class:classId,p_name:p.name,p_birth:dob,p_phone:nonblank(p.raw[4])?clean(p.raw[4]):null});
    if(error){conflicts.push("Không nhập được "+p.name+": "+error.message);continue;}
    s={id,full_name:p.name};newRows.push(s);
   }
   for(const [field,value] of Object.entries({date_of_birth:asDate(p.raw[3]),phone:clean(p.raw[4])})){
    if(!p.student||!value)continue;
    if(p.student[field]&&p.student[field]!==value){conflicts.push(p.name+" · "+field+" khác giữa web/Sheets");continue;}
    if(!p.student[field]){
     let update=db.from("students").update({[field]:value}).eq("id",s.id).eq("school_id",link.school_id);
     const result=await (p.student[field]==null?update.is(field,null):update.eq(field,""));
     if(result.error)conflicts.push("Không cập nhật được hồ sơ dòng "+p.rowNo);
    }
   }
   newStudentRows[s.id]=p.rowNo;
   if(p.student&&!p.student.school_name&&schoolDisplayName){
     const {error:schoolUpdateError}=await db.from("students").update({school_name:schoolDisplayName})
       .eq("id",s.id).eq("school_id",link.school_id);
     if(schoolUpdateError)conflicts.push("Chưa cập nhật trường cho "+p.name+": "+schoolUpdateError.message);
   }
   let prior=priorByStudent.get(s.id);
   if(!p.student){
    const result=await db.from("student_results").select("scores,classification,comment,gender,standard_met,exam_result").eq("student_id",s.id).maybeSingle();
    if(result.error){conflicts.push("Không đọc điểm của "+p.name);continue;}
    prior=result.data;
   }
   let patch:Dict={...(prior?.scores||{})};let changed=false;
   for(const [key,value] of Object.entries(p.proposedScores)){
    if(!nonblank(patch[key])){patch[key]=value;changed=true;}
    else if(String(patch[key])!==String(value))conflicts.push(p.name+" · điểm "+key+" khác giữa web/Sheets");
   }
   const classif=clean(p.raw[8]);
   const comment=clean(p.raw[95]);
   const up:Dict={school_id:link.school_id,student_id:s.id,
     scores:patch,gender:prior?.gender||"",
     classification:prior?.classification||classif||"",
     comment:prior?.comment||comment||"",
     standard_met:prior?.standard_met||false,
     exam_result:prior?.exam_result||clean(p.raw[97])||"",
     updated_at:new Date().toISOString()};
   if(changed||(!prior&&(classif||comment))){
    const {error:e}=await db.from("student_results").upsert(up,{onConflict:"student_id"});
    if(e)conflicts.push("Không lưu được điểm "+p.name+": "+e.message);
   }
   const ids=mode==="pull"?checkedSessionIds(p.raw,map.lesson_columns||{}):[];
   for(const sessionId of ids){
    if(!taughtSessionIds.has(sessionId))continue;
    const {data:session}=await db.from("class_sessions").select("id").eq("id",sessionId)
      .eq("school_id",link.school_id).eq("class_name",map.class_name).maybeSingle();
    if(!session){conflicts.push("Buổi học không còn tồn tại: "+sessionId);continue;}
    const {data:prev}=await db.from("attendance").select("id,status").eq("school_id",link.school_id)
      .eq("student_id",s.id).eq("session_id",sessionId).maybeSingle();
    if(prev?.status==="absent")continue;
    if(prev){conflicts.push("Điểm danh đã có trạng thái khác: "+p.name);continue;}
    const {error:e}=await db.from("attendance").insert({
      school_id:link.school_id,student_id:s.id,session_id:sessionId,status:"absent"
    });
    if(e)conflicts.push("Không nhập được điểm danh "+p.name+": "+e.message);
   }
  }
 }
 if(mode==="push"||mode==="reconcile"){
  const changes:Dict[]=[];
  const used=new Set(pairs.map(p=>p.rowNo));
  for(let i=3;i<rows.length;i++)if(!clean(rows[i]?.[2])&&rows[i]?.some((v:any,c:number)=>c!==1&&nonblank(v)&&v!==false))used.add(i+5);
  const takenStudents=new Set<string>();
  const dataScores=await db.from("student_results").select("student_id,scores,classification,comment,standard_met,exam_result")
   .eq("school_id",link.school_id).in("student_id",students.map(s=>s.id).length?students.map(s=>s.id):["00000000-0000-0000-0000-000000000000"]);
  if(dataScores.error)throw fail("Không đọc được điểm để đồng bộ.",500);
  const scoreMap=new Map((dataScores.data||[]).map(x=>[x.student_id,x]));
  // Supabase PostgREST caps one response (often 1,000 records).
  // A 63-student class × 70 meetings can hold 4,410 attendance marks.
  // Page by primary key and never silently omit records beyond page one.
  const ids=students.map(s=>s.id);
  const marks:Dict[]=[];
  if(ids.length){
   for(let start=0;start<100000;start+=500){
    const {data:page,error:markError}=await db.from("attendance")
      .select("id,student_id,session_id,status")
      .eq("school_id",link.school_id).in("student_id",ids)
      .order("id").range(start,start+499);
    if(markError)throw fail("Không đọc đủ dữ liệu điểm danh để đồng bộ.",500);
    marks.push(...(page||[]));
    if((page||[]).length<500)break;
   }
  }
  const marksByKey=new Map(marks.map(x=>[x.student_id+":"+x.session_id,x]));
  const push=(rowNo:number,column:number,value:any)=>changes.push({range:sheetName(map.sheet_title)+"!"+col(column)+rowNo,values:[[value]]});
  const order=studentSheetSortPlan(students.map(s=>[null,null,s.full_name]),1,students.length);
  for(const entry of order.sorted){
   const student=students[entry.sheetRow-1];
   const linkedRow=Number((map.student_rows||{})[student.id]);
   const conflictingLinkedRow=pairs.find(p=>p.rowNo===linkedRow&&p.matchedId!==student.id);
   const unnamedConflict=pairs.some(p=>p.ambiguous&&normalize(p.name)===normalize(student.full_name));
   if(conflictingLinkedRow||unnamedConflict){
    conflicts.push("Tên trùng/đổi trên Sheets, cần rà soát trước khi ghi "+student.full_name);
    continue;
   }
   let p=pairs.find(p=>p.matchedId===student.id&&!takenStudents.has(student.id));
   if(!p){
    if(linkedRow&&mode==="reconcile"){
     conflicts.push("Thiếu dòng đã liên kết của "+student.full_name+" trên Sheets; cần xác minh trước khi thêm lại.");continue;
    }
    const free=Array.from({length:63},(_,i)=>i+8).find(r=>!used.has(r));
    if(!free){conflicts.push("Sheet đầy 63 học sinh; không ghi "+student.full_name);continue;}
    used.add(free);
    p={rowNo:free,raw:[],student,name:student.full_name,matchedId:student.id,proposedScores:{}};
    push(free,3,student.full_name);
    if(student.date_of_birth)push(free,4,student.date_of_birth.split("-").reverse().join("/"));
    if(student.phone)push(free,5,student.phone);
    push(free,8,map.class_name);
   }else if(normalize(p.name)!==normalize(student.full_name)){
    conflicts.push("Không được ghi đè tên khác tại dòng "+p.rowNo);continue;
   }
   if(p.matchedId){
    if(student.date_of_birth&&!nonblank(p.raw[3]))push(p.rowNo,4,student.date_of_birth.split("-").reverse().join("/"));
    if(student.phone&&!nonblank(p.raw[4]))push(p.rowNo,5,student.phone);
   }
   takenStudents.add(student.id);newStudentRows[student.id]=p.rowNo;
   const g=scoreMap.get(student.id)||{};
   if(nonblank(g.classification)&&!nonblank(p.raw[8]))push(p.rowNo,9,g.classification);
   if(nonblank(g.comment)&&!nonblank(p.raw[95]))push(p.rowNo,96,g.comment);
   for(let n=0;n<SCORE_KEYS.length;n++){
    const val=g.scores?.[SCORE_KEYS[n]],other=p.raw[79+n];
    if(!nonblank(val))continue;
    if(!nonblank(other))push(p.rowNo,80+n,val);
    else if(String(other)!==String(val))conflicts.push(student.full_name+" · xung đột "+SCORE_KEYS[n]);
   }
   for(const [sessionId,ordinal] of Object.entries(map.lesson_columns||{})){
    if(!taughtSessionIds.has(sessionId))continue;
    const n=Number(ordinal);
    if(!Number.isInteger(n)||n<1||n>70)continue;
    const k=student.id+":"+sessionId;
    const prev=marksByKey.get(k);
    const onWeb=["absent","excused"].includes(prev?.status);
    const onSheet=statusAbsent(p.raw[8+n]);
    const baseline=attendanceSnapshot[k];
    if(onWeb===onSheet){attendanceSnapshot[k]=onWeb;continue;}
    // Explicit push: website wins. Automatic sync: infer the changed side from a
    // previously matched snapshot, otherwise preserve both and report a conflict.
    if(mode==="push"||(typeof baseline==="boolean"&&onSheet===baseline)){
      push(p.rowNo,9+n,onWeb);attendanceSnapshot[k]=onWeb;continue;
    }
    if(mode==="reconcile"&&typeof baseline==="boolean"&&onWeb===baseline){
      if(onSheet&&!prev){
        const {error:e}=await db.from("attendance").insert({
          school_id:link.school_id,student_id:student.id,session_id:sessionId,status:"absent"
        });
        if(e){conflicts.push("Không thể nhập điểm danh "+student.full_name+": "+e.message);continue;}
      }else if(!onSheet&&prev?.status==="absent"){
        const {error:e}=await db.from("attendance").delete().eq("id",prev.id).eq("school_id",link.school_id);
        if(e){conflicts.push("Không thể bỏ vắng "+student.full_name+": "+e.message);continue;}
      }else{conflicts.push("Trạng thái khác vắng/có mặt cần kiểm tra: "+student.full_name);continue;}
      attendanceSnapshot[k]=onSheet;continue;
    }
    conflicts.push("Điểm danh khác nhau, chưa biết bên sửa sau: "+student.full_name+" · B"+n+". Chọn Nhập từ Sheets hoặc Đẩy từ Web để xác nhận.");
   }
  }
  if(changes.length)await batchValues(link.spreadsheet_id,changes,token);
  counts.cellsWritten=changes.length;
 }
 if(mode==="pull"){
  // Explicit Sheets -> Web: unchecked cells must clear old absent marks.
  const known=await studentsFromDB(db,link.school_id,map.class_name);
  for(const p of pairs){
   const st=known.find(x=>x.id===p.matchedId||normalize(x.full_name)===normalize(p.name));
   if(!st||p.ambiguous)continue;
   for(const [sessionId,ordinal] of Object.entries(map.lesson_columns||{})){
    if(!taughtSessionIds.has(sessionId))continue;
    const n=Number(ordinal);
    if(!Number.isInteger(n)||n<1||n>70)continue;
    const sheetAbsent=statusAbsent(p.raw[8+n]);
    const {data:prev,error:readErr}=await db.from("attendance").select("id,status")
      .eq("student_id",st.id).eq("session_id",sessionId).eq("school_id",link.school_id).maybeSingle();
    if(readErr){conflicts.push("Không đọc được điểm danh "+st.full_name);continue;}
    if(!sheetAbsent&&prev?.status==="absent"){
      const {error:e}=await db.from("attendance").delete().eq("id",prev.id).eq("school_id",link.school_id);
      if(e){conflicts.push("Không bỏ được điểm vắng "+st.full_name);continue;}
    }
    attendanceSnapshot[st.id+":"+sessionId]=sheetAbsent;
   }
  }
 }
 if(mode!=="preview"){
  const {error}=await db.from("school_sheet_tabs").update({
    student_rows:newStudentRows,attendance_snapshot:attendanceSnapshot,last_synced_at:new Date().toISOString()
  }).eq("id",map.id).eq("link_id",link.id).eq("student_rows",JSON.stringify(originalRows)).select("id").single();
  if(error)throw fail("Liên kết dòng vừa thay đổi. Đã dừng để tránh ghi đè.",409);
  await db.from("school_sheet_links").update({last_synced_at:new Date().toISOString()}).eq("id",link.id);
 }
 return {counts,retiredOnWeb,retiredOnSheet,createdStudents:newRows.length,conflicts:conflicts.slice(0,40),tab:map.sheet_title};
}


const classroomName=(v:string)=>validClass(v)&&v.length<=60;
// Only class-like tabs are imported from Sheets. Template and summary tabs stay intact.
const classFromSheetTab=(v:string)=>{
 const label=clean(v).replaceAll("／","/");
 return /^\d{1,2}(?:[A-Za-z]\d{1,3}|[.\/-]\d{1,3})$/.test(label)?label:null;
};
const classCompare=(a:string,b:string)=>a.localeCompare(b,"vi",{numeric:true,sensitivity:"base"});
const serialDate=(iso:string)=>Math.round((Date.parse(iso+"T00:00:00Z")-Date.UTC(1899,11,30))/86400000);
async function sheetBatch(id:string,requests:Dict[],token:string){
 if(!requests.length)return;
 const response=await api("https://sheets.googleapis.com/v4/spreadsheets/"+id+":batchUpdate",
  token,{method:"POST",body:JSON.stringify({requests})});
 return await response.json();
}

async function sortStudentTab(db:any,link:Dict,map:Dict,token:string){
 const grid=await readTab(link.spreadsheet_id,map.sheet_title,token);
 const plan=studentSheetSortPlan(grid.slice(3,66));
 const meta=await metadata(link.spreadsheet_id,token);
 const tab=meta.sheets?.find((s:Dict)=>s.properties.sheetId===map.sheet_gid&&s.properties.title===map.sheet_title);
 if(!tab)
  throw fail("Tab lớp đã thay đổi trước khi sắp xếp.",409);
 const template=meta.sheets.find((s:Dict)=>s.properties.title==="Gốc");
 const serialRange={sheetId:map.sheet_gid,startRowIndex:7,endRowIndex:70,startColumnIndex:1,endColumnIndex:2};
 const serialRequests:Dict[]=[];
 let formulasBefore:any[]=[];
 if(template&&template.properties.sheetId!==map.sheet_gid){
  const ranges=[sheetName("Gốc")+"!B8",sheetName(map.sheet_title)+"!B8:B70",sheetName(map.sheet_title)+"!A8:A70"];
  const params=new URLSearchParams({valueRenderOption:"FORMULA"});
  for(const range of ranges)params.append("ranges",range);
  const response=await api("https://sheets.googleapis.com/v4/spreadsheets/"+link.spreadsheet_id+"/values:batchGet?"+params,token);
  const [source,current,codes]=(await response.json()).valueRanges;
  formulasBefore=codes?.values||[];
  const formula=source.values?.[0]?.[0];
  const cells=current.values||[];
  if(typeof formula==="string"&&/^=MAP\(/i.test(formula)&&
     cells.every((row:any[],i:number)=>!nonblank(row[0])||(!i&&row[0]===formula)||row[0]===i+1)){
   if(plan.needsSort||cells[0]?.[0]!==formula){
    serialRequests.push({repeatCell:{range:serialRange,cell:{},fields:"userEnteredValue"}},
     {copyPaste:{source:{...serialRange,sheetId:template.properties.sheetId,endRowIndex:8},
      destination:{...serialRange,endRowIndex:8},pasteType:"PASTE_FORMULA"}});
   }
  }
 }
 if(!plan.needsSort){
  if(serialRequests.length)await sheetBatch(link.spreadsheet_id,serialRequests,token);
  return {sorted:false};
 }
 const oldMapping=map.student_rows||{};
 const preflight=verifiedRowMapping(grid,grid,oldMapping);
 if(!preflight.safe)return {sorted:false,warning:preflight.reason};
 const batch=headerSafeMoves(plan,map.sheet_gid,tab.merges||[],grid);
 if(batch.warning)return {sorted:false,warning:batch.warning};

 // Temporarily invalidate row coordinates while Google is moving rows.
 // A concurrent attendance sync must not write to old row numbers.
 const cleared=await db.from("school_sheet_tabs").update({student_rows:{}})
  .eq("id",map.id).eq("link_id",link.id)
  .eq("student_rows",JSON.stringify(oldMapping)).select("id").maybeSingle();
 if(cleared.error||!cleared.data)
  throw fail("Ánh xạ lớp đã thay đổi. Hãy thử đồng bộ lại.",409);

 let googleError:any=null;
 try{
  // A large Google spreadsheets.batchUpdate with dozens of moveDimension
  // requests can return INTERNAL 500. Submit independent moves in small,
  // ordered groups; the plan's indices already account for preceding moves.
  // For merged cells keep the original unmerge/move/remerge transaction
  // atomic instead of leaving broken merges between separate requests.
  const requests=batch.requests||[];
  const hasMerges=requests.some((r:Dict)=>!r.moveDimension);
  if(hasMerges){
   await sheetBatch(link.spreadsheet_id,requests,token);
  }else{
   const groupSize=6;
   for(let i=0;i<requests.length;i+=groupSize)
    await sheetBatch(link.spreadsheet_id,requests.slice(i,i+groupSize),token);
  }
  // Never clear or copy the STT formula before moving rows: a Google 500 must
  // not leave column B blank if part of the sort was interrupted.
  if(serialRequests.length)await sheetBatch(link.spreadsheet_id,serialRequests,token);
 }catch(e){
  googleError=e;
  // Do not replay a failed move blindly: a Google 500 may be returned after
  // some rows already moved. Recover the actual current positions first.
  console.warn("google_sheets_sort_failed",map.class_name,(e as any)?.googleStatus||"unknown");
 }
 let post:any[]=[];
 let restored:Dict={safe:false};
 // Retry reads only. A timed-out write may already have moved all rows.
 for(const delay of [0,400,1200]){
  if(delay)await new Promise(resolve=>setTimeout(resolve,delay));
  try{
   post=await readTab(link.spreadsheet_id,map.sheet_title,token);
   const verified=verifiedRowMapping(grid,post,oldMapping);
   if(verified.safe){
    if(delay<1200&&studentSheetSortPlan(post.slice(3,66)).needsSort)continue;
    restored=verified;break;
   }
   if(delay&&formulasBefore.some(r=>String(r[0]||"").startsWith("="))){
    const url="https://sheets.googleapis.com/v4/spreadsheets/"+link.spreadsheet_id+
      "/values/"+a1(map.sheet_title,"A8:A70")+"?valueRenderOption=FORMULA";
    const formulasAfter=(await (await api(url,token)).json()).values||[];
    const recovered=verifyRecalculatedRows(grid,post,oldMapping,formulasBefore,formulasAfter);
    if(recovered){restored=recovered;break;}
   }
  }catch(e){
   if((e as any)?.googleStatus===403)throw e;
  }
 }
 const verified=restored;
 if(!verified.safe)
  throw fail("Chưa thể ghép chắc chắn từng học sinh sau khi xếp tên. Đã tạm khóa ghi theo dòng và sẽ tự đối chiếu khi đồng bộ lại.",409);
 const complete=!studentSheetSortPlan(post.slice(3,66)).needsSort;
 const saved=await db.from("school_sheet_tabs").update({
   student_rows:verified.mapping,last_synced_at:new Date().toISOString()
 }).eq("id",map.id).eq("link_id",link.id)
   .eq("student_rows","{}").select("id").maybeSingle();
 if(saved.error||!saved.data)
  throw fail("Đã kiểm tra tên sau khi sắp xếp nhưng chưa lưu được ánh xạ học sinh; cần đồng bộ lại.",503);
 if(googleError){
  return {sorted:complete,warning:complete
   ?"Google Sheets báo lỗi tạm thời nhưng thứ tự tên đã được xác minh và ánh xạ được phục hồi."
   :"Google Sheets tạm lỗi khi sắp xếp. Đã phục hồi ánh xạ từng học sinh; thử đồng bộ lại để tiếp tục sắp xếp."};
 }
 if(!complete)
  return {sorted:false,warning:"Sheets chưa hoàn tất sắp xếp; đã lưu lại đúng vị trí học sinh để đồng bộ lần sau."};
 return {sorted:true};
}

function freshTabRequests(newId:number,title:string,schoolName:string):Dict[]{
 return [
  {repeatCell:{range:{sheetId:newId,startRowIndex:7,endRowIndex:70,startColumnIndex:0,endColumnIndex:9},cell:{},fields:"userEnteredValue"}},
  {repeatCell:{range:{sheetId:newId,startRowIndex:7,endRowIndex:70,startColumnIndex:79,endColumnIndex:98},cell:{},fields:"userEnteredValue"}},
  {repeatCell:{range:{sheetId:newId,startRowIndex:7,endRowIndex:70,startColumnIndex:9,endColumnIndex:79},
    cell:{userEnteredValue:{boolValue:false}},fields:"userEnteredValue"}},
  {repeatCell:{range:{sheetId:newId,startRowIndex:5,endRowIndex:7,startColumnIndex:9,endColumnIndex:79},cell:{},fields:"userEnteredValue"}},
  {updateCells:{start:{sheetId:newId,rowIndex:1,columnIndex:2},rows:[{values:[
    {userEnteredValue:{stringValue:schoolName}},
    {userEnteredValue:{stringValue:"Lớp: "+title}}
   ]}],fields:"userEnteredValue"}},
  {repeatCell:{range:{sheetId:newId,startRowIndex:7,startColumnIndex:7,endColumnIndex:8,endRowIndex:70},
    cell:{userEnteredFormat:{horizontalAlignment:"CENTER"}},fields:"userEnteredFormat.horizontalAlignment"}}
 ];
}
async function cleanClonedTab(id:string,newId:number,title:string,schoolName:string,token:string){
 await sheetBatch(id,freshTabRequests(newId,title,schoolName),token);
}
async function cloneClassTab(id:string,template:Dict,className:string,schoolName:string,token:string,tabTitle=classTabTitle(className)){
 // Atomic duplicate + clearing: a failed cleanup must not leave a visible tab
 // containing another classroom's pupil data.
 // Concurrent attempts for the same workbook and class must request the same gid.
 // Never copy a short/non-QLPM template over an existing class. Extend only
 // newly cloned tabs to reach CB:CT, keeping original teacher sheets intact.
 const meta=await metadata(id,token);
 const original=(meta.sheets||[]).find((s:Dict)=>s.properties?.sheetId===template.id);
 const grid=original?.properties?.gridProperties||{};
 if(!original||Number(grid.columnCount||0)<79||Number(grid.rowCount||0)<70)
  throw fail("Tab mẫu "+template.title+" không đủ B1–B70 (J:CA) và 70 dòng. Không tạo bản sao để tránh sai điểm danh.",409);
 const header=(await readTab(id,template.title,token))[0]||[];
 if(normalize(header[2]).replace(/\*/g,"").trim()!=="họ & tên"||
    clean(header[9]).toUpperCase()!=="B1"||clean(header[78]).toUpperCase()!=="B70")
  throw fail("Tab mẫu "+template.title+" thiếu cấu trúc C5, J5:CA5. Không tạo bản sao thiếu checkbox.",409);
 const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify([id,tabTitle])));
 const newId=1+(new DataView(digest).getUint32(0)%2147483646);
 const cleanup=freshTabRequests(newId,className,schoolName);
 const source=await api("https://sheets.googleapis.com/v4/spreadsheets/"+id+"/values/"+a1(template.title,"A5:CT70")+"?valueRenderOption=FORMULA",token);
 const rows=(await source.json()).values||[];
 for(const [i,row] of rows.entries()){
  if(i<1)continue;
  for(const [column,value] of row.entries()){
   if(typeof value==="string"&&value.startsWith("=")){
    const cell={startRowIndex:i+4,endRowIndex:i+5,startColumnIndex:column,endColumnIndex:column+1};
    cleanup.push({copyPaste:{source:{sheetId:template.id,...cell},destination:{sheetId:newId,...cell},pasteType:"PASTE_FORMULA"}});
   }
  }
 }
 const cloneRequests:Dict[]=[{duplicateSheet:{
   sourceSheetId:template.id,newSheetId:newId,newSheetName:tabTitle
 }}];
 if(Number(grid.columnCount)<98)
  cloneRequests.push({appendDimension:{sheetId:newId,dimension:"COLUMNS",length:98-Number(grid.columnCount)}});
 const cloned=await sheetBatch(id,[...cloneRequests,...cleanup],token);
 const result=cloned.replies?.[0]?.duplicateSheet?.properties;
 if(result?.sheetId!==newId||result.title!==tabTitle)
  throw fail("Google Sheets trả về tab khác với lớp "+className+". Cần kiểm tra tên tab trước khi liên kết.",409);
 return newId;
}
async function writeScheduleFromWeb(db:any,link:Dict,map:Dict,token:string){
 const lessons=await sessionsFromDB(db,link.school_id,map.class_name);
 if(!lessons.length)return map;
 const assigned=Object.keys(map.lesson_columns||{}).length;
 if(assigned)return map;
 if(lessons.length>70)throw fail("Lớp "+map.class_name+" có hơn 70 buổi; không thể tự gán B1–B70.",409);
 const mapping:Dict={};
 const values:Dict[]=[];
 for(let index=0;index<lessons.length;index++){
  const l=lessons[index],colIndex=10+index;
  mapping[l.id]=index+1;
  values.push({range:sheetName(map.sheet_title)+"!"+col(colIndex)+"6",values:[[Number(l.period_count||1)]]});
  values.push({range:sheetName(map.sheet_title)+"!"+col(colIndex)+"7",values:[[serialDate(l.session_date)]]});
 }
 await batchValues(link.spreadsheet_id,values,token);
 const {error}=await db.from("school_sheet_tabs").update({lesson_columns:mapping}).eq("id",map.id);
 if(error)throw fail("Không lưu được ánh xạ tiết vừa tạo.",500);
 return {...map,lesson_columns:mapping};
}
// A school workbook can be reused by teacher-specific school profiles. Never
// auto-import another teacher's tabs or write over a class owned by a peer.
async function workbookPeerLinks(link:Dict){
 const secret=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"),url=Deno.env.get("SUPABASE_URL");
 if(!secret||!url)throw fail("Thiếu khóa kiểm tra Sheets trên máy chủ.",503);
 const admin=createClient(url,secret,{auth:{persistSession:false,autoRefreshToken:false}});
 const {data:peers,error}=await admin.from("school_sheet_links").select("id,school_id")
   .eq("spreadsheet_id",link.spreadsheet_id).neq("school_id",link.school_id).limit(200);
 if(error)throw fail("Không kiểm tra được hồ sơ dùng chung Sheets.",503);
 return {admin,peers:peers||[]};
}
async function sharedClassWriteAllowed(admin:any,link:Dict,peers:Dict[],name:string){
 if(!peers.length)return true;
 const {data:claims,error}=await admin.from("school_sheet_tabs").select("link_id")
   .in("link_id",peers.map((p:Dict)=>p.id)).eq("class_name",name).limit(200);
 if(error)throw fail("Không kiểm tra được tab lớp dùng chung.",503);
 if(!claims?.length)return true;
 const ids=new Set(claims.map((c:Dict)=>c.link_id)),others=peers.filter((p:Dict)=>ids.has(p.id));
 const countActive=async(id:string)=>{
  const {count,error:e}=await admin.from("students").select("id",{count:"exact",head:true})
    .eq("school_id",id).eq("class_name",name).eq("status","active");
  if(e)throw fail("Không kiểm tra được dữ liệu học sinh lớp trùng.",503);
  return count||0;
 };
 const mine=await countActive(link.school_id);
 const counts=await Promise.all(others.map((p:Dict)=>countActive(p.school_id)));
 if(mine>0&&counts.some((n:number)=>n>0))
  throw fail("Lớp "+name+" có học sinh tại nhiều hồ sơ trường cùng tên. Không được ghi đè dữ liệu; hãy thống nhất một hồ sơ lớp.",409);
 if(counts.some((n:number)=>n>0))return false;
 if(mine>0)return true;
 return [link.id,...others.map((p:Dict)=>p.id)].sort()[0]===link.id;
}

async function archivedClassNames(db:any,schoolId:string){
 const blocked=new Set<string>(), active=new Set<string>();
 for(let offset=0;;offset+=250){
  const {data,error}=await db.from("classes").select("class_name,archived_at").eq("school_id",schoolId)
    .order("id").range(offset,offset+249);
  if(error)throw fail("Không kiểm tra được trạng thái lớp.",503);
  for(const row of data)(row.archived_at?blocked:active).add(clean(row.class_name));
  if(data.length<250)break;
 }
 for(const name of active)blocked.delete(name);
 return blocked;
}
async function reconcileClassTabs(admin:any,link:Dict,meta:Dict,token:string){
 if(meta.spreadsheetId!==link.spreadsheet_id||!Array.isArray(meta.sheets)||!meta.sheets.length||
    meta.sheets.some((s:Dict)=>!Number.isInteger(s.properties?.sheetId)||!s.properties.title))
   throw fail("Chưa đọc đủ danh sách tab để đối chiếu.",503);
 const {data:identities,error}=await admin.from("class_tab_identity").select("*").eq("workbook",link.spreadsheet_id);
 if(error||!identities||identities.length>=1000)throw fail("Không đọc đủ ánh xạ lớp.",503);
 const blocked=new Set<string>(),ignoredTabs=new Set<string>(),messages:string[]=[];
 for(const row of identities.filter((b:Dict)=>b.link_id===link.id&&b.school_id===link.school_id)){
  const sheet=meta.sheets.find((s:Dict)=>s.properties.sheetId===row.gid);
  if(row.state==="done")continue;
  const identity=admin.from("class_tab_identity");
  if(row.state==="delete_requested"){
   blocked.add(row.class_name);
   if(sheet){
    const title=sheet.properties.title;
    const {data:links,error:le}=await admin.from("school_sheet_links").select("id").eq("spreadsheet_id",link.spreadsheet_id);
    if(le||!links||links.length>=1000)throw fail("Không xác minh được các hồ sơ dùng chung file.",503);
    const {data:claims,error:ce}=await admin.from("school_sheet_tabs").select("link_id").in("link_id",links.map((l:Dict)=>l.id)).eq("sheet_gid",row.gid).limit(1);
    if(ce)throw fail("Không xác minh được quyền xóa tab.",503);
    if(claims?.length||identities.some((b:Dict)=>b.class_id!==row.class_id&&b.gid===row.gid&&b.state==="active")||
      title==="Gốc"||title===link.template_tab||meta.sheets.length<=1){
      messages.push(row.class_name+": giữ tab đang dùng chung, tab mẫu hoặc tab cuối.");continue;
    }
    await sheetBatch(link.spreadsheet_id,[{deleteSheet:{sheetId:row.gid}}],token);
    meta.sheets=meta.sheets.filter((s:Dict)=>s!==sheet);
   }
   const {error}=await identity.update({state:"done"}).eq("class_id",row.class_id).eq("state","delete_requested");
   if(error)throw fail("Chưa lưu được kết quả xóa tab.",503);
  }else if(!sheet){
   blocked.add(row.class_name);
   const {error}=await admin.rpc("observe_missing_class_tab",{p_class:row.class_id,p_link:link.id,p_workbook:row.workbook,p_gid:row.gid});
   if(error)throw fail("Chưa xác minh được lớp có tab bị xóa.",503);
   messages.push(row.class_name+": tab đã mất; dừng đồng bộ và kiểm tra lại sau một phút.");
  }else{
   if(row.missing_since){
    const {error}=await identity.update({missing_since:null}).eq("class_id",row.class_id).eq("state","active");
    if(error)throw fail("Chưa lưu được trạng thái tab.",503);
   }
   if(sheet.properties.title!==classTabTitle(row.class_name)){
    blocked.add(row.class_name);ignoredTabs.add(sheet.properties.title);
    messages.push(row.class_name+": tab đã đổi tên, giữ lớp và tab để rà soát.");
   }
  }
 }
 return {blocked,ignoredTabs,messages};
}
async function syncSchool(db:any,link:Dict,token:string,ownerId:string,offset=0,onlyClass="",batchSize=3,previousErrors=false){
 const {data:school,error:schoolError}=await db.from("schools").select("id,name").eq("id",link.school_id).maybeSingle();
 if(schoolError||!school)throw fail("Không có quyền đọc trường.",403);
 const {data:classes,error:classErr}=await db.from("classes").select("class_name")
  .eq("school_id",link.school_id).limit(300);
 if(classErr)throw fail("Không đọc được danh sách lớp.",500);
 const seen=new Set<string>((classes||[]).map(x=>clean(x.class_name)).filter(classroomName));
 for(const table of ["students","class_sessions"]){
  const {data:rows,error}=await db.from(table).select("class_name").eq("school_id",link.school_id).limit(500);
  if(error)throw fail("Không đọc được lớp từ "+table,500);
  for(const row of rows||[])if(classroomName(clean(row.class_name)))seen.add(clean(row.class_name));
 }
 const shared=await workbookPeerLinks(link);
 const meta=await metadata(link.spreadsheet_id,token);
 const lifecycle=await reconcileClassTabs(shared.admin,link,meta,token);
 const tabs=(meta.sheets||[]).map((x:Dict)=>({id:x.properties.sheetId,title:x.properties.title}));
 // When multiple school IDs use one workbook, a tab cannot identify its owner.
 // Only auto-discover every Sheets tab in the single-school-ID case.
 if(!shared.peers.length){
  for(const t of tabs){
   const label=classFromSheetTab(t.title);
   if(lifecycle.ignoredTabs.has(t.title))continue;
   if(label)seen.add(label);
  }
 }
 const archived=await archivedClassNames(db,link.school_id);
 for(const name of [...archived,...lifecycle.blocked])seen.delete(name);
 if(onlyClass&&!seen.has(onlyClass))throw fail("Lớp chưa tồn tại trong trường đang chọn.",404);
 const allClasses=onlyClass?[onlyClass]:[...seen].sort(classCompare).slice(0,60);
 const classNames=allClasses.slice(offset,offset+batchSize);
 const created:string[]=[],linked:string[]=[],errors:string[]=[...lifecycle.messages],report:Dict[]=[];
 for(const name of classNames){
  try{
   const canWrite=await sharedClassWriteAllowed(shared.admin,link,shared.peers,name);
   if(!canWrite){
    if(onlyClass)throw fail("Lớp "+name+" do hồ sơ trường khác cùng tên đồng bộ; không được ghi đè.",409);
    report.push({class_name:name,skipped:true,reason:"Lớp đã do hồ sơ khác quản lý, bỏ qua để tránh ghi đè."});
    continue;
   }
   const existing=await getMap(db,link.id,name);
   const tabTitle=existing?.sheet_title||classTabTitle(name);
   let sheet=tabs.find(t=>t.title===tabTitle);
   let fresh=false;
   if(existing&&(!sheet||existing.sheet_gid!==sheet.id)){
    errors.push(name+": ánh xạ cũ khác ID tab hiện tại; cần kiểm tra liên kết.");continue;
   }
   if(!sheet){
    const template=tabs.find(t=>t.title==="Gốc")||tabs.find(t=>t.title===link.template_tab)||tabs.find(t=>classroomName(t.title));
    if(!template){errors.push("Thiếu tab mẫu để tạo "+name);continue;}
    const id=await cloneClassTab(link.spreadsheet_id,template,name,school.name,token,tabTitle);
    sheet={id,title:tabTitle};tabs.push(sheet);fresh=true;created.push(name);
   }
   let map:Dict=existing||{};
   if(!existing||existing.sheet_gid!==sheet.id){
    map=await upsertMapping(db,link,name,sheet.id,ownerId,school.name,tabTitle);
    if(!fresh&& !existing)linked.push(name);
    if(fresh&&existing) {
      const {error}=await db.from("school_sheet_tabs").update({lesson_columns:{},student_rows:{}})
       .eq("id",map.id);
      if(error)throw fail("Không thể làm mới ánh xạ tab lớp "+name,500);
      map={...map,lesson_columns:{},student_rows:{}};
    }
   }
   if(fresh){
    map=await writeScheduleFromWeb(db,link,map,token);
   }
   // Existing data is preserved. No date-based automatic mapping on older tabs.
   const pulled=await syncClass(db,link,map,token,ownerId,"pull_names");
   map=await getMap(db,link.id,name);
   const pushed=await syncClass(db,link,map,token,ownerId,fresh?"push":"reconcile");
   let sortWarning="";
   if(!(pulled.conflicts||[]).length&&!(pushed.conflicts||[]).length){
    const sorted=await sortStudentTab(db,link,await getMap(db,link.id,name),token);
    sortWarning=sorted.warning||"";
   }else{
    sortWarning="Lớp còn xung đột dữ liệu; tạm bỏ qua sắp xếp để bảo vệ điểm danh và hồ sơ.";
   }
   report.push({class_name:name,
     retiredOnWeb:pulled.retiredOnWeb,retiredOnSheet:pulled.retiredOnSheet,addedStudents:pulled.createdStudents||0,cellsWritten:pushed.counts?.cellsWritten||0,
     conflicts:[...(pulled.conflicts||[]),...(pushed.conflicts||[]),...(sortWarning?[sortWarning]:[])].slice(0,8)});
   }catch(e){
  const reason=String((e as Error).message||e).slice(0,250);
  // Log only class and failure reason; never log student rows or secret credentials.
  console.warn("auto_sync_school class failed",name,(e as any)?.status||"error");
  errors.push(name+": "+reason);
 }
 }
 const ordered=[...tabs].sort((a,b)=>classCompare(a.title,b.title));
 if(ordered.some((t,i)=>t.id!==tabs[i]?.id))await sheetBatch(link.spreadsheet_id,ordered.map((t,i)=>({updateSheetProperties:{
  properties:{sheetId:t.id,index:i},fields:"index"
 }})),token);
 // Do not claim a successful full sync when a class failed.
 if(classNames.length && errors.length===0 && !previousErrors && offset+batchSize>=allClasses.length){
  const {error:updateError}=await db.from("school_sheet_links")
   .update({last_synced_at:new Date().toISOString(),last_error:null}).eq("id",link.id);
  if(updateError)errors.push("Không thể cập nhật mốc đồng bộ: "+updateError.message);
 }
 return {createdTabs:created,linkedTabs:linked,classesChecked:classNames.length,totalClasses:allClasses.length,nextOffset:offset+batchSize<allClasses.length?offset+batchSize:null,report,errors:errors.slice(0,35)};
}

Deno.serve(async(req:Request)=>{
 const origin=req.headers.get("origin")||ORIGIN;
 const safe=permitted(origin);
 if(req.method==="OPTIONS")return new Response(safe?null:JSON.stringify({error:"Origin không hợp lệ."}),{status:safe?204:403,headers:cors(safe?origin:ORIGIN)});
 if(!safe)return respond(403,{error:"Origin không hợp lệ."},ORIGIN);
 if(req.method!=="POST")return respond(405,{error:"Chỉ hỗ trợ POST."},origin);
 try{
  const jwt=req.headers.get("authorization")?.match(/^Bearer\s+(\S+)$/i)?.[1];
  if(!jwt)throw fail("Cần đăng nhập giáo viên.",401);
  const url=Deno.env.get("SUPABASE_URL"),key=Deno.env.get("SUPABASE_ANON_KEY")||Deno.env.get("SUPABASE_PUBLISHABLE_KEY");
  if(!url||!key)throw fail("Supabase chưa cấu hình máy chủ.",503);
  const db=createClient(url,key,{global:{headers:{Authorization:"Bearer "+jwt}},
    auth:{persistSession:false,autoRefreshToken:false}});
  const {data:identity,error:identErr}=await db.auth.getUser(jwt);
  if(identErr||!identity.user)throw fail("Phiên đăng nhập không hợp lệ.",401);
  const ownerId=identity.user.id;
  const {data:profile}=await db.from("profiles").select("id,role,is_active").eq("id",ownerId).maybeSingle();
  if(!profile?.is_active||!["admin","teacher","staff"].includes(profile.role))
    throw fail("Tài khoản chưa được cấp quyền giáo viên.",403);
  const payload=await req.json().catch(()=>null);
  if(!payload||typeof payload!=="object")throw fail("Yêu cầu không hợp lệ.");
  const action=clean(payload.action);
  if(action==="shared_names"){
    const schoolId=clean(payload.school_id);
    const {data:groups,error}=await db.rpc("qlpm_shared_roster",{p_school:schoolId});
    if(error||!groups?.length)throw fail("Chưa có danh sách chung được xác minh.",403);
    const {data:source,error:linkError}=await db.from("school_sheet_links").select("spreadsheet_id")
      .eq("school_id",schoolId).eq("status","verified").single();
    if(linkError||!source)throw fail("Không có liên kết đã xác minh.",403);
    const token=await googleToken();
    const meta=await metadata(source.spreadsheet_id,token);
    const valid=groups.filter((g:Dict)=>(meta.sheets||[]).some((x:Dict)=>
      x.properties.sheetId===g.sheet_gid && x.properties.title===g.sheet_title));
    const tabs:Dict[]=[];
    for(let i=0;i<valid.length;i+=25){
      const batch=valid.slice(i,i+25);
      const params=new URLSearchParams();
      for(const g of batch)params.append("ranges",sheetName(g.sheet_title)+"!C8:C70");
      const res=await api("https://sheets.googleapis.com/v4/spreadsheets/"+source.spreadsheet_id+"/values:batchGet?"+params,token);
      const result=await res.json();
      if(result.valueRanges?.length!==batch.length)throw fail("Google Sheets trả thiếu lớp.",502);
      batch.forEach((g:Dict,j:number)=>tabs.push({sheet_gid:g.sheet_gid,sheet_title:g.sheet_title,
       names:(result.valueRanges[j].values||[]).map((row:unknown[])=>clean(row[0])).filter(Boolean)}));
    }
    return respond(200,{tabs},origin);
  }
  if(action==="register_qlpm_root"){
   if(profile.role!=="admin")throw fail("Chỉ Admin được thiết lập thư mục Drive cha QLPM.",403);
   const rootId=clean(payload.folder_id);
   if(!/^[A-Za-z0-9_-]{20,160}$/.test(rootId))throw fail("Link thư mục cha Google Drive không hợp lệ.",400);
   const secret=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
   if(!secret)throw fail("Máy chủ thiếu cấu hình quản lý thư mục.",503);
   const admin=createClient(url,secret,{auth:{persistSession:false,autoRefreshToken:false}});
   const {data:existingRoot,error:rootError}=await admin.from("qlpm_drive_root")
      .select("folder_id").eq("id",1).maybeSingle();
   if(rootError)throw fail("Không đọc được cấu hình thư mục cha.",503);
   if(existingRoot&&existingRoot.folder_id!==rootId){
    const {data:existingChild,error:childErr}=await admin.from("school_drive_folders")
       .select("school_id").limit(1);
    if(childErr)throw fail("Không kiểm tra được thư mục trường.",503);
    if(existingChild?.length)throw fail("Đã có thư mục trường. Không thể thay thư mục cha khi chưa chuyển toàn bộ thư mục trường.",409);
   }
   const token=await googleToken();
   const info=await driveFileInfo(rootId,token);
   ensureDriveFolder(info);
   ensurePrivateRoot(info);
   const {data:stored,error:storeErr}=await admin.from("qlpm_drive_root")
      .upsert({id:1,folder_id:rootId,folder_name:clean(info.name).slice(0,180),
       configured_by:ownerId,verified_at:new Date().toISOString()},{onConflict:"id"})
      .select("folder_id,folder_name,verified_at").single();
   if(storeErr)throw fail("Không lưu được thư mục cha: "+storeErr.message,409);
   return respond(200,{success:true,root:stored},origin);
  }
  if(action==="provision_school"){
   const schoolId=clean(payload.school_id);
   if(!/^[a-f0-9-]{36}$/i.test(schoolId))throw fail("Không có ID trường mới.",400);
   const {data:membership,error:memberError}=await db.from("school_members")
     .select("school_id").eq("school_id",schoolId).eq("user_id",ownerId).maybeSingle();
   if(memberError||!membership)throw fail("Chỉ tạo Sheets cho trường của tài khoản hiện tại.",403);
   const {data:school}=await db.from("schools").select("id,name").eq("id",schoolId).maybeSingle();
   if(!school)throw fail("Không tìm thấy trường.",404);
   const {data:existing}=await db.from("school_sheet_links").select("id,spreadsheet_id")
    .eq("school_id",schoolId).maybeSingle();
   if(existing)return respond(200,{success:true,alreadyLinked:true,spreadsheetId:existing.spreadsheet_id},origin);
   // A standalone service account cannot create teacher-owned files in personal My Drive.
    throw fail("Mở nút Tạo file Google Sheets của trường để sao chép mẫu trống vào Drive, cấp quyền Editor cho Service Account và gắn link bản sao. Không cần OAuth cho Sheets.",409);
  }
  if(action==="register_school_folder")
    throw fail("QLPM hiện dùng thư mục cha chứa file Sheets của tất cả trường. Không cần tạo thư mục con.",410);
  if(action==="create_school_workbook"||action==="link_school_workbook"){
    const schoolId=clean(payload.school_id);
    if(!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(schoolId))
      throw fail("Mã trường không hợp lệ.",400);
    const {data:school,error:schoolError}=await db.from("schools").select("id,name")
      .eq("id",schoolId).maybeSingle();
    if(schoolError||!school)throw fail("Không tìm thấy trường hoặc bạn không có quyền truy cập.",403);
    if(profile.role!=="admin"){
      const {data:membership,error:memberError}=await db.from("school_members")
        .select("school_id").eq("school_id",schoolId).eq("user_id",ownerId).maybeSingle();
      if(memberError||!membership)throw fail("Chỉ giáo viên thuộc trường mới được tạo bảng tính của trường.",403);
    }
    const serviceKey=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if(!serviceKey)throw fail("Thiếu khóa máy chủ để quản lý liên kết.",503);
    const admin=createClient(url,serviceKey,{auth:{persistSession:false,autoRefreshToken:false}});
    // Linking an existing workbook never depends on its Drive parent.
    // QLPM root and master template are requirements ONLY when creating a new file.
    const creating=action==="create_school_workbook";
    let root:Dict|null=null;
    if(creating){
      const {data:stored,error:rootErr}=await admin.from("qlpm_drive_root")
        .select("folder_id,folder_name").eq("id",1).maybeSingle();
      if(rootErr)throw fail("Máy chủ không đọc được cấu hình thư mục QLPM.",503);
      if(!stored)throw fail("Chưa đăng ký thư mục QLPM dùng chung.",409);
      if(stored.folder_id!==QLPM_ROOT_ID)throw fail("Thư mục QLPM khác cấu hình đã xác minh.",409);
      root=stored;
    }
    const token=await googleToken();
    if(creating){
      const rootInfo=await driveFileInfo(root!.folder_id,token);
      ensureDriveFolder(rootInfo);
      ensurePrivateRoot(rootInfo);
    }
    const {data:already,error:existingError}=await admin.from("school_sheet_links")
      .select("id,spreadsheet_id").eq("school_id",schoolId).maybeSingle();
    if(existingError)throw fail("Không kiểm tra được liên kết Sheets hiện tại.",503);
    if(already){
      if(action==="link_school_workbook"&&clean(payload.spreadsheet_id)!==already.spreadsheet_id)
        throw fail("Trường đã có một file Sheets dùng chung, không được gắn file khác.",409);
      return respond(200,{success:true,alreadyLinked:true,spreadsheetId:already.spreadsheet_id,link_id:already.id},origin);
    }
    const title=schoolWorkbookTitle(school.name);
    if(creating){
      const templateInfo=await driveFileInfo(QLPM_TEMPLATE_ID,token);
      if(templateInfo.mimeType!==SHEET_MIME||templateInfo.trashed||
        templateInfo.name!==QLPM_TEMPLATE_NAME||!templateInfo.parents?.includes(root!.folder_id))
        throw fail("File mẫu DS ĐIỂM DANH chưa nằm đúng thư mục QLPM hoặc đã đổi tên.",409);
    }
    let spreadsheetId="";
    let usedExisting=false;
    if(action==="link_school_workbook"){
      spreadsheetId=clean(payload.spreadsheet_id);
      if(!idSafe(spreadsheetId)||spreadsheetId===QLPM_TEMPLATE_ID)
        throw fail("Link Google Sheets không hợp lệ hoặc đang trỏ vào file mẫu.",400);
    }else{
      const duplicates=await findSchoolFiles(root!.folder_id,title,token);
      if(duplicates.length>1)throw fail("Có nhiều file Sheets cùng tên "+title+" trong QLPM. Hãy xử lý file trùng trước.",409);
      if(duplicates.length){
        spreadsheetId=duplicates[0].id;
        usedExisting=true;
      }else{
        const copied=await callOwnerCopyScript(schoolId,title,root!.folder_id);
        spreadsheetId=clean(copied.spreadsheet_id);
        usedExisting=!!copied.reused;
      }
    }
    if(spreadsheetId===QLPM_TEMPLATE_ID)throw fail("Không dùng file mẫu làm bảng điểm danh trường.",409);
    const file=await driveFileInfo(spreadsheetId,token);
    if(file.mimeType!==SHEET_MIME||file.trashed||file.capabilities?.canEdit!==true)
      throw fail("QLPM chưa được phép chỉnh sửa file này. Chủ file hãy chia sẻ riêng Google Sheets cho Service Account ở quyền Người chỉnh sửa; không cần chuyển thư mục hay bật công khai.",403);
    if(creating&&!file.parents?.includes(root!.folder_id))
      throw fail("File mới phải nằm trong thư mục QLPM đã xác minh.",409);
    if(!creating&&Array.isArray(file.permissions)&&file.permissions.some((p:Dict)=>p.type==="anyone"&&p.role==="writer"))
      throw fail("File Sheets đang cho phép bất kỳ ai chỉnh sửa. Hãy chuyển Quyền truy cập chung sang Hạn chế trước khi kết nối dữ liệu học sinh.",409);
    if(action==="create_school_workbook"&&file.name!==title)
      throw fail("Tên file bản sao không trùng tên trường. Kiểm tra Apps Script hoặc file trùng.",409);
    const {data:usedBy,error:usedErr}=await admin.from("school_sheet_links")
      .select("school_id").eq("spreadsheet_id",spreadsheetId).neq("school_id",schoolId).limit(200);
    if(usedErr)throw fail("Không kiểm tra được trùng file giữa các trường.",503);
    // Reuse only for same-name school profiles; folder location does not grant cross-school access.
    await assertSameSchoolWorkbook(admin,schoolId,(usedBy||[]).map((row:Dict)=>row.school_id));
    const sheetMeta=await metadata(spreadsheetId,token);
    const detectedTemplate=(sheetMeta.sheets||[]).some((s:Dict)=>s.properties?.title==="Gốc")?
      "Gốc":(sheetMeta.sheets||[]).some((s:Dict)=>s.properties?.title==="6.1")?"6.1":
      (sheetMeta.sheets||[])[0]?.properties?.title||"Gốc";
    const {data:inserted,error:insertErr}=await admin.from("school_sheet_links")
      .insert({school_id:schoolId,owner_id:ownerId,spreadsheet_id:spreadsheetId,
        spreadsheet_title:clean(sheetMeta.properties?.title).slice(0,180),
        template_tab:detectedTemplate,status:"verified",auto_sync:creating,
        last_checked_at:new Date().toISOString()})
      .select("id,spreadsheet_id").single();
    if(insertErr){
      if(insertErr.code==="23505")throw fail("Một đồng nghiệp vừa gắn Sheets cho trường. Hãy tải lại trang.",409);
      throw fail("Không lưu được link trường: "+insertErr.message,409);
    }
    return respond(200,{success:true,created:!usedExisting&&action==="create_school_workbook",
      reused:usedExisting,spreadsheetId,link_id:inserted.id,
      title:sheetMeta.properties?.title||title,
      url:"https://docs.google.com/spreadsheets/d/"+spreadsheetId+"/edit"},origin);
  }
  const linkId=clean(payload.link_id);
  if(!/^[a-f0-9-]{36}$/i.test(linkId))throw fail("Thiếu ID liên kết trường.");
  const {data:link,error:linkErr}=await db.from("school_sheet_links").select("*")
   .eq("id",linkId).maybeSingle();
  if(linkErr||!link)throw fail("Không có quyền quản lý liên kết này.",403);
  if(!idSafe(link.spreadsheet_id))throw fail("Mã Google Sheets không hợp lệ.");
  await assertExclusiveWorkbook(url,link);
  const token=await googleToken();
  // Existing workbooks remain usable as-is. New links are checked in the QLPM root at creation.
  // Never check retired per-school folder records in the new flat-folder model.
  if(action==="finish_class_deletion"){
   const shared=await workbookPeerLinks(link);
   const result=await reconcileClassTabs(shared.admin,link,await metadata(link.spreadsheet_id,token),token);
   return respond(200,{success:true,messages:result.messages},origin);
  }
  if(action==="auto_sync_school"){
   const offset=Math.max(0,Math.min(60,Number(payload.offset)||0));
   const result=await syncSchool(db,link,token,ownerId,offset,"",payload.single_class===true?1:3,payload.previous_errors===true);
   return respond(200,{success:true,...result},origin);
  }
  if(action==="auto_sync_class"){
   if(link.status!=="verified"||!link.auto_sync)
     throw fail("Liên kết Google Sheets chưa bật đồng bộ tự động.",409);
   const className=clean(payload.class_name);
   if(!classroomName(className))throw fail("Tên lớp không hợp lệ.",400);
   const {data:known,error:classError}=await db.from("classes").select("id")
     .eq("school_id",link.school_id).eq("class_name",className).is("archived_at",null).limit(1);
   if(classError||!known?.length)throw fail("Lớp chưa tồn tại tại trường của bạn.",404);
   const result=await syncSchool(db,link,token,ownerId,0,className);
   if(result.errors.length)throw fail("Lớp đã tạo trên Web nhưng tab Sheets chưa xong: "+result.errors.join(" | "),502);
   return respond(200,{success:true,...result},origin);
  }
  if(action==="sync_attendance_cell"){
   // A Web click changes only its own checkbox and must verify its school scope.
   const studentId=clean(payload.student_id),sessionId=clean(payload.session_id);
   if(!/^[a-f0-9-]{36}$/i.test(studentId)||!/^[a-f0-9-]{36}$/i.test(sessionId))
     throw fail("Thông tin học sinh/buổi học không hợp lệ.");
   const [{data:student},{data:lesson}]=await Promise.all([
     db.from("students").select("id,full_name,class_name,school_id,status")
       .eq("id",studentId).eq("school_id",link.school_id).maybeSingle(),
     db.from("class_sessions").select("id,class_name,school_id,is_cancelled")
       .eq("id",sessionId).eq("school_id",link.school_id).maybeSingle()
   ]);
   if(!student||student.status!=="active"||!lesson||lesson.is_cancelled||student.class_name!==lesson.class_name)
     throw fail("Học sinh và buổi học không thuộc cùng lớp tại trường này.",403);
   if((await archivedClassNames(db,link.school_id)).has(student.class_name))throw fail("Lớp đã đóng.",409);
   const map=await getMap(db,link.id,student.class_name);
   if(!map)throw fail("Lớp chưa được liên kết với tab Sheets.",409);
   let rowNo=Number((map.student_rows||{})[studentId]);
   const ordinal=Number((map.lesson_columns||{})[sessionId]);
   if(!Number.isInteger(ordinal)||ordinal<1||ordinal>70)
     throw fail("Chưa ghép dòng học sinh hoặc buổi học với Sheets.",409);
   const shared=await workbookPeerLinks(link);
   if(!await sharedClassWriteAllowed(shared.admin,link,shared.peers,student.class_name))
    throw fail("Lớp do hồ sơ trường khác cùng tên quản lý; không được ghi đè điểm danh.",409);
   let rows=await readTab(link.spreadsheet_id,map.sheet_title,token);
   if(!Number.isInteger(rowNo)||rowNo<8||rowNo>70||normalize(rows[rowNo-5]?.[2])!==normalize(student.full_name)){
    const meta=await metadata(link.spreadsheet_id,token);
    const current=meta.sheets?.some((t:Dict)=>t.properties.sheetId===map.sheet_gid&&t.properties.title===map.sheet_title);
    if(!current)throw fail("Tab lớp đã thay đổi. Đã dừng ghi điểm danh.",409);
    const roster=await studentsFromDB(db,link.school_id,student.class_name);
    const repaired=recoverRoster(rows,roster,asDate);
    if(!repaired?.[studentId]||Object.keys(map.student_rows||{}).some(id=>!repaired[id]))
     throw fail("Chưa ghép được duy nhất từng học sinh. Hãy kiểm tra tên trùng hoặc mã học sinh.",409);
    rows=await readTab(link.spreadsheet_id,map.sheet_title,token);
    const check=recoverRoster(rows,roster,asDate);
    if(JSON.stringify(check)!==JSON.stringify(repaired))throw fail("Danh sách đang thay đổi, chưa ghi điểm danh.",409);
    const saved=await db.from("school_sheet_tabs").update({student_rows:repaired})
     .eq("id",map.id).eq("link_id",link.id).eq("student_rows",JSON.stringify(map.student_rows||{})).select("id").single();
    if(saved.error)throw fail("Lớp đang đồng bộ, vui lòng thử lại.",409);
    rowNo=repaired[studentId];
   }
   if(normalize((rows[rowNo-5]||[])[2])!==normalize(student.full_name))
     throw fail("Dòng học sinh trong Sheets đã đổi, cần kiểm tra lại trước khi ghi.",409);
   const {data:mark,error:markError}=await db.from("attendance").select("status")
     .eq("school_id",link.school_id).eq("student_id",studentId).eq("session_id",sessionId).maybeSingle();
   if(markError)throw fail("Không đọc được điểm danh Web.",500);
   const absent=["absent","excused"].includes(mark?.status);
   await batchValues(link.spreadsheet_id,[{
     range:sheetName(map.sheet_title)+"!"+col(9+ordinal)+rowNo,values:[[absent]]
   }],token);
   const attendance_snapshot={...(map.attendance_snapshot||{}),[studentId+":"+sessionId]:absent};
   const {error:updateError}=await db.from("school_sheet_tabs").update({
     attendance_snapshot,last_synced_at:new Date().toISOString()
   }).eq("id",map.id);
   if(updateError)throw fail("Đã cập nhật Sheets nhưng chưa lưu trạng thái đồng bộ.",500);
   return respond(200,{success:true,absent},origin);
  }
  if(action==="validate_template"){
    // Read-only compatibility preflight: no worksheet rows, names or scores are written.
    const meta=await metadata(link.spreadsheet_id,token);
    const tabs=(meta.sheets||[]).filter((s:Dict)=>/^[1-9](?:$|[.\/-]|[A-Za-z])/u.test(s.properties?.title||""));
    if(!tabs.length)throw fail("Không tìm thấy tab lớp hợp lệ trong file gốc.",409);
    const problems:string[]=[];
    for(const sheet of tabs.slice(0,60)){
      const title=sheet.properties.title,grid=sheet.properties.gridProperties||{};
      if(Number(grid.columnCount||0)<79||Number(grid.rowCount||0)<70){
        problems.push(title+": cần ít nhất 79 cột (CA) và 70 dòng.");continue;
      }
      const rows=await readTab(link.spreadsheet_id,title,token);
      const header=rows[0]||[];
      if(normalize(header[2]).replace(/\*/g,"").trim()!=="họ & tên"||
         clean(header[9]).toUpperCase()!=="B1"||clean(header[78]).toUpperCase()!=="B70")
         problems.push(title+": mẫu chưa có đủ HỌ & TÊN tại C5 và B1–B70 từ J5:CA5.");
    }
    if(problems.length)
      throw fail("Google Sheets gốc chưa tương thích mẫu đồng bộ QLPM: "+problems.slice(0,6).join(" | ")+
        " Không ghi đè dữ liệu; hãy dùng mẫu đủ 70 buổi hoặc chỉ dùng file này để đối chiếu.",409);
    return respond(200,{success:true,checked:tabs.length},origin);
  }
  if(action==="inspect"){
   const meta=await metadata(link.spreadsheet_id,token);
   const tabs=(meta.sheets||[]).map((s:Dict)=>({
     gid:s.properties.sheetId,title:s.properties.title,
     rows:s.properties.gridProperties?.rowCount||0,columns:s.properties.gridProperties?.columnCount||0
   }));
   await db.from("school_sheet_links").update({
      status:"verified",spreadsheet_title:meta.properties?.title||null,
      last_checked_at:new Date().toISOString(),last_error:null
   }).eq("id",link.id);
   return respond(200,{success:true,title:meta.properties?.title||"",tabs},origin);
  }
  if(action==="download"){
   const endpoint="https://www.googleapis.com/drive/v3/files/"+link.spreadsheet_id+
    "/export?mimeType="+encodeURIComponent("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
   const response=await api(endpoint,token);
   const bytes=await response.arrayBuffer();
   if(bytes.byteLength>8_000_000)throw fail("File quá lớn để tải qua chức năng này (8 MB).",413);
   return new Response(bytes,{status:200,headers:{
     "Access-Control-Allow-Origin":origin,"Vary":"Origin","Cache-Control":"no-store",
     // FunctionsClient automatically treats octet-stream as a Blob; sending an
     // XLSX MIME directly may be consumed as text by older functions clients.
     "Content-Type":"application/octet-stream",
     "Content-Disposition":"attachment; filename=IC3_Google_Sheets_goc.xlsx"
   }});
  }
  const className=clean(payload.class_name);
  if(!validClass(className))throw fail("Tên lớp không hợp lệ.");
  if((await archivedClassNames(db,link.school_id)).has(className))throw fail("Lớp đã đóng.",409);
  const shared=await workbookPeerLinks(link);
  if(!await sharedClassWriteAllowed(shared.admin,link,shared.peers,className))
   throw fail("Lớp do hồ sơ khác cùng trường quản lý, không được ghi đè Google Sheets.",409);
  const meta=await metadata(link.spreadsheet_id,token);
  const lifecycle=await reconcileClassTabs(shared.admin,link,meta,token);
  const tabs=(meta.sheets||[]).map((s:Dict)=>({id:s.properties.sheetId,title:s.properties.title}));
  if(lifecycle.blocked.has(className)||lifecycle.ignoredTabs.has(clean(payload.tab_title)))
    throw fail("Liên kết lớp đã thay đổi hoặc đang chờ xác minh.",409);
  if(action==="clone"&&await getMap(db,link.id,className))throw fail("Lớp đã có ánh xạ, không tạo lại tab.",409);
  if(action==="clone"){
   const source=clean(payload.source_tab||"6.1");
   const template=tabs.find((s:Dict)=>s.title===source);
   if(!template)throw fail("Không tìm thấy tab mẫu "+source+".");
   if(tabs.some((s:Dict)=>s.title===classTabTitle(className)))throw fail("Tab đã tồn tại; chọn Gắn tab có sẵn.",409);
   const {data:school}=await db.from("schools").select("name").eq("id",link.school_id).maybeSingle();
   const newId=await cloneClassTab(link.spreadsheet_id,template,className,school?.name||"",token);
   const mapped=await upsertMapping(db,link,className,newId,ownerId,school?.name||"");
   return respond(200,{success:true,tab:mapped,created:true,info:"Tab mới đã giữ định dạng và công thức mẫu; dữ liệu học sinh cũ đã được làm sạch."},origin);
  }
  if(action==="bind"){
   const existing=tabs.find((s:Dict)=>s.title===clean(payload.tab_title));
   const previous=await getMap(db,link.id,className);
   if(previous&&previous.sheet_gid!==existing?.id)throw fail("ID tab đã đổi; không thay thế ánh xạ cũ.",409);
   if(!existing)throw fail("Tab không tồn tại trong file Google Sheets.");
   if(existing.title!==classTabTitle(className))throw fail("Tên tab phải tương ứng với lớp (dấu / của lớp hiển thị thành ／ trên Google Sheets).");
   const {data:school}=await db.from("schools").select("name").eq("id",link.school_id).maybeSingle();
   const mapped=await upsertMapping(db,link,className,existing.id,ownerId,school?.name||"");
   return respond(200,{success:true,tab:mapped},origin);
  }
  const map=await getMap(db,link.id,className);
  if(!map)throw fail("Bạn chưa gắn tab cho lớp này. Hãy chọn tab có sẵn hoặc nhân bản mẫu.");
  if(!tabs.some((x:Dict)=>x.title===map.sheet_title && x.id===map.sheet_gid))
   throw fail("Tab đã đổi tên hoặc không còn tồn tại. Kiểm tra lại liên kết.");
  if(action==="save_lesson_map"){
   const lessons=await sessionsFromDB(db,link.school_id,className);
   const allowed=new Set(lessons.map(s=>s.id));
   const proposed=payload.lesson_columns;
   if(!proposed||typeof proposed!=="object"||Array.isArray(proposed))throw fail("Dữ liệu ghép tiết không hợp lệ.");
   const used=new Set<number>(),validated:Dict={};
   for(const [id,v] of Object.entries(proposed)){
    if(v===null||v===""||v===undefined)continue;
    const n=Number(v);
    if(!allowed.has(id)||!Number.isInteger(n)||n<1||n>70||used.has(n))
     throw fail("Mỗi buổi phải thuộc lớp và mỗi cột B chỉ được gắn một tiết.");
    used.add(n);validated[id]=n;
   }
   const {error}=await db.from("school_sheet_tabs").update({lesson_columns:validated}).eq("id",map.id);
   if(error)throw fail("Không lưu được ánh xạ buổi học.",409);
   return respond(200,{success:true,mapped:Object.keys(validated).length},origin);
  }
  if(["preview","pull","push"].includes(action)){
   if(action!=="preview"&&payload.confirm!==true)throw fail("Cần xem trước và xác nhận trước khi ghi dữ liệu.");
   const result=await syncClass(db,link,map,token,ownerId,action);
   if(action!=="preview"&&!(result.conflicts||[]).length){
    const sorted=await sortStudentTab(db,link,await getMap(db,link.id,className),token);
    if(sorted.warning)result.conflicts=[...(result.conflicts||[]),sorted.warning];
    result.sortedByGivenName=Boolean(sorted.sorted);
   }else if(action!=="preview"){
    result.conflicts=[...(result.conflicts||[]),"Còn xung đột dữ liệu; chưa tự sắp xếp tên để tránh sai dòng."];
   }
   return respond(200,{success:true,...result},origin);
  }
  throw fail("Thao tác không được hỗ trợ.");
 }catch(err){
  const e=err as Error & {status?:number};
  console.error("google-sheets-sync",e.message?.slice(0,280)||"unknown");
  return respond(e.status||500,{error:e.message||"Không thể liên kết Google Sheets."},origin);
 }
});

