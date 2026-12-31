// Only indices and orientations travel between players. Never transmit the painting.
const skyDetails = [
  // centre, radii in thousandths, operation, captions
  [605,179,30,29,"flip","Croissant de lune","Crescent moon"],
  [925,120,26,26,"rotate","Aiguilles de l’horloge","Clock hands"],
  [876,316,22,22,"rotate","Carte de la Lune","Moon chart"],
  [881,395,23,25,"flip","Trajectoire de la comète","Comet trail"],
  [886,464,24,20,"flip","Anneaux de Saturne","Saturn’s rings"],
  [164,390,12,16,"tint","Papillon sous verre","Butterfly under glass"],
  [38,357,25,22,"flip","Spirale du fossile","Fossil spiral"],
  [107,430,30,22,"tint","Cristaux","Crystals"],
  [72,180,16,17,"tint","Planète de la maquette","Model planet"],
  [91,582,51,48,"flip","Continents du globe","Globe continents"],
  [380,570,28,26,"tint","Soleil du coussin","Sun on the cushion"],
  [483,417,31,30,"rotate","Roue de la lunette","Telescope wheel"],
  [608,574,17,14,"flip","Astéroïde sous verre","Asteroid under glass"],
  [963,515,21,24,"tint","Verre de la lampe","Lamp glass"],
  [248,692,15,17,"tint","Motif du vase","Vase pattern"],
  [777,512,20,17,"tint","Fruits de l’oranger","Fruit on the orange tree"],
  [86,914,16,17,"rotate","Montre de poche","Pocket watch"],
  [178,903,29,18,"tint","Figues","Figs"],
  [508,836,51,27,"tint","Médaillon du tapis","Rug medallion"],
  [915,902,29,28,"tint","Étoile de la malle","Star on the trunk"],
  [658,562,15,19,"tint","Quartz sur le bureau","Desk quartz"],
  [116,756,19,24,"tint","Lys","Lilies"],
  [839,819,25,12,"tint","Dos du livre","Book spine"],
  [709,385,14,11,"tint","Soleil couchant","Setting sun"]
];
function skyPair(ctx) {
  const pool = ctx.shuffle(skyDetails.map((_,i)=>i));
  const area = i=>skyDetails[i][2]*skyDetails[i][3];
  if(ctx.o.size !== "mix") pool.sort((a,b)=>(area(a)-area(b))*(ctx.o.size==="fine"?1:-1));
  const chosen = [];
  for(const i of pool){
    const [x,y]=skyDetails[i];
    if(chosen.every(j=>Math.hypot(x-skyDetails[j][0],y-skyDetails[j][1])>112)) chosen.push(i);
    if(chosen.length===ctx.o.diffs) break;
  }
  const it=skyDetails.map(([x,y],i)=>({i,x,y,alt:ctx.chance([.14,.32,.5][ctx.o.dens])}));
  const hit=chosen.map(i=>{
    const [x,y,w,h]=skyDetails[i];
    return {sky:i,z:[[x-w,y-h,x+w,y+h]]};
  });
  return {a:{d:"sky",it},b:{d:"sky",it:it.map(v=>chosen.includes(v.i)?{...v,alt:!v.alt}:v)},hit};
}
let skySequence=0;
function skyArt(scene){
  const key="skyPatch"+(++skySequence)+"-";
  return '<use href="#malin-sky"/>'+scene.it.map(item=>{
    if(!item.alt) return "";
    const [x,y,w,h,op]=skyDetails[item.i];
    const transform=op==="flip"?"scale(-1 1)":op==="rotate"?"rotate(180)":"";
    const filter=op==="tint"?"hue-rotate(145deg) brightness(0.58) saturate(1.6)":"";
    const id=key+item.i;
    return `<clipPath id="${id}" clipPathUnits="userSpaceOnUse"><ellipse cx="${x}" cy="${y}" rx="${w}" ry="${h}"/></clipPath><g clip-path="url(#${id})"><use href="#malin-sky" transform="translate(${x} ${y}) ${transform} translate(${-x} ${-y})" style="filter:${filter}"/></g>`;
  }).join("");
}
