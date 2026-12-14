import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';
const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
test('photo approval accepts bounded JPEG only and preserves legacy presets',async()=>{
 const db=new PGlite();
 try{
  const sql=read('docs/seat-photo-upload-rollout.sql');
  await db.exec(sql.slice(sql.indexOf('CREATE OR REPLACE FUNCTION'),sql.indexOf('REVOKE ALL')));
  const accepted=async(kind,choice)=>(await db.query('select public.qlpm_valid_seat_photo($1,$2) as ok',[kind,choice])).rows[0].ok;
  const jpeg='data:image/jpeg;base64,/9j/'+ 'AAAA'.repeat(20);
  assert.equal(await accepted('avatar',jpeg),true);
  assert.equal(await accepted('background',jpeg),true);
  assert.equal(await accepted('avatar','fox'),true);
  assert.equal(await accepted('avatar','data:image/svg+xml;base64,AAAA'),false);
  assert.equal(await accepted('avatar','https://example.com/photo.jpg'),false);
  assert.equal(await accepted('avatar',jpeg+'AAAA'.repeat(12000)),false);
  assert.equal(await accepted('background',jpeg+'AAAA'.repeat(12000)),true);
  assert.equal(await accepted('other',jpeg),false);
 }finally{await db.close();}
});
test('header owns photo selection and both card types render approved styles',()=>{
 const portal=read('src/StudentPortal.jsx'),app=read('src/App.jsx'),seat=read('src/SeatStyle.jsx'),css=read('src/SeatStyle.css');
 assert.ok(portal.indexOf('<SeatStyleStudent')<portal.indexOf('</header>'));
 assert.match(portal,/<SeatDecoration styles=/);
 assert.match(app,/<SeatDecoration styles=/);
 assert.match(app,/setTab\("decorations"\)/);
 assert.doesNotMatch(read('src/StudentRewardManagement.jsx'),/<SeatStyleTeacher/);
 assert.match(seat,/canvas\.toDataURL\('image\/jpeg'/);
 assert.match(seat,/qlpm_request_seat_style/);
 assert.match(css,/background-size:cover/);
 assert.match(css,/border-radius:50%/);
});
