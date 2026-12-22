import test from 'node:test';
import assert from 'node:assert/strict';
import {studentSheetSortPlan,headerSafeMoves,recoverRoster,verifyRecalculatedRows} from '../supabase/functions/google-sheets-sync/nameSort.js';
const grid=[[],[],[],['',1,'Hồ Vy'],['',2,'Lê An']];
const plan=studentSheetSortPlan(grid.slice(3));
const merge={sheetId:42,startRowIndex:6,endRowIndex:8,startColumnIndex:9,endColumnIndex:10};
test('release only row 8 and preserve the header in the same batch',()=>{
 const {requests}=headerSafeMoves(plan,42,[merge,{...merge,startColumnIndex:12,endColumnIndex:14}],grid);
 assert.deepEqual(requests[0].unmergeCells.range,merge);
 assert.equal(requests[2].mergeCells.range.endRowIndex,7);
 assert.equal(requests.at(-1).moveDimension.destinationIndex,7);
});
test('do not split pupil merges or discard an occupied cell',()=>{
 assert.ok(headerSafeMoves(plan,42,[{...merge,startRowIndex:7,endRowIndex:9}],grid).warning);
 assert.ok(headerSafeMoves(plan,42,[{...merge,startColumnIndex:2,endColumnIndex:3}],grid).warning);
});
const people=[{id:'v',full_name:'HỒ  Vy'},{id:'a',full_name:'Lê An'}];
test('recover every unique identity after moving a class',()=>{
 assert.deepEqual(recoverRoster(grid,people),{v:8,a:9});
 assert.deepEqual(recoverRoster([[],[],[],grid[4],grid[3]],people),{v:9,a:8});
 for(const n of [38,50,51]){
  const roster=Array.from({length:n},(_,i)=>({id:String(i),full_name:'Student '+i}));
  const rows=[[],[],[],...roster.map(s=>['','',s.full_name]).reverse()];
  assert.equal(recoverRoster(rows,roster)['0'],n+7);
 }
});
test('refuse duplicates, missing rows, conflicting codes or dates',()=>{
 assert.equal(recoverRoster(grid.slice(0,4),people),null);
 assert.equal(recoverRoster([...grid,grid[4]],people),null);
 const other=structuredClone(grid);other[3][0]='X';
 assert.equal(recoverRoster(other,[{...people[0],student_code:'Y'},people[1]]),null);
 other[3][3]='2000-01-01';
 assert.equal(recoverRoster(other,[{...people[0],date_of_birth:'2001-01-01'},people[1]],x=>x),null);
});
test('only recalculated formula codes may change during sorting',()=>{
 const after=[[],[],[],grid[4],['A9',1,'Hồ Vy']];
 const formulas=[['=ROW()'],['=ROW()']];
 assert.equal(verifyRecalculatedRows(grid,after,{v:8,a:9},[],formulas),null);
 const before=structuredClone(grid);before[3][0]='A8';
 assert.deepEqual(verifyRecalculatedRows(before,after,{v:8,a:9},formulas,formulas).mapping,{v:9,a:8});
 assert.equal(verifyRecalculatedRows(before,after,{v:8,a:9},formulas,[]),null);
});
