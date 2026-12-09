import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('a draft write still counts when the inbox trigger adds another change', () => {
 const source = fs.readFileSync(new URL('../lib/agent-runtime.ts', import.meta.url), 'utf8');
 assert.match(source, /async transition\(key:string,from:string,to:string\)\{const r=await db\.prepare\("UPDATE cache SET value=json_set\(value,'\$\.phase',\?\) WHERE key=\? AND json_extract\(value,'\$\.phase'\)=\?"\)\.bind\(to,key,from\)\.run\(\);return r\.meta\.changes>0;\}/);
 assert.match(source, /async completeDraft\(key:string,job:any\)\{const r=await db\.prepare\("UPDATE cache SET value=\? WHERE key=\? AND json_extract\(value,'\$\.phase'\)='preparing'"\)\.bind\(JSON\.stringify\(job\),key\)\.run\(\);return r\.meta\.changes>0;\}/);
 assert.doesNotMatch(source, /meta\.changes===1/);
});
