import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {test} from 'node:test';
import worker, {HOST,AASA_PATH,LANDING_PATH} from './worker.mjs';

const r = (path, method='GET', host=HOST) => worker.fetch(new Request(`https://${host}${path}`,{method}));
test('two canonical links only, without bindings, redirects or CORS', async () => {
  const aasa=await r(AASA_PATH);
  const land=await r(LANDING_PATH);
  assert.equal(aasa.status,200); assert.equal(land.status,200);
  assert.equal(aasa.headers.get('content-type'),'application/json');
  assert.match(land.headers.get('content-type'),/^text\/html/);
  for(const ref of [aasa,land]){
    assert.equal(ref.headers.has('location'),false);
    assert.equal(ref.headers.has('access-control-allow-origin'),false);
    assert.equal(ref.headers.get('referrer-policy'),'no-referrer');
  }
  assert.deepEqual(await aasa.json(),{applinks:{details:[{appIDs:['749U79F98B.com.kanatake.app.nfcstaging'],components:[{'/':LANDING_PATH}]}]}});
  const html=await land.text();
  const script=html.match(/<script>([\s\S]+?)<\/script>/)[1];
  assert.ok(html.includes('sha256-'+createHash('sha256').update(script).digest('base64')));
  assert.ok(html.includes('id6760612778') && html.includes('details?id=com.kanatake.app'));
  for(const path of [AASA_PATH,LANDING_PATH]){
    const head=await r(path,'HEAD'); assert.equal(head.status,200); assert.equal(await head.text(),'');
    assert.equal((await r(path,'POST')).status,405);
    assert.equal((await r(path,'OPTIONS')).status,405);
    assert.equal((await r(path,'GET','kanatake-nfc-staging.la-kofu.workers.dev')).status,404);
  }
  for(const path of ['/','/admin.html','/checkin-policy','/checkin-v2','/kanatae-app/nfc/'])
    assert.equal((await r(path)).status,404);
});
