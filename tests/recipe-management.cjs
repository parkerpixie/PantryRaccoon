const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const storage=new Map(),key='pantry-raccoon:v1';
const kitchen={recipes:[{id:'a',name:'Lemon naan',ingredients:['Dill'],totalMinutes:25},{id:'b',name:'Soup',ingredients:['Dill'],totalMinutes:45}],plan:{}};
storage.set(key,JSON.stringify(kitchen));
storage.set('pancoon:settings:v1',JSON.stringify({members:['A','B','C'],meals:['dinner']}));
const ctx={console,Event,window:{PanCoonHouseholdConfig:{enabled:true},dispatchEvent(){}},document:{readyState:'loading',addEventListener(){}},localStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)},confirm:()=>true,alert:()=>{}};
function inject(file,code){
 const src=fs.readFileSync(file,'utf8');
 vm.runInNewContext(src.slice(0,src.lastIndexOf('  if(document.readyState'))+code+'})();',ctx)
}
inject('app.js',`renderRecipes=renderPlan=renderGrocery=toast=()=>{};
Object.assign(window,{state,score,matchingRecipes,recordVote,manageRecipe,ratingsPanel,changePlan});`);
inject('pancoon-household-sync.js',`Object.assign(window,{flatLocal,mapToKitchen});`);
const {state,score,matchingRecipes,recordVote,manageRecipe,ratingsPanel,changePlan,flatLocal,mapToKitchen}=ctx.window;
const filters={querySelector:key=>({checked:key==='[data-likes]',value:30})};
const find=()=>matchingRecipes(filters,'dill');
assert.equal(find().length,1);
function rate(name,stars){
 recordVote({dataset:{stars},closest:q=>({dataset:{voter:name,voteId:'a'}})});
}
rate('A',3);rate('A',5);rate('B',4);rate('C',5);
assert.equal(score(find()[0]),'★ 4.7 · 3 votes');
assert.equal((ratingsPanel(find()[0]).match(/aria-pressed="true"/g)||[]).length,3);
const rows=new Map([...flatLocal()].map(([key,content])=>[key,{content}]));
assert.equal([...rows.keys()].filter(k=>k.includes('vote:')).length,3);
assert.equal(rows.get('["recipes","a"]').content.ratings,undefined);
for(const row of rows.values())if(row.content?.name==='B')row.content.stars=2;
assert.equal(score(mapToKitchen(rows).state.recipes[0]),'★ 4.0 · 3 votes');
rate('C',0);assert.equal(score(find()[0]),'★ 4.5 · 2 votes');
changePlan({dataset:{planChoice:'2099-01-01',planKind:'dinner'},value:'recipe:a'},'choice');
manageRecipe('a','favorite');assert(find()[0].favorite);
manageRecipe('a','archive');assert.equal(find().length,0);
manageRecipe('a','restore');manageRecipe('a','trash');assert.equal(find().length,0);
manageRecipe('a','purge');assert.equal(state.recipes.length,2);
manageRecipe('a','restore');assert.equal(score(find()[0]),'★ 4.5 · 2 votes');
manageRecipe('a','trash');state.recipes[0].trashedAt=1;
manageRecipe('a','purge');assert.equal(state.recipes.length,2);
state.plan['2001-01-01:dinner']=state.plan['2099-01-01:dinner'];delete state.plan['2099-01-01:dinner'];
manageRecipe('a','purge');assert.equal(state.plan['2001-01-01:dinner'].pastRecipeName,'Lemon naan');
assert.equal(state.recipes.length,1);
console.log('All assertions passed');
