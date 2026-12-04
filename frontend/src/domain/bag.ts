import type { EntryRow } from '@/data/types'

export const MODULE = 'bag'
export const ENTITY = '封袋'
export const NAME = '封袋记录'
export const OPERATION_TERM = "封袋确认"
export const FIELDS = ["封袋编号", "含样品数", "封袋时间", "封袋方式", "封签编号", "袋角色", "复封凭据", "接替袋编号", "可出库", "负责人", "附注"]
export const REQUIRED_FIELDS = ["封袋编号", "含样品数", "封袋时间"]
export const STATUS_ORDER = ["草稿", "待确认", "已确认", "已撤回", "已破损", "复封中"]
export const ACTION_RULES: Record<string, string> = {"封袋确认": "已确认", "提交确认": "待确认", "撤回记录": "已撤回", "办理复封": "已破损", "办理出库": "已确认"}

export function validate(values: Record<string, string>): string[] {
  return REQUIRED_FIELDS.filter((field) => !values[field]?.trim())
}

export function actionTarget(action: string): string | undefined {
  return ACTION_RULES[action]
}

export function domainSnapshot(rows: EntryRow[]) {
  return {
    module: MODULE,
    entity: ENTITY,
    artifact: `${ENTITY}状态记录`,
    count: rows.length,
    abnormal: rows.filter((row) => row.abnormal).length,
    byStatus: Object.fromEntries(
      STATUS_ORDER.map((status) => [status, rows.filter((row) => row.status === status).length]),
    ),
  }
}
