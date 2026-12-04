/* 服务层集成测试：走 runAction/listEntries 真实分发路径（Node 下 localStorage 退化为内存缓存）。 */
import { runAction, listEntries, loadOverview } from '@/api/local-service'

let passed = 0
let failed = 0
const failures: string[] = []
function check(name: string, cond: boolean, detail = '') {
  if (cond) { passed++; console.log(`  ✓ ${name}`) }
  else { failed++; failures.push(`${name} ${detail}`); console.log(`  ✗ ${name} ${detail}`) }
}
function find(module: string, field: string, value: string) {
  return listEntries(module).items.find((r) => String(r[field]) === value)!
}
function idOf(module: string, field: string, value: string) {
  return Number(find(module, field, value).id)
}

console.log('\n[I1] 播种场景可查：B07 已破损 / B09 复封中 / R01 复封中 / P07 原封旧照 / P09 待拍')
{
  const b07 = find('bag', '封袋编号', 'B07')
  const b09 = find('bag', '封袋编号', 'B09')
  const r01 = find('reseal', '凭据编号', 'R01')
  const p07 = find('photo', '照片编号', 'P07')
  check('B07 已破损且不可出库', b07.status === '已破损' && b07.可出库 === '否' && b07.封签编号 === 'S-B07')
  check('B09 复封中且不可出库', b09.status === '复封中' && b09.可出库 === '否')
  check('R01 复封中且关联 B07→B09', r01.status === '复封中' && r01.原袋编号 === 'B07' && r01.接替袋编号 === 'B09')
  check('P07 原封旧照、签号 S-B07', p07.签类型 === '原封' && p07.封签编号 === 'S-B07')
  check('P09 复封新照待判', find('photo', '照片编号', 'P09').合格判定 === '待判')
}

console.log('\n[I2] 通过服务层执行：缺照转交 → 待验保管；护栏拦截通用动作')
{
  const chainId = idOf('chain', '流转编号', 'CHAI-0001')
  const r = runAction('chain', chainId, '提交转交')
  check('提交转交成功并给出回执核对结论', r.ok && r.message.includes('RC-B09-01') && r.message.includes('待验保管位A-12'), r.message)
  check('流转状态=待验保管', find('chain', '流转编号', 'CHAI-0001').status === '待验保管')

  const b07id = idOf('bag', '封袋编号', 'B07')
  const b09id = idOf('bag', '封袋编号', 'B09')
  check('B07 通用封袋确认被护栏拦截', !runAction('bag', b07id, '封袋确认').ok)
  check('B07 办理出库被拦（破损停止出库）', !runAction('bag', b07id, '办理出库').ok)
  check('B09 办理出库被拦（新签未确认）', !runAction('bag', b09id, '办理出库').ok)
  check('B09 撤回记录被护栏拦截', !runAction('bag', b09id, '撤回记录').ok)
  check('P07 通用照片确认被拦，必须走封签确认', !runAction('photo', idOf('photo', '照片编号', 'P07'), '照片确认').ok)
}

console.log('\n[I3] P07 旧照封签确认 → 仅留存；P09 判合格+封签确认 → 全链结清、原转交继续')
{
  const old = runAction('photo', idOf('photo', '照片编号', 'P07'), '封签确认')
  check('旧照确认提示不能结清', old.ok && old.message.includes('旧照片不能结清复封'), old.message)
  check('R01 仍复封中', find('reseal', '凭据编号', 'R01').status === '复封中')

  const p09id = idOf('photo', '照片编号', 'P09')
  check('未判合格先封签确认被拒', !runAction('photo', p09id, '封签确认').ok)
  check('判定合格成功', runAction('photo', p09id, '判定合格').ok)
  const settle = runAction('photo', p09id, '封签确认')
  check('合格新签正式结清', settle.ok && settle.message.includes('正式结清'), settle.message)
  check('R01 已结清、新照=P09、原签号 S-B07 保留', (() => {
    const r = find('reseal', '凭据编号', 'R01')
    return r.status === '已结清' && r.新照编号 === 'P09' && r.原封签号 === 'S-B07' && r.旧照编号 === 'P07'
  })())
  check('B09 已确认可出库、待办清零', (() => {
    const b = find('bag', '封袋编号', 'B09')
    return b.status === '已确认' && b.可出库 === '是' && b.pending === false
  })())
  check('B07 仍是已破损、签号原样', find('bag', '封袋编号', 'B07').status === '已破损' && find('bag', '封袋编号', 'B07').封签编号 === 'S-B07')
  check('原转交 CHAI-0001 从原记录继续、回执不变', (() => {
    const c = find('chain', '流转编号', 'CHAI-0001')
    return c.status === '继续流转' && c.回执编号 === 'RC-B09-01'
  })())
}

console.log('\n[I4] 结清后 B09 可办理出库；重投/撤回已结清凭据被拒')
{
  check('B09 办理出库成功', runAction('bag', idOf('bag', '封袋编号', 'B09'), '办理出库').ok)
  check('已结清 R01 重投被拒', !runAction('reseal', idOf('reseal', '凭据编号', 'R01'), '重投申请').ok)
  check('已结清 R01 撤回被护栏拦截', !runAction('reseal', idOf('reseal', '凭据编号', 'R01'), '撤回记录').ok)
  check('已结清 R01 结清幂等', runAction('reseal', idOf('reseal', '凭据编号', 'R01'), '结清凭据').ok)
}

console.log('\n[I5] 列表筛选与概览在新字段/新模块下正常')
{
  const filtered = listEntries('bag', { 封袋编号: 'B09' })
  check('按新字段筛选命中唯一 B09', filtered.total === 1 && filtered.items[0].封袋编号 === 'B09')
  const resealList = listEntries('reseal')
  check('复封凭据模块可列出', resealList.total >= 1)
  const overview = loadOverview()
  const names = overview.modules.map((m) => m.name)
  check('概览含复封凭据模块', names.includes('复封凭据'))
  const resealStat = overview.modules.find((m) => m.name === '复封凭据')!
  check('复封凭据异常/待办统计合理', resealStat.created >= 1 && resealStat.abnormal >= 0)
}

console.log('\n[I6] 未改造模块的通用状态机不受影响')
{
  const loc = listEntries('location').items[0]
  const r = runAction('location', Number(loc.id), '点位确认')
  check('采样点位通用确认照常落盘', r.ok && listEntries('location').items.find((x) => Number(x.id) === Number(loc.id))?.status === '已确认', r.message)
  const r2 = runAction('location', Number(loc.id), '不存在的动作')
  check('未登记动作仍按原规则报错', !r2.ok && r2.message.includes('没有登记'))
}

console.log(`\n结果：${passed} 通过 / ${failed} 失败`)
if (failed) {
  console.error('失败项：\n - ' + failures.join('\n - '))
  process.exit(1)
}
