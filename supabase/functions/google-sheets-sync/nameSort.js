const collator = new Intl.Collator('vi', { sensitivity: 'accent', numeric: true });

export function studentSheetSortPlan(rawRows = [], firstRow = 8, lastRow = 70) {
  const rows = Array.from({length: lastRow - firstRow + 1}, (_, i) => {
    const name = String(rawRows[i]?.[2] ?? '').normalize('NFC').trim().replace(/\s+/gu, ' ');
    return {sheetRow: firstRow + i, name, given: name.split(' ').at(-1)};
  });
  const sorted = [...rows].sort((a, b) =>
    Number(!a.name) - Number(!b.name) || collator.compare(a.given, b.given) ||
    collator.compare(a.name, b.name) || a.sheetRow - b.sheetRow);
  return {rows, sorted, needsSort: sorted.some((row, i) => row !== rows[i])};
}

// Each move uses indices in the grid resulting from all preceding moves.
export function studentRowMoves(plan, sheetId) {
  const order = plan.rows.map(r => r.sheetRow);
  const first = order[0] - 1;
  const requests = [];
  for (const [i, row] of plan.sorted.entries()) {
    const from = order.indexOf(row.sheetRow);
    if (from === i) continue;
    requests.push({moveDimension:{source:{sheetId, dimension:'ROWS',
      startIndex:first + from, endIndex:first + from + 1}, destinationIndex:first + i}});
    order.splice(i, 0, ...order.splice(from, 1));
  }
  return requests;
}

export function matchedStudentBatches(pairs) {
  const ids = [...new Set(pairs.filter(p => p.student && !p.ambiguous).map(p => p.student.id))];
  const batches = [];
  for (let i = 0; i < ids.length; i += 60) batches.push(ids.slice(i, i + 60));
  return batches;
}

// Google validates every move against the current merges. Unmerge only ranges
// touched by a move and restore each range against its original rows atomically.
export function mergedRowMoves(plan, sheetId, merges) {
  const moves = studentRowMoves(plan, sheetId);
  const positions = new Map(plan.sorted.map((r,i) => [r.sheetRow-1, plan.rows[0].sheetRow-1+i]));
  const before = [], after = [];
  for (const merge of merges) {
    const start = merge.startRowIndex ?? 0, end = merge.endRowIndex;
    if (!moves.some(({moveDimension:m}) => start < m.source.endIndex && end > m.destinationIndex)) continue;
    const target = positions.get(start) ?? start;
    for (let i=start+1; i<end; i++) {
      if ((positions.get(i) ?? i) !== target+i-start)
        return {warning:'Có ô gộp dọc qua nhiều dòng học sinh. Cần kiểm tra vùng gộp ở dòng '+(start+1)+'–'+end+' trước khi xếp tên.'};
    }
    before.push({unmergeCells:{range:merge}});
    after.push({mergeCells:{range:{...merge,startRowIndex:target,endRowIndex:target+end-start},mergeType:'MERGE_ALL'}});
  }
  return {requests:[...before,...moves,...after]};
}

export function verifiedCodeMatch(code, candidates, uniqueOnSheet) {
  const key=String(code ?? '').trim();
  if (!key || !uniqueOnSheet) return null;
  const matches=candidates.filter(s => String(s.student_code ?? '').trim()===key);
  return matches.length===1 ? matches[0] : null;
}

export function canReconcileMissingRows(names, activeByName, mapped, students) {
  const activeIds = new Set(students.map(st => st.id));
  return names.length > 0 && new Set(names).size === names.length &&
    names.every(n => activeByName.get(n)?.length === 1) &&
    Object.keys(mapped).every(id => activeIds.has(id));
}


/**
 * Reconstruct the student-ID -> row mapping from pre/post-sort snapshots.
 * Use stable student code + normalized name + date of birth, not row number
 * or the STT column (which can be populated by an array formula).
 * Refuse ambiguous or changed data rather than linking a student to a peer.
 */
export function verifiedRowMapping(beforeGrid, afterGrid, existingMapping, firstRow = 8, lastRow = 70) {
  const normalizeCell = value => String(value ?? '').normalize('NFC').replace(/\s+/gu, ' ').trim();
  const identity = row => JSON.stringify([0, 2, 3].map(i => normalizeCell(row?.[i])));
  const beforeRows = beforeGrid.slice(firstRow - 5, lastRow - 4);
  const afterRows = afterGrid.slice(firstRow - 5, lastRow - 4);
  const count = new Map();
  const locations = new Map();
  for (const [index, row] of afterRows.entries()) {
    if (!normalizeCell(row?.[2])) continue;
    const key = identity(row);
    count.set(key, (count.get(key) || 0) + 1);
    locations.set(key, firstRow + index);
  }
  const beforeCount = new Map();
  for (const row of beforeRows) {
    if (!normalizeCell(row?.[2])) continue;
    const key = identity(row);
    beforeCount.set(key, (beforeCount.get(key) || 0) + 1);
  }
  const recovered = {};
  const rowUsed = new Set();
  const entries = Object.entries(existingMapping || {});
  if (!entries.length && beforeRows.some(row => normalizeCell(row?.[2])))
    return {safe:false, reason:'Chưa có ánh xạ học sinh; cần đồng bộ danh sách trước khi sắp xếp.'};
  for (const [studentId, oldRow] of entries) {
    const rowNumber = Number(oldRow);
    if (!Number.isInteger(rowNumber) || rowNumber < firstRow || rowNumber > lastRow)
      return {safe:false, reason:'Có mã học sinh liên kết ngoài vùng dòng cho phép.'};
    const row = beforeRows[rowNumber - firstRow];
    if (!normalizeCell(row?.[2]))
      return {safe:false, reason:'Dòng liên kết của học sinh không còn họ tên.'};
    const key = identity(row);
    if (beforeCount.get(key) !== 1 || count.get(key) !== 1)
      return {safe:false, reason:'Có dòng bị trùng hoặc thay đổi trong lúc sắp xếp; cần đối soát.'};
    const newRow = locations.get(key);
    if (rowUsed.has(newRow))
      return {safe:false, reason:'Hai học sinh trỏ tới cùng một dòng sau sắp xếp.'};
    rowUsed.add(newRow);
    recovered[studentId] = newRow;
  }
  return {safe:true, mapping:recovered};
}


/**
 * Conservative fallback when a pupil was soft-deleted on Web and their
 * student_rows mapping was previously dropped by sorting/reconciliation.
 * Never infer a row for ambiguous names or a row mapped to another pupil.
 * The caller must still archive the complete Sheet row before clearing it.
 */
export function uniqueArchivedStudentRow(student, sheetNames, activeStudents, inactiveStudents, mapping, firstRow=8) {
 const normalize = name => String(name ?? '').normalize('NFC').trim().replace(/\s+/gu,' ').toLocaleLowerCase('vi');
 const name=normalize(student?.full_name);
 if(!name)return null;
 if(activeStudents.some(st=>normalize(st.full_name)===name))return null;
 if(inactiveStudents.filter(st=>normalize(st.full_name)===name).length!==1)return null;
 const matches=sheetNames.map((value,index)=>normalize(value)===name?firstRow+index:null).filter(Number.isInteger);
 if(matches.length!==1)return null;
 const row=matches[0];
 if(Object.entries(mapping||{}).some(([id,oldRow])=>id!==student.id&&Number(oldRow)===row))return null;
 return row;
}


// Trim only the accidental 7–8 header overhang. Row 7 owns the merged
// value. Never split a merge spanning two pupils or hide row 8 again.
export function headerSafeMoves(plan, sheetId, merges, grid) {
  const keep=[], trim=[];
  for(const m of merges){
    const start=m.startColumnIndex??0;
    if(m.sheetId!==sheetId||m.startRowIndex!==6||m.endRowIndex!==8||
       !(m.endColumnIndex>start)||m.endColumnIndex>98){
      keep.push(m); continue;
    }
    if((grid[3]||[]).slice(start,m.endColumnIndex).some(v=>v!=null&&v!==''))
      return {warning:'Dòng 8 đang có dữ liệu trong vùng gộp. Đã giữ nguyên để kiểm tra.'};
    trim.push({unmergeCells:{range:m}});
    if(m.endColumnIndex-start>1)
      trim.push({mergeCells:{range:{...m,endRowIndex:7},mergeType:'MERGE_ALL'}});
  }
  const batch=mergedRowMoves(plan,sheetId,keep);
  return batch.warning?batch:{requests:[...trim,...batch.requests]};
}

const keyOf = v=>String(v??'').normalize('NFC').trim().replace(/\s+/gu,' ').toLocaleLowerCase('vi');

// A complete, one-to-one roster is required for automatic recovery.
// Row numbers, STT, fuzzy matches and accent folding are not identities.
export function recoverRoster(grid, students, parseDate){
  if(!students.length||students.length>63)return null;
  const byName=new Map(students.map(s=>[keyOf(s.full_name),s]));
  if(byName.size!==students.length)return null;
  const found={}, codes=new Set();
  for(let i=3;i<Math.min(grid.length,66);i++){
    const row=grid[i]||[],name=keyOf(row[2]);
    if(!name)continue;
    const st=byName.get(name);
    if(!st||found[st.id])return null;
    const code=keyOf(row[0]);
    if(code){
      if(codes.has(code)||code.startsWith('#')||(st.student_code&&keyOf(st.student_code)!==code))return null;
      codes.add(code);
    }
    if(st.date_of_birth&&keyOf(row[3])&&parseDate(row[3])!==st.date_of_birth)return null;
    found[st.id]=i+5;
  }
  return Object.keys(found).length===students.length?found:null;
}

// Formula-generated codes may recalculate after a move. Only allow the
// exception for formula cells, never for a changed literal student code.
export function verifyRecalculatedRows(before, after, mapping, formulasBefore, formulasAfter){
  const clean = (grid, formulas)=>grid.map((row,i)=>{
    if(i<3||!String(formulas[i-3]?.[0]??'').startsWith('='))return row;
    const copy=[...row];copy[0]='';return copy;
  });
  const a=clean(before,formulasBefore),b=clean(after,formulasAfter);
  const result=verifiedRowMapping(a,b,mapping);
  if(!result.safe)return null;
  for(const [id,n] of Object.entries(mapping)){
    const next=result.mapping[id];
    const old=before[n-5],now=after[next-5];
    if(keyOf(old[0])!==keyOf(now[0])&&
      ![formulasBefore[n-8],formulasAfter[next-8]].every(r=>String(r?.[0]??'').startsWith('=')))return null;
  }
  return result;
}
