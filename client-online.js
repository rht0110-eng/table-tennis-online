/* ---------- Online multiplayer prototype (room relay + host-authoritative rally) ---------- */
const ONLINE_URL_KEY = 'ttwt_online_server_url';
let onlineSocket = null;
let onlineRole = null;
let onlineRoomCode = '';
let onlineRoomData = null;
let onlineLastStatus = '';
let onlineRemote = { x: 0, y: 1, vx: 0, vy: 0, aim: 0, tilt: 0, rb: 0, sentAt: 0 };
let onlinePrev = { x: 0, y: 1, at: 0 };
let onlineSendAccum = 0;
let onlinePublishAccum = 0;
let onlineEnded = false;
let onlineLastGuestPhase = '';
let onlineServerURL = localStorage.getItem(ONLINE_URL_KEY) || '';
const onlineFarPlane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 1.55);

function onlineEsc(v) { return escH(v); }
function onlineSetStatus(message) { onlineLastStatus = message || ''; const e = $('onlineStatus'); if (e) e.textContent = onlineLastStatus; }
function onlinePlayerName() { return String(S.playerName || 'Player').trim().slice(0, 16) || 'Player'; }
function onlineCopyCode(code) { if (navigator.clipboard?.writeText) navigator.clipboard.writeText(code).then(() => onlineSetStatus('ルームコードをコピーしました。')).catch(() => onlineSetStatus('コードを選択してコピーしてください: ' + code)); else onlineSetStatus('コードを選択してコピーしてください: ' + code); }
function onlineDisconnect() {
  if (onlineSocket) {
    try { if (onlineSocket.connected) onlineSocket.emit('leave_room'); onlineSocket.disconnect(); } catch (_) {}
  }
  onlineSocket = null; onlineRole = null; onlineRoomCode = ''; onlineRoomData = null;
}
function onlineLobby() {
  const code = onlineRoomCode || '';
  const players = onlineRoomData?.players || [];
  const isConnected = !!(onlineSocket && onlineSocket.connected);
  const ready = players.find(p => (p.role === onlineRole))?.ready;
  const playerRows = players.map(p => `<div class="li" style="grid-template-columns:1fr auto"><span>${onlineEsc(p.name)} <small>${p.role === 'host' ? 'ルーム作成者' : '参加者'}</small></span><em>${p.ready ? '準備完了' : '待機中'}</em></div>`).join('');
  ui(`${hd('オンライン対戦', 'home()')}
    <div class="pn" style="padding:16px;display:flex;flex-direction:column;gap:12px">
      <div><div class="lbl">オンラインサーバーURL</div><input id="onlineUrl" type="url" value="${onlineEsc(onlineServerURL)}" placeholder="https://your-server.onrender.com" autocomplete="url" style="width:100%;padding:12px;border-radius:8px;border:2px solid #31539f;background:#07143b;color:white;font-size:15px"></div>
      <small>サーバー公開後にURLをここへ入力します。URLはこのブラウザに保存されます。</small>
      <div class="row"><button class="b" onclick="onlineCreateRoom()"><span>ルームを作成</span></button><button class="b g" onclick="onlineQuickMatch()"><span>ランダム対戦</span></button></div>
      <div><div class="lbl">ルームコードで参加</div><div class="row"><input id="onlineJoinCode" maxlength="6" placeholder="6桁のコード" style="flex:1;min-width:120px;padding:12px;border-radius:8px;border:2px solid #31539f;background:#07143b;color:white;font-size:18px;text-transform:uppercase;letter-spacing:3px"><button class="b" onclick="onlineJoinRoom()"><span>参加</span></button></div></div>
      <div id="onlineStatus" class="info pn" style="min-width:0">${onlineEsc(onlineLastStatus || (isConnected ? 'サーバーに接続中です。' : 'サーバーURLを設定してルームを作成してください。'))}</div>
    </div>
    ${code ? `<div class="pn" style="padding:16px"><div class="lbl">ルームコード</div><div style="font-size:clamp(30px,8vw,48px);letter-spacing:8px;text-align:center;color:var(--gold);font-weight:900">${onlineEsc(code)}</div><div class="row" style="justify-content:center"><button class="b s" onclick="onlineCopyCode('${onlineEsc(code)}')"><span>コードをコピー</span></button></div><div class="list" style="margin-top:12px">${playerRows}</div><small>2人が接続したら、それぞれ「準備完了」を押してください。</small><div class="row" style="justify-content:center;margin-top:12px">${btn(ready ? '準備完了済み' : '準備完了', 'onlineReady()', ready ? 's' : 'go')}${btn('退出する', 'onlineExit()', 'g')}</div></div>` : ''}
    <small>現在は合言葉ルームの試作版です。レート・ランキング・不正防止はまだ有効ではありません。</small>`, '');
}
function onlineReadServerURL() {
  const e = $('onlineUrl');
  const value = (e?.value || onlineServerURL || '').trim().replace(/\/$/, '');
  if (!/^https?:\/\//i.test(value)) { onlineSetStatus('https:// から始まるサーバーURLを入力してください。'); return ''; }
  onlineServerURL = value; localStorage.setItem(ONLINE_URL_KEY, value); return value;
}
function onlineEnsureConnected(action, payload) {
  const url = onlineReadServerURL(); if (!url) return;
  if (onlineSocket?.connected) { onlineSocket.emit(action, payload); return; }
  onlineSetStatus('サーバーへ接続しています…');
  try { onlineSocket?.disconnect(); } catch (_) {}
  try { onlineSocket = io(url, { transports: ['websocket', 'polling'], timeout: 10000, reconnection: true, reconnectionAttempts: 5 }); } catch (error) { onlineSetStatus('通信ライブラリを読み込めませんでした。ページを再読み込みしてください。'); return; }
  onlineSocket.once('connect', () => { onlineSetStatus('サーバーに接続しました。'); onlineSocket.emit(action, payload); });
  onlineSocket.on('connect_error', err => { onlineSetStatus('接続できません。サーバーURLと公開状態を確認してください。 (' + (err?.message || 'network error') + ')'); });
  onlineSocket.on('disconnect', reason => { if (M?.mode === 'online' && run) { paused = 1; ui('<h2 class=title>接続が切れました</h2><div class=pn style=padding:16px>サーバーとの接続が切れました。ホームへ戻って再接続してください。</div>'+btn('ホームへ戻る','onlineExit()','go'),'end'); } else onlineSetStatus('サーバーとの接続が切れました。'); });
  onlineSocket.on('online_error', data => { onlineSetStatus(data?.message || 'オンライン処理でエラーが発生しました。'); onlineLobby(); });
  onlineSocket.on('room_joined', data => { onlineRole = data.role; onlineRoomCode = data.code; onlineRoomData = data.room; onlineSetStatus('ルームに接続しました。相手を待っています。'); onlineLobby(); });
  onlineSocket.on('room_update', data => { onlineRoomData = data; if (M?.mode !== 'online' || !run) onlineLobby(); });
  onlineSocket.on('quick_match_waiting', () => { onlineSetStatus('対戦相手を探しています…'); onlineLobby(); });
  onlineSocket.on('quick_match_found', data => { onlineRoomCode = data.code; onlineSetStatus('対戦相手が見つかりました。'); });
  onlineSocket.on('match_start', data => onlineBeginMatch(data));
  onlineSocket.on('remote_paddle', input => { if (onlineRole !== 'host') return; onlineRemote = { ...onlineRemote, ...input, sentAt: Date.now() }; });
  onlineSocket.on('game_state', state => { if (onlineRole === 'guest') onlineApplyState(state); });
  onlineSocket.on('remote_serve', data => { if (onlineRole === 'host') onlineAcceptRemoteServe(data); });
  onlineSocket.on('room_closed', () => { onlineRole = null; onlineRoomCode = ''; onlineRoomData = null; onlineSetStatus('ルーム作成者が退出したため、ルームは閉じられました。'); onlineLobby(); });
  onlineSocket.on('opponent_left', () => { if (M?.mode === 'online' && run) { paused = 1; ui('<h2 class=title>相手が退出しました</h2><div class=pn style=padding:16px>対戦相手との接続が切れました。</div>'+btn('ホームへ戻る','onlineExit()','go'),'end'); } else { onlineSetStatus('相手が退出しました。'); onlineRoomData = null; onlineLobby(); } });
}
function onlineCreateRoom() { onlineEnsureConnected('create_room', { name: onlinePlayerName() }); }
function onlineJoinRoom() { const code = ($('onlineJoinCode')?.value || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); if (code.length !== 6) { onlineSetStatus('6桁のルームコードを入力してください。'); return; } onlineEnsureConnected('join_room', { code, name: onlinePlayerName() }); }
function onlineQuickMatch() { onlineEnsureConnected('quick_match', { name: onlinePlayerName() }); }
function onlineReady() { if (!onlineSocket?.connected || !onlineRoomCode) { onlineSetStatus('先にルームへ接続してください。'); return; } onlineSocket.emit('ready'); onlineSetStatus('準備完了を送信しました。'); }
function onlineExit() { onlineDisconnect(); run = 0; paused = 0; ph = 'idle'; $('hud').style.display = 'none'; $('svp').innerHTML = ''; $('pz').style.display = ''; home(); }
function onlineBeginMatch(data) {
  onlineRoomCode = data.code || onlineRoomCode;
  const players = data.players || [];
  const host = players.find(p => p.role === 'host')?.name || 'Player 1';
  const guest = players.find(p => p.role === 'guest')?.name || 'Player 2';
  onlineEnded = false; onlineLastGuestPhase = '';
  onlineRemote = { x: 0, y: 1, vx: 0, vy: 0, aim: 0, tilt: 0, rb: 0, sentAt: Date.now() };
  onlinePrev = { x: 0, y: 1, at: performance.now() };
  const opponent = onlineRole === 'host' ? guest : host;
  start0({ mode: 'online', L: .65, df: -1, bo: 1, opp: { name: opponent, flag: '🌐', col: '#42a5f5', rank: 0 }, th: TH[S.bg % TH.length] });
  $('pz').style.display = 'none';
  if (onlineRole === 'guest') onlineSetStatus('対戦相手に接続しました。相手の視点を共有してプレイします。');
  else onlineSetStatus('対戦開始！相手のラケット入力を待っています。');
  if (onlineRole === 'host') onlinePublishState(true);
}
function onlinePublishState(force = false) {
  if (onlineRole !== 'host' || !onlineSocket?.connected || M?.mode !== 'online' || !run) return;
  const state = {
    b: [B.x,B.y,B.z,B.vx,B.vy,B.vz,B.wx,B.wy,B.wz],
    p: [P.x,P.y,P.vx,P.vy,P.bx,P.by,P.bz],
    c: [C.x,C.y,C.vx,C.vy],
    score: [ps,cs,setP,setC,setNo,srv,rally,mxr],
    phase: ph, serving, hitBy, paused: !!paused,
    racket: [PR.position.x,PR.position.y,PR.position.z,PR.rotation.x,PR.rotation.y,PR.rotation.z,
             CR.position.x,CR.position.y,CR.position.z,CR.rotation.x,CR.rotation.y,CR.rotation.z],
  };
  onlineSocket.emit('game_state', state);
}
function onlineApplyState(state) {
  if (!state || M?.mode !== 'online' || onlineRole !== 'guest') return;
  if (Array.isArray(state.b) && state.b.length >= 9) [B.x,B.y,B.z,B.vx,B.vy,B.vz,B.wx,B.wy,B.wz] = state.b;
  if (Array.isArray(state.p) && state.p.length >= 7) [P.x,P.y,P.vx,P.vy,P.bx,P.by,P.bz] = state.p;
  if (Array.isArray(state.c) && state.c.length >= 4) [C.x,C.y,C.vx,C.vy] = state.c;
  if (Array.isArray(state.score) && state.score.length >= 8) [ps,cs,setP,setC,setNo,srv,rally,mxr] = state.score;
  if (state.phase) ph = state.phase;
  if (state.serving != null) serving = state.serving;
  if (state.hitBy != null) hitBy = state.hitBy;
  if (Array.isArray(state.racket) && state.racket.length >= 12) {
    PR.position.set(state.racket[0],state.racket[1],state.racket[2]); PR.rotation.set(state.racket[3],state.racket[4],state.racket[5]);
    CR.position.set(state.racket[6],state.racket[7],state.racket[8]); CR.rotation.set(state.racket[9],state.racket[10],state.racket[11]);
  }
  if (state.phase !== onlineLastGuestPhase || state.phase === 'serve') { hud(); onlineLastGuestPhase = state.phase; }
  if (state.phase === 'over' && !onlineEnded) onlineGuestEnd();
}
function onlineGuestEnd() {
  onlineEnded = true; $('hud').style.display = 'none';
  const win = setC > setP;
  if (win) { S.w++; S.st++; S.best=Math.max(S.best,S.st); S.pts+=10+Math.round((M?.L||.65)*10); } else { S.l++; S.st=0; }
  S.rec=[...(S.rec||[]),win?1:0].slice(-50); save();
  ui(`<h1 class="${win ? '' : 'lose'}">${win ? 'WIN!' : 'LOSE'}</h1><div class="pn" style="padding:16px;text-align:center"><div class="big">${cs} - ${ps}</div><div>オンライン対戦終了</div><small>この試作版ではオンライン戦績・レートはまだ保存しません。</small></div><div class="row" style="justify-content:center">${btn('ホームへ戻る','onlineExit()','go')}</div>`, 'end');
}
function onlineGuestFrame(dt) {
  if (onlineRole !== 'guest' || M?.mode !== 'online' || !run) return;
  const old = onlinePrev, now = performance.now();
  ray.setFromCamera(ptr, cam);
  const hit = ray.ray.intersectPlane(onlineFarPlane, v3);
  if (hit) {
    const x = cl(v3.x, -1.5, 1.5), y = cl(v3.y, .4, 1.7), elapsed = Math.max(.008, (now - old.at) / 1000);
    const vx = cl((x - old.x) / elapsed, -18, 18), vy = cl((y - old.y) / elapsed, -18, 18);
    onlineRemote = { ...onlineRemote, x, y, vx, vy, aim: aim(), tilt: tilt(), rb: S.rb || 0, sentAt: Date.now() };
    C.x = x; C.y = y; C.vx = vx; C.vy = vy;
    onlinePrev = { x, y, at: now };
  }
  onlineSendAccum += dt;
  if (onlineSendAccum >= .05 && onlineSocket?.connected) {
    onlineSendAccum = 0;
    onlineSocket.emit('paddle_input', onlineRemote);
  }
  const showServe = ph === 'serve' && srv === -1;
  $('svp').style.display = showServe ? 'flex' : 'none';
  $('pz').style.display = 'none';
}
function onlineGuestServe(index) {
  if (onlineRole !== 'guest' || !onlineSocket?.connected || ph !== 'serve' || srv !== -1) return;
  S.sv = index; save(); onlineSocket.emit('remote_serve', { serveIndex: index });
  $('hint').textContent = 'サーブを送信しました。';
  $('svp').style.display = 'none';
}
function onlineAcceptRemoteServe(data) {
  if (onlineRole !== 'host' || M?.mode !== 'online' || ph !== 'serve' || srv !== -1) return;
  const t = SVT[Math.max(0, Math.min(9, data?.serveIndex | 0))] || SVT[0];
  B.x = rnd(-.42,.42); B.y = 1.25; B.z = -1.5;
  B.vx = rnd(-.35,.35); B.vy = t.vy || -.35; B.vz = Math.max(2.7, Math.abs(t.vz));
  B.wx = t.wx; B.wy = -(t.wy || 0); B.wz = 0;
  hitBy = -1; bs = []; serving = 1; ph = 'rally'; C.hz = -1.35;
  setCpu(); hud(); $('hint').textContent = '';
  pop(t.n + ' サーブ', '#80d8ff'); snd(500,.08,'square',.1,300); onlinePublishState(true);
}
function onlineRemoteHit() {
  const q = onlineRemote;
  const dx = B.x - q.x, dy = B.y - q.y, vx = q.vx, vy = q.vy;
  const speed = Math.hypot(vx,vy), off = Math.hypot(dx,dy)*.6, high = B.y > TY + .28;
  let ty='n', o={ tx:vx*.1+dx*1.5, D:cl(.6+speed*.05+Math.max(vy,0)*.02,.6,1.15), vm:5.5+speed*.35, wx:30, wy:0 };
  if(speed>8 && high){ty='smash';o.vm=Math.min(15,12+(speed-8)*.4);o.D=.95;o.wx=20;}
  else if(vy>1.5&&speed>3.5){ty='drive';o.vm=7+speed*.45;o.D=1.05;o.wx=90+speed*8;}
  else if(vy<-1.5&&speed>1.5){ty='cut';o.vm=4.5+speed*.25;o.D=.6;o.wx=-110;}
  else if(speed<2.5&&vy>.2){ty='lob';o.vm=3;o.D=1.2;o.wx=-20;}
  if(Math.abs(vx)>6&&Math.abs(vx)>Math.abs(vy)){o.wy=-vx*14;if(ty==='n')ty='side';}
  const cls=ty==='n'&&o.wy?'side':ty, key=q.aim<0?'A':q.aim>0?'D':q.tilt>0?'W':q.tilt<0?'S':null;
  if(key){const table=TQ[key][cls];if(table){ty=table[2];o.vm=table[3]*(.9+Math.min(speed,8)*.025);o.D=table[4];o.wx=table[5];o.wy=table[6];}}
  const rb=RB[Math.max(0,Math.min(RB.length-1,q.rb|0))];o.wx*=rb.sp;o.wy=(o.wy||0)*rb.sp;o.vm*=rb.v;if(rb.rev)o.wx=-B.wx*.7/SPIN;
  const sweet=off<.05;o.wx+=cl(dy,-.15,.15)*320;o.wy=(o.wy||0)+cl(dx,-.15,.15)*-130;o.vm*=1-Math.min(off,.2)*1.6;
  if(q.aim)o.tx=q.aim*.55+dx*.5;if(off>.17){o.tx+=rnd(-.25,.25);o.D+=rnd(-.3,.3);}
  swing(CS,ty,1);shoot(B,-1,o);B.mido=0;B.mc=0;
  afterHit(-1,ty,speed);hs=Math.min(.085,(ty==='smash'?.07:.02)+speed*.004)*(sweet?1.4:1);
  if(ty==='n'&&off<.05&&speed>3)pop('NICE SHOT!','#b9f6ca');
}

// Extend the existing menu without replacing its other cards or gameplay systems.
const onlineOriginalHome = home;
home = function() {
  onlineOriginalHome();
  const grid = document.querySelector('#m .grid');
  if (grid && !document.getElementById('onlineTile')) {
    grid.insertAdjacentHTML('beforeend', `<button id="onlineTile" class="pn tile pu" onclick="onlineLobby()"><b>ONLINE</b><span>オンライン対戦・ルーム参加</span><svg viewBox="0 0 120 90" aria-hidden="true"><circle cx="60" cy="30" r="13" fill="#7ee7ff"/><circle cx="27" cy="50" r="9" fill="#fff"/><circle cx="93" cy="50" r="9" fill="#fff"/><path d="M44 75Q60 43 76 75M12 78Q27 53 42 78M78 78Q93 53 108 78" fill="none" stroke="#7ee7ff" stroke-width="7" stroke-linecap="round"/></svg></button>`);
  }
};

// Preserve the original local CPU mode. Online mode replaces only the opponent's hit handling.
const onlineOriginalHits = hits;
hits = function() {
  if (M?.mode !== 'online' || onlineRole !== 'host') return onlineOriginalHits();
  if (ph !== 'rally') return;
  const ok = bs.length >= (serving ? 2 : 1);
  if (hitBy === -1 && B.vz > 0 && ok && B.z > .08 && B.z < 1.8 && Math.hypot(B.x-P.x,B.y-P.y)<.29 && B.z-rz>-.15 && B.z-rz<.35 && (B.y>TY+.02 || Math.abs(B.z)>1.4)) {
    playerHit();
  } else if (hitBy === 1 && B.vz < 0 && ok && B.z < -1.02 && B.z > -1.85 && Date.now()-onlineRemote.sentAt < 700 && Math.hypot(B.x-onlineRemote.x,B.y-onlineRemote.y)<.29 && Math.abs(B.z+1.55)<.42 && (B.y>TY+.02 || Math.abs(B.z)>1.4)) {
    onlineRemoteHit();
  }
};

const onlineOriginalNextServe = nextServe;
nextServe = function() {
  onlineOriginalNextServe();
  if (M?.mode === 'online' && onlineRole === 'host' && srv === -1) {
    Q = Q.filter(item => item.f !== cpuServe);
    $('hint').textContent = '相手のサーブを待っています';
  }
  if (M?.mode === 'online' && onlineRole === 'guest') {
    $('hint').textContent = srv === -1 ? 'サーブを選択してください' : '相手のサーブです';
  }
};

const onlineOriginalSvRender = svRender;
svRender = function() {
  if (M?.mode === 'online' && onlineRole === 'guest' && ph === 'serve' && srv === -1) {
    $('svp').innerHTML = SVT.map((t,i)=>`<button class="b s" onclick="onlineGuestServe(${i})">${trText(t.n)}</button>`).join('');
    return;
  }
  onlineOriginalSvRender();
};

const onlineOriginalHud = hud;
hud = function() {
  if (M?.mode !== 'online' || onlineRole !== 'guest') return onlineOriginalHud();
  $('svb').textContent = trText('オンライン対戦');
  const guestName = onlineRoomData?.players?.find(p=>p.role==='guest')?.name || onlinePlayerName();
  const hostName = onlineRoomData?.players?.find(p=>p.role==='host')?.name || M.opp.name;
  const row=(n,sets,pt,sv)=>`<div class="sr ${sv?'sv':''}"><span>${onlineEsc(n)}</span><em>${M.bo>1?sets:''}</em><b>${pt}</b></div>`;
  $('sc').innerHTML = `<div class="sb">${row(guestName,setC,cs,srv===-1)+row(hostName,setP,ps,srv===1)}</div>`;
  $('info').innerHTML = `🌐 ${onlineEsc(hostName)}<br>オンライン対戦<br>ラリー ${rally}`;
  boardDraw(); svRender();
};

const onlineOriginalUpd = upd;
upd = function(dt) {
  if (M?.mode === 'online' && onlineRole === 'guest') { onlineGuestFrame(dt); return; }
  onlineOriginalUpd(dt);
  if (M?.mode === 'online' && onlineRole === 'host') {
    // The remote player's paddle is controlled by input relayed from the guest.
    C.x = onlineRemote.x; C.y = onlineRemote.y; C.vx = onlineRemote.vx; C.vy = onlineRemote.vy;
    onlinePublishAccum += dt;
    if (onlinePublishAccum >= .05) { onlinePublishAccum = 0; onlinePublishState(); }
  }
};

// A guest's remote serve buttons are rendered by svRender; keep their bar visible on the far side turn.
const onlineOriginalStart0 = start0;
start0 = function(c) {
  onlineOriginalStart0(c);
  if (c?.mode === 'online') {
    onlineEnded = false;
    $('pz').style.display = 'none';
    if (onlineRole === 'guest') hud();
  }
};

// Keep lobby accessible from the title and return to it when the network menu is opened.

addEventListener('pointerdown', e => { if (onlineRole === 'guest' && M?.mode === 'online' && !e.target.closest('#svp')) e.stopImmediatePropagation(); }, true);

addEventListener('pointerdown', e => { if (onlineRole === 'guest' && M?.mode === 'online' && !e.target.closest('#svp')) e.stopImmediatePropagation(); }, true);

const onlineOriginalQuit = quit;
quit = function() {
  if (M?.mode === 'online') onlineDisconnect();
  $('pz').style.display = '';
  onlineOriginalQuit();
};
const onlineOriginalEndM = endM;
endM = function() {
  if (M?.mode !== 'online' || onlineRole !== 'host') return onlineOriginalEndM();
  onlineOriginalEndM();
  const win = setP > setC;
  ui(`<h1 class="${win?'':'lose'}">${win?'WIN!':'LOSE'}</h1><div class="pn" style="padding:16px;text-align:center"><div class="big">${ps} - ${cs}</div><div>オンライン対戦終了</div><small>オンラインの勝敗をローカル戦績に記録しました。レート・公式ランキングはまだ未実装です。</small></div><div class="row" style="justify-content:center">${btn('ホームへ戻る','quit()','go')}</div>`, 'end');
  onlinePublishState(true);
};