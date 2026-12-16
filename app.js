(() => {
  'use strict';

  const STORAGE_KEY = 'pantry-raccoon:v1';
  const SETTINGS_KEY = 'pancoon:settings:v1';
  const MEAL_KINDS = ['breakfast','lunch','dinner','snacks'];
  const DEFAULT_MEALS = ['dinner','lunch'];
  const INSTALL_KIND_KEY = 'pancoon:install-kind:v1';
  if (!localStorage.getItem(INSTALL_KIND_KEY)) {
    const fresh = !localStorage.getItem(STORAGE_KEY) && !localStorage.getItem(SETTINGS_KEY);
    localStorage.setItem(INSTALL_KIND_KEY, fresh ? 'new' : 'legacy');
  }
  window.PanCoonLegacyInstall = localStorage.getItem(INSTALL_KIND_KEY) === 'legacy';
  window.PanCoonFirstInstall = !window.PanCoonLegacyInstall && !localStorage.getItem(SETTINGS_KEY);
  const GROCERY_CATEGORIES = ['Produce','Meat & Seafood','Dairy & Refrigerated','Bakery & Bread','Frozen','Pantry','Other'];
  const INVENTORY_CONFIG = {
    pantry: {label:'Pantry', categories:['Baking','Spices','Snacks','Staples','Other'], locations:['Pantry']},
    fridge: {label:'Fridge', categories:['Produce','Dairy','Deli','Condiments','Drinks','Leftovers','Other'], locations:['Fridge']},
    freezer: {label:'Freezer', categories:['Meals','Meat','Vegetables','Fruit','Bread','Treats','Other'], locations:['Upstairs','Chest Freezer']}
  };
  const STATUS_OPTIONS = [
    {value:'plenty',label:'Plenty'},
    {value:'half',label:'Half Full'},
    {value:'low',label:'Low'},
    {value:'out',label:'Out'}
  ];
  const SPECIALS = [
    {id:'special:out',name:'Go out to Eat',note:'No ingredients. No prep. Everybody wins.'},
    {id:'special:leftovers',name:'Leftovers',note:'Use what is already cooked.'},
    {id:'special:freezer',name:'Freezer / Heat & Eat',note:'A deliberately easy meal.'},
    {id:'special:undecided',name:'Undecided',note:'Future you can solve this one.'}
  ];

  let state = load();
  let toastTimer;

  function freshState(){
    return {
      version:3, recipes:[], plan:{}, inventories:{pantry:[],fridge:[],freezer:[]},
      groceryReview:{}, groceryDismissed:{}, groceryExtras:[], squirrelQueue:[],
      // Brand-new kitchens begin empty. Existing local state is never erased here.
    };
  }
  function load(){
    try { return {...freshState(), ...JSON.parse(localStorage.getItem(STORAGE_KEY)||'{}')}; }
    catch { return freshState(); }
  }
  function save(){ state.version=3; localStorage.setItem(STORAGE_KEY,JSON.stringify(state)); }
  function uid(){ return crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`; }
  function esc(v){ return String(v??'').replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#039;'}[ch])); }
  function lines(v){ return String(v||'').split(/\r?\n/).map(x=>x.replace(/^\s*(?:[-*•]|\d+[.)])\s*/,'').trim()).filter(Boolean); }
  function dateKey(d){ return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`; }
  function planSettings(){
    let raw={}; try {raw=JSON.parse(localStorage.getItem(SETTINGS_KEY)||'{}')||{};} catch (_) {}
    const weekday=(v,def)=>Number.isInteger(Number(v))&&Number(v)>=0&&Number(v)<=6?Number(v):def;
    const meals=Array.isArray(raw.meals)?raw.meals.filter(v=>MEAL_KINDS.includes(v)):DEFAULT_MEALS;
    return {weekStart:weekday(raw.weekStart,0),planningDay:weekday(raw.planningDay,6),meals,
      mealDays:raw.mealDays&&typeof raw.mealDays==='object'?raw.mealDays:{},
      members:Array.isArray(raw.members)?raw.members.filter(v=>typeof v==='string'&&v.trim()):[]};
  }
  function weekDates(now=new Date()){
    const start=new Date(now);start.setHours(0,0,0,0);
    start.setDate(start.getDate()-((start.getDay()-planSettings().weekStart+7)%7));
    return Array.from({length:7},(_,i)=>{const d=new Date(start);d.setDate(start.getDate()+i);return d;});
  }
  // The selected week is a VIEW setting only. Existing plans remain keyed by ISO date.
  let selectedWeekAnchor = new Date();
  function viewedWeekDates(){ return weekDates(selectedWeekAnchor); }
  function weekKey(){ return dateKey(viewedWeekDates()[0]); }
  function moveWeek(weeks){
    const first=viewedWeekDates()[0];
    first.setDate(first.getDate()+weeks*7);
    selectedWeekAnchor=first;
    selectedPlanDay='';
    renderPlan();renderGrocery();
  }
  function showCurrentWeek(){
    selectedWeekAnchor=new Date();
    selectedPlanDay='';
    renderPlan();renderGrocery();
  }
  function mealsForDay(date){
    const config=planSettings(),custom=config.mealDays[date.getDay()];
    return Array.isArray(custom)?custom.filter(v=>MEAL_KINDS.includes(v)):config.meals;
  }
  function fmt(d,opts){ return new Intl.DateTimeFormat('en-US',opts).format(d); }
  function toast(title,detail=''){ const t=document.getElementById('toast'); if(!t)return; t.querySelector('strong').textContent=title; t.querySelector('span').textContent=detail; t.classList.add('show'); clearTimeout(toastTimer); toastTimer=setTimeout(()=>t.classList.remove('show'),3200); }

  function migrate(){
    state.recipes=Array.isArray(state.recipes)?state.recipes:[];
    state.plan=state.plan&&typeof state.plan==='object'?state.plan:{};
    state.inventories=state.inventories&&typeof state.inventories==='object'?state.inventories:{pantry:[],fridge:[],freezer:[]};
    for(const key of Object.keys(INVENTORY_CONFIG)) state.inventories[key]=Array.isArray(state.inventories[key])?state.inventories[key]:[];
    if(Array.isArray(state.pantry) && state.pantry.length){
      for(const old of state.pantry){
        if(!state.inventories.pantry.some(x=>x.id===old.id)){
          state.inventories.pantry.push({...old,category:old.category||'Staples',location:'Pantry'});
        }
      }
      delete state.pantry;
    }
    state.groceryReview=state.groceryReview&&typeof state.groceryReview==='object'?state.groceryReview:{};
    state.groceryDismissed=state.groceryDismissed&&typeof state.groceryDismissed==='object'?state.groceryDismissed:{};
    state.groceryExtras=Array.isArray(state.groceryExtras)?state.groceryExtras:[];
    state.squirrelQueue=Array.isArray(state.squirrelQueue)?state.squirrelQueue:[];
  }

  function initializeKitchen(){
    migrate();
    save();
  }

  function route(name){
    document.querySelectorAll('.page').forEach(p=>p.classList.toggle('active',p.dataset.page===name));
    document.querySelectorAll('#nav button').forEach(b=>b.classList.toggle('active',b.dataset.route===name));
    const meta={
      plan:['Meal planner','Browse past meals and plan future weeks. Nothing is cleared when a week changes.'],
      settings:['Settings','Customize your kitchen and protect your saved data.'],
      recipes:['Recipe box','Save it once. Cook it whenever.'],
      pantry:['Pantry','Baking, spices, snacks, staples, and the useful stuff.'],
      fridge:['Fridge','Track the things that disappear quietly.'],
      freezer:['Freezer','Upstairs and chest freezer, finally in one place.'],
      grocery:['Grocery','Shop the plan, then clear what is ordered.']
    }[name]||['PanCoon','Kitchen command center'];
    document.getElementById('pageTitle').textContent=meta[0];
    document.getElementById('pageSubtitle').textContent=meta[1];
    location.hash=name;
  }

  function recipeForChoice(choice){ return choice?.startsWith('recipe:') ? state.recipes.find(r=>r.id===choice.slice(7))||null : null; }
  function specialForChoice(choice){ if(choice?.startsWith('custom:'))return {name:choice.slice(7),note:'Custom meal'}; return SPECIALS.find(s=>s.id===choice)||null; }
  function voters(){
    return [...new Set(planSettings().members.map(name=>name.trim()))];
  }
  function votesFor(r){
    return voters().map(name=>r.ratings?.[name]).filter(n=>Number.isInteger(n)&&n>=1&&n<=5);
  }
  const likes=r=>votesFor(r).filter(n=>n>=4).length;
  function score(r){
    const votes=votesFor(r);
    if(!votes.length)return 'No ratings yet';
    return '★ '+(votes.reduce((a,b)=>a+b,0)/votes.length).toFixed(1)+' · '+votes.length+' vote'+(votes.length===1?'':'s');
  }
  function ratingsPanel(r){
    return `<details class="ratings" data-vote-id="${esc(r.id)}"><summary>${score(r)} · Rate</summary>
      ${voters().map(name=>{
        const value=r.ratings?.[name];
        return `<div data-voter="${esc(name)}"><strong>${esc(name)}</strong>
          <div>${[1,2,3,4,5].map(n=>`<button data-stars="${n}" aria-label="${esc(name)}, ${n} stars" aria-pressed="${value===n}">${value>=n?'★':'☆'}</button>`).join('')}
          ${value?`<button data-stars="0" aria-label="Clear rating for ${esc(name)}">×</button>`:''}</div></div>`;
      }).join('')||'<small>Add family members in Settings to start rating.</small>'}
      </details>`;
  }
  function recordVote(button){
    const name=button.closest('[data-voter]').dataset.voter;
    const id=button.closest('[data-vote-id]').dataset.voteId;
    const recipe=state.recipes.find(r=>r.id===id);
    if(!recipe||!voters().includes(name))return;
    const previous=recipe.ratings;
    const stars=Number(button.dataset.stars);
    recipe.ratings={...previous,[name]:stars};
    if(!stars)delete recipe.ratings[name];
    try{save();}catch(error){recipe.ratings=previous;return toast('Rating could not be saved.',error.message);}
    renderRecipes();renderPlan();
    toast(stars?name+' rated this '+stars+'/5':'Rating cleared',score(recipe));
  }
  const shelfStatus = r => r.trashedAt ? 'trash' : r.archived ? 'archive' : 'active';
  const minutes = r => Number(r.totalMinutes) || (Number(r.prepMinutes)||0)+(Number(r.cookMinutes)||0);
  const recoveryDays = r => Math.max(0, Math.ceil(30-(Date.now()-r.trashedAt)/86400000));

  function recipeArt(){
    try{return JSON.parse(localStorage.getItem('pantry-raccoon:recipe-zines:v1')||'{}')||{};}
    catch{return {};}
  }
  function sampleMeals(list){
    const copy=list.slice();
    for(let i=0;i<Math.min(3,copy.length);i++){
      const j=i+Math.floor(Math.random()*(copy.length-i));
      [copy[i],copy[j]]=[copy[j],copy[i]];
    }
    return copy.slice(0,3);
  }
  function matchingRecipes(root, query, status='active'){
    const words=query.toLowerCase().trim().split(/\s+/);
    const favorite=root.querySelector('[data-favorites]').checked;
    const limit=Number(root.querySelector('[data-time]').value);
    const byLikes=root.querySelector('[data-likes]').checked;
    const mode=root.querySelector('[data-browse]')?.value;
    const art=recipeArt(), last=new Map(), now=new Date(), today=dateKey(now);
    now.setDate(now.getDate()-21);
    const cutoff=dateKey(now);
    for(const [slot,meal] of Object.entries(state.plan)){
      const date=slot.slice(0,10),id=meal?.choice?.slice(7);
      if(meal?.choice?.startsWith('recipe:') && date<=today && date>(last.get(id)||''))last.set(id,date);
    }
    return state.recipes.filter(r=>{
      if(mode==='recent' && !last.has(r.id))return false;
      if(mode==='older' && last.get(r.id)>=cutoff)return false;
      if(mode==='art' && !art[r.id] || mode==='missing' && art[r.id])return false;
      if(mode?.startsWith?.('letter:') && !r.name.toUpperCase().startsWith(mode.slice(7)))return false;
      if(shelfStatus(r)!==status || (favorite&&!r.favorite))return false;
      if(limit && !(minutes(r)>0 && minutes(r)<=limit))return false;
      const fields=[r.name,r.createdBy,r.category,...(r.ingredients||[])].join(' ').toLowerCase();
      return words.every(word=>fields.includes(word));
    }).sort((a,b)=>(byLikes?likes(b)-likes(a):0)||
      (mode==='new' ? (Date.parse(b.createdAt)||0)-(Date.parse(a.createdAt)||0) :
       mode==='recent' ? last.get(b.id).localeCompare(last.get(a.id)) : 0)||Number(!!b.favorite)-Number(!!a.favorite)||a.name.localeCompare(b.name));
  }

  function recipeFilters(){
    return '<select aria-label="Browse recipes" data-browse><option value="">Browse all</option>'+
      '<option value="new">Newest first</option><option value="recent">Recently planned</option>'+
      '<option value="older">Not planned in 3 weeks</option><option value="art">Has zine</option><option value="missing">Needs zine</option>'+
      '<optgroup label="Jump to letter">'+Array.from('ABCDEFGHIJKLMNOPQRSTUVWXYZ',l=>'<option value="letter:'+l+'">'+l+'</option>').join('')+'</optgroup></select>'+
      '<label><input type="checkbox" data-favorites> ★ Favorites</label>'+
      '<label><input type="checkbox" data-likes> Most 4–5★ votes first</label>'+
      '<select aria-label="Total time" data-time><option value="">Any time</option>'+
      [15,30,45,60].map(n=>'<option value="'+n+'">'+n+' min or less</option>').join('')+'</select>';
  }

  function recipeActions(r){
    const status=shelfStatus(r);
    const days=r.trashedAt?recoveryDays(r):0;
    return `<div class="recipe-controls" data-manage="${esc(r.id)}">
      ${status==='active'?`<button data-action="favorite" aria-pressed="${!!r.favorite}">${r.favorite?'★ Favorite':'☆ Favorite'}</button>`:''}
      <details><summary aria-label="Manage ${esc(r.name)}">••• Manage</summary>
      ${status==='active'?'<button data-action="schedule">Add to plan</button><button data-action="duplicate">Duplicate</button><button data-action="archive">Archive</button>':'<button data-action="restore">Restore to recipes</button>'}
      ${status!=='trash'?'<button class="danger" data-action="trash">Delete…</button>':
        days?`<small>Permanent deletion available in ${days} day${days===1?'':'s'}.</small>`:
        '<button class="danger" data-action="purge">Delete forever…</button>'}
      </details></div>`;
  }

  function manageRecipe(id,action){
    const r=state.recipes.find(item=>item.id===id);
    if(!r)return;
    if(action==='duplicate'){
      openRecipeForm({...r,id:'',name:r.name+' (copy)'});
      document.getElementById('recipeDialogTitle').textContent='Save a new copy';
      return;
    }
    if(action==='schedule'){
      const dialog=document.createElement('dialog');
      dialog.innerHTML='<div class="dialog-card"><h2>'+esc(r.name)+'</h2><label>Date<input type="date" required></label><label>Meal<select></select></label><div class="button-row"><button class="primary">Add to plan</button><button class="secondary">Cancel</button></div></div>';
      document.body.append(dialog);
      const date=dialog.querySelector('input'), kind=dialog.querySelector('select');
      date.value=selectedPlanDay||dateKey(new Date());
      date.onchange=()=>{
        const meals=date.value?mealsForDay(new Date(date.value+'T12:00:00')):[];
        kind.innerHTML=meals.map(m=>'<option>'+esc(m)+'</option>').join('')||'<option value="">No meals enabled</option>';
        dialog.querySelector('.primary').disabled=!meals.length;
      };
      date.onchange();
      dialog.onclose=()=>dialog.remove();
      dialog.querySelector('.secondary').onclick=()=>dialog.close();
      dialog.querySelector('.primary').onclick=()=>{
        if(!date.reportValidity()||!kind.value)return;
        if(!state.recipes.some(item=>item.id===id && shelfStatus(item)==='active'))return dialog.close();
        const old=state.plan[date.value+':'+kind.value];
        if(old?.choice&&!confirm('Replace the planned '+kind.value+' on '+date.value+'?'))return;
        changePlan({dataset:{planChoice:date.value,planKind:kind.value},value:'recipe:'+id},'choice');
        dialog.close();toast('Added to '+kind.value,date.value);
      };
      dialog.showModal();return;
    }
    const slots=Object.entries(state.plan).filter(([,slot])=>slot?.choice==='recipe:'+id);
    const upcoming=slots.filter(([key])=>key.slice(0,10)>=dateKey(new Date())).map(([key])=>key.replace(':',' ')).sort();
    const warning=upcoming.length?'\nScheduled meals will stay on the plan: '+upcoming.join(', '):'';
    const old=state.recipes;
    const updated={...r};
    const zineKey='pantry-raccoon:recipe-zines:v1';
    let priorZines;
    try{
      if(action==='favorite')updated.favorite=!r.favorite;
      else if(action==='archive')updated.archived=true;
      else if(action==='restore'){delete updated.trashedAt;delete updated.archived;}
      else if(action==='trash'){
        if(!confirm('Move “'+r.name+'” to household Trash? Everyone can restore it. Permanent deletion requires another confirmation after 30 days.'+warning))return;
        updated.trashedAt=Date.now();
      }else if(action==='purge'){
        if(!r.trashedAt||recoveryDays(r))return;
        if(upcoming.length)return alert('Replace these scheduled meals before deleting: '+upcoming.join(', '));
        if(!confirm('Permanently delete “'+r.name+'” and its zine link for everyone? Only past meal names will remain. This cannot be undone.'))return;
        priorZines=localStorage.getItem(zineKey);
        const zines=JSON.parse(priorZines||'{}');
        if(zines[id]){delete zines[id];localStorage.setItem(zineKey,JSON.stringify(zines));}
        for(const [,slot] of slots)slot.pastRecipeName=r.name;
        state.recipes=old.filter(item=>item!==r);
      }else return;
      if(action!=='purge')state.recipes=old.map(item=>item===r?updated:item);
      save();
    }catch(error){
      state.recipes=old;
      if(priorZines)localStorage.setItem(zineKey,priorZines);
      state=load();
      return toast('Could not save changes.',error.message);
    }
    if(action==='purge'){
      window.PanCoonZineStore?.remove(id).catch(console.error);
      window.dispatchEvent(new Event('pancoon:plan-updated'));
    }
    renderRecipes();renderPlan();renderGrocery();
    toast(({favorite:updated.favorite?'Added to favorites':'Removed from favorites',archive:'Moved to Archive',restore:'Restored to recipes',trash:'Moved to Trash',purge:'Deleted'})[action],r.name);
  }

  function setupRecipeTools(){
    const search=document.getElementById('recipeSearch');
    search.placeholder='Search names or ingredients…';
    search.setAttribute('aria-label','Search recipes by name or ingredient');
    document.getElementById('recipeShelf').insertAdjacentHTML('beforebegin',
      '<div class="recipe-filters" id="shelfFilters"><select id="shelfStatus" aria-label="Recipe collection"><option value="active">All recipes</option><option value="archive">Archive</option><option value="trash">Trash</option></select>'+recipeFilters()+'<button id="toggleList" aria-pressed="false">Compact list</button><button id="shuffleShelf">🎲 Surprise me</button><button id="allMatches" hidden>Show all matches</button></div>');
    document.getElementById('allMatches').onclick=()=>renderRecipes();
    const shelf=document.getElementById('recipeShelf');
    document.getElementById('toggleList').onclick=e=>{
      const active=shelf.classList.toggle('compact');
      e.currentTarget.setAttribute('aria-pressed',String(active));
      e.currentTarget.textContent=active?'Show grid':'Compact list';
    };
    document.getElementById('shuffleShelf').onclick=()=>renderRecipes(true);
    document.getElementById('shelfFilters').onchange=e=>{
      if(e.target.id==='shelfStatus'){document.querySelector('#shelfFilters [data-browse]').value='';search.value='';document.querySelector('#shelfFilters [data-time]').value='';document.querySelector('#shelfFilters [data-favorites]').checked=false;}
      renderRecipes();
    };
    document.getElementById('recipeShelf').addEventListener('click',e=>{
      const button=e.target.closest('[data-action]');
      if(button)manageRecipe(button.closest('[data-manage]').dataset.manage,button.dataset.action);
    });

    document.addEventListener('click',event=>{
      const button=event.target.closest('[data-stars]');
      if(button)recordVote(button);
    });
    const dialog=document.createElement('dialog');
    dialog.id='mealPicker';
    dialog.setAttribute('aria-labelledby','pickerTitle');
    dialog.innerHTML=`<div class="dialog-card"><button class="dialog-close" aria-label="Close">×</button>
      <h2 id="pickerTitle"></h2>
      <input type="search" autofocus aria-label="Search recipes" placeholder="Try chicken, naan or dill…">
      <details class="picker-options"><summary>Filters &amp; sorting</summary><div class="recipe-filters">${recipeFilters()}</div></details>
      <div class="real-life"><button data-reset hidden>All matches</button><button data-shuffle>🎲 Surprise me</button><button data-choice="custom:">Custom meal</button>${[...SPECIALS,{name:'Clear meal',id:''}].map(s=>`<button data-choice="${esc(s.id)}">${esc(s.name)}</button>`).join('')}</div>
      <small role="status"></small><div class="meal-results"></div></div>`;
    document.body.append(dialog);
    const query=dialog.querySelector('input');
    let target,previous;
    function showMatches(shuffle=false){
      const matches=matchingRecipes(dialog,query.value),art=recipeArt();
      const list=shuffle===true?sampleMeals(matches):matches;
      dialog.querySelector('[data-reset]').hidden=shuffle!==true;
      dialog.querySelector('[data-shuffle]').textContent=shuffle===true?'🎲 Shuffle again':'🎲 Surprise me';
      dialog.querySelector('.meal-results').scrollTop=0;
      dialog.querySelector('[role=status]').textContent=list.length?list.length+' matching recipe'+(list.length===1?'':'s'):'No matches. Try another ingredient or clear a filter.';
      dialog.querySelector('.meal-results').innerHTML=list.map(r=>
        `<button data-choice="recipe:${esc(r.id)}">${art[r.id]||r.sourceImageUrl?`<img src="${esc(art[r.id]||r.sourceImageUrl)}" alt="" loading="lazy">`:''}<span>${r.favorite?'★ ':''}${esc(r.name)}<small>${score(r)}</small></span><small>${minutes(r)?minutes(r)+' min':''} ›</small></button>`).join('');
    }
    dialog.oninput=showMatches;
    dialog.querySelector('[data-reset]').onclick=()=>showMatches();
    dialog.querySelector('[data-shuffle]').onclick=()=>showMatches(true);
    dialog.querySelector('.dialog-close').onclick=()=>dialog.close();
    document.getElementById('mealPlan').addEventListener('click',e=>{
      const control=e.target.closest('[data-plan-choice]');
      if(!control)return;
      target=control;
      previous=target.value;
      dialog.querySelector('h2').textContent='Choose '+target.dataset.planKind+' · '+target.dataset.planChoice;
      dialog.querySelector('.picker-options').open=false;
      query.value='';dialog.querySelector('[data-browse]').value='';
      dialog.querySelector('[data-time]').value='';
      dialog.querySelector('[data-favorites]').checked=false;
      dialog.querySelector('[data-likes]').checked=false;
      showMatches();dialog.showModal();
    });
    dialog.onclick=e=>{
      const option=e.target.closest('[data-choice]');
      if(!option)return;
      const {planChoice:day,planKind:kind}=target.dataset;
      let choice=option.dataset.choice;
      if(choice==='custom:'){
        const name=prompt('What’s on the menu?')?.trim();
        if(!name)return;
        choice+=name;
      }
      const current=state.plan[day+':'+kind]?.choice||'';
      const recipe=recipeForChoice(choice);
      if(current!==previous || (choice.startsWith('recipe:')&&(!recipe||shelfStatus(recipe)!=='active'))){
        dialog.close();return toast('Kitchen changed. Please choose again.');
      }
      dialog.close();
      const control=document.querySelector('[data-plan-choice="'+day+'"][data-plan-kind="'+kind+'"]');
      if(!control)return;
      control.value=choice;
      control.dispatchEvent(new Event('change',{bubbles:true}));
      document.querySelector('[data-plan-choice="'+day+'"][data-plan-kind="'+kind+'"]')?.focus();
    };
  }
  function cookOptions(selected=''){
    const savedNames=Object.values(state.plan).map(slot=>slot?.cook).filter(Boolean);
    const options=[...new Set(['Unassigned','Nobody',...planSettings().members,...savedNames,selected].filter(Boolean))];
    return options.map(name=>'<option '+(name===selected?'selected':'')+'>'+esc(name)+'</option>').join('');
  }

  function mealDisplay(day,kind){
    const slot=state.plan[`${day}:${kind}`]||{choice:'',cook:'Unassigned'};
    const recipe=recipeForChoice(slot.choice), special=specialForChoice(slot.choice);
    if(recipe){
      return `<div class="planned-meal">
        <div><span class="meal-kind">${kind}</span><strong>${esc(recipe.name)}</strong><small>${recipe.totalMinutes||'?'} min${kind==='dinner'&&slot.cook?` · ${esc(slot.cook)} cooking`:''}</small>${ratingsPanel(recipe)}</div>
        <div class="meal-actions"><button data-view-recipe="${esc(recipe.id)}">View</button><button data-print-recipe="${esc(recipe.id)}">Print</button></div>
      </div>`;
    }
    if(slot.pastRecipeName)return `<div class="planned-meal">${kind} · ${esc(slot.pastRecipeName)}</div>`;
    if(special) return `<div class="planned-meal special-display"><div><span class="meal-kind">${kind}</span><strong>${esc(special.name)}</strong><small>${esc(special.note)}</small></div></div>`;
    return `<div class="planned-meal empty-meal"><div><span class="meal-kind">${kind}</span><strong>Nothing planned yet</strong></div></div>`;
  }

  let selectedPlanDay = '';
  function renderPlan(){
    const dates=viewedWeekDates(),today=dateKey(new Date());
    const isCurrentWeek=dateKey(dates[0])===dateKey(weekDates()[0]);
    const days=dates.map(dateKey);
    if(!days.includes(selectedPlanDay))selectedPlanDay=days.includes(today)?today:days[0];
    const openVotes=new Set(Array.from(document.querySelectorAll('#mealPlan [data-vote-id][open]'),el=>el.dataset.voteId));
    const opened=Boolean(document.querySelector('#mealPlan .plan-edit[open]'));
    document.getElementById('weekRange').textContent=fmt(dates[0],{month:'short',day:'numeric'})+' – '+fmt(dates[6],{month:'short',day:'numeric',year:'numeric'});
    document.getElementById('weekStatus').textContent=isCurrentWeek?'This week':dates[0]<weekDates()[0]?'Past week · saved meal history':'Future week · ready to plan';
    document.getElementById('currentWeek').disabled=isCurrentWeek;
    const date=dates[days.indexOf(selectedPlanDay)], day=selectedPlanDay, kinds=mealsForDay(date);
    const tabs=dates.map(d=>{
      const key=dateKey(d), active=key===day;
      return '<button type="button" class="week-day-tab '+(active?'selected':'')+(key===today?' is-today':'')+'" data-select-plan-day="'+key+'" aria-pressed="'+active+'"><span>'+fmt(d,{weekday:'short'})+'</span><strong>'+d.getDate()+'</strong>'+(key===today?'<small>Today</small>':'<small>&nbsp;</small>')+'</button>';
    }).join('');
    const controls=kinds.map(kind=>{
      const slot=state.plan[day+':'+kind]||{choice:'',cook:'Unassigned'};
      const label=kind.charAt(0).toUpperCase()+kind.slice(1);
      const current=recipeForChoice(slot.choice)?.name||specialForChoice(slot.choice)?.name||slot.pastRecipeName;
      return `<div>${esc(label)}<button class="pick-meal" aria-label="Choose ${kind}" data-plan-choice="${day}" data-plan-kind="${kind}" value="${esc(slot.choice)}">${esc(current||'Choose '+kind+'…')} ⌕</button></div>`+
        '<label>'+esc(label)+' cook<select data-plan-cook="'+day+'" data-plan-kind="'+kind+'">'+cookOptions(slot.cook||'Unassigned')+'</select></label>';
    }).join('');
    const overview=dates.map(d=>{
      const key=dateKey(d), enabled=mealsForDay(d);
      const items=enabled.map(kind=>{
        const slot=state.plan[key+':'+kind]||{}, recipe=recipeForChoice(slot.choice), special=specialForChoice(slot.choice);
        return '<span class="week-overview-meal"><small>'+esc(kind)+'</small><strong>'+esc(recipe?.name||special?.name||slot.pastRecipeName||'Not planned')+'</strong>'+(slot.cook&&!['Unassigned','Nobody'].includes(slot.cook)?'<span class="week-overview-cook">'+esc(slot.cook)+'</span>':'')+'</span>';
      }).join('');
      return '<button type="button" class="week-overview-row '+(key===day?'selected':'')+'" data-select-plan-day="'+key+'" aria-pressed="'+(key===day)+'"><span class="week-overview-date"><strong>'+fmt(d,{weekday:'short'})+'</strong><small>'+fmt(d,{month:'short',day:'numeric'})+'</small></span><span class="week-overview-meals">'+(items||'<small>No meals configured</small>')+'</span><span class="week-chevron" aria-hidden="true">›</span></button>';
    }).join('');
    document.getElementById('mealPlan').innerHTML=
      '<div class="week-day-strip" aria-label="Choose a day">'+tabs+'</div>'+
      '<div class="week-layout"><article class="week-focus"><div class="week-focus-header"><div><p class="eyebrow">'+(day===today?'Today':'Selected day')+'</p><h3>'+fmt(date,{weekday:'long',month:'short',day:'numeric'})+'</h3></div></div>'+
      '<div class="day-meals">'+(kinds.map(kind=>mealDisplay(day,kind)).join('')||'<div class="empty-meal">No meals configured. Open Settings to choose some.</div>')+'</div>'+
      (controls?'<details class="plan-edit" data-day="'+day+'" '+(opened?'open':'')+'><summary>Edit this day</summary><div class="week-edit-fields">'+controls+'</div></details>':'')+
      '</article><section class="week-overview"><h3>At a glance</h3><p class="hint">Tap any day to view or change its meals.</p><div class="week-overview-list">'+overview+'</div></section></div>';
    document.querySelectorAll('#mealPlan [data-vote-id]').forEach(el=>{el.open=openVotes.has(el.dataset.voteId);});
    window.dispatchEvent(new Event('pancoon:week-changed'));
  }
  function renderRecipes(shuffle=false){
    let zines={};
    try{zines=JSON.parse(localStorage.getItem('pantry-raccoon:recipe-zines:v1')||'{}')||{};}catch(_){}
    const q=(document.getElementById('recipeSearch')?.value||'').trim().toLowerCase();
    const openVotes=new Set(Array.from(document.querySelectorAll('#recipeShelf [data-vote-id][open]'),el=>el.dataset.voteId));
    let list=matchingRecipes(document.getElementById('shelfFilters'),q,document.getElementById('shelfStatus').value);
    const dice=document.getElementById('shuffleShelf');
    document.getElementById('allMatches').hidden=shuffle!==true;
    dice.hidden=document.getElementById('shelfStatus').value!=='active';
    if(shuffle===true)list=sampleMeals(list);
    dice.textContent=shuffle===true?'🎲 Shuffle again':'🎲 Surprise me';
    document.getElementById('recipeShelf').innerHTML=list.length?list.map(r=>`<article class="recipe-card${zines[r.id]?' has-zine':''}">
      <div class="recipe-card-image">${(zines[r.id]||r.sourceImageUrl)?`<img src="${esc(zines[r.id]||r.sourceImageUrl)}" alt="${esc(r.name)} thumbnail" loading="lazy">`:'<span>🍲</span>'}</div>
      <div class="recipe-card-copy"><p class="eyebrow">${esc(r.category||'Recipe')}</p><h3>${esc(r.name)}</h3><p>${r.createdBy?`By ${esc(r.createdBy)} · `:''}${r.totalMinutes||'?'} min · ${(r.ingredients||[]).length} ingredients</p>
      ${recipeActions(r)}${r.trashedAt?'':ratingsPanel(r)}<div class="recipe-card-actions"><button data-view-recipe="${esc(r.id)}">View</button><button data-edit-recipe="${esc(r.id)}">Edit</button><button data-upload-zine="${esc(r.id)}">${zines[r.id]?'Replace zine':'Add zine'}</button><button data-print-recipe="${esc(r.id)}">Print</button><button data-email-recipe="${esc(r.id)}">Email</button>${r.url?`<a href="${esc(r.url)}" target="_blank" rel="noopener">Source</a>`:''}</div></div>
    </article>`).join(''):'<div class="empty">No recipes match.</div>';
    document.querySelectorAll('#recipeShelf [data-vote-id]').forEach(el=>{el.open=openVotes.has(el.dataset.voteId);});
    window.dispatchEvent(new Event('pancoon:shelf-rendered'));
  }

  function openRecipeForm(recipe=null){
    const f=document.getElementById('recipeForm'); f.reset();
    f.elements.id.value=recipe?.id||''; f.elements.name.value=recipe?.name||''; f.elements.createdBy.value=recipe?.createdBy||'';
    f.elements.prepMinutes.value=recipe?.prepMinutes||0; f.elements.cookMinutes.value=recipe?.cookMinutes||0; f.elements.servings.value=recipe?.servings||'';
    f.elements.url.value=recipe?.url||''; f.elements.ingredients.value=(recipe?.ingredients||[]).join('\n'); f.elements.instructions.value=(recipe?.instructions||[]).join('\n'); f.elements.notes.value=recipe?.notes||'';
    document.getElementById('recipeDialogTitle').textContent=recipe?`Edit ${recipe.name}`:'Add family recipe'; document.getElementById('recipeDialog').showModal();
  }
  async function saveRecipeForm(form){
    if(form.dataset.saving==='true')return;
    const submit=form.querySelector('[type="submit"]'), previousLabel=submit?.textContent||'Save recipe';
    form.dataset.saving='true';
    if(submit){submit.disabled=true;submit.textContent='Saving recipe & zine…';}
    const notice=document.getElementById('recipeZineFieldStatus');
    const oldKitchen=localStorage.getItem(STORAGE_KEY);
    const oldZinesRaw=localStorage.getItem('pantry-raccoon:recipe-zines:v1');
    try{
      const existing=state.recipes.find(r=>r.id===form.elements.id.value);
      const id=existing?.id||uid();
      const file=form.elements.zineUpload?.files?.[0]||null;
      const removeZine=Boolean(form.elements.zineRemove?.checked);
      const newPath=String(form.elements.zineAsset?.value||'').trim();
      const store=window.PanCoonZineStore;
      let zines={};
      try{zines=JSON.parse(oldZinesRaw||'{}')||{};}catch(_){zines={};}
      const previousZine=zines[id]||'';
      let nextZine=previousZine;

      if(file){
        if(!store)throw new Error('Image storage is not available. Reload the app and try again.');
        if(notice)notice.textContent='Saving and verifying '+file.name+'…';
        nextZine=await store.put(id,file);
        // The record must be retrievable after IndexedDB transaction completion.
        await store.resolve(nextZine);
      }else if(removeZine){
        nextZine='';
      }else if(newPath){
        nextZine=/^https?:\/\//i.test(newPath)||newPath.startsWith('/')||newPath.startsWith('pancoon-private://')||newPath.startsWith('pancoon-shared://')
          ?newPath :newPath.startsWith('assets/')?'/'+newPath:'/assets/'+newPath;
      }

      const recipe={...(existing||{}),id,name:form.elements.name.value.trim(),createdBy:form.elements.createdBy.value.trim(),category:existing?.category||'Dinner',
        prepMinutes:Number(form.elements.prepMinutes.value)||0,cookMinutes:Number(form.elements.cookMinutes.value)||0,servings:form.elements.servings.value.trim(),url:form.elements.url.value.trim(),
        ingredients:lines(form.elements.ingredients.value),instructions:lines(form.elements.instructions.value),notes:form.elements.notes.value.trim(),updatedAt:new Date().toISOString(),createdAt:existing?.createdAt||new Date().toISOString()};
      recipe.totalMinutes=recipe.prepMinutes+recipe.cookMinutes||existing?.totalMinutes||0;
      state.recipes=[recipe,...state.recipes.filter(r=>r.id!==recipe.id)];
      save();
      if(nextZine!==previousZine){
        if(nextZine)zines[id]=nextZine;else delete zines[id];
        localStorage.setItem('pantry-raccoon:recipe-zines:v1',JSON.stringify(zines));
      }

      // Retire old blobs only after the recipe and new zine reference are safely saved.
      if(store?.isLocal(previousZine)&&!store.isLocal(nextZine)){
        try{await store.remove(id);}catch(error){console.warn('Old zine cleanup deferred:',error);}
      }
      form.closest('dialog').close();
      renderRecipes();renderPlan();renderGrocery();
      window.dispatchEvent(new CustomEvent('pancoon:zine-changed',{detail:{recipeId:id}}));
      toast(file?'Recipe and zine saved.':'Recipe saved.',recipe.name);
    }catch(error){
      // If a storage write fails, preserve the user's pre-save recipe collection.
      try{
        if(oldKitchen!==null)localStorage.setItem(STORAGE_KEY,oldKitchen);
        if(oldZinesRaw!==null)localStorage.setItem('pantry-raccoon:recipe-zines:v1',oldZinesRaw);
        state=load();
      }catch(_){}
      const msg=error?.message||'The image could not be saved.';
      if(notice){notice.textContent='Save failed: '+msg;notice.setAttribute('role','alert');}
      toast('Save failed.',msg);
      console.error('PanCoon recipe/zine save:',error);
    }finally{
      delete form.dataset.saving;
      if(submit){submit.disabled=false;submit.textContent=previousLabel;}
    }
  }
  function viewRecipe(recipe){
    if(!recipe)return;
    document.getElementById('recipeView').classList.remove('zine-primary-view');
    document.getElementById('recipeView').innerHTML=`<button type="button" class="dialog-close" data-close-view>×</button><p class="eyebrow">${esc(recipe.category||'Recipe')}</p><h2>${esc(recipe.name)}</h2><p>${recipe.createdBy?`By ${esc(recipe.createdBy)} · `:''}${recipe.servings?`Serves ${esc(recipe.servings)} · `:''}${recipe.totalMinutes||'?'} minutes</p>
      <div class="recipe-columns"><section><h3>Ingredients</h3><ul>${(recipe.ingredients||[]).map(v=>`<li>${esc(v)}</li>`).join('')}</ul></section><section><h3>Instructions</h3><ol>${(recipe.instructions||[]).map(v=>`<li>${esc(v)}</li>`).join('')}</ol></section></div>
      ${recipe.notes?`<p><strong>Notes:</strong> ${esc(recipe.notes)}</p>`:''}<div class="button-row recipe-view-actions"><button class="primary" data-print-recipe="${esc(recipe.id)}">Print</button><button class="secondary" data-email-recipe="${esc(recipe.id)}">Email</button>${recipe.url?`<a class="secondary" href="${esc(recipe.url)}" target="_blank" rel="noopener">Original recipe</a>`:''}</div>`;
    const dialog=document.getElementById('recipeViewDialog'); if(!dialog.open)dialog.showModal();
  }
  function printRecipe(recipe){ if(!recipe)return; viewRecipe(recipe); document.body.classList.add('pancoon-print-recipe'); window.addEventListener('afterprint',()=>document.body.classList.remove('pancoon-print-recipe'),{once:true}); window.print(); setTimeout(()=>document.body.classList.remove('pancoon-print-recipe'),60000); }
  function emailRecipe(recipe){ if(!recipe)return; const body=[recipe.name,'',...(recipe.ingredients||[]).map(v=>`• ${v}`),'','Instructions',...(recipe.instructions||[]).map((v,i)=>`${i+1}. ${v}`),recipe.url?`Source: ${recipe.url}`:''].join('\n'); location.href=`mailto:?subject=${encodeURIComponent(`Recipe: ${recipe.name}`)}&body=${encodeURIComponent(body)}`; }

  async function importRecipe(form){
    const input=form.elements.recipeUrl,status=document.getElementById('importStatus'),button=form.querySelector('button[type="submit"]');
    let url; try{url=new URL(input.value.trim());if(url.protocol!=='https:')throw new Error();}catch{toast('Paste a full HTTPS recipe link.');return;}
    button.disabled=true; button.textContent='Reading recipe…'; status.textContent='The raccoon is checking the recipe card…';
    try{
      const response=await fetch(`/api/recipe-context?url=${encodeURIComponent(url.href)}`,{cache:'no-store'}), data=await response.json().catch(()=>({}));
      if(!response.ok) throw new Error(data.error||'Recipe import failed.');
      const existing=state.recipes.find(r=>r.url===data.sourceUrl||r.url===url.href);
      const recipe={...(existing||{}),id:existing?.id||uid(),name:data.name||url.hostname,createdBy:existing?.createdBy||'',category:form.elements.category.value||'Dinner',prepMinutes:Number(data.prepMinutes)||0,cookMinutes:Number(data.cookMinutes)||0,totalMinutes:Number(data.totalMinutes)||Number(data.prepMinutes||0)+Number(data.cookMinutes||0),servings:data.servings||'',ingredients:Array.isArray(data.ingredients)?data.ingredients:[],instructions:Array.isArray(data.instructions)?data.instructions:[],sourceImageUrl:data.imageUrl||'',url:data.sourceUrl||url.href,notes:existing?.notes||'',createdAt:existing?.createdAt||new Date().toISOString(),updatedAt:new Date().toISOString()};
      state.recipes=[recipe,...state.recipes.filter(r=>r.id!==recipe.id)]; save(); input.value=''; renderRecipes(); renderPlan(); renderGrocery(); status.textContent=`Saved ${recipe.name} with ${recipe.ingredients.length} ingredients.`; toast('Recipe created from URL.',recipe.name);
    }catch(error){status.textContent=error.message||'The recipe site could not be read.';toast('Recipe import failed.',status.textContent);}
    finally{button.disabled=false;button.textContent='Create recipe from URL';}
  }

  function statusLabel(v){ return STATUS_OPTIONS.find(x=>x.value===v)?.label||v; }
  function renderInventory(kind){
    const cfg=INVENTORY_CONFIG[kind], target=document.getElementById(`${kind}List`), list=state.inventories[kind]||[];
    const groups=cfg.categories.map(cat=>({cat,items:list.filter(x=>(x.category||'Other')===cat).sort((a,b)=>a.name.localeCompare(b.name))})).filter(g=>g.items.length);
    target.innerHTML=groups.length?groups.map(g=>`<section class="inventory-group"><h3>${esc(g.cat)} <span>${g.items.length}</span></h3><div class="inventory-grid">${g.items.map(item=>`<article class="inventory-item">
      <div><strong>${esc(item.name)}</strong><small>${esc(item.quantity||'Quantity not set')}${kind==='freezer'?` · ${esc(item.location||'Upstairs')}`:''}</small></div>
      <span class="status ${esc(item.status)}">${esc(statusLabel(item.status))}</span>
      <div class="inventory-actions">${STATUS_OPTIONS.map(s=>`<button data-inventory-status="${esc(item.id)}" data-inventory-kind="${kind}" data-status="${s.value}">${esc(s.label)}</button>`).join('')}<button data-remove-inventory="${esc(item.id)}" data-inventory-kind="${kind}">Remove</button></div>
    </article>`).join('')}</div></section>`).join(''):`<div class="empty">Nothing tracked in ${esc(cfg.label.toLowerCase())} yet.</div>`;
  }
  function renderAllInventory(){ Object.keys(INVENTORY_CONFIG).forEach(renderInventory); }
  function inventoryFormOptions(){
    document.querySelectorAll('[data-inventory-form]').forEach(form=>{
      const kind=form.dataset.inventoryForm,cfg=INVENTORY_CONFIG[kind];
      form.elements.category.innerHTML=cfg.categories.map(c=>`<option>${esc(c)}</option>`).join('');
      form.elements.status.innerHTML=STATUS_OPTIONS.map(s=>`<option value="${s.value}">${esc(s.label)}</option>`).join('');
      if(form.elements.location) form.elements.location.innerHTML=cfg.locations.map(l=>`<option>${esc(l)}</option>`).join('');
    });
  }

  function stripQty(value){ return String(value||'').toLowerCase().normalize('NFKD').replace(/\([^)]*\)/g,' ').replace(/\b\d+(?:\s+\d+\/\d+|[./]\d+)?\b/g,' ').replace(/\b(cups?|tablespoons?|tbsp|teaspoons?|tsp|ounces?|oz|pounds?|lbs?|grams?|kg|ml|cloves?|cans?|packages?|jars?|bottles?|containers?|bunches?|heads?|stalks?|sprigs?|slices?|pieces?|pinches?|dashes?)\b/g,' ').replace(/[^a-z0-9\s-]/g,' ').replace(/\s+/g,' ').trim(); }
  function ingredientIdentity(value){
    const raw=String(value||'').toLowerCase(), stripped=stripQty(raw);
    if(/\btomato paste\b/.test(raw))return{key:'tomato paste',name:'Tomato Paste'};
    if(/\bcrushed tomatoes?\b/.test(raw))return{key:'crushed tomatoes',name:'Crushed Tomatoes'};
    if(/\bdiced tomatoes?\b/.test(raw)&&/\b(can|canned|oz)\b/.test(raw))return{key:'diced canned tomatoes',name:'Diced Canned Tomatoes'};
    if(/\btomato sauce\b/.test(raw))return{key:'tomato sauce',name:'Tomato Sauce'};
    if(/\broma tomatoes?\b/.test(raw))return{key:'roma tomatoes',name:'Roma Tomatoes'};
    if(/\btomatoes?\b/.test(raw))return{key:'fresh tomatoes',name:'Fresh Tomatoes'};
    if(/\bshredded carrots?\b/.test(raw))return{key:'shredded carrots',name:'Shredded Carrots'};
    if(/\bdiced carrots?\b/.test(raw))return{key:'diced carrots',name:'Diced Carrots'};
    if(/\bcarrots?\b/.test(raw))return{key:'carrots',name:'Carrots'};
    let key=stripped.replace(/\b(to taste|for serving|plus more|optional|drained|warmed|finely|thinly)\b/g,' ').replace(/\b(cut into|chopped|sliced|minced|diced|shredded|divided|softened|melted|cooked|uncooked|boneless|skinless|large|small|medium)\b/g,' ').replace(/\s+/g,' ').trim();
    [['scallions','green onion'],['garbanzo beans','chickpeas'],['chicken breasts','chicken breast'],['chicken cutlets','chicken breast'],['panko','breadcrumbs']].forEach(([a,b])=>key=key.replace(new RegExp(`\\b${a}\\b`,'g'),b));
    return{key,name:key.replace(/\b\w/g,c=>c.toUpperCase())};
  }
  function canonical(v){return ingredientIdentity(v).key;}
  function groceryCategory(line){
    const t=canonical(line),raw=String(line||'').toLowerCase();
    if(/tomato paste|crushed tomatoes|diced canned tomatoes|tomato sauce|peppadew|tahini|bouillon|broth|stock/.test(t))return'Pantry';
    if(/apple|avocado|banana|berry|broccoli|cabbage|carrot|celery|cilantro|corn|cucumber|garlic|greens|herb|lemon|lime|lettuce|mango|mushroom|onion|orange|peach|pepper|potato|spinach|fresh tomato|roma tomato|zucchini|parsley/.test(t))return'Produce';
    if(/chicken|beef|steak|pork|turkey|sausage|bacon|fish|salmon|shrimp|tuna|taco protein/.test(t))return'Meat & Seafood';
    if(/cheese|parmesan|milk|cream|butter|yogurt|egg/.test(t))return'Dairy & Refrigerated';
    if(/frozen|freezer|ice cream/.test(raw)||/frozen|freezer/.test(t))return'Frozen';
    if(/bread|bun|pita|tortilla|taco shell|baguette|bagel/.test(t))return'Bakery & Bread';
    if(/rice|pasta|noodle|flour|breadcrumbs|sugar|oil|vinegar|sauce|dressing|mustard|mayo|spice|seasoning|cumin|cardamom|turmeric|cinnamon|thyme|bay leaves|beans|nuts|seeds|salt/.test(t))return'Pantry';
    return'Other';
  }
  function inventoryMatch(key){
    for(const kind of Object.keys(INVENTORY_CONFIG)){
      const found=(state.inventories[kind]||[]).find(item=>{const k=canonical(item.name);return k===key||k.includes(key)||key.includes(k);});
      if(found)return{...found,kind};
    }
    return null;
  }
  function plannedMealEntries(){
    const entries=[]; for(const date of viewedWeekDates()){const day=dateKey(date);for(const kind of mealsForDay(date)){const recipe=recipeForChoice(state.plan[`${day}:${kind}`]?.choice);if(recipe)entries.push({date,kind,recipe});}} return entries;
  }
  function review(){state.groceryReview[weekKey()]||={};return state.groceryReview[weekKey()];}
  function dismissed(){state.groceryDismissed[weekKey()]||={};return state.groceryDismissed[weekKey()];}
  function groceryModel(){
    const map=new Map();
    for(const {date,kind,recipe} of plannedMealEntries()){
      for(const line of recipe.ingredients||[]){
        const identity=ingredientIdentity(line),key=identity.key||stripQty(line)||line.toLowerCase(); if(!key)continue;
        const item=map.get(key)||{key,name:identity.name||key,requirements:[],recipes:new Set(),category:groceryCategory(line),extraId:null};
        if(!item.requirements.includes(line))item.requirements.push(line); item.recipes.add(`${recipe.name} (${fmt(date,{weekday:'short'})} ${kind})`); map.set(key,item);
      }
    }
    for(const extra of state.groceryExtras){
      const key=`extra:${extra.id}`;
      map.set(key,{key,name:extra.name,requirements:[extra.name],recipes:new Set(['Added manually']),category:groceryCategory(extra.name),extraId:extra.id});
    }
    return [...map.values()].map(item=>{const inv=inventoryMatch(item.extraId?canonical(item.name):item.key);return{...item,inventory:inv,inventoryStatus:inv?.status||'need'};});
  }

  function renderGrocery(){
    const dates=viewedWeekDates();
    const groceryWeek=document.getElementById('groceryWeekRange');
    if(groceryWeek)groceryWeek.textContent='Shopping for '+fmt(dates[0],{month:'short',day:'numeric'})+' – '+fmt(dates[6],{month:'short',day:'numeric',year:'numeric'})+'. To change weeks, use the arrows in Plan.';
    const items=groceryModel(),r=review(),d=dismissed();
    const current=items.filter(i=>!d[i.key] && !r[i.key] && !['plenty','half'].includes(i.inventoryStatus));
    const completed=items.filter(i=>!d[i.key] && !!r[i.key]);
    const covered=items.filter(i=>['plenty','half'].includes(i.inventoryStatus)).length;
    document.getElementById('grocerySummary').innerHTML=`<span class="summary-chip">${current.length} to buy</span><span class="summary-chip">${completed.length} completed</span><span class="summary-chip">${covered} already covered</span>`;
    document.getElementById('groceryList').innerHTML=renderGroceryGroups(current,false);
    document.getElementById('groceryCompleted').innerHTML=completed.length?`<div class="completed-heading"><h3>Ordered / Completed</h3><button class="secondary small-button" id="clearCompleted">Clear completed</button></div>${renderGroceryGroups(completed,true)}`:'';
  }
  function renderGroceryGroups(items,done){
    const groups=GROCERY_CATEGORIES.map(cat=>({cat,items:items.filter(i=>i.category===cat)})).filter(g=>g.items.length);
    return groups.length?groups.map(g=>`<section class="grocery-group ${done?'completed-group':''}"><h3>${g.cat}</h3>${g.items.map(item=>`<label class="grocery-item ${done?'checked':''}">
      <input type="checkbox" data-grocery-check="${esc(item.key)}" ${done?'checked':''}><span><strong>${esc(item.name)}</strong><small>${esc(item.requirements.join(' + '))}</small></span><span class="grocery-source">${esc([...item.recipes].join(' · '))}</span>
      ${item.extraId&&!done?`<button type="button" class="squirrel-button" data-queue-squirrel="${esc(item.extraId)}">Send to Squirrels</button>`:''}
    </label>`).join('')}</section>`).join(''):'<div class="empty">Nothing waiting to be bought. Tiny raccoon victory. 🦝</div>';
  }
  function clearCompleted(){
    const r=review(),d=dismissed();
    for(const item of groceryModel().filter(i=>r[i.key])){
      if(item.extraId) state.groceryExtras=state.groceryExtras.filter(x=>x.id!==item.extraId);
      else d[item.key]=true;
      delete r[item.key];
    }
    save();renderGrocery();toast('Completed groceries cleared.','Add forgotten items anytime this week.');
  }
  function copyGrocery(){
    const r=review(),d=dismissed();
    const need=groceryModel().filter(i=>!d[i.key]&&!r[i.key]&&!['plenty','half'].includes(i.inventoryStatus));
    const text=GROCERY_CATEGORIES.flatMap(cat=>{const list=need.filter(i=>i.category===cat);return list.length?[cat.toUpperCase(),...list.map(i=>`☐ ${i.requirements.join(' + ')}`),'']:[];}).join('\n').trim()||'Nothing left to buy.';
    navigator.clipboard.writeText(text).then(()=>toast('Shopping list copied.')).catch(()=>toast('Copy did not work.','The list is still visible.'));
  }
  function queueForSquirrels(extraId){
    const extra=state.groceryExtras.find(x=>x.id===extraId); if(!extra)return;
    if(!state.squirrelQueue.some(x=>x.extraId===extraId)) state.squirrelQueue.push({id:uid(),extraId,name:extra.name,createdAt:new Date().toISOString(),status:'waiting-for-mts-bridge'});
    save();toast('Queued for Manage the Squirrels.','The PanCoon side is ready; the MTS receiving bridge is next.');
  }

  function changePlan(select,type){
    const day=type==='choice'?select.dataset.planChoice:select.dataset.planCook,kind=select.dataset.planKind||'dinner',key=`${day}:${kind}`;
    state.plan[key]||={choice:'',cook:'Unassigned'};
    if(type==='choice'){delete state.plan[key].pastRecipeName;state.plan[key].choice=select.value;}else state.plan[key].cook=select.value;
    save();renderPlan();renderGrocery();
    window.dispatchEvent(new Event('pancoon:plan-updated'));
  }

  // Read-only meal schedule for the selected planning week.
  window.PanCoonMealCalendar = Object.freeze({
    snapshot(){
      let zines={};
      try{zines=JSON.parse(localStorage.getItem('pantry-raccoon:recipe-zines:v1')||'{}')||{};}catch(_){}
      const dates=viewedWeekDates(),rows=[];
      for(const date of dates){
        const day=dateKey(date),enabled=mealsForDay(date);
        for(const kind of ['breakfast','lunch','dinner']){
          const slot=state.plan[day+':'+kind]||{};
          const choice=enabled.includes(kind)?(slot.choice||''):'';
          const recipe=recipeForChoice(choice),special=specialForChoice(choice);
          rows.push({date:day,kind,choice,name:recipe?.name||special?.name||(choice&&slot.pastRecipeName)||'',
            recipeId:recipe?.id||'',cook:slot.cook||'Unassigned',hasZine:Boolean(recipe&&zines[recipe.id])});
        }
      }
      return {startDate:dateKey(dates[0]),endDate:dateKey(dates[6]),rows};
    }
  });

  let linkedRecipeOpened=false;
  function openLinkedRecipe(){
    if(linkedRecipeOpened)return;
    const params=new URLSearchParams(location.search);
    const zineId=params.get('zine'),recipeId=params.get('recipe'),target=zineId||recipeId;
    if(!target||target.length>250)return;
    const recipe=state.recipes.find(r=>r.id===target);
    if(zineId){
      // A cached recipe can arrive before its artwork or the deferred viewer.
      // Keep the request pending until the zine itself opens.
      const notice=document.getElementById('linkedZineStatus');
      if(notice && (location.hash!=='#recipes' || document.getElementById('recipeViewDialog').open)){
        notice.remove();
        linkedRecipeOpened=true;
        return;
      }
      if(!notice)route('recipes');
      if(recipe && window.PanCoonZineViewer?.open(zineId)){
        linkedRecipeOpened=true;
        notice?.remove();
        return;
      }
      const status=notice||document.createElement('p');
      status.id='linkedZineStatus';
      status.setAttribute('role','status');
      status.textContent=window.PanCoonAccess?.status().connected
        ? 'This zine is unavailable in the current kitchen.'
        : 'Waiting for the printable zine. Check that you’re connected to your shared kitchen.';
      if(!notice)document.getElementById('recipeShelf').before(status);
      return;
    }
    if(!recipe)return;
    linkedRecipeOpened=true;
    route('recipes');
    viewRecipe(recipe);
  }

  // Allows verified household records to refresh the current UI without erasing the open browser session.
  window.PanCoonReloadFromStorage = function(){
    const previousPlan=JSON.stringify(state.plan||{});
    state=load();
    renderPlan();renderRecipes();renderAllInventory();renderGrocery();
    if(previousPlan!==JSON.stringify(state.plan||{}))
      window.dispatchEvent(new Event('pancoon:plan-updated'));
    openLinkedRecipe();
  };

  function start(){
    initializeKitchen(); setupRecipeTools(); inventoryFormOptions(); renderPlan();renderRecipes();renderAllInventory();renderGrocery();route((location.hash||'#plan').slice(1));
    window.addEventListener('pancoon:cloud-connected',openLinkedRecipe);
    window.addEventListener('pancoon:cloud-refresh',openLinkedRecipe);
    window.addEventListener('pancoon:zine-changed',openLinkedRecipe);
    if(document.readyState!=='complete')window.addEventListener('DOMContentLoaded',openLinkedRecipe,{once:true});
    setTimeout(openLinkedRecipe,0);
    window.addEventListener('pancoon:settings-changed',()=>{renderPlan();renderRecipes();renderGrocery();route((location.hash||'#plan').slice(1));});

    document.addEventListener('click',event=>{
      const weekButton=event.target.closest('[data-week-nav]');
      if(weekButton){
        event.preventDefault();
        if(weekButton.dataset.weekNav==='current')showCurrentWeek();
        else moveWeek(weekButton.dataset.weekNav==='previous'?-1:1);
        return;
      }
      const dayButton=event.target.closest('[data-select-plan-day]');
      if(dayButton){const fromOverview=dayButton.classList.contains('week-overview-row');if(dayButton.dataset.selectPlanDay!==selectedPlanDay){document.querySelector('#mealPlan .plan-edit[open]')?.removeAttribute('open');}selectedPlanDay=dayButton.dataset.selectPlanDay;renderPlan();if(fromOverview&&window.matchMedia('(max-width:760px)').matches)document.querySelector('.week-focus')?.scrollIntoView({behavior:'smooth',block:'start'});return;}
      const nav=event.target.closest('[data-route]'); if(nav){event.preventDefault();return route(nav.dataset.route);}
      if(event.target.closest('#quickRecipeButton,#manualRecipeButton'))return openRecipeForm();
      if(event.target.closest('[data-close-dialog]'))return document.getElementById('recipeDialog').close();
      if(event.target.closest('[data-close-view]'))return document.getElementById('recipeViewDialog').close();
      const vr=event.target.closest('[data-view-recipe]');if(vr)return viewRecipe(state.recipes.find(r=>r.id===vr.dataset.viewRecipe));
      const er=event.target.closest('[data-edit-recipe]');if(er)return openRecipeForm(state.recipes.find(r=>r.id===er.dataset.editRecipe));
      const pr=event.target.closest('[data-print-recipe]');if(pr)return printRecipe(state.recipes.find(r=>r.id===pr.dataset.printRecipe));
      const em=event.target.closest('[data-email-recipe]');if(em)return emailRecipe(state.recipes.find(r=>r.id===em.dataset.emailRecipe));
      if(event.target.closest('#copyGrocery'))return copyGrocery();
      if(event.target.closest('#clearCompleted'))return clearCompleted();
      const sq=event.target.closest('[data-queue-squirrel]');if(sq){event.preventDefault();return queueForSquirrels(sq.dataset.queueSquirrel);}
      const st=event.target.closest('[data-inventory-status]');if(st){const kind=st.dataset.inventoryKind,item=state.inventories[kind].find(x=>x.id===st.dataset.inventoryStatus);if(item){item.status=st.dataset.status;save();renderInventory(kind);renderGrocery();}return;}
      const rm=event.target.closest('[data-remove-inventory]');if(rm){const kind=rm.dataset.inventoryKind;state.inventories[kind]=state.inventories[kind].filter(x=>x.id!==rm.dataset.removeInventory);save();renderInventory(kind);renderGrocery();return;}
    });

    document.addEventListener('change',event=>{
      if(event.target.matches('[data-plan-choice]'))return changePlan(event.target,'choice');
      if(event.target.matches('[data-plan-cook]'))return changePlan(event.target,'cook');
      if(event.target.matches('[data-grocery-check]')){const r=review(),key=event.target.dataset.groceryCheck;if(event.target.checked)r[key]=true;else delete r[key];save();renderGrocery();}
    });

    document.getElementById('recipeForm').addEventListener('submit',e=>{e.preventDefault();saveRecipeForm(e.currentTarget);});
    document.getElementById('recipeImportForm').addEventListener('submit',e=>{e.preventDefault();importRecipe(e.currentTarget);});
    document.getElementById('recipeSearch').addEventListener('input',renderRecipes);

    document.querySelectorAll('[data-inventory-form]').forEach(form=>form.addEventListener('submit',e=>{
      e.preventDefault(); const f=e.currentTarget,kind=f.dataset.inventoryForm;
      state.inventories[kind].push({id:uid(),name:f.elements.name.value.trim(),quantity:f.elements.quantity.value.trim(),status:f.elements.status.value,category:f.elements.category.value,location:f.elements.location?.value||INVENTORY_CONFIG[kind].locations[0]});
      save();f.reset();inventoryFormOptions();renderInventory(kind);renderGrocery();f.elements.name.focus();toast(`${INVENTORY_CONFIG[kind].label} updated.`);
    }));

    document.getElementById('groceryExtraForm').addEventListener('submit',e=>{e.preventDefault();const f=e.currentTarget;state.groceryExtras.push({id:uid(),name:f.elements.name.value.trim(),createdAt:new Date().toISOString()});save();f.reset();renderGrocery();});
  }

  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',start,{once:true});else start();
})();


