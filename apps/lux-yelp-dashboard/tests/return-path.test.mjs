import {test} from 'node:test';import assert from 'node:assert/strict';import {safeReturnPath,loginPath} from '../lib/return-path.mjs';
test('preserve valid deep links',()=>{for(const p of ['/','/social','/reviews?id=123','/?view=accounts','/explore#tone'])assert.equal(safeReturnPath(p),p);assert.equal(loginPath({url:'https://lux.test/reviews?id=123'}),'/login?next=%2Freviews%3Fid%3D123')});
test('reject external or looping return paths',()=>{for(const p of [null,'https://evil.test','//evil.test','/\\evil.test','/login','/api/logout','/%2f%2fevil.test'])assert.equal(safeReturnPath(p),'/')});
