import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
const sql=read('supabase/migrations/20261222150500_shared_roster.sql');
const edge=read('supabase/functions/google-sheets-sync/index.ts');
test('shared roster requires pinned links, membership, matching workbook and school',()=>{
 for(const key of ['private.roster_workbooks','m.user_id=auth.uid()','public.can_access_school(p_school)','b.spreadsheet_id=a.spreadsheet_id and b.label=a.label','c.archived_at is null','distinct on (t.sheet_gid)','from public,anon'])assert.ok(sql.includes(key),key);
});
test('peer read uses verified tabs, only the name column and no writes',()=>{
 const peer=edge.slice(edge.indexOf('if(action==="shared_names")'),edge.indexOf('if(action==="register_qlpm_root")'));
 for(const key of ['db.rpc("qlpm_shared_roster"','x.properties.sheetId===g.sheet_gid','x.properties.title===g.sheet_title','!C8:C70','values:batchGet'])assert.ok(peer.includes(key),key);
 assert.doesNotMatch(peer,/\.insert\(|\.delete\(|\.update\(|\.upsert\(|payload\.spreadsheet_id/);
});
test('short mobile batches advance the actual batch size',()=>{
 assert.match(edge,/offset\+batchSize<allClasses.length\?offset\+batchSize:null/);
 assert.match(read('src/SheetsConnectionPanel.jsx'),/single_class:true/);
});
