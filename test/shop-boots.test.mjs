import test from 'node:test';
import assert from 'node:assert/strict';
import {championDetails} from '../sources.mjs';
import {shopBuild} from '../league-client.mjs';

const champion={champion_id:412,key:'thresh',name:'쓰레쉬',image_url:'https://example.org/Thresh.png'};
const item=(id,name)=>({id,name,image_url:'https://example.org/item/'+id+'.png'});
const boots=[item(3047,'판금 장화'),item(3111,'헤르메스의 발걸음'),item(3158,'명석함의 아이오니아 장화')];
const core=[item(3084,'강철심장'),item(2502,'끝없는 절망'),item(3075,'가시 갑옷')];
const stat=(metaItem,pick_rate)=>({ids:[metaItem.id],metaItem,pick_rate,play:25});
const table=(title,items)=>'<section><div>'+title+'</div><table>'+items.map(i=>
  '<tr><td><img src="'+i.image_url+'"><strong>'+i.name+'</strong></td></tr>').join('')+'</table></section>';
const records=lists=>'<script>self.__next_f.push('+JSON.stringify([1,'a:'+JSON.stringify(lists)+'\n'])+')</script>';
const augmentPage=records([[{id:1,name:'증강',largeIcon:'icon',popular:true,tier:0,rarity:1}]]);

test('uses champion-specific boot pick rates, keeps single or missing results, and leaves the core build independent',async t=>{
  let bootRows,section;
  t.mock.method(globalThis,'fetch',async url=>{
    const lists=[
      [{ids:core.map(i=>i.id),metaBuildItems:core,pick_rate:8,play:10}],
      core.map(i=>stat(i,90)),bootRows
    ];
    const body=url.endsWith('/augments')?augmentPage:section+table('아이템',core)+records(lists);
    return new Response('16.23 패치'+body);
  });
  bootRows=[stat(boots[0],18),stat(boots[1],65.12),stat(boots[2],16),stat(boots[1],10)];
  section=table('신발',boots);
  let result=await championDetails(champion,'16.23');
  assert.deepEqual(result.boots.map(b=>[b.id,b.rate]),[[3111,65.12],[3047,18]]);
  const inventory=[{id:223111,count:1}];
  assert.deepEqual(shopBuild(result.boots,inventory).map(b=>b.owned),[true,false]);
  assert.deepEqual(shopBuild(result.builds[0].items,inventory).map(i=>i.owned),[false,false,false]);
  bootRows=[stat(boots[0],8)];
  section=table('신발',[boots[0]]);
  assert.equal((await championDetails(champion,'16.23')).boots.length,1);
  for(section of [table('신발',[]),'<section><div>신발</div></section>','']){
    result=await championDetails(champion,'16.23');
    assert.deepEqual(result.boots,[]);
    assert.equal(result.builds[0].items.length,3);
  }
});
