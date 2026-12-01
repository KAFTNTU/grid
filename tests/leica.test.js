const assert=require('node:assert/strict');
const {parseGSI,SerialLink,findSpot,matchPoint,COMMAND}=require('../leica.js');
const gsi='31..00+00001234 81..00+00123456 82..06-00123456 83..00+00002345';
const p=parseGSI(gsi);assert.equal(p.x,123.456);assert.ok(Math.abs(p.y+12.3456)<1e-10);assert.equal(p.z,2.345);assert.equal(p.slope,1.234);
assert.equal(parseGSI('*31..00+0000000000001234 81..00+0000000000123456 82..00-0000000000123456 83..00+0000000000002345').y,-123.456);
assert.throws(()=>parseGSI('81..00+00001234'));assert.throws(()=>parseGSI(gsi.replace('82..06','82..02')));assert.throws(()=>parseGSI(gsi.replace('00001234','00000000')));
const img=(r=70,g=70,b=70)=>{const width=160,height=120,data=new Uint8ClampedArray(width*height*4);for(let i=0;i<data.length;i+=4)data.set([r,g,b,255],i);return {width,height,data};};
function dot(im,x,y){for(let dy=-2;dy<=2;dy++)for(let dx=-2;dx<=2;dx++)if(dx*dx+dy*dy<=5)im.data.set([250,32,25,255],((y+dy)*im.width+x+dx)*4);}
const roi={x0:0,y0:0,x1:159,y1:119},bg=img();let frame=img();dot(frame,40,60);let r=findSpot(frame,bg,roi);assert.equal(r.spot.x,40);assert.equal(r.spot.y,60);
assert.ok(!findSpot(frame,frame,roi).spot);dot(frame,100,60);assert.ok(!findSpot(frame,bg,roi).spot);assert.ok(!findSpot(img(255,255,255),bg,roi).spot);assert.ok(!findSpot(img(255,15,15),bg,roi).spot);assert.ok(!findSpot(img(),bg,roi).spot);
const grid=[{id:'P1',x:40,y:60,captureRadius:20},{id:'P2',x:60,y:60,captureRadius:20}];assert.equal(matchPoint({x:42,y:60},grid).id,'P1');assert.equal(matchPoint({x:50,y:60},grid),null);
(async()=>{const tx=[];const s=new SerialLink();s.port={};s.writer={write:async bytes=>tx.push(new TextDecoder().decode(bytes))};let promise=s.measure();s.feed('31..00+00001234 81..00+001');s.feed('23456 82..06-00123456 83..00+00002345\r');assert.equal((await promise).x,123.456);assert.equal(tx[0],COMMAND+'\r\n');s.feed('\n');promise=s.measure(COMMAND,'\r',20);await assert.rejects(promise,/Тайм-аут/);assert.equal(s.ready,false);await assert.rejects(s.measure());console.log('PASS: GSI8/16, units, invalid fields, laser background/glare/multiple spots, ambiguous points, fragmented serial, timeout lockout');})().catch(e=>{console.error(e);process.exitCode=1;});
