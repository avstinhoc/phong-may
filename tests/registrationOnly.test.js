import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
test('old student URLs redirect to registration while preserving class code',()=>{
 const main=read('src/main.jsx');
 assert.match(main,/pathname==="\/student-web" \|\| pathname==="\/student"/);
 assert.match(main,/url\.pathname="\/register"/);
 assert.match(main,/window\.location\.replace\(url\.toString\(\)\)/);
 assert.doesNotMatch(main,/import\("\.\/student-web\//);
});
test('registration requires a PC and teacher approves through the existing registration RPC',()=>{
 const app=read('src/App.jsx');
 assert.match(app,/if\(!normalizedPC\)/);
 assert.match(app,/rpc\('qlpm_register_pc_with_birth_date'/);
 assert.match(app,/rpc\("approve_registration"/);
 assert.doesNotMatch(app,/StudentWebManagement|TeacherClassroom|qlpm_teacher_student_web_accounts|qlpm_teacher_student_web_reset_pin/);
 assert.match(read('src/ClassSettings.jsx'),/\/register\?code=/);
});
test('learning and arcade are no longer production build entries',()=>{
 assert.doesNotMatch(read('vite.config.js'),/learning-prototype|san-sao/);
 assert.equal(JSON.parse(read('package.json')).scripts.prebuild,undefined);
});

test('birth date is required and submitted to a dedicated registration endpoint',()=>{
 const app=read('src/App.jsx');
 assert.match(app,/p_date_of_birth:birthDate/);
 assert.match(app,/required type="date" min="1900-01-01"/);
 const sql=read('docs/registration-birth-date-rollout.sql');
 assert.match(sql,/ADD COLUMN IF NOT EXISTS date_of_birth date/);
 assert.match(sql,/r\.date_of_birth/);
});
test('record management has one menu and separates account metadata refresh',()=>{
 const app=read('src/App.jsx');
 assert.match(app,/<UnifiedRecords profile=/);
 assert.doesNotMatch(app,/\["student_rewards", "Quản lý sao/);
 assert.match(app,/\[session\?\.user\?\.id, scopeRefresh\]/);
 assert.match(read('src/RollCall.jsx'),/if\(!dirty\.current\)setRows\(normalized\)/);
 assert.doesNotMatch(read('src/StudentRewardManagement.jsx'),/onNavigate\('records'\)/);
});
