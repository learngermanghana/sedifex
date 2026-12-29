const assert = require('node:assert/strict')
const test = require('node:test')
const records = {
  'stores/main': {name:'Main'},
  'stores/annex': {name:'Annex',parentStoreId:'main'},
  'stores/other': {},
  'teamMembers/boss': {uid:'boss',role:'owner',storeId:'main'},
  'teamMembers/staff': {uid:'staff',role:'staff',storeId:'annex',name:'Ama'},
  'sales/mine': {storeId:'annex',committedBy:'staff',total:18},
  'sales/theirs': {storeId:'annex',committedBy:'boss',cashierId:'staff',total:99},
  'sales/cross': {storeId:'other',committedBy:'staff',total:100},
  'stores/annex/cashOrders/r1': {storeId:'annex',sourceChannel:'quick_pay_cash',amount:10},
  'stores/annex/cashOrders/r2': {storeId:'annex',sourceChannel:'quick_pay_cash',amount:50},
  'staffQuickPay/annex/staffSales/r1': {staffUid:'staff',source:'cash'},
  'staffQuickPay/annex/staffSales/r3': {staffUid:'staff',source:'online'},
  'integrationOrders/r3': {storeId:'other',sourceChannel:'quick_pay_qr',amount:80},
}
function ref(path) {
  const data=records[path]
  return {id:path.split('/').pop(), exists:!!data, data:()=>data, get:async()=>snapshot(path), collection:n=>collection(path+'/'+n)}
}
const snapshot=path=>({...ref(path),get:k=>records[path]?.[k]})
function collection(path,docs=Object.keys(records).filter(k=>k.startsWith(path+'/')&&!k.slice(path.length+1).includes('/'))) {
  return {doc:id=>ref(path+'/'+id),orderBy(){return this},limit(){return this},
    where:(field,op,value)=>collection(path,docs.filter(k=>records[k][field]===value)),
    get:async()=>({docs:docs.map(snapshot)})}
}
const db={collection,getAll:async(...refs)=>Promise.all(refs.map(r=>r.get()))}
const moduleId=require.resolve('../lib/firestore')
require.cache[moduleId]={id:moduleId,filename:moduleId,loaded:true,exports:{
  defaultDb:db,admin:{firestore:{FieldPath:{documentId:()=> '__name__'}}}
}}
const {salesReportPage}=require('../lib/salesReport')
const read=(uid,source,storeId='annex')=>salesReportPage.run({storeId,source,role:'owner',uid:'boss'}, {auth:uid?{uid}:null})
test('caller cannot request owner scope or another store',async()=>{
  await assert.rejects(read(null,'sales'),{code:'unauthenticated'})
  await assert.rejects(read('staff','sales','main'),{code:'permission-denied'})
  await assert.rejects(read('boss','sales','other'),{code:'permission-denied'})
  await assert.rejects(read('boss','teamMembers'),{code:'invalid-argument'})
  const pos=await read('staff','sales')
  assert.equal(pos.owner,false)
  assert.deepEqual(pos.rows.map(r=>r.id),['mine'])
  assert.deepEqual((await read('staff','cashOrders')).rows.map(r=>r.id),['r1'])
  assert.deepEqual((await read('staff','integrationOrders')).rows,[])
})
test('parent owner sees the branch with both assigned and unassigned cash',async()=>{
  const result=await read('boss','sales')
  assert.equal(result.owner,true)
  assert.equal(result.branch,'Annex')
  assert.equal(result.rows.length,2)
  assert.deepEqual((await read('boss','cashOrders')).rows.map(r=>r.staff),['staff',''])
})
