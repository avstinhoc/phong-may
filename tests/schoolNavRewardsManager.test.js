import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {isFormalViolation,flameEffect} from '../src/lib/stars.js';
const read=path=>readFileSync(new URL(path,import.meta.url),'utf8');
const app=read('../src/App.jsx');
const school=read('../src/SchoolPortal.jsx');
const schoolStyle=read('../src/schoolPortal.css');
const management=read('../src/StudentRewardManagement.jsx');
const managerStyle=read('../src/StudentRewardManagement.css');
const teacherBoard=read('../src/TeacherSchoolLeaderboard.jsx');

test('sidebar has a leaderboard and unified records manager',()=>{
 assert.match(app,/\["leaderboard", "Bảng xếp hạng", Trophy\]/);
 assert.match(app,/\["records", "Điểm, sao & vi phạm", Star\]/);
 assert.match(app,/\["GIẢNG DẠY", \[[^\]]*"records"/);
 assert.match(app,/\["PHÒNG MÁY", \[[^\]]*"leaderboard"/);
 assert.match(app,/page === "leaderboard" && <TeacherSchoolLeaderboard/);
 assert.match(app,/page === "records" && isTeacher && <UnifiedRecords/);
 assert.match(teacherBoard,/ic3_my_school_board_code/);
 assert.match(teacherBoard,/profile\.school_id/);
 assert.match(teacherBoard,/<SchoolPortal embedded initialCode=/);
});

test('school cards have only one student portal action, no code, register or copy button',()=>{
 const start=school.indexOf('function GradeClassSection(');
 const end=school.indexOf('export function SchoolPortal(',start);
 const card=school.slice(start,end);
 assert.ok(start>=0&&end>start);
 assert.match(card,/Vào trang lớp/);
 assert.match(card,/school-class-open--solo/);
 assert.doesNotMatch(card,/Sao chép|class-code|Đăng ký vào lớp|registerLink|onCopy|<button/);
 assert.match(school,/\{initialCode='',embedded=false,rankingsOnly=false\}/);
 assert.match(school,/if\(!embedded\)window\.history\.replaceState/);
 assert.match(school,/<a className="school-nav-rank"/);
 assert.ok(school.includes("grades.map(grade=><a"));
 assert.ok(school.includes("className={'school-nav-grade'+grade}"));
 assert.match(schoolStyle,/\.school-public-nav \.school-nav-grade8\{/);
 assert.match(schoolStyle,/\.school-public-nav \.school-nav-grade7\{/);
 assert.match(schoolStyle,/\.school-public-nav \.school-nav-grade6\{/);
 assert.match(schoolStyle,/font-size:15px/);
});

test('student reward management reuses ledger, scopes by school id and never bypasses backend redemption rules',()=>{
 assert.match(management,/\.in\('school_id',schoolIds\)/);
 assert.match(management,/schoolIds=\[\.\.\.new Set\(\[schoolId,\.\.\.shares\.map\(s=>s\.canonical_school_id\)/);
 assert.match(management,/school_id:student\.school_id,student_id:studentId/);
 assert.match(management,/\.eq\('student_id',studentId\)/);
 assert.match(management,/from\('ic3_star_wallets'\)/);
 assert.match(management,/from\('student_records'\)\.insert\(record\)/);
 assert.match(management,/rpc\('ic3_redeem_student_stars'/);
 assert.match(management,/amount<2/);
 assert.match(management,/wallet\?\.can_restore/);
 assert.match(management,/star_event:'penalty'/);
 assert.match(management,/star_event:'recovery'/);
 assert.match(management,/record_type:kind==='point'\?'point':kind==='violation'\?'violation':'reward'/);
 assert.doesNotMatch(management,/Xem đầy đủ Điểm, lỗi & thưởng/);
 assert.match(managerStyle,/\.srm-history-scroller\{[^}]*overflow-y:auto/);
 assert.equal(isFormalViolation({record_type:'reward',star_event:'penalty',title:'Mất trật tự'}),false);
 assert.equal(isFormalViolation({record_type:'violation',title:'Không làm bài'}),true);
 assert.equal(flameEffect({earned:24,effect_score:24,flame_state:'active'}).tier,2);
});


test('same verified private workbook produces a shared leaderboard without moving private student records',()=>{
 const sql=read('../supabase/migrations/20261124220000_verified_shared_workbook_leaderboard.sql');
 assert.match(sql,/peer\.spreadsheet_id=home\.spreadsheet_id/);
 assert.match(sql,/peer\.status='verified'/);
 assert.match(sql,/home\.status='verified'/);
 assert.match(sql,/lower\(trim\(sc\.name\)\)=lower\(trim\(v_school_name\)\)/);
 assert.match(sql,/coalesce\(v_shared_ids,array\[v_school_id\]\)/);
 assert.match(sql,/s\.school_id=any\(v_shared_ids\)/);
 assert.match(sql,/w\.school_id=e\.school_id/);
 assert.match(sql,/select distinct on \(cr\.class_name\)/);
 assert.match(sql,/is_sheet_owner desc/);
 assert.doesNotMatch(sql,/delete from public\.(?:students|student_records|classes)/i);
 assert.doesNotMatch(sql,/update public\.(?:students|student_records|classes)/i);
});

test('normal class dropdown resolves a co-taught class to the canonical roster instead of the local empty alias',()=>{
 const roster=read('../src/StudentRoster.jsx');
 assert.ok(app.includes('s.sharedClass.local_school_id===school?.id'));
 assert.ok(app.includes('school_id:grant.canonical_school_id,shared_class_id:grant.canonical_class_id'));
 assert.ok(roster.includes('shares.find(s=>s.class_name===className)'));
 assert.ok(roster.includes('selectedShared&&renderSharedClass?renderSharedClass(selectedShared,query)'));
 assert.ok(roster.includes('classes={localClasses}'));
 assert.ok(app.includes('s.class_id===profile.shared_class_id'));
 assert.ok(management.includes('rows.filter(inRosterScope)'));
 assert.ok(management.includes('s.canonical_school_id===row.school_id&&s.canonical_class_id===row.class_id'));
 assert.ok(management.includes('!shares.some(s=>s.class_name===row.class_name)'));
 assert.ok(app.includes('school_id:selected.school_id,created_by:profile.id'));
});
