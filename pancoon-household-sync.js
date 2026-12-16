(() => {
  'use strict';
  const cfg=window.PanCoonHouseholdConfig||{};
  if(!cfg.enabled)return;
  const STATE='pantry-raccoon:v1',ZINES='pantry-raccoon:recipe-zines:v1',SETTINGS='pancoon:settings:v1',NOTES='pantry-raccoon:inventory-notes:v1',META='pantry-raccoon:inventory-meta:v2';
  const CHOSEN='pancoon:household-id:v1', BASELINE='pancoon:cloud-baseline:v1:', PREFIX='pancoon-shared://',BUCKET='pancoon-household-zines';
  const COLLECTIONS=['recipes','plan','inventory','groceryReview','groceryDismissed','groceryExtras','squirrelQueue','settings','zines'];
  const tracked=new Set([STATE,ZINES,SETTINGS,NOTES,META]);
  let client, account=null,household=null, members=[], remote=new Map(), baseline=new Map();
  let connected=false, applying=false, pushing=false, loading=false, blocked=false, channel=null, pollTimer=null, pushTimer=null, pullTimer=null, initPromise=null;
  const mediaCache=new Map(), mediaPending=new Map();
  let lastStatus='Local images sync once imported into a household.',lastStatusBad=false;
  let loginError='',loginBusy=false,signupError='',signupBusy=false;

  // Expose a read-only snapshot of the current signed-in household membership.
  // Unlike an email saved in browser storage, this role comes from Supabase.
  function accessStatus(){
    const activeMember=account&&connected
      ? members.find(member=>member.household_id===household)
      : null;
    const role=activeMember?.role||null;
    return {signedIn:Boolean(account),connected:Boolean(connected),role,isOwner:role==='owner'};
  }
  function signalAccessChanged(){
    window.dispatchEvent(new Event('pancoon:access-changed'));
  }
  window.PanCoonAccess=Object.freeze({status:accessStatus});

  const read=(key,def)=>{try{return JSON.parse(localStorage.getItem(key)||'null')||def;}catch{return def;}};
  const encode=(collection,id)=>JSON.stringify([collection,id]);
  const clone=x=>JSON.parse(JSON.stringify(x));
  const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;','\'':'&#39;'}[c]));
  const isShared=x=>String(x||'').startsWith(PREFIX);
  const checkPath=x=>{const path=String(x||'').slice(PREFIX.length);if(!/^[a-f0-9-]{36}\/[a-zA-Z0-9_/-]+\.(png|jpg|webp)$/.test(path))throw Error('Invalid cloud image reference');return path;};
  function notify(msg,bad=false){lastStatus=msg;lastStatusBad=bad;let node=document.getElementById('pancoonHouseholdStatus');if(node){node.textContent=msg;node.style.color=bad?'#a33236':'';node.setAttribute('role',bad?'alert':'status');}}
  function saveBaseline(){
    if(!connected||!household)return;
    const rows=[...baseline].map(([key,content])=>[key,content,remote.get(key)?.revision||0]);
    localStorage.setItem(BASELINE+household,JSON.stringify(rows));
  }
  function readBaseline(id){
    try{const rows=JSON.parse(localStorage.getItem(BASELINE+id)||'null');
      return Array.isArray(rows)?new Map(rows.map(([key,content,revision])=>[key,{content,revision}])):null;
    }catch(_){return null;}
  }
  async function sdk(){
    if(client)return client;
    if(initPromise)return initPromise;
    initPromise=new Promise((resolve,reject)=>{
      if(window.supabase?.createClient)return resolve(window.supabase);
      const s=document.createElement('script');s.async=true;
      s.src='https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.118.0';
      s.onload=()=>window.supabase?.createClient?resolve(window.supabase):reject(Error('Could not load sign-in library'));
      s.onerror=()=>reject(Error('Sign-in library could not load. Check your internet connection.'));
      document.head.appendChild(s);
    }).then(lib=>{
      client=lib.createClient(cfg.url,cfg.publishableKey,{auth:{persistSession:true,autoRefreshToken:true,detectSessionInUrl:true,flowType:'pkce'}});
      return client;
    }).catch(err=>{initPromise=null;throw err;});
    return initPromise;
  }
  function originalDataCount(){
    const s=read(STATE,{});
    return (s.recipes?.length||0)+Object.keys(s.plan||{}).length+
      Object.values(s.inventories||{}).reduce((n,a)=>n+(Array.isArray(a)?a.length:0),0)+Object.keys(read(ZINES,{})).length;
  }
  function flatLocal(){
    const result=new Map(), s=read(STATE,{});
    const add=(kind,id,val)=>{if(id!=null&&id!=='')result.set(encode(kind,String(id)),clone(val));};
    for(const r of s.recipes||[])if(r?.id){
      // Independent rows let two people rate the same recipe concurrently.
      const {ratings,...recipe}=r;
      add('recipes',r.id,recipe);
      for(const [name,stars] of Object.entries(ratings||{}))
        add('settings','vote:'+JSON.stringify([r.id,name]),{recipeId:r.id,name,stars});
    }
    for(const [key,v] of Object.entries(s.plan||{}))add('plan',key,v);
    for(const [kind,arr] of Object.entries(s.inventories||{}))
      for(const item of arr||[])if(item?.id)add('inventory',kind+':'+item.id,{kind,item});
    for(const k of ['groceryReview','groceryDismissed'])
      for(const [id,val] of Object.entries(s[k]||{}))add(k,id,val);
    for(const k of ['groceryExtras','squirrelQueue'])
      for(const item of s[k]||[])if(item?.id)add(k,item.id,item);
    add('settings','main',read(SETTINGS,{}));
    add('settings','inventory-notes',read(NOTES,{}));
    add('settings','inventory-meta',read(META,{}));
    for(const [id,url] of Object.entries(read(ZINES,{})))if(url)add('zines',id,url);
    return result;
  }
  function rowsToMap(rows){
    const result=new Map();
    for(const r of rows||[])result.set(encode(r.collection,r.record_id),{revision:r.revision,content:r.content});
    return result;
  }
  function mapToKitchen(values){
    const result={version:3,recipes:[],plan:{},inventories:{pantry:[],fridge:[],freezer:[]},
      groceryReview:{},groceryDismissed:{},groceryExtras:[],squirrelQueue:[]};
    let settings={},notes={},meta={};const zines={};
    for(const [key,entry] of values){
      const val=entry.content;if(val===null||val===undefined)continue;
      let [kind,id]=JSON.parse(key);
      if(kind==='recipes')result.recipes.push({...val});
      else if(kind==='plan')result.plan[id]=val;
      else if(kind==='inventory'&&result.inventories[val.kind]&&val.item)result.inventories[val.kind].push(val.item);
      else if(kind==='groceryReview'||kind==='groceryDismissed')result[kind][id]=val;
      else if(kind==='groceryExtras'||kind==='squirrelQueue')result[kind].push(val);
      else if(kind==='settings'&&id==='main')settings=val;
      else if(kind==='settings'&&id==='inventory-notes')notes=val;
      else if(kind==='settings'&&id==='inventory-meta')meta=val;
      else if(kind==='zines')zines[id]=val;
    }
    const byId=new Map(result.recipes.map(r=>[r.id,r]));
    for(const [key,entry] of values){
      const [kind,id]=JSON.parse(key);
      if(kind!=='settings'||!id.startsWith('vote:')||!entry.content)continue;
      const {recipeId,name,stars}=entry.content;
      const recipe=byId.get(recipeId);
      if(recipe&&typeof name==='string'&&Number.isInteger(stars)&&stars>=1&&stars<=5)
        recipe.ratings={...recipe.ratings,[name]:stars};
    }
    return {state:result,settings,notes,meta,zines};
  }
  function applyCloud(){
    if(!connected)return;
    applying=true;
    try{
      const value=mapToKitchen(remote);
      const stateChanged=!equal(read(STATE,{}),value.state);
      const settingsChanged=!equal(read(SETTINGS,{}),value.settings);
      const zinesChanged=!equal(read(ZINES,{}),value.zines);
      const notesChanged=!equal(read(NOTES,{}),value.notes);
      const metaChanged=!equal(read(META,{}),value.meta);
      if(stateChanged)localStorage.setItem(STATE,JSON.stringify(value.state));
      if(settingsChanged)localStorage.setItem(SETTINGS,JSON.stringify(value.settings));
      if(zinesChanged)localStorage.setItem(ZINES,JSON.stringify(value.zines));
      if(notesChanged)localStorage.setItem(NOTES,JSON.stringify(value.notes));
      if(metaChanged)localStorage.setItem(META,JSON.stringify(value.meta));
      baseline=flatLocal();
      saveBaseline();
      if(stateChanged||settingsChanged||zinesChanged)window.PanCoonReloadFromStorage?.();
      if(stateChanged||notesChanged||metaChanged)window.dispatchEvent(new Event('pancoon:cloud-refresh'));
      if(settingsChanged)window.dispatchEvent(new Event('pancoon:settings-changed'));
      if(zinesChanged)window.dispatchEvent(new Event('pancoon:zine-changed'));
    }finally{applying=false;}
  }
  async function fetchRemote(){
    const c=await sdk();
    const {data,error}=await c.from('pancoon_records').select('household_id,collection,record_id,content,revision').eq('household_id',household);
    if(error)throw error;
    remote=rowsToMap(data);
  }
  async function resolve(ref){
    if(!isShared(ref))return ref;
    const path=checkPath(ref);
    const active=household||localStorage.getItem(CHOSEN);
    if(!active||!path.startsWith(active+'/'))throw Error('Not a member of this image’s kitchen');
    if(mediaCache.has(path))return mediaCache.get(path);
    if(mediaPending.has(path))return mediaPending.get(path);
    const task=(async()=>{
      const {data,error}=await (await sdk()).storage.from(BUCKET).download(path);
      if(error||!data)throw Error(error?.message||'Cloud image unavailable');
      const url=URL.createObjectURL(data);
      mediaCache.set(path,url);return url;
    })();
    mediaPending.set(path,task);
    try{return await task;}finally{mediaPending.delete(path);}
  }
  function hydrate(root){
    if(root?.nodeType!==1)return;
    const imgs=root.matches?.('img')?[root]:Array.from(root.querySelectorAll?.('img')||[]);
    for(const img of imgs){
      const raw=img.getAttribute('src')||'';
      if(!isShared(raw)||img.dataset.pancoonCloudPending===raw)continue;
      img.dataset.pancoonCloudPending=raw;
      resolve(raw).then(url=>{if(img.getAttribute('src')===raw)img.src=url;}).catch(err=>{
        if(img.getAttribute('src')===raw){img.removeAttribute('src');img.alt='Cloud zine unavailable: '+err.message;}
      }).finally(()=>{delete img.dataset.pancoonCloudPending;});
    }
  }
  function stop(){
    if(channel){client?.removeChannel(channel);channel=null;}
    clearInterval(pollTimer);pollTimer=null;
    clearTimeout(pushTimer);clearTimeout(pullTimer);
    for(const url of mediaCache.values())URL.revokeObjectURL(url);
    mediaCache.clear();mediaPending.clear();
    connected=false;household=null;remote.clear();baseline.clear();blocked=false;
    signalAccessChanged();
  }
  async function put(key,val,expected){
    const [collection,recordId]=JSON.parse(key);
    const {data,error}=await (await sdk()).rpc('pancoon_put_record',{
      p_household_id:household,p_collection:collection,p_record_id:recordId,p_content:val,p_expected_revision:expected
    });
    if(error)throw Error(error.message);
    return {revision:data.revision,content:data.content};
  }
  async function push(){
    if(!connected||pushing||applying||blocked)return;
    pushing=true;
    try{
      const local=flatLocal();
      const all=new Set([...baseline.keys(),...local.keys()]);
      const changes=[...all].filter(k=>!equal(local.get(k)??null,baseline.get(k)??null));
      if(!changes.length)return;
      notify('Syncing '+changes.length+' change(s)…');
      for(const k of changes){
        let value=local.has(k)?local.get(k):null;
        if(JSON.parse(k)[0]==='zines'&&window.PanCoonZineStore?.isLocal(value)){
          value=await transferZine(JSON.parse(k)[1],value);
          applying=true;
          try{
            const z=read(ZINES,{});z[JSON.parse(k)[1]]=value;localStorage.setItem(ZINES,JSON.stringify(z));
          }finally{applying=false;}
        }
        const row=await put(k,value,remote.get(k)?.revision||0);
        remote.set(k,row);baseline.set(k,value);
        saveBaseline();
      }
      notify('All changes saved to your household cloud.');
    }catch(error){
      blocked=true;
      notify('Sync paused: '+error.message+' Your device data has been kept. Do not clear browser data.',true);
    }finally{pushing=false;}
  }
  function queuePush(){
    if(!connected||applying||loading||blocked)return;
    clearTimeout(pushTimer);pushTimer=setTimeout(()=>push(),800);
  }
  async function pull(){
    if(!connected||loading||pushing||blocked)return;
    loading=true;
    try{
      const before=flatLocal();
      if([...new Set([...before.keys(),...baseline.keys()])].some(k=>!equal(before.get(k)??null,baseline.get(k)??null))){
        loading=false;await push();loading=true;
        if(blocked)return;
      }
      // Keep edits made while a refresh is in flight, including rapid star taps.
      const priorRemote=remote;
      await fetchRemote();
      const latest=flatLocal();
      if([...new Set([...latest.keys(),...baseline.keys()])].some(k=>!equal(latest.get(k)??null,baseline.get(k)??null))){
        remote=priorRemote;
        loading=false;
        queuePush();
        return;
      }
      applyCloud();
      notify('Kitchen synced across your devices.');
    }catch(error){notify('Could not refresh kitchen: '+error.message,true);}
    finally{loading=false;}
  }
  function listen(){
    if(channel){client.removeChannel(channel);channel=null;}
    channel=client.channel('pancoon-'+household).on('postgres_changes',
      {event:'*',schema:'public',table:'pancoon_records',filter:'household_id=eq.'+household},
      ()=>{clearTimeout(pullTimer);pullTimer=setTimeout(()=>pull(),900);}).subscribe();
    clearInterval(pollTimer);
    pollTimer=setInterval(()=>{if(document.visibilityState!=='hidden')pull();},30000);
  }
  async function connect(hid,force=false,resuming=false){
    household=hid;
    await fetchRemote();
    if(originalDataCount()>0&&!force&&!localStorage.getItem(CHOSEN)){
      render();notify('This device has local recipes. Import them before switching to the household cloud.',false);
      return;
    }
    if(resuming){
      const saved=readBaseline(hid);
      if(!saved && originalDataCount()>0){
        render();notify('Paused: this device has recipes but no verified cloud baseline. Make a backup, then choose Import this device or Use household cloud.',true);
        return;
      }
      if(saved){
        const local=flatLocal(),all=new Set([...local.keys(),...saved.keys()]);
        const pending=[...all].filter(k=>!equal(local.get(k)??null,saved.get(k)?.content??null));
        const conflicts=pending.filter(k=>{
          const prior=saved.get(k);
          const cloud=remote.get(k);
          return (cloud?.revision||0)!==(prior?.revision||0);
        });
        if(conflicts.length){
          render();notify('Sync paused: '+conflicts.length+' item(s) changed on both this device and the cloud. Local data is preserved; review before replacing.',true);
          return;
        }
        baseline=new Map([...saved].map(([key,row])=>[key,row.content]));
        connected=true;
        if(pending.length){
          await push();
          if(blocked)return;
          await fetchRemote();
        }
      }
    }
    connected=true;applying=true;
    try{localStorage.setItem(CHOSEN,hid);}finally{applying=false;}
    applyCloud();listen();render();notify('Connected. Cloud kitchen is ready.');
    signalAccessChanged();
    window.dispatchEvent(new Event('pancoon:cloud-connected'));
  }
  async function transferZine(recipeId,source){
    if(isShared(source))return source;
    const store=window.PanCoonZineStore;
    let blob=null;
    if(store?.isLocal(source)){
      const data=await store.read(recipeId);blob=data?.blob;
      if(!blob)throw Error('Zine for '+recipeId+' was not found on this device');
    }else if(source){
      let url;
      try{url=new URL(source,location.origin);}catch(_){}
      if(url?.origin===location.origin&&url.pathname.startsWith('/assets/')){
        const res=await fetch(url.href);if(res.ok)blob=await res.blob();
      }
    }
    if(!blob)return source; // Existing external URLs remain linked, but are not private uploads.
    if(blob.size>15*1024*1024)throw Error('Zine exceeds 15 MB upload limit');
    const prefix=new Uint8Array(await blob.slice(0,12).arrayBuffer());
    const png=prefix.length>7&&[137,80,78,71,13,10,26,10].every((n,i)=>prefix[i]===n);
    const jpg=prefix[0]===255&&prefix[1]===216&&prefix[2]===255;
    const webp=String.fromCharCode(...prefix.slice(0,4))==='RIFF'&&String.fromCharCode(...prefix.slice(8,12))==='WEBP';
    if(!png&&!jpg&&!webp)throw Error('Only PNG, JPEG, and WebP zines are supported');
    const ext=png?'png':jpg?'jpg':'webp';
    const path=household+'/'+crypto.randomUUID()+'.'+ext;
    const {error}=await (await sdk()).storage.from(BUCKET).upload(path,blob,{contentType:png?'image/png':jpg?'image/jpeg':'image/webp',upsert:false});
    if(error)throw Error('Zine upload failed: '+error.message);
    const check=await (await sdk()).storage.from(BUCKET).download(path);
    if(check.error||check.data?.size!==blob.size)throw Error('Zine upload could not be verified');
    return PREFIX+path;
  }
  async function importLocal(){
    if(!account||!household)return;
    if(!confirm('Copy this device’s recipes, meal plan, groceries and zines into this household? Your original browser data will remain available until the cloud copy is verified.'))return;
    const local=flatLocal();
    if(!local.size)return notify('There is no local kitchen to import.');
    loading=true;render();let done=0;
    try{
      await fetchRemote();
      for(const [key,original] of local){
        if(remote.has(key)){
          const [kind]=JSON.parse(key);
          // A previous import may have finished uploading a zine before the rest stopped.
          // Treat its verified private cloud copy as already imported on a retry.
          if(kind==='zines'&&isShared(remote.get(key).content)&&window.PanCoonZineStore?.isLocal(original))continue;
          if(!equal(remote.get(key).content,original))throw Error('A different cloud copy exists for '+key+'. Nothing on this device was erased.');
          continue;
        }
        let val=original;
        if(JSON.parse(key)[0]==='zines')val=await transferZine(JSON.parse(key)[1],original);
        const row=await put(key,val,0);remote.set(key,row);done++;
        notify('Importing '+done+' of '+local.size+' kitchen records…');
      }
      connected=true;applying=true;
      try{localStorage.setItem(CHOSEN,household);}finally{applying=false;}
      await fetchRemote();applyCloud();listen();render();
      signalAccessChanged();
      notify('Verified '+remote.size+' shared records. Your kitchen is connected!');
    }catch(error){notify('Import stopped after '+done+' record(s): '+error.message+' Your original data was not deleted.',true);}
    finally{loading=false;render();}
  }
  async function listHouseholds(){
    if(!account)return;
    const {data,error}=await (await sdk()).from('pancoon_members').select('household_id,role,pancoon_households(name)').eq('user_id',account.id);
    if(error)throw error;
    members=data||[];
    const selected=localStorage.getItem(CHOSEN);
    const active=members.find(x=>x.household_id===selected);
    if(active)await connect(active.household_id,true,true);
    else if(members.length===1 && originalDataCount()===0){
      // A brand-new phone has no local recipes to protect. Load its sole
      // household automatically instead of making the user find another button.
      const only=members[0].household_id;
      stop();
      members=data||[];
      await connect(only,true,false);
    }else{
      // Keep local recipes untouched if this browser already has content.
      stop();render();
      if(members.length)notify('Signed in. This device has local data; select the household and choose “Use household cloud here” after backing it up.');
    }
  }
  async function login(email){
    const c=await sdk();
    const {error}=await c.auth.signInWithOtp({
      email,
      options:{emailRedirectTo:location.origin+'/pancoon-auth.html'}
    });
    if(error){
      if(error.status===429)throw Error('Supabase has temporarily reached its email sending limit. Do not keep requesting links. Your recipes are safe; try again after the email limit resets.');
      throw error;
    }
    notify('Sign-in email requested. Open the newest link in the same browser and on the same device where you requested it.');
  }
  async function registerWithPassword(email,password,confirmPassword){
    if(cfg.selfRegistrationEnabled!==true)
      throw Error('PanCoon account registration is paused until secure email delivery is configured.');
    if(!email||!email.includes('@'))throw Error('Enter a valid email address.');
    if(password.length<12)throw Error('Choose a password of at least 12 characters.');
    if(password!==confirmPassword)throw Error('The two passwords do not match.');
    const c=await sdk();
    const {data,error}=await c.auth.signUp({
      email:email.trim(),
      password,
      options:{emailRedirectTo:location.origin+'/pancoon-auth.html'}
    });
    if(error){
      if(/email address not authorized/i.test(error.message||''))
        throw Error('PanCoon cannot send verification emails yet. An administrator must configure a dedicated email sender.');
      if(error.status===429)throw Error('Too many verification emails have been requested. Try again later.');
      throw error;
    }
    signupError='';
    if(data?.session){
      await authenticated();
      notify('Account created. Sign in and use your household invitation code to join an existing kitchen.');
    }else{
      notify('Check your inbox for a PanCoon verification email. Open the newest link in the same browser you used to register. After verification, sign in and use your kitchen invitation code.');
      const info=document.getElementById('pancoonSignupMessage');
      if(info){info.textContent='Verification requested. Check your inbox, including spam. Do not request repeated emails.';info.style.color='var(--teal,#266b5e)';}
    }
  }
  async function requestPasswordReset(email){
    if(cfg.selfRegistrationEnabled!==true)
      throw Error('Password recovery is paused until verified email delivery is configured.');
    if(!email||!email.includes('@'))throw Error('Enter your PanCoon email address.');
    const c=await sdk();
    const {error}=await c.auth.resetPasswordForEmail(email.trim(),{
      redirectTo:location.origin+'/pancoon-auth.html?mode=recovery'
    });
    if(error){
      if(/email address not authorized/i.test(error.message||''))
        throw Error('PanCoon cannot deliver password-reset emails yet. Contact the kitchen owner.');
      if(error.status===429)throw Error('Please wait before requesting another password-reset email.');
      throw error;
    }
    notify('If this address has a PanCoon account, password-reset instructions have been requested. Check the inbox and spam folder.');
  }
  async function loginWithPassword(email,password){
    if(!email||!password)throw Error('Enter both your email and PanCoon password.');
    const c=await sdk();
    const {data,error}=await c.auth.signInWithPassword({email:email.trim(),password});
    if(error){
      if(error.status===400||error.code==='invalid_credentials')
        throw Error('That email and password did not match. Your kitchen is safe. Check the email spelling and use the exact password saved on your Mac. Do not request an email link.');
      throw Error('Could not sign in: '+error.message);
    }
    if(!data?.user)throw Error('No signed-in account was returned by the server.');
    loginError='';
    await authenticated();
    notify('Password sign-in successful. Your shared kitchen is ready.');
  }
  async function setPassword(newPassword,confirmPassword){
    if(!account)throw Error('First sign in to PanCoon on your MacBook.');
    if(newPassword.length<12)throw Error('Use at least 12 characters. A password manager can generate a strong password.');
    if(newPassword!==confirmPassword)throw Error('Those passwords do not match. Try again.');
    const c=await sdk();
    const {data,error:verifyError}=await c.auth.getUser();
    if(verifyError||data.user?.id!==account.id)throw Error('Your secure sign-in session expired. Reauthenticate on your Mac before setting a password.');
    const {error}=await c.auth.updateUser({password:newPassword});
    if(error)throw Error('Password was not saved: '+error.message);
    notify('PanCoon password saved! On your iPhone, use Sign in with password with this same email.');
  }
  async function createKitchen(){
    const name=String(document.querySelector('#pancoonKitchenName')?.value||'My Kitchen').trim();
    if(!name)return notify('Give your kitchen a name.',true);
    const {data,error}=await (await sdk()).from('pancoon_households').insert({name,created_by:account.id}).select('id,name').single();
    if(error)throw error;
    await listHouseholds();
    household=data.id;
    render();notify('Kitchen created. Now import the recipes from this device.');
  }
  async function join(){
    const code=String(document.querySelector('#pancoonInviteCode')?.value||'').trim();
    if(!code)return notify('Paste your kitchen invitation code.',true);
    const {data,error}=await (await sdk()).rpc('pancoon_join_household',{p_code:code});
    if(error)throw error;
    await listHouseholds();
    await connect(data,originalDataCount()===0);
    render();notify('Joined your shared kitchen!');
  }
  async function invite(){
    if(!household||!account)return;
    const raw=crypto.getRandomValues(new Uint8Array(24));
    const code=Array.from(raw,b=>b.toString(16).padStart(2,'0')).join('');
    const hashed=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(code));
    const hex=Array.from(new Uint8Array(hashed),b=>b.toString(16).padStart(2,'0')).join('');
    const expires=new Date(Date.now()+7*86400000).toISOString();
    const {error}=await (await sdk()).from('pancoon_invites').insert({
      household_id:household,token_hash:hex,created_by:account.id,uses_remaining:1,expires_at:expires
    });
    if(error)throw error;
    const display=document.getElementById('pancoonInviteDisplay');
    if(display){display.value=code;display.hidden=false;display.select();}
    notify('Invitation code created. Share it privately with one family member. Expires in 7 days.');
  }
  function render(){
    const settings=document.getElementById('settingsPage');if(!settings)return;
    let card=document.getElementById('pancoonHouseholdCard');
    if(!card){card=document.createElement('article');card.id='pancoonHouseholdCard';card.className='card pancoon-settings-card';settings.prepend(card);}
    let inner='<h3>☁️ Your shared PanCoon kitchen</h3>';
    if(!account){
      inner+='<p>Sign in with your existing PanCoon account to see the shared household kitchen. Your device recipes will not be moved automatically.</p>'+
       '<form id="pancoonPasswordLogin" autocomplete="on">'+
       '<label>Email<input name="email" type="email" autocomplete="username" required placeholder="Your PanCoon email"></label>'+
       '<label>Password<input name="password" type="password" autocomplete="current-password" required placeholder="Your PanCoon password"></label>'+
       '<button class="primary" type="submit"'+(loginBusy?' disabled':'')+'>'+(loginBusy?'Signing in…':'Sign in with password')+'</button>'+
       '<p id="pancoonLoginMessage" role="'+(loginError?'alert':'status')+'" aria-live="polite" style="margin:10px 0 0;'+(loginError?'color:#a33236;':'')+'">'+esc(loginError||'')+'</p></form>'+
       '<details style="margin-top:16px"><summary>Sign in by email link instead</summary>'+
       '<p class="hint">Only use this if you do not have a PanCoon password. Supabase may temporarily limit email delivery.</p>'+
       '<form id="pancoonHouseholdLogin"><label>Email<input name="email" type="email" autocomplete="email" required></label>'+
       '<button class="secondary" type="submit">Email me a sign-in link</button></form></details>'+
       '<details class="pancoon-password-reset" style="margin-top:16px"><summary>Forgot your password?</summary>'+
       (cfg.selfRegistrationEnabled===true
         ? '<form id="pancoonResetRequest"><label>Your PanCoon email<input type="email" name="email" autocomplete="email" required></label>'+
           '<button class="secondary" type="submit">Send password reset link</button>'+
           '<p class="hint" id="pancoonResetStatus" role="status" aria-live="polite"></p></form>'
         : '<p class="hint">Email password recovery is paused until PanCoon’s secure email sender is connected. Existing signed-in devices are not affected.</p>')+
       '</details>'+
       '<details class="pancoon-signup-details" style="margin-top:16px"><summary>New here? Create your own PanCoon account</summary>'+
       (cfg.selfRegistrationEnabled===true
         ? '<p class="hint">Create your own login. After verifying your email, enter the invitation code from your household owner to share their kitchen.</p>'+
           '<form id="pancoonCreateAccount" autocomplete="on">'+
           '<label>Email address<input name="email" type="email" autocomplete="email" required></label>'+
           '<label>Choose password<input name="password" type="password" autocomplete="new-password" minlength="12" required placeholder="At least 12 characters"></label>'+
           '<label>Confirm password<input name="confirmPassword" type="password" autocomplete="new-password" minlength="12" required></label>'+
           '<button type="submit" class="primary"'+(signupBusy?' disabled':'')+'>'+(signupBusy?'Registering…':'Create account')+'</button>'+
           '<p id="pancoonSignupMessage" role="'+(signupError?'alert':'status')+'" aria-live="polite" class="hint" style="'+(signupError?'color:#a33236;':'')+'">'+esc(signupError||'')+'</p></form>'
         : '<p class="hint">New-account registration is temporarily paused while PanCoon email verification is configured. Existing household accounts can still sign in above.</p>')+
       '</details>';
    }else{
      inner+='<p>Signed in as <strong>'+esc(account.email)+'</strong>.</p>'+
        '<div style="margin:14px 0;padding:16px;border:1px solid #e2d6d0;border-radius:12px">'+
        '<h4 style="margin:0 0 8px">🔐 Connect your phone without email links</h4>'+
        '<p class="hint">Set a PanCoon password here on your signed-in MacBook. Then sign in with your email and password on iPhone or Android. Your recipes stay in your shared kitchen.</p>'+
        '<form id="pancoonSetPassword" autocomplete="on">'+
        '<label>New PanCoon password<input name="password" type="password" autocomplete="new-password" minlength="12" required placeholder="At least 12 characters"></label>'+
        '<label>Confirm password<input name="confirm" type="password" autocomplete="new-password" minlength="12" required placeholder="Repeat the new password"></label>'+
        '<button type="submit" class="secondary">Save PanCoon password</button></form>'+
        '<p class="hint">Use a unique password stored in your password manager. Do not send it to anyone or paste it into chat. Saving a new password changes the password for this same PanCoon account.</p></div>';
      if(!members.length){
        inner+='<p>Create your household on the Mac that already holds your recipes, or join a kitchen by invitation.</p>'+
        '<div class="button-row"><input id="pancoonKitchenName" value="My Kitchen" aria-label="Kitchen name" maxlength="80">'+
        '<button type="button" class="primary" id="pancoonCreateKitchen">Create kitchen</button></div>';
      }else{
        inner+='<label>Household <select id="pancoonHouseholdSelect">'+members.map(m=>
         '<option value="'+esc(m.household_id)+'" '+(m.household_id===household?'selected':'')+'>'+
         esc(m.pancoon_households?.name||'My kitchen')+' ('+esc(m.role)+')</option>').join('')+'</select></label>';
        inner+='<p><strong>'+ (connected?'Connected to household cloud':'Not connected on this device yet') +'</strong></p>'+
          '<div class="button-row"><button type="button" class="primary" id="pancoonImportLocal">Import this device</button>'+
          '<button type="button" class="secondary" id="pancoonConnectCloud">Use household cloud here</button>'+
          '<button type="button" class="secondary" id="pancoonSyncNow">Sync now</button></div>';
        if(members.find(m=>m.household_id===household)?.role==='owner'){
          inner+='<div style="margin-top:16px"><button type="button" class="secondary" id="pancoonMakeInvite">Invite a household member</button>'+
            '<input id="pancoonInviteDisplay" hidden readonly aria-label="Invite code" style="width:100%;margin-top:8px"></div>';
        }
      }
      inner+='<div style="margin-top:16px"><label>Join another kitchen with an invitation code<input id="pancoonInviteCode" placeholder="Paste invite code"></label>'+
        '<button type="button" class="secondary" id="pancoonJoinKitchen">Join kitchen</button></div>'+
        '<button type="button" class="secondary" id="pancoonSignOut" style="margin-top:10px">Sign out</button>';
    }
    inner+='<p id="pancoonHouseholdStatus" class="hint" role="'+(lastStatusBad?'alert':'status')+'" style="'+(lastStatusBad?'color:#a33236':'')+'">'+esc(lastStatus)+'</p>';
    card.innerHTML=inner;
  }
  async function authenticated(){
    try{
      const {data,error}=await (await sdk()).auth.getUser();
      if(error)throw error;
      if(account?.id!==data.user?.id)stop();
      account=data.user||null;
      if(account)await listHouseholds();else{members=[];stop();render();}
    }catch(error){render();notify('Cloud sign-in error: '+error.message,true);}
    finally {signalAccessChanged();}
  }
  function start(){
    const original=Storage.prototype.setItem;
    Storage.prototype.setItem=function(key,value){
      const result=original.call(this,key,value);
      if(this===localStorage&&tracked.has(key))queuePush();
      return result;
    };
    if(document.body)new MutationObserver(records=>{
      records.forEach(r=>r.type==='attributes'?hydrate(r.target):r.addedNodes.forEach(hydrate));
    }).observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:['src']});
    hydrate(document.body);
    document.addEventListener('submit',async e=>{
      const kind=e.target.id;
      if(!['pancoonHouseholdLogin','pancoonPasswordLogin','pancoonSetPassword','pancoonCreateAccount','pancoonResetRequest'].includes(kind))return;
      e.preventDefault();
      const form=e.target, submit=form.querySelector('button[type="submit"]');
      const label=submit?.textContent;
      if(kind==='pancoonPasswordLogin'){
        if(loginBusy)return;
        loginBusy=true;loginError='';
      }
      if(kind==='pancoonCreateAccount'){
        if(signupBusy)return;
        signupBusy=true;signupError='';
      }
      if(submit){submit.disabled=true;submit.textContent=kind==='pancoonCreateAccount'?'Creating account…':'Signing in…';}
      try{
        if(kind==='pancoonHouseholdLogin')await login(form.elements.email.value.trim());
        else if(kind==='pancoonPasswordLogin')await loginWithPassword(form.elements.email.value.trim(),form.elements.password.value);
        else if(kind==='pancoonCreateAccount')await registerWithPassword(form.elements.email.value.trim(),form.elements.password.value,form.elements.confirmPassword.value);
        else if(kind==='pancoonResetRequest'){
          await requestPasswordReset(form.elements.email.value.trim());
          const status=form.querySelector('#pancoonResetStatus');
          if(status)status.textContent='If this account exists, check your email for the reset link.';
        }
        else{
          await setPassword(form.elements.password.value,form.elements.confirm.value);
          if(form.isConnected)form.reset();
        }
      }catch(error){
        if(kind==='pancoonPasswordLogin'){
          loginError=error.message||'Sign-in failed.';
          const inline=form.querySelector('#pancoonLoginMessage');
          if(inline){inline.textContent=loginError;inline.style.color='#a33236';inline.setAttribute('role','alert');}
        }
        if(kind==='pancoonCreateAccount'){
          signupError=error.message||'Could not create your account.';
          const inline=form.querySelector('#pancoonSignupMessage');
          if(inline){inline.textContent=signupError;inline.style.color='#a33236';inline.setAttribute('role','alert');}
        }
        if(kind==='pancoonResetRequest'){
          const status=form.querySelector('#pancoonResetStatus');
          if(status){status.textContent=error.message||'Could not request a password reset.';status.setAttribute('role','alert');}
        }
        notify(error.message,true);
      }
      finally{
        if(kind==='pancoonPasswordLogin')loginBusy=false;
        if(kind==='pancoonCreateAccount')signupBusy=false;
        if(submit?.isConnected){submit.disabled=false;submit.textContent=label;}
      }
    });
    document.addEventListener('click',async e=>{
      const a=e.target.closest('button[id]');if(!a)return;
      try{
        if(a.id==='pancoonCreateKitchen')await createKitchen();
        else if(a.id==='pancoonJoinKitchen')await join();
        else if(a.id==='pancoonMakeInvite')await invite();
        else if(a.id==='pancoonImportLocal')await importLocal();
        else if(a.id==='pancoonConnectCloud'){
          const hid=document.getElementById('pancoonHouseholdSelect')?.value||household;
          if(originalDataCount()&&!connected&&!confirm('This device has local recipes or meal plans. Back them up first. Replace this device’s local kitchen with the shared cloud kitchen?'))return;
          await connect(hid,true);
        }
        else if(a.id==='pancoonSyncNow')await pull();
        else if(a.id==='pancoonSignOut'){
          await (await sdk()).auth.signOut();account=null;members=[];stop();
          localStorage.removeItem(CHOSEN);render();
          notify('Signed out. For privacy on shared devices, close this browser session.');
        }
      }catch(error){render();notify(error.message||'Cloud operation failed',true);}
    });
    document.addEventListener('change',async e=>{
      if(e.target.id!=='pancoonHouseholdSelect')return;
      try{stop();household=e.target.value;render();notify('Select “Use household cloud here” to connect this kitchen.');}
      catch(error){notify(error.message,true);}
    });
    window.addEventListener('pancoon:settings-changed',render);
    window.addEventListener('pancoon:settings-rendered',render);
    document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')pull();});
    render();
    sdk().then(c=>{
      c.auth.onAuthStateChange((_evt,session)=>{
        if(session?.user?.id!==account?.id)setTimeout(authenticated,0);
      });
      return authenticated();
    }).catch(error=>notify('Cloud setup unavailable: '+error.message,true));
  }
  window.PanCoonSharedMedia=Object.freeze({isShared,resolve});
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',start,{once:true});else start();
})();
