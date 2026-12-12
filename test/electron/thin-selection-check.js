/**
 * A thin selection must not publish the whole screen.
 *
 * Before there was a "less than 4 pixels" check both on mouseup and on Enter,
 * and a drag of 2 by 500 was counted as a click: the person was dragging a
 * strip to catch a piece of text, and the whole screen flew away together with
 * the neighbouring windows and the correspondence. The difference is now by
 * the offset of the mouse, not by the size of the frame.
 *
 *     npm run test:electron
 */
const path=require('path');
const { app, BrowserWindow, ipcMain, nativeImage } = require('electron');
app.on('window-all-closed', ()=>{});
/**
 * A check that hangs is worse than a check that fails: the failure is visible
 * at once, and the waiting is never visible. Therefore an unhandled error and
 * the expiry of the time lead to a non-zero exit code.
 */
process.on('unhandledRejection', (e) => {
  console.error('  FAIL unhandled error: ' + (e && e.message ? e.message : e));
  process.exit(1);
});
setTimeout(() => {
  console.error('  FAIL: the check did not fit into two minutes');
  process.exit(1);
}, 120000).unref?.();

const W=1400,H=880;

app.whenReady().then(async () => {
  // The path to the app is counted from the test file: a hardcoded path broke
  // the check on any other machine.
  const SRC = require('path').join(__dirname, '..', '..', 'src');
  const frame = nativeImage.createFromDataURL('data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==').resize({width:W,height:H});
  const cases = [
    ['a real click without offset',  [[400,200],[400,200],[400,200]],                    {x:0,y:0,width:W,height:H}],
    ['a thin frame 2x500',           [[400,200],[402,400],[402,700]],                    {x:400,y:200,width:2,height:500}],
    ['a thin frame 500x2',           [[400,200],[700,202],[1100,202]],                  {x:400,y:200,width:700,height:2}],
    ['an ordinary selection',        [[100,100],[400,300],[600,500]],                    null],
    ['a frame right at the edge',    [[1350,830],[1400,880],[1400,880]],                 {x:1350,y:830,width:50,height:50}],
  ];
  let i=0, bad=0;
  const next=async()=>{
    if (i>=cases.length){ console.log('  failed:',bad); app.exit(bad?1:0); return; }
    const [label, pts, want] = cases[i++];
    let got=null, done=false;
    const h=(_e,v)=>{ if(done) return; done=true; ipcMain.removeListener('puuush:region',h); got=v;
      const ok = want ? (got && got.width===want.width && got.height===want.height) : !!got;
      if(!ok) bad++;
      console.log('  '+(ok?'OK   ':'FAIL')+' '+label.padEnd(28)+' -> '+JSON.stringify(got&&{w:got.width,h:got.height}));
      w.destroy(); next(); };
    ipcMain.on('puuush:region',h);
    const w=new BrowserWindow({width:W,height:H,show:false,frame:false,transparent:true,
      webPreferences:{preload:path.join(SRC,'preload-overlay.js'),contextIsolation:true}});
    w.loadFile(path.join(SRC,'renderer','overlay.html'));
    w.once('ready-to-show',()=>{
      w.webContents.send('puuush:frame',{dataUrl:frame.toDataURL(),width:W,height:H});
      setTimeout(async()=>{
        await w.webContents.executeJavaScript(`(function(){
          const img=document.getElementById('shot');const P=${JSON.stringify(pts)};
          const n=(t)=>({mouseDown:'mousedown',mouseMove:'mousemove',mouseUp:'mouseup'})[t];
          const go=(t,p)=>(t==='mouseDown'?img:window).dispatchEvent(new MouseEvent(n(t),{clientX:p[0],clientY:p[1],button:0,bubbles:true,cancelable:true}));
          go('mouseDown',P[0]); go('mouseMove',P[1]||P[0]); go('mouseMove',P[P.length-1]);
          go('mouseUp',P[P.length-1]);
        })()`,true);
        if (want) setTimeout(async()=>{ if(!done){ w.webContents.executeJavaScript("window.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))",true); } },150);
        else setTimeout(async()=>{ if(!done){ w.webContents.executeJavaScript("window.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))",true); } },150);
        setTimeout(()=>{ if(!done){ ipcMain.removeListener('puuush:region',h); w.destroy(); console.log('  FAIL '+label+': there was no answer'); bad++; next(); } },2500);
      },500);
    });
  };
  next();
});
