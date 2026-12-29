import test from 'node:test';
import assert from 'node:assert/strict';
import {detectDraft,draftCommand} from '../league-client.mjs';

function client(){
  const game={
    flow:{phase:'ChampSelect',gameData:{gameId:501,queue:{id:2400}}},
    search:{queueId:2400,readyCheck:{state:'InProgress',playerResponse:'None'}},
    offered:[9,37],
    select:{gameId:77,queueId:2400,localPlayerCellId:2,isSpectating:false,allowSubsetChampionPicks:true,benchEnabled:true,
      myTeam:[{cellId:1,championId:54,gameName:'secret',puuid:'secret'},{cellId:2,championId:0,spell1Id:4,spell2Id:32}],
      actions:[[{id:6,actorCellId:1,type:'pick',isInProgress:true,completed:false},{id:7,actorCellId:2,type:'pick',isInProgress:true,completed:false}]],
      benchChampions:[{championId:99,isPriority:false}],trades:[{id:31,cellId:1,state:'INVALID'}],
      timer:{phase:'BAN_PICK',internalNowInEpochMs:1000,adjustedTimeLeftInPhase:12000,isInfinite:false}}
  };
  const writes=[];
  const read=async(resource,body,method=body?'PATCH':'GET')=>{
    if(method!=='GET'){writes.push([method,resource,body]);return true;}
    return {'/lol-gameflow/v1/session':game.flow,'/lol-matchmaking/v1/search':game.search,'/lol-champ-select/v1/session':game.select,
      '/lol-lobby-team-builder/champ-select/v1/subset-champion-list':game.offered}[resource] ?? null;
  };
  const finalize=(champion=9)=>{
    const {select}=game;
    select.myTeam[1].championId=champion;
    select.actions[0].forEach(a=>{a.completed=true;a.isInProgress=false;});
    select.timer.phase='FINALIZATION';
    select.trades[0].state='AVAILABLE';
  };
  return {game,writes,read,finalize,send:(command,options)=>draftCommand(read,{session:'77',...command},options)};
}

test('reads the offered cards first, then the bench and teammates without their names',async()=>{
  const {read,finalize}=client();
  const first=await detectDraft(read);
  assert.deepEqual([first.state,first.champion,first.cards,first.bench,first.swaps],['select',null,[9,37],[],[]]);
  assert.equal(first.endsAt,13000);
  finalize();
  const later=await detectDraft(read);
  assert.deepEqual([later.champion,later.cards,later.bench],[9,[],[99]]);
  assert.deepEqual(later.swaps,[{id:31,champion:54,state:'AVAILABLE'}]);
  assert.doesNotMatch(JSON.stringify([first,later]),/secret/);
});

test('locks an offered card with the pick action and swaps every later choice',async()=>{
  const {game,writes,send,finalize}=client();
  // Highlighting a card on the PC does not lock it, so the phone can still do that.
  game.select.myTeam[1].championId=37;
  await send({type:'champion',id:37});
  assert.deepEqual(writes.pop(),['PATCH','/lol-champ-select/v1/session/actions/7',{championId:37,type:'pick',completed:true}]);
  game.select.myTeam[1].championId=37;
  Object.assign(game.select.actions[0][1],{completed:true,isInProgress:false});
  await send({type:'champion',id:9});
  assert.deepEqual(writes.pop(),['POST','/lol-champ-select/v1/session/bench/swap/9',undefined]);
  finalize(9);
  await send({type:'champion',id:99});
  assert.deepEqual(writes.pop(),['POST','/lol-champ-select/v1/session/bench/swap/99',undefined]);
  await send({type:'champion',id:9});
  assert.deepEqual(writes,[]);
});

test('answers only a ready check that is still open',async()=>{
  const {game,writes,read,send}=client();
  game.flow.phase='ReadyCheck';
  await send({type:'accept'});
  await send({type:'decline'});
  assert.deepEqual(writes.splice(0).map(w=>w.slice(0,2)),[['POST','/lol-matchmaking/v1/ready-check/accept'],['POST','/lol-matchmaking/v1/ready-check/decline']]);
  game.search.readyCheck.playerResponse='Accepted';
  await send({type:'accept'});
  assert.deepEqual(writes,[],'already accepted on the PC');
  await assert.rejects(send({type:'decline'}));
  game.search.readyCheck={state:'Invalid',playerResponse:'None'};
  await assert.rejects(send({type:'accept'}));
  game.search={queueId:420,readyCheck:{state:'InProgress',playerResponse:'None'}};
  assert.deepEqual(await detectDraft(read),{state:'other'});
  await assert.rejects(send({type:'accept'}));
  assert.deepEqual(writes,[]);
});

test('requests, answers and cancels only the trades the client offers',async()=>{
  const {game,writes,send,finalize}=client();
  finalize();
  const trade=game.select.trades[0];
  for(const [state,allowed] of [['AVAILABLE',['request']],['RECEIVED',['accept','decline']],['SENT',['cancel']],['BUSY',[]]]){
    trade.state=state;
    for(const answer of ['request','accept','decline','cancel','toString']){
      if(allowed.includes(answer)){
        await send({type:'swap',id:31,champion:54,answer});
        assert.deepEqual(writes.pop(),['POST','/lol-champ-select/v1/session/champion-swaps/31/'+answer,undefined]);
      }else await assert.rejects(send({type:'swap',id:31,champion:54,answer}),state+' '+answer);
    }
  }
  trade.state='AVAILABLE';
  await assert.rejects(send({type:'swap',id:32,champion:54,answer:'request'}));
  // The teammate swapped after the phone drew the trade.
  await assert.rejects(send({type:'swap',id:31,champion:9,answer:'request'}));
  assert.deepEqual(writes,[]);
});

test('sets a valid spell pair after marking it as a manual choice',async()=>{
  const {writes,send,finalize}=client(), marked=[];
  const options={allowedSpells:new Set([4,32,6]),beforeSpells:async(...args)=>{assert.equal(writes.length,0);marked.push(args);}};
  await assert.rejects(send({type:'spells',champion:9,spells:[4,6]},options),'no champion yet');
  finalize();
  for(const spells of [[4,4],[4,3],[4],null])await assert.rejects(send({type:'spells',champion:9,spells},options));
  await assert.rejects(send({type:'spells',champion:37,spells:[4,6]},options),'champion already swapped');
  assert.deepEqual(marked,[]);
  await send({type:'spells',champion:9,spells:[6,4]},options);
  assert.deepEqual(marked,[['77',9]]);
  assert.deepEqual(writes,[['PATCH','/lol-champ-select/v1/session/my-selection',{spell1Id:6,spell2Id:4}]]);
});

test('never writes for another queue, a spectator, a past game or a champion that was not offered',async()=>{
  const cases={
    queue:game=>{game.flow.gameData.queue.id=420;},
    'champ select queue':game=>{game.select.queueId=420;},
    spectator:game=>{game.select.isSpectating=true;},
    'next game':game=>{game.select.gameId=78;},
    'game started':game=>{game.flow.phase='InProgress';},
    'not offered':game=>{game.offered=[9];}
  };
  for(const [name,change] of Object.entries(cases)){
    const {game,writes,send}=client();
    change(game);
    await assert.rejects(send({type:'champion',id:37}),name);
    assert.deepEqual(writes,[],name);
  }
  const {writes,send}=client();
  await assert.rejects(send({type:'reroll'}));
  assert.deepEqual(writes,[]);
});
