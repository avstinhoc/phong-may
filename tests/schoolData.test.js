import test from 'node:test';
import assert from 'node:assert/strict';
import {currentStudents,allRows} from '../src/lib/schoolData.js';
import {searchName} from '../src/lib/students.js';
import {flameEffect} from '../src/lib/stars.js';

test('class ID wins, name fallback is unique and school scoped, closed classes stay out',()=>{
 const classes=[
  {school_id:'A',id:'a',class_name:'6.1'},
  {school_id:'B',id:'b',class_name:'6.1'},
  {school_id:'A',id:'c',class_name:'6.1',archived_at:'2026-01-01'}
 ];
 const students=['a',null,'b','c'].map((class_id,id)=>({
  school_id:'A',id,class_id,class_name:id===0?'old':'6.1',status:'active'
 }));
 assert.deepEqual(currentStudents(students,classes).map(s=>[s.id,s.class_id,s.class_name]),[[0,'a','6.1'],[1,'a','6.1']]);
 assert.equal(currentStudents([students[1]],[...classes,{...classes[0],id:'d'}]).length,0);
 assert.equal(searchName('Đỗ Thị Ánh'),'do thi anh');
});
test('paged wallet reads retain the last student and use effect score for flames',async()=>{
 const rows=Array.from({length:1001},(_,i)=>({student_id:i}));
 const data=await allRows(()=>({order(key){
  assert.equal(key,'student_id');
  return {range:(a,b)=>({data:rows.slice(a,b+1)})};
 }}),'student_id');
 assert.deepEqual(data,rows);
 assert.equal(flameEffect({earned:28,available:0,effect_score:18}).tier,2);
});
