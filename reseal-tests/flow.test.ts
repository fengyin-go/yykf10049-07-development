/* 复封流程端到端规则测试（Node + esbuild 打包后运行，不依赖浏览器）。 */
import {
  startReseal,
  resubmitReseal,
  confirmSealPhoto,
  markPhotoQualified,
  submitTransfer,
  continueTransfer,
  processOutbound,
  settleCredential,
  genericActionGuard,
  type FlowContext,
  type Row,
} from '@/domain/reseal-flow'
import { FIELDS as BAG_FIELDS } from '@/domain/bag'
import { FIELDS as PHOTO_FIELDS } from '@/domain/photo'
import { FIELDS as RESEAL_FIELDS } from '@/domain/reseal'

let passed = 0
let failed = 0
const failures: string[] = []

function check(name: string, cond: boolean, detail = '') {
  if (cond) {
    passed++
    console.log(`  ✓ ${name}`)
  } else {
    failed++
    failures.push(`${name} ${detail}`)
    console.log(`  ✗ ${name} ${detail}`)
  }
}

function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T
}

type Store = Record<string, Row[]>

function makeContext(seed: Store): FlowContext & { data: Store } {
  const data: Store = clone(seed)
  return {
    data,
    rows: (m: string) => data[m] ?? (data[m] = []),
    save: (m: string, rows: Row[]) => {
      data[m] = rows
    },
    now: () => '2026-12-04',
  }
}

const FLOW_FIELDS = { bag: BAG_FIELDS, photo: PHOTO_FIELDS, reseal: RESEAL_FIELDS }

function row(ctx: FlowContext, module: string, codeField: string, code: string): Row {
  const found = ctx.rows(module).find((r) => String(r[codeField]) === code)
  if (!found) throw new Error(`${module}.${codeField}=${code} 不存在`)
  return found
}
function byId(ctx: FlowContext, module: string, id: number): Row {
  const found = ctx.rows(module).find((r) => Number(r.id) === id)
  if (!found) throw new Error(`${module}#${id} 不存在`)
  return found
}

// ---- 初始场景：B07 破损由 B09 接替，P07 旧照确认迟到，P09 新照欠着，同一笔转交已登记 ----
function seedScenario(): Store {
  return {
    bag: [
      { id: 1, status: '已确认', pending: false, abnormal: false, 封袋编号: 'B01', 含样品数: '6', 封袋时间: '2026-11-20', 封袋方式: '常规封袋', 封签编号: 'S-B01', 袋角色: '普通袋', 复封凭据: '', 接替袋编号: '', 可出库: '是', 负责人: '袋员周岭', 附注: '' },
      { id: 2, status: '已破损', pending: false, abnormal: true, 封袋编号: 'B07', 含样品数: '4', 封袋时间: '2026-11-22', 封袋方式: '常规封袋', 封签编号: 'S-B07', 袋角色: '原袋', 复封凭据: 'R01', 接替袋编号: 'B09', 可出库: '否', 负责人: '袋员周岭', 附注: '' },
      { id: 3, status: '复封中', pending: true, abnormal: false, 封袋编号: 'B09', 含样品数: '4', 封袋时间: '2026-11-25', 封袋方式: '复封', 封签编号: 'S-B09', 袋角色: '接替袋', 复封凭据: 'R01', 接替袋编号: '', 可出库: '否', 负责人: '袋员周岭', 附注: '' },
    ],
    photo: [
      { id: 1, status: '已确认', pending: false, abnormal: false, 照片编号: 'P01', 拍摄时间: '2026-11-20', 拍摄对象: 'B01', 拍摄方位: '正面封签', 封签编号: 'S-B01', 签类型: '原封', 复封凭据: '', 合格判定: '合格', 负责人: '袋员周岭', 附注: '' },
      { id: 2, status: '已确认', pending: false, abnormal: false, 照片编号: 'P07', 拍摄时间: '2026-11-22', 拍摄对象: 'B07', 拍摄方位: '正面封签', 封签编号: 'S-B07', 签类型: '原封', 复封凭据: 'R01', 合格判定: '合格', 负责人: '袋员周岭', 附注: '' },
      { id: 3, status: '草稿', pending: true, abnormal: false, 照片编号: 'P09', 拍摄时间: '2026-11-25', 拍摄对象: 'B09', 拍摄方位: '复封新签', 封签编号: 'S-B09', 签类型: '复封', 复封凭据: 'R01', 合格判定: '待判', 负责人: '袋员周岭', 附注: '' },
    ],
    chain: [
      { id: 1, status: '草稿', pending: true, abnormal: false, 流转编号: 'CHAI-0001', 样品编号: 'SAMPLE-0001', 交接人员: '袋员周岭 -> 林仓', 交接时间: '2026-11-25', 回执编号: 'RC-B09-01', 封袋编号: 'B09', 接收方保管位: '待验保管位A-12', 临时保管条件: '原经办专柜暂存（带锁）', 保管去向: '未提交', 复封凭据: 'R01', 负责人: '袋员周岭', 附注: '' },
      { id: 2, status: '已确认', pending: false, abnormal: false, 流转编号: 'CHAI-0002', 样品编号: 'SAMPLE-0002', 交接人员: '袋员周岭 -> 林仓', 交接时间: '2026-11-21', 回执编号: 'RC-B01-01', 封袋编号: 'B01', 接收方保管位: '常温库位B-03', 临时保管条件: '无', 保管去向: '正常交接', 复封凭据: '', 负责人: '袋员周岭', 附注: '' },
    ],
    reseal: [
      { id: 1, status: '复封中', pending: true, abnormal: true, 凭据编号: 'R01', 原袋编号: 'B07', 原袋状态: '已破损', 接替袋编号: 'B09', 原封签号: 'S-B07', 新封签号: 'S-B09', 旧照编号: 'P07', 新照编号: '', 申请次数: '1', 凭据状态: '复封中', 负责人: '袋员周岭', 附注: '' },
    ],
  }
}

console.log('\n[T1] P07 旧照确认迟到：旧照永远不能结清复封，签号按原样回查')
{
  const ctx = makeContext(seedScenario())
  const r = confirmSealPhoto(ctx, 2)
  check('旧照封签确认返回成功但仅作留存', r.ok && r.message.includes('旧照片不能结清复封'), r.message)
  const p07 = row(ctx, 'photo', '照片编号', 'P07')
  check('P07 签号 S-B07 原样保留', String(p07.封签编号) === 'S-B07')
  check('P07 仍为原封类型', String(p07.签类型) === '原封')
  check('R01 仍复封中', row(ctx, 'reseal', '凭据编号', 'R01').status === '复封中')
  check('B09 仍复封中、不可出库', row(ctx, 'bag', '封袋编号', 'B09').status === '复封中' && row(ctx, 'bag', '封袋编号', 'B09').可出库 === '否')
}

console.log('\n[T2] B09 缺照提交转交：同一张回执直接判「待验保管位」')
{
  const ctx = makeContext(seedScenario())
  const r = submitTransfer(ctx, 1)
  check('提交成功并指明待验保管位', r.ok && r.message.includes('待验保管位A-12') && r.message.includes('RC-B09-01'), r.message)
  const c1 = byId(ctx, 'chain', 1)
  check('转交状态=待验保管', c1.status === '待验保管' && c1.保管去向 === '待验保管')
  check('仍用同一回执号', String(c1.回执编号) === 'RC-B09-01')
  const cont = continueTransfer(ctx, 1)
  check('新签未补齐前不能继续转交', !cont.ok && cont.message.includes('尚未结清'), cont.message)
}

console.log('\n[T2b] 无待验保管位但原经办具备临时保管条件 → 挂起留原经办')
{
  const ctx = makeContext(seedScenario())
  ctx.data.chain.push({ id: 3, status: '草稿', pending: true, abnormal: false, 流转编号: 'CHAI-0003', 样品编号: 'SAMPLE-0003', 交接人员: '袋员周岭 -> 林仓', 交接时间: '2026-11-25', 回执编号: '', 封袋编号: 'B09', 接收方保管位: '无', 临时保管条件: '原经办专柜暂存（带锁）', 保管去向: '未提交', 复封凭据: 'R01', 负责人: '袋员周岭', 附注: '' })
  const r = submitTransfer(ctx, 3)
  check('挂起留原经办', r.ok && r.message.includes('挂起留原经办'), r.message)
  check('状态=挂起原经办', byId(ctx, 'chain', 3).status === '挂起原经办')
}

console.log('\n[T2c] 两种保管条件都不具备 → 转交直接拦下')
{
  const ctx = makeContext(seedScenario())
  ctx.data.chain.push({ id: 4, status: '草稿', pending: true, abnormal: false, 流转编号: 'CHAI-0004', 样品编号: 'SAMPLE-0004', 交接人员: '袋员周岭 -> 林仓', 交接时间: '2026-11-25', 回执编号: '', 封袋编号: 'B09', 接收方保管位: '无', 临时保管条件: '无', 保管去向: '未提交', 复封凭据: 'R01', 负责人: '袋员周岭', 附注: '' })
  const r = submitTransfer(ctx, 4)
  check('转交被拒并说明两种去向都不满足', !r.ok && r.message.includes('待验保管位') && r.message.includes('临时保管条件'), r.message)
}

console.log('\n[T3] 补到合格新签 P09：封签确认同步封袋待办、正式结清，原转交自动继续')
{
  const ctx = makeContext(seedScenario())
  submitTransfer(ctx, 1) // 先进入待验保管
  const before = confirmSealPhoto(ctx, 3)
  check('未判定合格的新照封签确认被拒', !before.ok && before.message.includes('判定为合格'), before.message)
  const q = markPhotoQualified(ctx, 3)
  check('判定合格成功', q.ok && row(ctx, 'photo', '照片编号', 'P09').合格判定 === '合格', q.message)
  check('原封旧照不允许参与合格判定', !markPhotoQualified(ctx, 2).ok)
  const r = confirmSealPhoto(ctx, 3)
  check('合格新签正式结清凭据', r.ok && r.message.includes('正式结清'), r.message)
  const r01 = row(ctx, 'reseal', '凭据编号', 'R01')
  check('R01=已结清、新照回写 P09', r01.status === '已结清' && r01.新照编号 === 'P09')
  check('R01 原封签号 S-B07 原样保留', r01.原封签号 === 'S-B07' && r01.旧照编号 === 'P07')
  const b09 = row(ctx, 'bag', '封袋编号', 'B09')
  check('B09 已确认且可出库、待办清掉', b09.status === '已确认' && b09.可出库 === '是' && b09.pending === false)
  const b07 = row(ctx, 'bag', '封袋编号', 'B07')
  check('B07 维持已破损、不可出库', b07.status === '已破损' && b07.可出库 === '否' && b07.封签编号 === 'S-B07')
  const c1 = byId(ctx, 'chain', 1)
  check('原转交从同一记录自动继续', c1.status === '继续流转' && c1.保管去向 === '继续流转' && c1.回执编号 === 'RC-B09-01')
  const again = confirmSealPhoto(ctx, 3)
  check('结清幂等：重复确认不报错', again.ok)
}

console.log('\n[T4] 出库互斥：同一时间原袋与接替袋只有一只可继续办理')
{
  const ctx = makeContext(seedScenario())
  markPhotoQualified(ctx, 3)
  confirmSealPhoto(ctx, 3)
  const blocked07 = processOutbound(ctx, 2)
  check('破损原袋 B07 出库被拒', !blocked07.ok && blocked07.message.includes('停止出库'), blocked07.message)
  const ok09 = processOutbound(ctx, 3)
  check('接替袋 B09 可办理出库', ok09.ok, ok09.message)
  // 人为放入同凭据下另一只可出库袋，验证互斥
  ctx.data.bag.push({ id: 99, status: '已确认', pending: false, abnormal: false, 封袋编号: 'B11', 含样品数: '4', 封袋时间: '2026-12-01', 封袋方式: '复封', 封签编号: 'S-B11', 袋角色: '接替袋', 复封凭据: 'R01', 接替袋编号: '', 可出库: '是', 负责人: '袋员周岭', 附注: '' })
  const mutex = processOutbound(ctx, 3)
  check('同凭据两只同时可出库时互斥拦截', !mutex.ok && mutex.message.includes('同一时间只能一只'), mutex.message)
  ctx.data.bag = ctx.data.bag.filter((b) => Number(b.id) !== 99)
  check('移除竞争袋后 B09 恢复可办理', processOutbound(ctx, 3).ok)
}

console.log('\n[T5] 办理复封：生成凭据+接替袋+新签照；重投不占用第二只新袋')
{
  const ctx = makeContext(seedScenario())
  ctx.data.bag.push({ id: 10, status: '已确认', pending: false, abnormal: false, 封袋编号: 'B20', 含样品数: '2', 封袋时间: '2026-12-02', 封袋方式: '常规封袋', 封签编号: 'S-B20', 袋角色: '普通袋', 复封凭据: '', 接替袋编号: '', 可出库: '是', 负责人: '袋员周岭', 附注: '' })
  const bagCountBefore = ctx.data.bag.length
  const r = startReseal(ctx, 10, FLOW_FIELDS)
  check('办理复封成功', r.ok && r.message.includes('R02') && r.message.includes('B21'), r.message)
  check('只新增一只接替袋', ctx.data.bag.length === bagCountBefore + 1)
  const b20 = row(ctx, 'bag', '封袋编号', 'B20')
  const b21 = row(ctx, 'bag', '封袋编号', 'B21')
  check('原袋 B20 → 已破损/停止出库/关联 R02', b20.status === '已破损' && b20.可出库 === '否' && b20.复封凭据 === 'R02' && b20.封签编号 === 'S-B20')
  check('接替袋 B21 复封中/不可出库/新签 S-B21', b21.status === '复封中' && b21.可出库 === '否' && b21.封签编号 === 'S-B21' && b21.复封凭据 === 'R02')
  const r02 = row(ctx, 'reseal', '凭据编号', 'R02')
  check('凭据写清原袋状态与接替袋', r02.原袋编号 === 'B20' && r02.原袋状态 === '已破损' && r02.接替袋编号 === 'B21' && r02.原封签号 === 'S-B20' && r02.新封签号 === 'S-B21')
  const newPhoto = ctx.data.photo.find((p) => p.复封凭据 === 'R02')!
  check('自动生成复封新签照（草稿、待判）', !!newPhoto && newPhoto.签类型 === '复封' && newPhoto.合格判定 === '待判' && newPhoto.封签编号 === 'S-B21')
  const dup = startReseal(ctx, 10, FLOW_FIELDS)
  check('原袋不能重复办理复封', !dup.ok && dup.message.includes('不能重复办理复封'), dup.message)
  ctx.data.bag.push({ id: 12, status: '草稿', pending: true, abnormal: false, 封袋编号: 'B22', 含样品数: '1', 封袋时间: '2026-12-03', 封袋方式: '常规封袋', 封签编号: '', 袋角色: '普通袋', 复封凭据: '', 接替袋编号: '', 可出库: '', 负责人: '袋员周岭', 附注: '' })
  const notConfirmed = startReseal(ctx, 12, FLOW_FIELDS)
  check('未确认封袋不能办理复封', !notConfirmed.ok && notConfirmed.message.includes('只有已确认封袋'), notConfirmed.message)
  const bagsBefore = ctx.data.bag.length
  const rs = resubmitReseal(ctx, Number(r02.id))
  check('重投申请成功且申请次数+1', rs.ok && row(ctx, 'reseal', '凭据编号', 'R02').申请次数 === '2', rs.message)
  check('重投不再占用第二只新袋', ctx.data.bag.length === bagsBefore && !!row(ctx, 'bag', '封袋编号', 'B21') && !ctx.data.bag.some((b) => b.封袋编号 === 'B23'))
  const r02NewPhoto = ctx.data.photo.find((p) => p.复封凭据 === 'R02' && p.签类型 === '复封')!
  markPhotoQualified(ctx, Number(r02NewPhoto.id))
  confirmSealPhoto(ctx, Number(r02NewPhoto.id))
  check('已结清凭据不能重投', !resubmitReseal(ctx, Number(r02.id)).ok)
}

console.log('\n[T6] 旧签照自动挂接：复封完成后旧照、旧签号仍按原样查到')
{
  const ctx = makeContext(seedScenario())
  ctx.data.bag.push({ id: 11, status: '已确认', pending: false, abnormal: false, 封袋编号: 'B30', 含样品数: '3', 封袋时间: '2026-12-02', 封袋方式: '常规封袋', 封签编号: 'S-B30', 袋角色: '普通袋', 复封凭据: '', 接替袋编号: '', 可出库: '是', 负责人: '袋员周岭', 附注: '' })
  ctx.data.photo.push({ id: 30, status: '已确认', pending: false, abnormal: false, 照片编号: 'P30', 拍摄时间: '2026-12-02', 拍摄对象: 'B30', 拍摄方位: '正面封签', 封签编号: 'S-B30', 签类型: '', 复封凭据: '', 合格判定: '合格', 负责人: '袋员周岭', 附注: '' })
  startReseal(ctx, 11, FLOW_FIELDS)
  const legacy = row(ctx, 'photo', '照片编号', 'P30')
  check('旧照自动挂到新凭据并标原封', legacy.复封凭据 === 'R02' && legacy.签类型 === '原封' && legacy.封签编号 === 'S-B30')
  const r02 = row(ctx, 'reseal', '凭据编号', 'R02')
  check('凭据回查得到旧照编号', r02.旧照编号 === 'P30')
  const oldConfirm = confirmSealPhoto(ctx, 30)
  check('并发确认时旧照先确认也不能结清', oldConfirm.ok && r02.status === '复封中', oldConfirm.message)
  const newPhoto = ctx.data.photo.find((p) => p.复封凭据 === 'R02' && p.签类型 === '复封')!
  markPhotoQualified(ctx, Number(newPhoto.id))
  const settle = confirmSealPhoto(ctx, Number(newPhoto.id))
  check('只有有效新封签正式结清', settle.ok && row(ctx, 'reseal', '凭据编号', 'R02').status === '已结清', settle.message)
  check('结清后旧照签号仍按原样可查', row(ctx, 'photo', '照片编号', 'P30').封签编号 === 'S-B30' && row(ctx, 'reseal', '凭据编号', 'R02').原封签号 === 'S-B30')
}

console.log('\n[T7] 通用动作护栏：不能绕过复封专用流程')
{
  const ctx = makeContext(seedScenario())
  check('破损原袋通用封袋确认被拦', (genericActionGuard('bag', row(ctx, 'bag', '封袋编号', 'B07'), '封袋确认')?.ok === false))
  check('复封中接替袋通用封袋确认被拦', (genericActionGuard('bag', row(ctx, 'bag', '封袋编号', 'B09'), '封袋确认')?.ok === false))
  check('破损原袋撤回/提交确认同样被拦', (genericActionGuard('bag', row(ctx, 'bag', '封袋编号', 'B07'), '撤回记录')?.ok === false))
  check('关联凭据的照片通用照片确认被拦', (genericActionGuard('photo', row(ctx, 'photo', '照片编号', 'P09'), '照片确认')?.ok === false))
  check('关联凭据的照片撤回被拦，防证据被改写', (genericActionGuard('photo', row(ctx, 'photo', '照片编号', 'P07'), '撤回记录')?.ok === false))
  submitTransfer(ctx, 1)
  check('待验保管转交通用流转确认被拦', (genericActionGuard('chain', byId(ctx, 'chain', 1), '流转确认')?.ok === false))
  check('待验保管转交撤回被拦，只能继续转交', (genericActionGuard('chain', byId(ctx, 'chain', 1), '撤回记录')?.ok === false))
  check('无凭据普通照片不拦', genericActionGuard('photo', row(ctx, 'photo', '照片编号', 'P01'), '照片确认') === null)
  check('无凭据普通袋不拦', genericActionGuard('bag', row(ctx, 'bag', '封袋编号', 'B01'), '封袋确认') === null)
  markPhotoQualified(ctx, 3)
  confirmSealPhoto(ctx, 3)
  check('继续流转后允许通用流转确认收尾', genericActionGuard('chain', byId(ctx, 'chain', 1), '流转确认') === null)
  check('已结清凭据不能撤回（防证据断链）', (genericActionGuard('reseal', row(ctx, 'reseal', '凭据编号', 'R01'), '撤回记录')?.ok === false))
  check('复封中凭据不在撤回护栏内', genericActionGuard('reseal', { id: 99, status: '复封中', pending: true, abnormal: true, 凭据编号: 'RX' } as Row, '撤回记录') === null)
}

console.log('\n[T8] 复封凭据页直接结清：只认有效新封签')
{
  const ctx = makeContext(seedScenario())
  const fail = settleCredential(ctx, 1)
  check('缺有效新签时结清被拒（旧照不能结清）', !fail.ok && fail.message.includes('旧照片不能结清复封'), fail.message)
  markPhotoQualified(ctx, 3)
  confirmSealPhoto(ctx, 3)
  check('已结清凭据幂等', settleCredential(ctx, 1).ok)
}

console.log('\n[T9] 无凭据普通照片/普通转交走常规路径')
{
  const ctx = makeContext(seedScenario())
  const r = confirmSealPhoto(ctx, 1)
  check('普通照片封签确认照常', r.ok && row(ctx, 'photo', '照片编号', 'P01').status === '已确认', r.message)
  const c2 = submitTransfer(ctx, 2)
  check('普通转交正常提交', c2.ok && byId(ctx, 'chain', 2).status === '已提交', c2.message)
  check('状态不对的转交不能「继续转交」', !continueTransfer(ctx, 2).ok)
  // 普通袋（无复封凭据）出库：未确认先拦、已确认放行，且不提示复封话术。
  ctx.data.bag.push({ id: 12, status: '草稿', pending: true, abnormal: false, 封袋编号: 'B40', 含样品数: '1', 封袋时间: '2026-12-03', 封袋方式: '常规封袋', 封签编号: '', 袋角色: '普通袋', 复封凭据: '', 接替袋编号: '', 可出库: '', 负责人: '袋员周岭', 附注: '' })
  const blocked = processOutbound(ctx, 12)
  check('普通袋未确认不能出库', !blocked.ok && blocked.message.includes('需先完成封袋确认'), blocked.message)
  ctx.data.bag = ctx.data.bag.map((b) => (Number(b.id) === 12 ? { ...b, status: '已确认', pending: false, 封签编号: 'S-B40', 可出库: '是' } : b))
  const ok = processOutbound(ctx, 12)
  check('普通已确认袋正常出库且不触发互斥逻辑', ok.ok && !ok.message.includes('复封'), ok.message)
}

console.log(`\n结果：${passed} 通过 / ${failed} 失败`)
if (failed) {
  console.error('失败项：\n - ' + failures.join('\n - '))
  process.exit(1)
}
