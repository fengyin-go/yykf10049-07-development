import type { EntryRow } from '@/data/types'

/**
 * 复封流程领域规则（纯函数，不读 localStorage、不碰 DOM，便于在 Node 下单测）。
 *
 * 业务主线：
 *  1. 破损原袋「办理复封」 -> 生成复封凭据 + 接替袋（新袋）+ 复封新签照（草稿）；
 *  2. 原袋进入「已破损」，停止出库；同一时间原袋与接替袋只有一只能继续办理出库；
 *  3. 现场拍照凭复封凭据区分原封照 / 复封照，旧照只能留存、永远不能结清复封；
 *  4. 合格新封签完成「封签确认」-> 封签状态同步到封袋待办，凭据正式结清，接替袋可继续流转；
 *  5. 缺合格新签时提交转交 -> 同一张回执直接判定「待验保管位 / 挂起原经办」，
 *     补到合格新签后从同一笔原转交继续，不新建转交、不再占用第二只新袋。
 */

export type FlowResult = { ok: boolean; message: string }
export type Row = EntryRow

export type FlowContext = {
  rows: (module: string) => Row[]
  save: (module: string, rows: Row[]) => void
  now: () => string
}

// 模块键与关键状态/字段名集中声明，避免散落的字面量。
export const BAG = 'bag'
export const PHOTO = 'photo'
export const CHAIN = 'chain'
export const RESEAL = 'reseal'

const BAG_DONE = '已确认'
const RESEAL_DONE = '已结清'
const PHOTO_DONE = '已确认'

const ORIGINAL_DAMAGED = '已破损'
const RESEALING = '复封中'
const HOLD_ORIGINAL = '挂起原经办'
const PENDING_CUSTODY = '待验保管'
const CONTINUE = '继续流转'

function findRow(rows: Row[], id: number): Row | undefined {
  return rows.find((row) => Number(row.id) === id)
}

function text(row: Row | undefined, field: string): string {
  return row ? String(row[field] ?? '') : ''
}

function nextId(rows: Row[]): number {
  return rows.reduce((max, row) => Math.max(max, Number(row.id) || 0), 0) + 1
}

/** 从形如 B07 / BAG-0007 / PHOT-0009 的编号里取出数字段，取不到返回 0。 */
function numericSuffix(code: string): number {
  const matched = code.match(/(\d+)\s*$/)
  return matched ? Number(matched[1]) : 0
}

function pad(value: number, width: number): string {
  return String(value).padStart(width, '0')
}

/** 从现有编号里识别前缀与数字位宽，让新编号沿用同套样式（B07/B09 → B10、R01 → R02、BAG-0003 → BAG-0004）。 */
function codeShape(rows: Row[], field: string, fallbackPrefix: string): { prefix: string; width: number } {
  let prefix = fallbackPrefix
  let width = 2
  for (const row of rows) {
    const matched = text(row, field).match(/^(.*?)(\d+)\s*$/)
    if (matched) {
      prefix = matched[1] || fallbackPrefix
      width = Math.max(width, matched[2].length)
    }
  }
  return { prefix, width }
}

function nextCode(rows: Row[], field: string, fallbackPrefix: string): string {
  const { prefix, width } = codeShape(rows, field, fallbackPrefix)
  const max = rows.reduce((acc, row) => Math.max(acc, numericSuffix(text(row, field))), 0)
  return `${prefix}${pad(max + 1, width)}`
}

function isPendingStatus(status: string, done: string): boolean {
  return status !== done && status !== '已撤回'
}

function stamp(row: Row, status: string, done: string): Row {
  return { ...row, status, pending: isPendingStatus(status, done) }
}

/** 证据字段（签号、编号、凭据关联）一旦写入即冻结，后续动作不得覆盖，保证旧签按原样回查。 */
const FROZEN_EVIDENCE_FIELDS = [
  '复封凭据',
  '原袋编号',
  '接替袋编号',
  '原封签号',
  '新封签号',
  '旧照编号',
  '新照编号',
  '封签编号',
  '签类型',
  '袋角色',
]

function mergeEvidence(current: Row, patch: Record<string, string>): Row {
  const next: Row = { ...current }
  for (const [field, value] of Object.entries(patch)) {
    if (FROZEN_EVIDENCE_FIELDS.includes(field) && next[field] !== undefined && String(next[field]) !== '' && String(next[field]) !== value) {
      continue
    }
    next[field] = value
  }
  return next
}

function emptyRow(id: number, fields: string[]): Row {
  const row: Row = { id, status: '草稿', pending: true, abnormal: false }
  for (const field of fields) row[field] = ''
  return row
}

// ---------------------------------------------------------------------------
// 动作一：破损袋办理复封（封袋记录）
// ---------------------------------------------------------------------------

export function startReseal(ctx: FlowContext, id: number, fields: {
  bag: string[]
  photo: string[]
  reseal: string[]
}): FlowResult {
  const bags = ctx.rows(BAG)
  const bag = findRow(bags, id)
  if (!bag) return { ok: false, message: `没有找到编号为 ${id} 的封袋` }

  // 已经在复封链条里的袋子不能再发起，避免一只袋子套两张凭据。
  if (text(bag, '复封凭据')) {
    return { ok: false, message: `封袋 ${text(bag, '封袋编号')} 已关联复封凭据 ${text(bag, '复封凭据')}，不能重复办理复封` }
  }
  if (bag.status === ORIGINAL_DAMAGED) {
    return { ok: false, message: `封袋 ${text(bag, '封袋编号')} 已是破损原袋，复封由其接替袋继续，不能再次办理` }
  }
  if (bag.status === RESEALING) {
    return { ok: false, message: `封袋 ${text(bag, '封袋编号')} 是复封接替袋，不能再发起复封` }
  }
  if (bag.status !== BAG_DONE) {
    return { ok: false, message: `封袋 ${text(bag, '封袋编号')} 当前为「${bag.status}」，只有已确认封袋发生破损后才能办理复封` }
  }

  const reseals = ctx.rows(RESEAL)
  const photos = ctx.rows(PHOTO)

  const originalCode = text(bag, '封袋编号')
  const credentialNo = nextCode(reseals, '凭据编号', 'R')
  const successorCode = nextCode(bags, '封袋编号', 'B')
  const newSealNo = `S-${successorCode}`
  const when = ctx.now()

  // 复封凭据：写清原袋状态与接替袋的继续流转，旧签、新签、旧照、新照都挂在同一张凭据上回查。
  const credential: Row = {
    ...emptyRow(nextId(reseals), fields.reseal),
    凭据编号: credentialNo,
    原袋编号: originalCode,
    原袋状态: ORIGINAL_DAMAGED,
    接替袋编号: successorCode,
    原封签号: text(bag, '封签编号'),
    新封签号: newSealNo,
    旧照编号: '',
    新照编号: '',
    申请次数: '1',
    凭据状态: RESEALING,
    负责人: text(bag, '负责人'),
    附注: `${originalCode} 破损复封，${successorCode} 接替继续流转`,
    status: RESEALING,
    pending: true,
    abnormal: true,
  }

  // 接替袋：继承样品与负责人，复封中、暂不可出库，等合格新签确认后才放开。
  const successor: Row = {
    ...emptyRow(nextId([...bags, { id: 0 } as Row]), fields.bag),
    封袋编号: successorCode,
    含样品数: text(bag, '含样品数'),
    封袋时间: when,
    封袋方式: text(bag, '封袋方式'),
    封签编号: newSealNo,
    袋角色: '接替袋',
    复封凭据: credentialNo,
    接替袋编号: '',
    可出库: '否',
    负责人: text(bag, '负责人'),
    附注: `接替破损袋 ${originalCode}，凭 ${credentialNo} 继续流转`,
    status: RESEALING,
    pending: true,
    abnormal: false,
  }

  // 复封新签照先建草稿，现场补拍；旧签照不复制、不改写，仍按原记录回查。
  const newPhoto: Row = {
    ...emptyRow(nextId(photos), fields.photo),
    照片编号: nextCode(photos, '照片编号', 'PHOT-'),
    拍摄时间: when,
    拍摄对象: successorCode,
    拍摄方位: '复封新签',
    封签编号: newSealNo,
    签类型: '复封',
    复封凭据: credentialNo,
    合格判定: '待判',
    负责人: text(bag, '负责人'),
    附注: `复封新签照，关联凭据 ${credentialNo}`,
    status: '草稿',
    pending: true,
    abnormal: false,
  }

  // 原袋：破损留证、停止出库；证据字段冻结，原封签号原样保留。
  const updatedOriginal = stamp(
    mergeEvidence(bag, {
      袋角色: '原袋',
      复封凭据: credentialNo,
      接替袋编号: successorCode,
      可出库: '否',
      附注: `已破损，复封凭据 ${credentialNo}，接替袋 ${successorCode}`,
    }),
    ORIGINAL_DAMAGED,
    BAG_DONE,
  )
  updatedOriginal.abnormal = true

  ctx.save(BAG, [...bags.filter((row) => Number(row.id) !== id), updatedOriginal, successor])
  ctx.save(RESEAL, [...reseals, credential])
  ctx.save(PHOTO, [...photos, newPhoto])

  // 若原袋名下已有旧签照，把旧照挂到凭据上，标记为原封照，签号保持原样。
  const legacyPhotos = ctx.rows(PHOTO).filter(
    (row) => text(row, '拍摄对象') === originalCode && !text(row, '复封凭据'),
  )
  if (legacyPhotos.length) {
    const linked = ctx
      .rows(PHOTO)
      .map((row) =>
        legacyPhotos.some((legacy) => Number(legacy.id) === Number(row.id))
          ? mergeEvidence(row, { 复封凭据: credentialNo, 签类型: text(row, '签类型') || '原封' })
          : row,
      )
    ctx.save(PHOTO, linked)
    const credentialRows = ctx.rows(RESEAL)
    ctx.save(
      RESEAL,
      credentialRows.map((row) =>
        Number(row.id) === Number(credential.id)
          ? { ...row, 旧照编号: legacyPhotos.map((item) => text(item, '照片编号')).join('、') }
          : row,
      ),
    )
  }

  return {
    ok: true,
    message: `复封凭据 ${credentialNo} 已生成：原袋 ${originalCode} 标记${ORIGINAL_DAMAGED}并停止出库，接替袋 ${successorCode} 进入复封中，现场只能继续交验 ${successorCode}；复封新签照 ${text(newPhoto, '照片编号')} 待拍`,
  }
}

// ---------------------------------------------------------------------------
// 动作二：复封申请重投（复封凭据）—— 只能重投，不能再占用第二只新袋
// ---------------------------------------------------------------------------

export function resubmitReseal(ctx: FlowContext, id: number): FlowResult {
  const reseals = ctx.rows(RESEAL)
  const credential = findRow(reseals, id)
  if (!credential) return { ok: false, message: `没有找到编号为 ${id} 的复封凭据` }
  if (credential.status !== RESEALING) {
    return { ok: false, message: `凭据 ${text(credential, '凭据编号')} 已${credential.status}，不能重投申请` }
  }
  const successorCode = text(credential, '接替袋编号')
  const attempts = Number(credential.申请次数 || '0') + 1
  const next = reseals.map((row) =>
    Number(row.id) === id
      ? {
          ...row,
          申请次数: String(attempts),
          附注: `第 ${attempts} 次重投复封申请，沿用接替袋 ${successorCode}，不再占用第二只新袋`,
        }
      : row,
  )
  ctx.save(RESEAL, next)
  return {
    ok: true,
    message: `凭据 ${text(credential, '凭据编号')} 第 ${attempts} 次重投：沿用同一只接替袋 ${successorCode} 与同一新封签 ${text(credential, '新封签号')}，未再占用第二只新袋`,
  }
}

// ---------------------------------------------------------------------------
// 动作三：现场拍照封签确认（现场拍照）—— 旧照不能结清，合格新签才同步封袋待办
// ---------------------------------------------------------------------------

export function confirmSealPhoto(ctx: FlowContext, id: number): FlowResult {
  const photos = ctx.rows(PHOTO)
  const photo = findRow(photos, id)
  if (!photo) return { ok: false, message: `没有找到编号为 ${id} 的照片` }

  const credentialNo = text(photo, '复封凭据')
  if (!credentialNo) {
    // 与复封无关的普通照片走普通确认。
    const confirmed = stamp(photo, PHOTO_DONE, PHOTO_DONE)
    ctx.save(PHOTO, photos.map((row) => (Number(row.id) === id ? confirmed : row)))
    return { ok: true, message: `照片 ${text(photo, '照片编号')} 已封签确认，当前状态「${PHOTO_DONE}」` }
  }

  const sealType = text(photo, '签类型')
  const confirmedPhoto = stamp(
    mergeEvidence(photo, { 合格判定: text(photo, '合格判定') === '待判' ? '已判' : text(photo, '合格判定') }),
    PHOTO_DONE,
    PHOTO_DONE,
  )
  ctx.save(PHOTO, photos.map((row) => (Number(row.id) === id ? confirmedPhoto : row)))

  // 原封旧照：只留存回查，永远不能结清复封；即使后确认也不影响新签流程。
  if (sealType === '原封') {
    return {
      ok: true,
      message: `照片 ${text(photo, '照片编号')} 是原封旧签照（签号 ${text(photo, '封签编号')} 原样留存可回查），旧照片不能结清复封，凭据 ${credentialNo} 仍复封中`,
    }
  }

  if (text(photo, '合格判定') !== '合格') {
    return {
      ok: false,
      message: `照片 ${text(photo, '照片编号')} 尚未判定为合格新签，封签确认不能通过；请先「判定合格」，凭据 ${credentialNo} 继续挂起`,
    }
  }

  return settleByNewPhoto(ctx, credentialNo, text(photo, '照片编号'))
}

/** 合格新封签确认后的统一收口：同步封袋待办、结清凭据、放行挂起转交。 */
function settleByNewPhoto(ctx: FlowContext, credentialNo: string, newPhotoNo: string): FlowResult {
  const reseals = ctx.rows(RESEAL)
  const credential = reseals.find((row) => text(row, '凭据编号') === credentialNo)
  if (!credential) return { ok: false, message: `复封凭据 ${credentialNo} 不存在` }
  if (credential.status === RESEAL_DONE) {
    return { ok: true, message: `凭据 ${credentialNo} 已结清，无需重复确认` }
  }

  const successorCode = text(credential, '接替袋编号')
  const newSealNo = text(credential, '新封签号')

  // 封签确认状态同步到封袋待办：接替袋转已确认、可出库、清掉待办。
  const bags = ctx.rows(BAG).map((row) => {
    if (text(row, '封袋编号') !== successorCode) return row
    return stamp(
      mergeEvidence(row, {
        封签编号: newSealNo,
        可出库: '是',
        附注: `复封新签 ${newSealNo} 已由照片 ${newPhotoNo} 确认，封袋待办已清，可继续办理出库`,
      }),
      BAG_DONE,
      BAG_DONE,
    )
  })
  ctx.save(BAG, bags)

  // 凭据正式结清，新照编号回写；旧照、旧签字段原样保留。
  ctx.save(
    RESEAL,
    reseals.map((row) =>
      text(row, '凭据编号') === credentialNo
        ? stamp(
            {
              ...row,
              新照编号: newPhotoNo,
              凭据状态: RESEAL_DONE,
              附注: `合格新封签 ${newSealNo} 经照片 ${newPhotoNo} 确认，复封结清；原封签 ${text(row, '原封签号')} 与旧照按原样保留`,
            },
            RESEAL_DONE,
            RESEAL_DONE,
          )
        : row,
    ),
  )

  // 缺照期间挂起/待验的同一笔转交自动放行，仍用原转交记录继续。
  const reopened: string[] = []
  const chains = ctx.rows(CHAIN).map((row) => {
    if (text(row, '复封凭据') !== credentialNo) return row
    if (row.status === HOLD_ORIGINAL || row.status === PENDING_CUSTODY) {
      reopened.push(text(row, '流转编号'))
      return stamp({ ...row, 保管去向: CONTINUE, 附注: `合格新签 ${newSealNo} 补齐，从原转交继续交验 ${successorCode}` }, CONTINUE, '已确认')
    }
    return row
  })
  if (reopened.length) ctx.save(CHAIN, chains)

  return {
    ok: true,
    message: `复封凭据 ${credentialNo} 由合格新封签 ${newSealNo}（照片 ${newPhotoNo}）正式结清：接替袋 ${successorCode} 封签确认已同步、可出库；原袋 ${text(credential, '原袋编号')} 原封签与旧照原样留证${reopened.length ? `；转交 ${reopened.join('、')} 已从原记录继续` : ''}`,
  }
}

/** 复封新签照的合格判定：只有复封照需要判定，原封旧照不参与合格性竞争。 */
export function markPhotoQualified(ctx: FlowContext, id: number): FlowResult {
  const photos = ctx.rows(PHOTO)
  const photo = findRow(photos, id)
  if (!photo) return { ok: false, message: `没有找到编号为 ${id} 的照片` }
  if (!text(photo, '复封凭据')) {
    return { ok: false, message: `照片 ${text(photo, '照片编号')} 与复封凭据无关，无需合格判定` }
  }
  if (text(photo, '签类型') === '原封') {
    return { ok: false, message: `照片 ${text(photo, '照片编号')} 是原封旧签照，只作留存证据，不参与新签合格判定` }
  }
  ctx.save(
    PHOTO,
    photos.map((row) =>
      Number(row.id) === id
        ? stamp(mergeEvidence(row, { 合格判定: '合格', 附注: `复封新签照判定合格，待封签确认` }), '待确认', PHOTO_DONE)
        : row,
    ),
  )
  return { ok: true, message: `照片 ${text(photo, '照片编号')} 已判定为合格复封新签，可执行封签确认以结清凭据 ${text(photo, '复封凭据')}` }
}

// ---------------------------------------------------------------------------
// 动作四：提交转交（流转链条）—— 缺合格新签时按回执直接判去向
// ---------------------------------------------------------------------------

export function submitTransfer(ctx: FlowContext, id: number): FlowResult {
  const chains = ctx.rows(CHAIN)
  const transfer = findRow(chains, id)
  if (!transfer) return { ok: false, message: `没有找到编号为 ${id} 的流转` }

  const receiptNo = text(transfer, '回执编号') || `RC-${text(transfer, '流转编号')}`
  const bagCode = text(transfer, '封袋编号')
  const bag = ctx.rows(BAG).find((row) => text(row, '封袋编号') === bagCode)

  // 复封链条：检查接替袋是否已取得合格新签照。
  const credentialNo = bag ? text(bag, '复封凭据') : text(transfer, '复封凭据')
  if (bag && credentialNo) {
    const credential = ctx.rows(RESEAL).find((row) => text(row, '凭据编号') === credentialNo)
    const hasQualifiedNewPhoto = ctx.rows(PHOTO).some(
      (row) =>
        text(row, '复封凭据') === credentialNo &&
        text(row, '签类型') === '复封' &&
        text(row, '合格判定') === '合格' &&
        row.status === PHOTO_DONE,
    )
    if (!hasQualifiedNewPhoto) {
      // B09 缺照：同一张回执直接给出两种可查去向。
      const receiverSlot = text(transfer, '接收方保管位')
      const tempCustody = text(transfer, '临时保管条件')
      const canUseCustodySlot = receiverSlot.trim() !== '' && receiverSlot !== '无'
      const canHoldWithOriginal = tempCustody.trim() !== '' && tempCustody !== '无'

      let target: string
      let detail: string
      if (canUseCustodySlot) {
        target = PENDING_CUSTODY
        detail = `已拨入接收方待验保管位「${receiverSlot}」，接收方可凭同一张回执 ${receiptNo} 到该保管位核对领袋`
      } else if (canHoldWithOriginal) {
        target = HOLD_ORIGINAL
        detail = `接收方无待验保管位，挂起留原经办，凭临时保管条件「${tempCustody}」原地保管`
      } else {
        return {
          ok: false,
          message: `回执 ${receiptNo}：接替袋 ${bagCode} 尚未取得合格新签照，且既无接收方待验保管位、原经办也不具备临时保管条件，转交不能提交`,
        }
      }

      const next = chains.map((row) =>
        Number(row.id) === id
          ? stamp(
              {
                ...row,
                回执编号: receiptNo,
                复封凭据: credentialNo,
                保管去向: target,
                附注: `缺合格新签照，凭回执 ${receiptNo} 直接判定：${detail}；补到合格新签后从本原转交继续`,
              },
              target,
              '已确认',
            )
          : row,
      )
      ctx.save(CHAIN, next)
      return {
        ok: true,
        message: `回执 ${receiptNo} 已登记：${detail}。凭据 ${credentialNo}（${credential ? text(credential, '凭据状态') : RESEALING}）补齐合格新签后，本笔转交 ${text(transfer, '流转编号')} 直接继续，不另开新转交`,
      }
    }
  }

  // 正常情形（含复封已结清）：同一张回执核对后正常提交。
  const next = chains.map((row) =>
    Number(row.id) === id
      ? stamp(
          {
            ...row,
            回执编号: receiptNo,
            保管去向: '正常交接',
            附注: `凭回执 ${receiptNo} 提交转交，现场交验 ${bagCode || '样品'}`,
          },
          '已提交',
          '已确认',
        )
      : row,
  )
  ctx.save(CHAIN, next)
  return { ok: true, message: `流转 ${text(transfer, '流转编号')} 已凭回执 ${receiptNo} 提交转交，当前状态「已提交」` }
}

/** 补到合格新签后从原转交继续：复用同一条记录，不新建转交。 */
export function continueTransfer(ctx: FlowContext, id: number): FlowResult {
  const chains = ctx.rows(CHAIN)
  const transfer = findRow(chains, id)
  if (!transfer) return { ok: false, message: `没有找到编号为 ${id} 的流转` }
  if (![HOLD_ORIGINAL, PENDING_CUSTODY].includes(transfer.status)) {
    return { ok: false, message: `流转 ${text(transfer, '流转编号')} 当前为「${transfer.status}」，只有挂起或待验保管的转交才能从原记录继续` }
  }
  const credentialNo = text(transfer, '复封凭据')
  const credential = credentialNo
    ? ctx.rows(RESEAL).find((row) => text(row, '凭据编号') === credentialNo)
    : undefined
  const ready = credential?.status === RESEAL_DONE
  if (!ready) {
    return { ok: false, message: `流转 ${text(transfer, '流转编号')} 还缺合格新签：凭据 ${credentialNo || '—'} 尚未结清，不能继续转交` }
  }
  const successorCode = text(credential, '接替袋编号')
  ctx.save(
    CHAIN,
    chains.map((row) =>
      Number(row.id) === id
        ? stamp(
            { ...row, 保管去向: CONTINUE, 附注: `合格新签补齐，复用原转交 ${text(row, '流转编号')} 继续交验接替袋 ${successorCode}` },
            CONTINUE,
            '已确认',
          )
        : row,
    ),
  )
  return {
    ok: true,
    message: `原转交 ${text(transfer, '流转编号')} 已从原记录继续：接替袋 ${successorCode} 凭结清凭据 ${credentialNo} 交验，未新建转交、未再占用新袋`,
  }
}

// ---------------------------------------------------------------------------
// 动作五：办理出库（封袋记录）—— 原袋与接替袋同一时间只能一只可继续办理
// ---------------------------------------------------------------------------

export function processOutbound(ctx: FlowContext, id: number): FlowResult {
  const bags = ctx.rows(BAG)
  const bag = findRow(bags, id)
  if (!bag) return { ok: false, message: `没有找到编号为 ${id} 的封袋` }
  const code = text(bag, '封袋编号')

  const credentialNo = text(bag, '复封凭据')

  // 复封链条上的袋子按复封规则逐档判定。
  if (credentialNo) {
    if (bag.status === ORIGINAL_DAMAGED) {
      return { ok: false, message: `封袋 ${code} 是${ORIGINAL_DAMAGED}原袋，已停止出库；现场只能继续交验其接替袋 ${text(bag, '接替袋编号')}` }
    }
    if (bag.status === RESEALING || text(bag, '可出库') !== '是') {
      return {
        ok: false,
        message: `接替袋 ${code} 尚未取得合格新封签确认（凭据 ${credentialNo} 复封中），不能办理出库；旧照片不能结清复封`,
      }
    }
    // 互斥校验：同一凭据下，原袋与接替袋同一时间只能一只可继续办理出库。
    const rival = bags.find(
      (row) =>
        text(row, '复封凭据') === credentialNo &&
        Number(row.id) !== Number(bag.id) &&
        text(row, '可出库') === '是',
    )
    if (rival) {
      return { ok: false, message: `同一复封凭据 ${credentialNo} 下 ${text(rival, '封袋编号')} 已在出库流程中，原袋与接替袋同一时间只能一只继续办理` }
    }
  } else if (bag.status !== BAG_DONE) {
    // 与复封无关的普通袋：已确认才能办理出库。
    return { ok: false, message: `封袋 ${code} 当前为「${bag.status}」，需先完成封袋确认才能办理出库` }
  }

  ctx.save(
    BAG,
    bags.map((row) =>
      Number(row.id) === id ? { ...row, 附注: `出库手续已办理，凭封签 ${text(row, '封签编号')} 放行` } : row,
    ),
  )
  return {
    ok: true,
    message: credentialNo
      ? `接替袋 ${code} 凭有效新封签 ${text(bag, '封签编号')} 办理出库，凭据 ${credentialNo} 下仅该袋可继续流转`
      : `封袋 ${code} 凭有效封签 ${text(bag, '封签编号')} 办理出库`,
  }
}

// ---------------------------------------------------------------------------
// 通用动作的复封护栏：保证通用「封袋确认 / 照片确认 / 流转确认」不绕过复封规则
// ---------------------------------------------------------------------------

export function genericActionGuard(module: string, row: Row, action: string): FlowResult | null {
  if (module === BAG) {
    // 复封链条上的袋子只能走复封专用动作，通用动作不许改写证据状态。
    if ([ORIGINAL_DAMAGED, RESEALING].includes(row.status) && action !== '办理出库' && action !== '办理复封') {
      return {
        ok: false,
        message: `封袋 ${text(row, '封袋编号')} 处于「${row.status}」，复封链条上的证据状态不能用通用「${action}」改写，请走复封凭据对应流程`,
      }
    }
    if (row.status === ORIGINAL_DAMAGED) {
      return { ok: false, message: `封袋 ${text(row, '封袋编号')} 是破损原袋，不能再封袋确认；请查看其复封凭据与接替袋` }
    }
    if (row.status === RESEALING) {
      return { ok: false, message: `接替袋 ${text(row, '封袋编号')} 的封签以现场拍照「封签确认」为准，通用封袋确认不能代替合格新签` }
    }
  }
  if (module === PHOTO && text(row, '复封凭据')) {
    if (action !== '封签确认' && action !== '判定合格' && action !== '提交确认') {
      return {
        ok: false,
        message: `照片 ${text(row, '照片编号')} 关联复封凭据 ${text(row, '复封凭据')}，证据照片不能「${action}」；请用「封签确认」区分原封与复封，旧照不能结清复封`,
      }
    }
  }
  if (module === CHAIN) {
    // 挂起 / 待验保管的转交只能从原记录「继续转交」，任何通用动作都不能把它冲掉。
    if ([HOLD_ORIGINAL, PENDING_CUSTODY].includes(row.status) && action !== '继续转交') {
      return {
        ok: false,
        message: `流转 ${text(row, '流转编号')} 处于「${row.status}」，只能在合格新签补齐后用「继续转交」从原转交继续，不能执行「${action}」`,
      }
    }
    if (action === '流转确认' && [HOLD_ORIGINAL, PENDING_CUSTODY].includes(row.status)) {
      return { ok: false, message: `流转 ${text(row, '流转编号')} 尚未从原转交继续，不能直接流转确认` }
    }
  }
  if (module === RESEAL && row.status === RESEAL_DONE && action === '撤回记录') {
    // 已结清凭据的接替袋与转交已继续流转，撤回会留下断链证据。
    return {
      ok: false,
      message: `复封凭据 ${text(row, '凭据编号')} 已结清，接替袋与原转交已继续流转，不能撤回；原封签与旧照在凭据上按原样留证`,
    }
  }
  return null
}

/** 复封凭据页直接结清：只认有效新封签（已确认且合格的复封照）。 */
export function settleCredential(ctx: FlowContext, id: number): FlowResult {
  const credential = ctx.rows(RESEAL).find((row) => Number(row.id) === id)
  if (!credential) return { ok: false, message: `没有找到编号为 ${id} 的复封凭据` }
  if (credential.status === RESEAL_DONE) {
    return { ok: true, message: `凭据 ${text(credential, '凭据编号')} 已结清` }
  }
  const credentialNo = text(credential, '凭据编号')
  const validNewPhoto = ctx.rows(PHOTO).find(
    (row) =>
      text(row, '复封凭据') === credentialNo &&
      text(row, '签类型') === '复封' &&
      text(row, '合格判定') === '合格' &&
      row.status === PHOTO_DONE,
  )
  if (!validNewPhoto) {
    return { ok: false, message: `凭据 ${credentialNo} 缺有效新封签：只有已确认的合格复封新签照能正式结清，旧照片不能结清复封` }
  }
  return settleByNewPhoto(ctx, credentialNo, text(validNewPhoto, '照片编号'))
}
