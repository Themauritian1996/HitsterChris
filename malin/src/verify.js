// Run in the browser console on a fresh local copy of malin/index.html.
(() => {
  const {GAMES, Table} = window.MALIN;
  const results = [];
  for (const [id, game] of Object.entries(GAMES)) {
    let checks = 0;
    try {
      game.selftest({
        assert(ok, message) {
          checks++;
          if (!ok) throw new Error(message || "Assertion " + checks);
        },
        Table: opts => new Table({id,...opts})
      });
      let time = 1e12;
      const n = Math.max(game.players[0], Math.min(game.players[1],game.best || 4));
      const t = new Table({id,n,seed:21,now:()=>time});
      let steps = 0;
      while(!t.d.over && steps++ < 15000) {
        if(id==="hitstay") {
          time+=900;
          if(t.tick()) continue;
        }
        const moved = t.actors().some(seat=>{
          const move = t.bot(seat);
          if (!move) return false;
          t.act(seat,move);
          return true;
        });
        if(!moved) {
          if(!t.d.timer) throw new Error("Aucun coup ni délai");
          time=t.d.timer.end;
          t.tick();
        }
      }
      if (!t.d.over) throw new Error("Limite de simulation atteinte");
      results.push({id,checks,steps,ok:true});
    } catch(error) {
      results.push({id,checks,ok:false,error:String(error)});
    }
  }
  console.table(results);
  return results;
})();
