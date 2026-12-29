// Run with node --experimental-strip-types --test tests/unifiedSales.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import {projectSale} from '../functions/src/salesProjection.ts'
import {joinBranch,totals,excelXml,inPeriod} from '../web/src/pages/reports/salesModel.ts'

const sale=(data,collection='integrationOrders',id='ref')=>projectSale(id,{amount:100,...data},collection)
const join=(rows,id='main')=>joinBranch(id,[{rows,branch:id,people:[{id:'staff',name:'Linda'}]}])
test('unpaid, pending cash and unverified attempts never inflate collected revenue',()=>{
  assert.equal(sale({paymentStatus:'unpaid'}).paid,0)
  assert.equal(sale({paymentStatus:'pending_cash'},'cashOrders').due,10000)
  assert.equal(sale({cashConfirmed:true},'cashOrders').cash,10000)
  assert.equal(sale({paymentStatus:'paid',requireVerifiedOnlinePayment:true}),null)
  assert.equal(sale({sourceChannel:'website'},'checkoutIntents'),null)
})
test('staff names use the signed-in cashier, not a client override',()=>{
  const pos=sale({committedBy:'staff',cashierId:'other',payment:{method:'cash',amountPaid:120,changeDue:20}},'sales')
  assert.equal(join([pos])[0].person,'Linda')
  assert.equal(pos.cash,10000)
  assert.equal(join([sale({},'cashOrders')])[0].person,'Unassigned')
})
test('partial deposits, currencies and excluded statuses',()=>{
  const rows=[sale({paymentStatus:'deposit_paid',depositAmount:30,paymentProvider:'paystack'}),
    ...['voided','failed','cancelled','refunded'].map(status=>sale({status,paymentStatus:'paid'})),
    sale({currency:'USD',paymentStatus:'paid',amountMinor:500})]
  assert.deepEqual(totals(rows),[['GHS',[10000,3000,7000,0,3000]],['USD',[500,500,0,0,0]]])
})
test('booking, payment and checkout mirrors are reconciled by branch',()=>{
  const a=sale({paymentStatus:'paid',bookingId:'appointment'})
  const b=sale({paymentStatus:'pending'},'integrationBookings','appointment')
  assert.equal(join([a,b]).length,1)
  assert.equal(join([a,b])[0].paid,10000)
  const quick=sale({paymentStatus:'paid',sourceChannel:'quick_pay_qr'})
  const intent=sale({sourceChannel:'quick_pay_qr'},'checkoutIntents')
  const rows=[...join([quick,intent]),...join([intent,quick],'annex')]
  assert.equal(rows.length,2)
  assert.equal(totals(rows)[0][1][1],20000)
})
test('local dates include the last day, Excel fields stay literal',()=>{
  const now=new Date(2026,11,29,12)
  const last=new Date(2026,11,28,23,59).getTime()
  assert.ok(inPeriod(last,'Yesterday','','',now))
  assert.ok(inPeriod(last,'Custom','2026-12-28','2026-12-28',now))
  assert.ok(!inPeriod(last,'Today','','',now))
  assert.match(excelXml([{Name:'=1<&'}]),/Type="String">=1&lt;&amp;/)
})

test('online provider channels and POS cash portions stay separate',()=>{
  const online=sale({paymentStatus:'paid',paymentProvider:'paystack',paymentMethod:'ONLINE',paystackChannel:'mobile_money'})
  assert.deepEqual(online.methods,['MoMo'])
  assert.equal(online.online,10000)
  const pos=sale({payment:{method:'cash',tenders:[{method:'cash',amount:40},{method:'card',amount:70}],changeDue:10}},'sales')
  assert.equal(pos.cash,3000)
  assert.equal(pos.online,0)
  assert.equal(pos.paid,10000)
})

test('POS uses actual tender even if changeDue contains the outstanding balance',()=>{
  const receipt=(amountPaid,tenders=[])=>sale({payment:{method:'cash',amountPaid,changeDue:Math.abs(100-amountPaid),tenders}},'sales')
  const part=receipt(40)
  assert.deepEqual([part.paid,part.due,part.cash,part.status],[4000,6000,4000,'Partial'])
  const split=receipt(50,[{method:'cash',amount:30},{method:'card',amount:20}])
  assert.deepEqual([split.paid,split.cash,split.due],[5000,3000,5000])
  assert.equal(receipt(0).status,'Pending')
  assert.equal(receipt(120).cash,10000)
  assert.equal(receipt(120).due,0)
})
