import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const read=path=>readFileSync(new URL('../'+path,import.meta.url),'utf8');
test('wallet query retains caller permissions and computes violation totals once',()=>{
 const sql=read('supabase/migrations/20261215074657_avoid_repeated_wallet_violation_scans.sql');
 assert.match(sql,/security_invoker = true/);
 assert.match(sql,/violation_rows AS MATERIALIZED/);
 assert.match(sql,/LEFT JOIN violation_rows v/);
 assert.doesNotMatch(sql,/statement_timeout|security definer/i);
});
test('failed stats do not clear roster, report zero stars or allow redemption',()=>{
 const page=read('src/StudentRewardManagement.jsx');
 assert.match(page,/then\(\(\[rows,catalog\]\)=>/);
 assert.match(page,/then\(\(\[balances,violations\]\)=>/);
 assert.match(page,/statsReady\?num\(row.available\): '—'/);
 assert.ok(page.includes('disabled={!statsReady||row.available<2}'));
 assert.ok(page.includes('Thử lại'));
});
