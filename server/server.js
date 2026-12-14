const express=require('express');
const http=require('http');
const {Server}=require('socket.io');
const crypto=require('crypto');
const app=express(),httpServer=http.createServer(app);
const io=new Server(httpServer,{cors:{origin:'*',methods:['GET','POST']},transports:['websocket','polling'],pingInterval:25000,pingTimeout:20000,maxHttpBufferSize:1e6});
const rooms=new Map(),quickQueue=[],CODE_CHARS='ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const clamp=(n,a,b)=>Math.max(a,Math.min(b,Number(n)||0)),rnd=(a,b)=>a+Math.random()*(b-a);
const cleanName=v=>String(v||'Player').trim().replace(/[<>\u0000-\u001f]/g,'').slice(0,16)||'Player';
const TY=.76,G=9.8,BR=.04,NT=TY+.1525,H=1/120,TS=.85,RR=.02,KA=.279,SPIN=3;
const SERVES=[
 {vz:-3,vy:0,wx:-30,wy:0},{vz:-5,vy:-1.5,wx:-300,wy:0},{vz:-2.9,vy:-1.5,wx:0,wy:0},
 {vz:-4,vy:-1.5,wx:390,wy:0},{vz:-3.8,vy:-.5,wx:-60,wy:-360},{vz:-3.8,vy:-.5,wx:-60,wy:360},
 {vz:-5,vy:-1.5,wx:-180,wy:300},{vz:-5,vy:-1.5,wx:-180,wy:-300},
 {vz:-3.8,vy:-1.2,wx:270,wy:300},{vz:-3.8,vy:-1.2,wx:270,wy:-300}
];
const RACKETS=[{sp:1,v:1},{sp:1.4,v:.94},{sp:.65,v:1.1},{sp:0,v:.86,rev:1},{sp:2.3,v:1.06,mido:1},{sp:2.3,v:1.06,mido:1}];
const TQ={
 A:{up:[7.8,1,100,90,'side'],down:[4.8,.7,-110,80,'cut'],smash:[12.5,.95,20,55,'smash'],lob:[3,1.2,-20,80,'lob'],side:[6.5,.8,80,95,'side'],n:[7.5,.95,55,0,'drive']},
 D:{up:[7.8,1,100,-90,'side'],down:[4.8,.7,-110,-80,'cut'],smash:[12.5,.95,20,-55,'smash'],lob:[3,1.2,-20,-80,'lob'],side:[6.5,.8,80,-95,'side'],n:[5.8,.9,0,0,'n']},
 W:{up:[11,1.15,110,0,'drive'],down:[5.8,.95,0,0,'n'],smash:[14.5,.95,0,0,'smash'],lob:[4.8,1.1,185,0,'drive'],side:[7.5,.95,55,0,'drive'],n:[4.8,.8,12,0,'n']},
 S:{up:[5,1.1,-95,0,'cut'],down:[4.4,1.1,-165,0,'cut'],smash:null,lob:[2.7,.38,-50,0,'cut'],side:[3.8,.9,-95,0,'cut'],n:[3.8,.9,-95,0,'cut']}
};
function makeCode(){for(let n=0;n<100;n++){let c='';for(let i=0;i<6;i++)c+=CODE_CHARS[crypto.randomInt(CODE_CHARS.length)];if(!rooms.has(c))return c;}throw Error('room code allocation failed');}
function publicRoom(r){return{code:r.code,status:r.status,players:[...r.players.values()].map(p=>({name:p.name,role:p.role,ready:p.ready}))};}
function sendRoom(r){io.to(r.code).emit('room_update',publicRoom(r));}
function emptyInput(){return{x:0,y:1,vx:0,vy:0,aim:0,tilt:0,rb:0,sentAt:Date.now()};}
function createGame(){return{ball:{x:0,y:1.3,z:1.5,vx:0,vy:0,vz:0,wx:0,wy:0,wz:0,pz:1.5,mido:0,mc:0},paddles:{host:emptyInput(),guest:emptyInput()},ps:0,cs:0,setP:0,setC:0,setNo:1,srv:1,phase:'serve',serving:1,hitBy:0,bounces:0,rally:0,maxRally:0,acc:0,lastTick:Date.now(),phaseAt:0,pointWinner:0,hitSeq:0};}
function snapshot(r){
 const g=r.game,h=g.paddles.host,c=g.paddles.guest;
 const hostPose=[h.x,h.y,1.55,-h.tilt*.5,-h.aim*.7,clamp(-h.vx*.04,-.7,.7)];
 const guestPose=[c.x,c.y,-1.55,c.tilt*.5,Math.PI+c.aim*.7,clamp(c.vx*.04,-.7,.7)];
 return{b:[g.ball.x,g.ball.y,g.ball.z,g.ball.vx,g.ball.vy,g.ball.vz,g.ball.wx,g.ball.wy,g.ball.wz],p:[h.x,h.y,h.vx,h.vy,h.x,h.y,1.55],c:[c.x,c.y,c.vx,c.vy],score:[g.ps,g.cs,g.setP,g.setC,g.setNo,g.srv,g.rally,g.maxRally],bounces:g.bounces,phase:g.phase,serving:g.serving,hitBy:g.hitBy,pointWinner:g.pointWinner,hitSeq:g.hitSeq,inputs:{host:{...h},guest:{...c}},racket:hostPose.concat(guestPose)};
}
function broadcast(r){if(r&&r.status==='playing'&&r.game)io.to(r.code).emit('game_state',snapshot(r));}
function resetServe(g,now){g.phase='serve';g.serving=1;g.bounces=0;g.rally=0;g.hitBy=g.srv;g.ball={x:rnd(-.35,.35),y:1.3,z:g.srv*1.5,vx:0,vy:0,vz:0,wx:0,wy:0,wz:0,pz:g.srv*1.5,mido:0,mc:0};g.pointWinner=0;g.phaseAt=now;}
function startMatch(r){r.status='playing';r.game=createGame();const now=Date.now();r.game.lastTick=now;r.game.phaseAt=now;if(r.tickTimer)clearInterval(r.tickTimer);r.tickTimer=setInterval(()=>tick(r),1000/60);io.to(r.code).emit('match_start',{code:r.code,players:[...r.players.values()].map(p=>({name:p.name,role:p.role})),startedAt:now});broadcast(r);}
function maybeStart(r){if(r.players.size!==2||r.status==='playing')return;if(![...r.players.values()].every(p=>p.ready))return;startMatch(r);sendRoom(r);}
function roomFor(s){return s.data.roomCode?rooms.get(s.data.roomCode):null;}
function opposite(s){return s===1?-1:1;}
function stepAir(b,dt){
 b.pz=b.z;const v=Math.hypot(b.vx,b.vy,b.vz),om=Math.hypot(b.wx,b.wy,b.wz),k=.12*v;
 const W=om>1?KA*Math.min(.6*om*RR/Math.max(v,.1),b.mc?1.2:.45)*v/om:0;
 const ax=-k*b.vx+W*(b.wy*b.vz-b.wz*b.vy),ay=-G-k*b.vy+W*(b.wz*b.vx-b.wx*b.vz),az=-k*b.vz+W*(b.wx*b.vy-b.wy*b.vx);
 b.vx+=ax*dt;b.vy+=ay*dt;b.vz+=az*dt;b.x+=b.vx*dt;b.y+=b.vy*dt;b.z+=b.vz*dt;
 const f=1-.12*dt;b.wx*=f;b.wy*=f;b.wz*=f;
}
function scorePoint(r,w){const g=r.game;if(g.phase!=='rally')return;g.phase='point';g.pointWinner=w;g.phaseAt=Date.now();if(w===1)g.ps++;else g.cs++;}
function tableBounce(r,side){
 const g=r.game,h=g.hitBy,need=g.serving?2:1;
 if(g.bounces>=need){scorePoint(r,h);return;}
 const expected=(g.serving&&g.bounces===0)?h:-h;
 if(side!==expected){scorePoint(r,opposite(h));return;}
 g.bounces++;
}
function stepBall(r,dt){
 const g=r.game,b=g.ball,py=b.y;stepAir(b,dt);
 if(b.vy<0&&py-BR>=TY&&b.y-BR<TY&&Math.abs(b.x)<.78&&Math.abs(b.z)<1.39){
  b.y=TY+BR;const jn=1.9*-b.vy;b.vy=-b.vy*.9;
  const ux=b.vx+b.wz*RR,uz=b.vz-b.wx*RR,f=Math.min(.4,.25*jn/Math.max(Math.hypot(ux,uz),.001)),dx=-f*ux,dz=-f*uz;
  b.vx+=dx;b.vz+=dz;b.wx-=1.5*dz/RR;b.wz+=1.5*dx/RR;
  if(Math.abs(b.x)>.735||Math.abs(b.z)>1.355){b.vy*=.62;b.vx+=rnd(-1.8,1.8);b.vz*=rnd(.7,1.15);}
  if(b.mido&&b.z<0){b.mido=0;b.vz=clamp(Math.abs(b.vz)*.4+1.3,1.7,3.2);b.vy=Math.max(b.vy,2.9);b.vx*=.4;b.wx*=-.25;}
  tableBounce(r,b.z<0?-1:1);
 }else if(Math.abs(b.x)<.7625+BR&&Math.abs(b.z)<1.37+BR&&b.y<TY+BR&&b.y>TY-.06-BR){
  const dB=b.y-(TY-.06-BR),dX=.7625+BR-Math.abs(b.x),dZ=1.37+BR-Math.abs(b.z),dT=TY+BR-b.y,mn=Math.min(dB,dX,dZ,dT);
  if(mn===dT){b.y=TY+BR;if(b.vy<0)b.vy*=-.5;}else if(mn===dB){b.y=TY-.06-BR;if(b.vy>0)b.vy*=-.5;}else if(mn===dX){b.x=Math.sign(b.x)*(.7625+BR);b.vx*=-.5;}else{b.z=Math.sign(b.z)*(1.37+BR);b.vz*=-.5;}
 }
 if(b.pz*b.z<0&&b.y-BR<NT&&b.y>TY-.05&&Math.abs(b.x)<.92){b.z=b.pz;b.vz*=-.25;b.vx*=.6;b.vy=Math.max(b.vy,0)*.5;scorePoint(r,opposite(g.hitBy));}
 else if(b.y<BR&&b.vy<0){b.y=BR;b.vy*=-.5;b.vx*=.9;b.vz*=.9;const need=g.serving?2:1;scorePoint(r,g.bounces>=need?g.hitBy:opposite(g.hitBy));}
}
function shotFor(g,side){
 const q=g.paddles[side===1?'host':'guest'],b=g.ball,dx=b.x-q.x,dy=b.y-q.y,vx=q.vx,vy=q.vy,s=Math.hypot(vx,vy),off=Math.hypot(dx,dy)*.6,high=b.y>TY+.28;
 let ty='n',o={tx:vx*.1+dx*1.5,D:clamp(.6+s*.05+Math.max(vy,0)*.02,.6,1.15),vm:5.5+s*.35,wx:30,wy:0};
 if(s>8&&high){ty='smash';o.vm=Math.min(15,12+(s-8)*.4);o.D=.95;o.wx=20;}else if(vy>1.5&&s>3.5){ty='drive';o.vm=7+s*.45;o.D=1.05;o.wx=90+s*8;}else if(vy<-1.5&&s>1.5){ty='cut';o.vm=4.5+s*.25;o.D=.6;o.wx=-110;}else if(s<2.5&&vy>.2){ty='lob';o.vm=3;o.D=1.2;o.wx=-20;}
 if(Math.abs(vx)>6&&Math.abs(vx)>Math.abs(vy)){o.wy=-vx*14;if(ty==='n')ty='side';}
 const cls=ty==='drive'?'up':ty==='cut'?'down':ty,key=q.aim<0?'A':q.aim>0?'D':q.tilt>0?'W':q.tilt<0?'S':null,tech=key&&TQ[key]?TQ[key][cls]:null;
 if(tech){ty=tech[4];o.vm=tech[0]*(.9+Math.min(s,8)*.025);o.D=tech[1];o.wx=tech[2];o.wy=tech[3];}
 const rb=RACKETS[clamp(q.rb|0,0,5)];o.wx*=rb.sp;o.wy*=rb.sp;o.vm*=rb.v;if(rb.rev)o.wx=-b.wx*.7/SPIN;
 o.wx+=clamp(dy,-.15,.15)*320;o.wy+=clamp(dx,-.15,.15)*-130;o.vm*=1-Math.min(off,.2)*1.6;
 if(rb.mido&&ty==='smash')o.vm=Math.max(o.vm+150/8,235/8);if(rb.mido){o.mc=1;o.wy*=3;}
 if(q.aim)o.tx=q.aim*.55+dx*.5;if(off>.17){o.tx+=rnd(-.25,.25);o.D+=rnd(-.3,.3);}
 return{ty,o};
}
function shootBall(g,side){
 const b=g.ball,zsign=-side,{ty,o}=shotFor(g,side);let D=clamp(o.D,.3,1.33),vm=o.vm,vx=0,vy=0;const tx=clamp(o.tx,-.7,.7),landingY=TY+BR;
 for(let a=0;a<5;a++){
  const t=Math.max(.08,Math.abs(zsign*D-b.z)/Math.max(vm,.1));vy=.5*G*t+(landingY-b.y)/t;vx=(tx-b.x)/t;let net=9,elapsed=0,sx=b.x,sz=b.z;
  for(let n=0;n<4;n++){
   const sim={...b,vx,vy,vz:zsign*vm,wx:zsign*o.wx*SPIN,wy:o.wy*SPIN,wz:0,mc:o.mc||0};net=9;elapsed=0;
   for(let k=0;k<180;k++){const pz=sim.z;stepAir(sim,H);elapsed+=H;if(pz*sim.z<0)net=sim.y;if(sim.vy<0&&sim.y<=landingY)break;}
   sx=sim.x;sz=sim.z;vy+=(D-zsign*sz)*G/(2*vm);vx+=(tx-sx)/Math.max(elapsed,.1);
  }
  if(net>NT+BR+.03)break;D=Math.min(1.33,D+.1);vm*=.88;
 }
 b.vx=vx;b.vy=vy;b.vz=zsign*vm;b.wx=zsign*o.wx*SPIN;b.wy=o.wy*SPIN;b.wz=0;b.mc=o.mc||0;
 const rb=RACKETS[clamp(g.paddles[side===1?'host':'guest'].rb|0,0,5)];b.mido=rb.mido&&o.wx<-60&&ty!=='lob'?1:0;
 g.hitBy=side;g.serving=0;g.bounces=0;g.rally++;g.maxRally=Math.max(g.maxRally,g.rally);g.hitSeq++;
}
function tryHit(r){
 const g=r.game,b=g.ball;if(g.phase!=='rally')return;const side=opposite(g.hitBy),q=g.paddles[side===1?'host':'guest'];
 if((side===1&&b.vz<=0)||(side===-1&&b.vz>=0))return;
 const depth=side===1?(b.z>.08&&b.z<1.8&&Math.abs(b.z-1.55)<.42):(b.z<-1.02&&b.z>-1.85&&Math.abs(b.z+1.55)<.42);
 if(depth&&Math.hypot(b.x-q.x,b.y-q.y)<.29&&(b.y>TY+.02||Math.abs(b.z)>1.4)){shootBall(g,side);return;}
 if((side===1&&b.z>1.86)||(side===-1&&b.z< -1.86)){const need=g.serving?2:1;scorePoint(r,g.bounces>=need?g.hitBy:opposite(g.hitBy));}
}
function finishPoint(r,now){
 const g=r.game;if(g.phase!=='point'||now-g.phaseAt<950)return;
 if((g.ps>=11||g.cs>=11)&&Math.abs(g.ps-g.cs)>=2){if(g.ps>g.cs)g.setP=1;else g.setC=1;g.phase='over';g.phaseAt=now;broadcast(r);return;}
 const n=g.ps+g.cs;g.srv=n>=20?(n%2?-1:1):(Math.floor(n/2)%2?-1:1);resetServe(g,now);
}
function tick(r){
 if(r.status!=='playing'||!r.game)return;const g=r.game,now=Date.now(),dt=clamp((now-g.lastTick)/1000,.001,.05);g.lastTick=now;
 for(const key of ['host','guest']){const q=g.paddles[key];if(now-q.sentAt>180){q.vx*=.65;q.vy*=.65;}}
 if(g.phase==='point')finishPoint(r,now);
 if(g.phase==='rally'){g.acc+=dt*TS;let guard=0;while(g.acc>=H&&guard++<12&&g.phase==='rally'){stepBall(r,H);tryHit(r);g.acc-=H;}}
 broadcast(r);
}
function serve(r,s,payload){
 const g=r.game,side=s.data.role==='host'?1:-1;if(!g||g.phase!=='serve'||g.srv!==side)return;
 const t=SERVES[clamp(payload?.serveIndex|0,0,SERVES.length-1)],q=g.paddles[side===1?'host':'guest'];
 g.ball={x:rnd(-.42,.42),y:1.3,z:side*1.5,vx:clamp(q.vx*.12,-.7,.7),vy:t.vy,vz:-side*Math.abs(t.vz),wx:t.wx,wy:t.wy,wz:0,pz:side*1.5,mido:0,mc:0};
 g.hitBy=side;g.bounces=0;g.serving=1;g.rally=0;g.phase='rally';g.pointWinner=0;g.hitSeq++;broadcast(r);
}
function attach(s,r,role,name){s.join(r.code);s.data.roomCode=r.code;s.data.role=role;r.players.set(s.id,{id:s.id,name:cleanName(name),role,ready:false});s.emit('room_joined',{code:r.code,role,room:publicRoom(r)});sendRoom(r);}
function leave(s,reason){
 const code=s.data.roomCode;if(!code)return;const r=rooms.get(code);s.leave(code);s.data.roomCode=null;s.data.role=null;if(!r)return;r.players.delete(s.id);if(r.tickTimer){clearInterval(r.tickTimer);r.tickTimer=null;}
 if(r.players.size===0){r.status='closed';rooms.delete(code);}
 else if([...r.players.values()].some(p=>p.role==='host')){r.status='waiting';r.startedAt=null;r.game=null;for(const p of r.players.values())p.ready=false;io.to(code).emit('opponent_left',{reason});sendRoom(r);}
 else{io.to(code).emit('room_closed',{reason:'host_left'});for(const id of r.players.keys()){const peer=io.sockets.sockets.get(id);if(peer){peer.leave(code);peer.data.roomCode=null;peer.data.role=null;}}r.players.clear();r.status='closed';rooms.delete(code);}
}
app.get('/',(_q,res)=>res.json({name:'Table Tennis Online Server',status:'ok',authority:'server',rooms:[...rooms.values()].filter(r=>r.status!=='closed').length}));
app.get('/health',(_q,res)=>res.status(200).send('ok'));
io.on('connection',s=>{
 s.emit('server_ready',{version:2,authority:'server'});
 s.on('create_room',p=>{leave(s,'replaced');try{const code=makeCode(),r={code,status:'waiting',players:new Map(),startedAt:null,game:null,tickTimer:null};rooms.set(code,r);attach(s,r,'host',p?.name);}catch(e){s.emit('online_error',{message:'ルームを作成できませんでした。もう一度試してください。'});}});
 s.on('join_room',p=>{const code=String(p?.code||'').toUpperCase().replace(/[^A-Z0-9]/g,'').slice(0,6),r=rooms.get(code);if(!r||r.status==='closed')return s.emit('online_error',{message:'そのルームは見つかりません。コードを確認してください。'});if(r.players.size>=2)return s.emit('online_error',{message:'このルームは満員です。'});if(r.status==='playing')return s.emit('online_error',{message:'この試合はすでに始まっています。'});attach(s,r,'guest',p?.name);});
 s.on('quick_match',p=>{leave(s,'replaced');const name=cleanName(p?.name);while(quickQueue.length){const id=quickQueue.shift(),other=io.sockets.sockets.get(id);if(!other||other.disconnected||other.data.roomCode)continue;const code=makeCode(),r={code,status:'waiting',players:new Map(),startedAt:null,game:null,tickTimer:null};rooms.set(code,r);attach(other,r,'host',other.data.pendingName||'Player');attach(s,r,'guest',name);s.emit('quick_match_found',{code});other.emit('quick_match_found',{code});return;}s.data.pendingName=name;quickQueue.push(s.id);s.emit('quick_match_waiting');});
 s.on('ready',()=>{const r=roomFor(s);if(!r||r.status==='playing')return;const p=r.players.get(s.id);if(!p)return;p.ready=true;sendRoom(r);maybeStart(r);});
 s.on('paddle_input',p=>{const r=roomFor(s);if(!r||r.status!=='playing'||!r.game)return;const q=r.game.paddles[s.data.role];if(!q)return;q.x=clamp(p?.x,-1.5,1.5);q.y=clamp(p?.y,.4,1.7);q.vx=clamp(p?.vx,-18,18);q.vy=clamp(p?.vy,-18,18);q.aim=clamp(p?.aim,-1,1);q.tilt=clamp(p?.tilt,-1,1);q.rb=Math.round(clamp(p?.rb,0,5));q.sentAt=Date.now();});
 s.on('serve_request',p=>{const r=roomFor(s);if(r&&r.status==='playing')serve(r,s,p);});
 s.on('remote_serve',p=>{const r=roomFor(s);if(r&&r.status==='playing')serve(r,s,p);});
 s.on('leave_room',()=>leave(s,'left'));
 s.on('disconnect',()=>{const i=quickQueue.indexOf(s.id);if(i>=0)quickQueue.splice(i,1);leave(s,'disconnected');});
});
const port=Number(process.env.PORT)||3000;
httpServer.listen(port,'0.0.0.0',()=>console.log('Table Tennis Online authoritative server listening on '+port));
