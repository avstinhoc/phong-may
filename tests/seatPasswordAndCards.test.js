import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
test('student photo changes require server-issued password session',()=>{
 const sql=read('docs/seat-password-rollout.sql'),ui=read('src/SeatStyle.jsx');
 assert.match(sql,/extensions\.crypt\(p_password,extensions\.gen_salt/);
 assert.match(sql,/token_expires>now\(\)/);
 assert.match(sql,/a\.student_id=p_student_id/);
 assert.match(sql,/REVOKE ALL ON FUNCTION public\.qlpm_request_seat_style\(text,uuid,text,text\) FROM PUBLIC,anon,authenticated/);
 assert.match(sql,/public\.qlpm_can_manage_seat_style\(p_class_id\)/);
 assert.match(ui,/rpc\('qlpm_request_seat_style_authenticated'/);
 assert.doesNotMatch(ui,/rpc\('qlpm_request_seat_style',/);
 assert.match(ui,/type="password"/);
 assert.doesNotMatch(ui,/>Đổi học sinh</);
});
test('PC cards have aligned avatar slots and sharp backgrounds',()=>{
 const css=read('src/SeatStyle.css'),ui=read('src/SeatStyle.jsx');
 assert.match(css,/grid-auto-rows:1fr/);
 assert.match(css,/height:88px;min-height:88px/);
 assert.match(css,/filter:none;opacity:1/);
 assert.doesNotMatch(ui,/if\(!photos.length&&!faces.length\)return null/);
});
